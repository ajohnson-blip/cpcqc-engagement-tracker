/**
 * Hospital portal endpoints — data for the logged-in hospital user's own dashboard.
 *
 * GET /me/enrollments
 *   Every enrollment for the user's hospital, with current program year, current
 *   stage, and a structured compliance summary (the four-tile traffic-light data
 *   the home page renders).
 *
 * GET /me/tasks
 *   Aggregated task list across all the user's enrollments, sortable by due date
 *   and filterable by status. Powers the hospital's "things to do" view.
 */
import { cohortCoversYear, hospitalsSeeCohort, hospitalsSeeYear } from '@/utils/program-year.js';
import { getProgramYearState } from '@/modules/program-years/program-years.service.js';
import { Router } from 'express';
import { z } from 'zod';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db, schema } from '@/db/index.js';
import { requireAuth, resolveActiveHospitalId } from '@/middleware/auth.js';
import { HttpError } from '@/middleware/errors.js';
import {
  evaluateEnrollment,
  pickCurrentProgramYear,
} from '@/modules/compliance/compliance.repository.js';
import type { ProgramYearCompliance, RequirementStatus } from '@/modules/compliance/compliance.service.js';
import { computeCohortBenchmark, type CohortBenchmark } from '@/modules/compliance/benchmarks.js';
import { getTeamsForInitiativeIds } from '@/modules/staff/staff-team.service.js';
import { dedupeWithdrawnDuplicates, selectOverviewRollup } from '@/modules/staff/staff.rollup.js';
import { latestNotesSession, nextSessionOn } from '@/modules/tasks/qi-advising.js';
import { loadAttachmentSummaries } from '@/modules/tasks/task-attachments.js';
import { noteFields } from '@/modules/tasks/tasks.service.js';
import { loadNoteAuthors } from '@/modules/tasks/comment-notices.js';

const router = Router();

router.get('/enrollments', requireAuth, async (req, res) => {
  if (req.auth!.hospitalIds.length === 0) {
    res.json({ enrollments: [] });
    return;
  }
  // Regional users pass the active hospital from the portal switcher; it must
  // be one they can access. Defaults to their primary.
  const requested = z.string().uuid().optional().parse(req.query.hospitalId);
  const hospitalId = resolveActiveHospitalId(req.auth!, requested);

  const allEnrollments = await db
    .select()
    .from(schema.enrollments)
    .where(eq(schema.enrollments.hospitalId, hospitalId));

  if (allEnrollments.length === 0) {
    res.json({ enrollments: [] });
    return;
  }

  const cohortIds = allEnrollments.map((e) => e.cohortId);
  const cohorts = await db
    .select()
    .from(schema.cohorts)
    .where(inArray(schema.cohorts.id, cohortIds));
  const cohortById = new Map(cohorts.map((c) => [c.id, c]));
  // A cohort that hasn't started yet (2027's, in December) stays staff-only.
  const enrollments = allEnrollments.filter((e) => {
    const cohort = cohortById.get(e.cohortId);
    return !cohort || hospitalsSeeCohort(cohort);
  });
  if (enrollments.length === 0) {
    res.json({ enrollments: [] });
    return;
  }

  const initiativeIds = Array.from(new Set(cohorts.map((c) => c.initiativeId)));
  const initiatives = await db
    .select()
    .from(schema.initiatives)
    .where(inArray(schema.initiatives.id, initiativeIds));
  const initiativeById = new Map(initiatives.map((i) => [i.id, i]));

  const stageIds = enrollments.map((e) => e.currentStageId).filter((s): s is string => !!s);
  const stages = stageIds.length
    ? await db.select().from(schema.stages).where(inArray(schema.stages.id, stageIds))
    : [];
  const stageById = new Map(stages.map((s) => [s.id, s]));

  // CPCQC team contacts for every initiative this hospital is in.
  const teamByInitiative = await getTeamsForInitiativeIds(initiativeIds);

  // QI 1:1 tasks, for each card's next 1:1 date and link to the latest notes.
  const advisingRows = await db
    .select({
      enrollmentId: schema.taskInstances.enrollmentId,
      period: schema.taskInstances.period,
      status: schema.taskInstances.status,
      outcome: schema.taskInstances.outcome,
      payload: schema.taskInstances.payload,
    })
    .from(schema.taskInstances)
    .innerJoin(schema.taskTemplates, eq(schema.taskTemplates.id, schema.taskInstances.taskTemplateId))
    .where(
      and(
        inArray(
          schema.taskInstances.enrollmentId,
          enrollments.map((e) => e.id),
        ),
        eq(schema.taskTemplates.taskType, 'qi_advising'),
      ),
    );
  const today = new Date().toISOString().slice(0, 10);
  const yearState = await getProgramYearState();

  const out = await Promise.all(
    enrollments.map(async (e) => {
      const cohort = cohortById.get(e.cohortId);
      const advising = advisingRows.filter((r) => r.enrollmentId === e.id);
      const initiative = cohort ? initiativeById.get(cohort.initiativeId) : null;
      const stage = e.currentStageId ? stageById.get(e.currentStageId) : null;
      const compliance = (await evaluateEnrollment(e.id)).filter((py) =>
        hospitalsSeeYear(py.programYear),
      );
      const current = pickCurrentProgramYear(compliance, new Date(), yearState.current);

      // Attach a cohort benchmark for the current program year so the portal
      // can show "vs peers" comparisons. Privacy: aggregate counts only.
      let cohortBenchmark: CohortBenchmark | null = null;
      if (cohort && current) {
        try {
          cohortBenchmark = await computeCohortBenchmark({
            cohortId: cohort.id,
            cohortLabel: cohort.label,
            programYear: current.programYear,
            myEnrollmentId: e.id,
            thresholds: {
              requiredMeetings: current.thresholds.requiredMeetings,
              requiredAdvising: current.thresholds.requiredAdvising,
              dataSubmissionsMin: current.thresholds.dataSubmissionsMin,
              requiredAssessments: current.thresholds.requiredAssessments,
            },
          });
        } catch {
          cohortBenchmark = null;
        }
      }

      return {
        enrollmentId: e.id,
        status: e.status,
        enrolledOn: e.enrolledOn,
        cohort: cohort
          ? { id: cohort.id, label: cohort.label, track: cohort.track, startDate: cohort.startDate, endDate: cohort.endDate }
          : null,
        initiative: initiative
          ? {
              id: initiative.id,
              code: initiative.code,
              name: initiative.name,
              brandColor: initiative.brandColor,
              emoji: initiative.emoji,
            }
          : null,
        currentStage: stage
          ? { id: stage.id, code: stage.code, name: stage.name, sequence: stage.sequence }
          : null,
        currentProgramYear: current,
        allProgramYears: compliance,
        cohortBenchmark,
        team: initiative ? teamByInitiative.get(initiative.id) ?? null : null,
        nextQiSessionOn: nextSessionOn(advising, today),
        latestQiNotes: latestNotesSession(advising),
      };
    }),
  );

  res.json({ enrollments: out });
});

/**
 * GET /me/rollup — system-lead rollup across ALL the user's linked hospitals.
 *
 * For a health-system QI lead with multi-hospital access: one compliance cell
 * per (hospital, initiative) for the current program year, plus a worst-first
 * "needs attention" list. Read-only and strictly scoped to req.auth.hospitalIds
 * — never returns data for a hospital the user isn't linked to. Reuses the exact
 * roster-selection + compliance logic behind /staff/overview.
 */
const REQ_KEYS: ReadonlyArray<{
  key: 'enrollment' | 'meetings' | 'advising' | 'dataSubmissions' | 'assessments';
  label: string;
}> = [
  { key: 'enrollment', label: 'Enrollment' },
  { key: 'meetings', label: 'Meetings' },
  { key: 'advising', label: 'QI advising' },
  { key: 'dataSubmissions', label: 'Data submissions' },
  { key: 'assessments', label: 'Assessments' },
];

const ROLLUP_STATUS_ORDER: Record<RequirementStatus, number> = {
  not_met: 0,
  at_risk: 1,
  on_track: 2,
  met: 3,
};

function failingRequirements(result: ProgramYearCompliance) {
  const fails: Array<{ requirement: string; status: RequirementStatus; current: number; required: number }> = [];
  for (const { key, label } of REQ_KEYS) {
    const rr = result[key];
    if (rr && (rr.status === 'at_risk' || rr.status === 'not_met')) {
      fails.push({ requirement: label, status: rr.status, current: rr.current, required: rr.required });
    }
  }
  return fails;
}

router.get('/rollup', requireAuth, async (req, res) => {
  const asOf = new Date();
  const hospitalIds = req.auth!.hospitalIds;
  const empty = {
    hospitals: [],
    initiatives: [],
    cells: [],
    needsAttention: [],
    totals: { hospitals: 0, enrollments: 0, met: 0, onTrack: 0, atRisk: 0, notMet: 0 },
  };
  if (hospitalIds.length === 0) {
    res.json(empty);
    return;
  }

  const allEnrollments = await db
    .select()
    .from(schema.enrollments)
    .where(inArray(schema.enrollments.hospitalId, hospitalIds));
  if (allEnrollments.length === 0) {
    res.json(empty);
    return;
  }

  const cohorts = await db.select().from(schema.cohorts);
  const cohortById = new Map(cohorts.map((c) => [c.id, c]));

  // Same roster rules as /staff/overview, scoped to this user's hospitals: drop
  // pre-year withdrawals, then dedupe a (hospital, initiative) that has both a
  // current and a withdrawn enrollment.
  // Only the current program year's cohorts, so a hospital in both a 2026 and
  // a 2027 cohort of one initiative shows once (see utils/program-year.ts).
  const programYear = (await getProgramYearState(asOf)).current;
  const enrollments = dedupeWithdrawnDuplicates(
    selectOverviewRollup(
      allEnrollments.filter((e) => {
        const cohort = cohortById.get(e.cohortId);
        return !!cohort && cohortCoversYear(cohort, programYear);
      }),
      asOf,
    ),
    (e) => `${e.hospitalId}::${cohortById.get(e.cohortId)?.initiativeId ?? ''}`,
  );

  const hospitals = await db
    .select()
    .from(schema.hospitals)
    .where(inArray(schema.hospitals.id, hospitalIds));
  const hospitalById = new Map(hospitals.map((h) => [h.id, h]));
  const initiatives = await db.select().from(schema.initiatives);
  const initiativeById = new Map(initiatives.map((i) => [i.id, i]));

  interface Cell {
    hospitalId: string;
    hospitalName: string;
    initiativeId: string;
    initiativeCode: string;
    initiativeName: string;
    enrollmentId: string;
    enrollmentStatus: string;
    track: 'active' | 'sustainability';
    programYear: number | null;
    overall: RequirementStatus | null;
    requirements: Record<string, RequirementStatus> | null;
    failing: Array<{ requirement: string; status: RequirementStatus; current: number; required: number }>;
  }

  const cells: Cell[] = [];
  for (const e of enrollments) {
    const cohort = cohortById.get(e.cohortId);
    if (!cohort) continue;
    const initiative = initiativeById.get(cohort.initiativeId);
    const current = pickCurrentProgramYear(await evaluateEnrollment(e.id, asOf), asOf, programYear);
    if (current && current.programYear !== programYear) continue;
    const result = current?.result ?? null;
    cells.push({
      hospitalId: e.hospitalId,
      hospitalName: hospitalById.get(e.hospitalId)?.name ?? '(unknown)',
      initiativeId: cohort.initiativeId,
      initiativeCode: initiative?.code ?? '?',
      initiativeName: initiative?.name ?? '',
      enrollmentId: e.id,
      enrollmentStatus: e.status,
      track: cohort.track,
      programYear: current?.programYear ?? null,
      overall: result?.overall ?? null,
      requirements: result
        ? Object.fromEntries(
            REQ_KEYS.map(({ key }) => [key, result[key]?.status]).filter(([, s]) => s != null) as Array<
              [string, RequirementStatus]
            >,
          )
        : null,
      failing: result ? failingRequirements(result) : [],
    });
  }

  // Hospitals + initiatives actually present in the matrix, sorted for display.
  const presentHospitals = Array.from(new Map(cells.map((c) => [c.hospitalId, c.hospitalName])))
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const presentInitiatives = Array.from(
    new Map(cells.map((c) => [c.initiativeId, { id: c.initiativeId, code: c.initiativeCode, name: c.initiativeName }])).values(),
  ).sort((a, b) => a.code.localeCompare(b.code));

  const needsAttention = cells
    .filter((c) => c.overall === 'at_risk' || c.overall === 'not_met')
    .sort((a, b) => {
      const d = ROLLUP_STATUS_ORDER[a.overall!] - ROLLUP_STATUS_ORDER[b.overall!];
      return d !== 0 ? d : a.hospitalName.localeCompare(b.hospitalName);
    })
    .map((c) => ({
      hospitalId: c.hospitalId,
      hospitalName: c.hospitalName,
      initiativeCode: c.initiativeCode,
      enrollmentId: c.enrollmentId,
      track: c.track,
      overall: c.overall,
      failing: c.failing,
    }));

  const totals = {
    hospitals: presentHospitals.length,
    enrollments: cells.length,
    met: cells.filter((c) => c.overall === 'met').length,
    onTrack: cells.filter((c) => c.overall === 'on_track').length,
    atRisk: cells.filter((c) => c.overall === 'at_risk').length,
    notMet: cells.filter((c) => c.overall === 'not_met').length,
  };

  res.json({ hospitals: presentHospitals, initiatives: presentInitiatives, cells, needsAttention, totals });
});

// Read-only champion roster for the user's (active) hospital — powers the
// portal Team tab. Hospitals view their own roster; CPCQC owns edits, so
// there's no write path here (corrections flow through Report issue).
router.get('/roster', requireAuth, async (req, res) => {
  if (req.auth!.hospitalIds.length === 0) {
    res.json({ roster: [] });
    return;
  }
  const requested = z.string().uuid().optional().parse(req.query.hospitalId);
  const hospitalId = resolveActiveHospitalId(req.auth!, requested);

  const rows = await db
    .select({
      id: schema.hospitalStaffMembers.id,
      name: schema.hospitalStaffMembers.name,
      role: schema.hospitalStaffMembers.role,
      email: schema.hospitalStaffMembers.email,
      phone: schema.hospitalStaffMembers.phone,
      initiativeCode: schema.initiatives.code,
      initiativeName: schema.initiatives.name,
    })
    .from(schema.hospitalStaffMembers)
    .leftJoin(
      schema.initiatives,
      eq(schema.initiatives.id, schema.hospitalStaffMembers.initiativeId),
    )
    .where(eq(schema.hospitalStaffMembers.hospitalId, hospitalId))
    .orderBy(schema.hospitalStaffMembers.name);

  res.json({
    roster: rows.map((r) => ({
      id: r.id,
      name: r.name,
      role: r.role,
      email: r.email,
      phone: r.phone,
      initiative: r.initiativeCode
        ? { code: r.initiativeCode, name: r.initiativeName }
        : null,
    })),
  });
});

router.get('/tasks', requireAuth, async (req, res) => {
  if (req.auth!.hospitalIds.length === 0) {
    res.json({ tasks: [] });
    return;
  }
  const query = z
    .object({
      status: z.enum(['not_started', 'current_activities', 'complete', 'needs_revision']).optional(),
      programYear: z.coerce.number().int().min(2025).max(2100).optional(),
      hospitalId: z.string().uuid().optional(),
    })
    .parse(req.query);
  const hospitalId = resolveActiveHospitalId(req.auth!, query.hospitalId);

  const enrollmentIds = (
    await db
      .select({ id: schema.enrollments.id })
      .from(schema.enrollments)
      .where(eq(schema.enrollments.hospitalId, hospitalId))
  ).map((r) => r.id);

  if (enrollmentIds.length === 0) {
    res.json({ tasks: [] });
    return;
  }

  const rows = await db
    .select({
      task: schema.taskInstances,
      template: schema.taskTemplates,
      stage: schema.stages,
      programYear: schema.programYears,
      initiative: schema.initiatives,
    })
    .from(schema.taskInstances)
    .innerJoin(
      schema.taskTemplates,
      eq(schema.taskTemplates.id, schema.taskInstances.taskTemplateId),
    )
    .innerJoin(schema.stages, eq(schema.stages.id, schema.taskTemplates.stageId))
    .innerJoin(
      schema.programYears,
      eq(schema.programYears.id, schema.taskInstances.programYearId),
    )
    .innerJoin(schema.initiatives, eq(schema.initiatives.id, schema.taskTemplates.initiativeId))
    .where(inArray(schema.taskInstances.enrollmentId, enrollmentIds))
    .orderBy(asc(schema.taskInstances.dueOn));

  // Hospitals see a program year's tasks from its Jan 1, Colorado time (see
  // hospitalsSeeYear); staff check a new year before then.
  const visibleRows = rows.filter((r) => hospitalsSeeYear(r.programYear.year));

  const [noteAuthors, files] = await Promise.all([
    loadNoteAuthors(visibleRows.map((r) => r.task.staffNoteUpdatedBy)),
    loadAttachmentSummaries(visibleRows.map((r) => r.task.id)),
  ]);
  let tasks = visibleRows.map((r) => ({
    id: r.task.id,
    enrollmentId: r.task.enrollmentId,
    programYear: r.programYear.year,
    initiative: { code: r.initiative.code, name: r.initiative.name },
    stage: { code: r.stage.code, name: r.stage.name },
    template: {
      name: r.template.name,
      taskType: r.template.taskType,
      knowledgeCenterUrl: r.template.knowledgeCenterUrl,
    },
    period: r.task.period,
    dueOn: r.task.dueOn,
    status: r.task.status,
    outcome: r.task.outcome,
    completedOn: r.task.completedOn,
    // The same task the initiative page lists, so a task opened from here
    // shows (and saves over) what is really on it.
    staffNote: r.task.staffNote,
    ...noteFields(r.task, noteAuthors),
    attachmentUrl: r.task.attachmentUrl,
    attachments: files.get(r.task.id) ?? [],
    payload: r.task.payload,
    updatedAt: r.task.updatedAt,
  }));

  if (query.status) tasks = tasks.filter((t) => t.status === query.status);
  if (query.programYear) tasks = tasks.filter((t) => t.programYear === query.programYear);

  res.json({ tasks });
});

// Helper used internally in case future routes need it.
export async function getMyHospitalId(userId: string): Promise<string | null> {
  const user = await db.query.users.findFirst({ where: eq(schema.users.id, userId) });
  if (!user) throw new HttpError(404, 'User not found');
  return user.hospitalId ?? null;
}

export default router;
