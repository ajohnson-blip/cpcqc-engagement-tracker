/**
 * Compliance repository — the DB adapter on top of the pure compliance engine.
 *
 * Loads a ProgramYear, gathers task-completion counts by task type, looks up the
 * enrollment status, and calls evaluateProgramYear() to produce a structured
 * compliance result. This is what the dashboards consume.
 *
 * Note on cross-initiative annual forum credit: in the current model, attending
 * the annual forum credits one task instance at a time (the hospital or PM marks
 * each enrollment's meeting task complete). Future enhancement: auto-propagate
 * to all of the hospital's active enrollments when one is marked.
 */
import { getClosedYears } from '@/modules/program-years/program-years.service.js';
import { and, eq, sql } from 'drizzle-orm';
import { db, schema } from '@/db/index.js';
import { HttpError } from '@/middleware/errors.js';
import {
  evaluateProgramYear,
  type ProgramYearCompliance,
  type ProgramYearProgress,
  type ProgramYearThresholds,
} from './compliance.service.js';

/** Map a task period ('2026-Q1' or monthly '2026-03') to its quarter label ('Q1'). */
function periodToQuarterLabel(period: string): string | null {
  const q = /^\d{4}-Q([1-4])$/.exec(period);
  if (q) return `Q${q[1]}`;
  const m = /^\d{4}-(\d{2})$/.exec(period);
  if (m) {
    const month = parseInt(m[1]!, 10);
    if (month >= 1 && month <= 12) return `Q${Math.ceil(month / 3)}`;
  }
  return null;
}

export interface ComplianceForProgramYear {
  programYearId: string;
  programYear: number;
  enrollmentId: string;
  cohortLabel: string;
  initiativeCode: string;
  track: 'active' | 'sustainability';
  thresholds: ProgramYearThresholds;
  progress: ProgramYearProgress;
  result: ProgramYearCompliance;
}

export async function evaluateProgramYearById(
  programYearId: string,
  asOf: Date = new Date(),
): Promise<ComplianceForProgramYear> {
  const py = await db.query.programYears.findFirst({
    where: eq(schema.programYears.id, programYearId),
  });
  if (!py) throw new HttpError(404, 'Program year not found');

  const enrollment = await db.query.enrollments.findFirst({
    where: eq(schema.enrollments.id, py.enrollmentId),
  });
  if (!enrollment) throw new HttpError(500, 'Program year references missing enrollment');

  const cohort = await db.query.cohorts.findFirst({
    where: eq(schema.cohorts.id, enrollment.cohortId),
  });
  if (!cohort) throw new HttpError(500, 'Enrollment references missing cohort');

  const initiative = await db.query.initiatives.findFirst({
    where: eq(schema.initiatives.id, cohort.initiativeId),
  });
  if (!initiative) throw new HttpError(500, 'Cohort references missing initiative');

  // Count completed task instances by task type, scoped to this program year.
  // Excludes 'late' and 'missed' outcomes: those are recorded for the audit
  // trail but do not satisfy the compliance threshold. NULL outcome (legacy
  // imports + pre-outcome-field rows) is still counted, preserving back-compat.
  const compliantRows = await db
    .select({
      taskType: schema.taskTemplates.taskType,
      period: schema.taskInstances.period,
    })
    .from(schema.taskInstances)
    .innerJoin(
      schema.taskTemplates,
      eq(schema.taskTemplates.id, schema.taskInstances.taskTemplateId),
    )
    .where(
      and(
        eq(schema.taskInstances.programYearId, programYearId),
        eq(schema.taskInstances.status, 'complete'),
        sql`(${schema.taskInstances.outcome} IS NULL OR ${schema.taskInstances.outcome} IN ('on_time', 'attended'))`,
      ),
    );

  const countsByType = new Map<string, number>();
  const quartersByType = new Map<string, Set<string>>();
  for (const row of compliantRows) {
    countsByType.set(row.taskType, (countsByType.get(row.taskType) ?? 0) + 1);
    const q = periodToQuarterLabel(row.period);
    if (q) {
      if (!quartersByType.has(row.taskType)) quartersByType.set(row.taskType, new Set());
      quartersByType.get(row.taskType)!.add(q);
    }
  }

  const progress: ProgramYearProgress = {
    meetingsAttended: countsByType.get('meeting_attendance') ?? 0,
    advisingCompleted: countsByType.get('qi_advising') ?? 0,
    dataSubmissionsCompleted: countsByType.get('data_submission') ?? 0,
    assessmentsCompleted: countsByType.get('readiness_assessment') ?? 0,
    enrollmentStatus: enrollment.status,
  };

  const thresholds: ProgramYearThresholds = {
    requiredMeetings: py.requiredMeetings,
    requiredAdvising: py.requiredAdvising,
    requiredDataPeriods: py.requiredDataPeriods,
    dataSubmissionsMin: py.dataSubmissionsMin,
    requiredAssessments: py.requiredAssessments,
    hraSchedule: py.hraSchedule ?? null,
  };

  const closedYears = await getClosedYears();
  const result = evaluateProgramYear(thresholds, progress, {
    programYear: py.year,
    asOf,
    yearClosed: closedYears.has(py.year),
    advisingQuartersDone: [...(quartersByType.get('qi_advising') ?? [])],
    meetingQuartersDone: [...(quartersByType.get('meeting_attendance') ?? [])],
  });

  return {
    programYearId: py.id,
    programYear: py.year,
    enrollmentId: enrollment.id,
    cohortLabel: cohort.label,
    initiativeCode: initiative.code,
    track: cohort.track,
    thresholds,
    progress,
    result,
  };
}

/**
 * Evaluates compliance for every program year of an enrollment, returning them
 * sorted oldest-first. Useful for the hospital and staff hospital-detail views.
 */
export async function evaluateEnrollment(
  enrollmentId: string,
  asOf: Date = new Date(),
): Promise<ComplianceForProgramYear[]> {
  const programYears = await db
    .select({ id: schema.programYears.id, year: schema.programYears.year })
    .from(schema.programYears)
    .where(eq(schema.programYears.enrollmentId, enrollmentId))
    .orderBy(schema.programYears.year);
  const results: ComplianceForProgramYear[] = [];
  for (const py of programYears) {
    results.push(await evaluateProgramYearById(py.id, asOf));
  }
  return results;
}

/**
 * Picks the given program year's result for an enrollment, with sensible
 * fallbacks. The year is the tracker's current one (the oldest year not yet
 * closed out; see program-years.service.ts) or one a staff screen asked for.
 * Used for dashboard at-a-glance displays.
 */
export function pickCurrentProgramYear(
  results: ComplianceForProgramYear[],
  _asOf: Date,
  year: number,
): ComplianceForProgramYear | null {
  if (results.length === 0) return null;
  const currentYear = year;
  const exact = results.find((r) => r.programYear === currentYear);
  if (exact) return exact;
  // No row for this year — return the most recent past year if any; else the earliest future year.
  const past = results.filter((r) => r.programYear < currentYear);
  if (past.length > 0) return past[past.length - 1]!;
  return results[0]!;
}
