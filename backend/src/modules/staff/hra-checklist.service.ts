/**
 * The HRA checklist: every hospital's readiness assessment for one initiative
 * and quarter on one page, so a PM records a quarter in one pass instead of
 * opening each hospital's task.
 *
 * Hospitals enter HRAs in REDCap and nothing brings them into the tracker, so
 * PMs record each one (on time, late, not submitted) by hand. Each row saves
 * through manageTask, the same function as the task editor's Manage task, so
 * status, completion date, permissions and the audit trail are identical.
 *
 * Meant to last until a REDCap sync for HRAs exists (asked of the data team
 * for 2027).
 */
import { and, eq, ne } from 'drizzle-orm';
import { db, schema } from '@/db/index.js';
import { HttpError } from '@/middleware/errors.js';
import type { AuthContext } from '@/middleware/auth.js';
import { manageTask } from '@/modules/tasks/tasks.service.js';
import { coloradoDay } from '@/modules/enrollment-forms/enrollment-window.js';
import { defaultHraPeriod, hraSetToTask, type HraSet } from './hra-checklist-plan.js';

export type HraInitiative = 'TTT' | 'SPARK' | 'SOAR' | 'NEST';

export interface HraChecklistRow {
  taskId: string;
  hospitalId: string;
  hospitalName: string;
  track: 'active' | 'sustainability';
  taskName: string;
  dueOn: string | null;
  status: string;
  outcome: string | null;
  completedOn: string | null;
  note: string | null;
}

export interface HraChecklist {
  initiative: HraInitiative;
  /** Every quarter with HRA tasks, oldest first. */
  periods: Array<{ period: string; dueOn: string | null; total: number; notStarted: number }>;
  /** The quarter shown; null when the initiative has no HRA tasks. */
  period: string | null;
  rows: HraChecklistRow[];
}

const isoOrNull = (d: string | Date | null) =>
  d === null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10);

async function initiativeId(code: HraInitiative): Promise<string> {
  const init = await db.query.initiatives.findFirst({ where: eq(schema.initiatives.code, code) });
  if (!init) throw new HttpError(404, 'Initiative not found');
  return init.id;
}

/** The initiative's HRA tasks, for hospitals still enrolled. */
async function hraTasks(code: HraInitiative) {
  const id = await initiativeId(code);
  return db
    .select({
      taskId: schema.taskInstances.id,
      period: schema.taskInstances.period,
      dueOn: schema.taskInstances.dueOn,
      status: schema.taskInstances.status,
      outcome: schema.taskInstances.outcome,
      completedOn: schema.taskInstances.completedOn,
      note: schema.taskInstances.staffNote,
      taskName: schema.taskTemplates.name,
      hospitalId: schema.hospitals.id,
      hospitalName: schema.hospitals.name,
      track: schema.cohorts.track,
    })
    .from(schema.taskInstances)
    .innerJoin(
      schema.taskTemplates,
      and(
        eq(schema.taskTemplates.id, schema.taskInstances.taskTemplateId),
        eq(schema.taskTemplates.taskType, 'readiness_assessment'),
      ),
    )
    .innerJoin(schema.enrollments, eq(schema.enrollments.id, schema.taskInstances.enrollmentId))
    .innerJoin(schema.cohorts, eq(schema.cohorts.id, schema.enrollments.cohortId))
    .innerJoin(schema.hospitals, eq(schema.hospitals.id, schema.enrollments.hospitalId))
    .where(and(eq(schema.cohorts.initiativeId, id), ne(schema.enrollments.status, 'withdrawn')));
}

export async function getHraChecklist(code: HraInitiative, period?: string): Promise<HraChecklist> {
  const all = await hraTasks(code);
  const byPeriod = new Map<string, { dueOn: string | null; total: number; notStarted: number }>();
  for (const t of all) {
    const p = byPeriod.get(t.period) ?? { dueOn: null, total: 0, notStarted: 0 };
    const due = isoOrNull(t.dueOn);
    if (due && (!p.dueOn || due < p.dueOn)) p.dueOn = due;
    p.total += 1;
    if (t.status === 'not_started') p.notStarted += 1;
    byPeriod.set(t.period, p);
  }
  const periods = [...byPeriod.entries()]
    .map(([p, v]) => ({ period: p, ...v }))
    .sort((a, b) => a.period.localeCompare(b.period));
  const shown =
    period && byPeriod.has(period) ? period : defaultHraPeriod(periods, coloradoDay());

  const rows = all
    .filter((t) => t.period === shown)
    .map((t) => ({
      taskId: t.taskId,
      hospitalId: t.hospitalId,
      hospitalName: t.hospitalName,
      track: t.track,
      taskName: t.taskName,
      dueOn: isoOrNull(t.dueOn),
      status: t.status,
      outcome: t.outcome,
      completedOn: isoOrNull(t.completedOn),
      note: t.note,
    }))
    .sort((a, b) => a.hospitalName.localeCompare(b.hospitalName) || a.track.localeCompare(b.track));

  return { initiative: code, periods, period: shown, rows };
}

export interface HraChange {
  taskId: string;
  /** Omitted when only the comment changes. */
  set?: HraSet;
  /** A new comment; null clears it; omitted keeps it. */
  note?: string | null;
}

export interface HraSaveResult {
  saved: number;
  failed: Array<{ hospital: string; error: string }>;
}

/**
 * Saves each change through manageTask, one task at a time, and reports any
 * that failed by hospital. Every task must be an HRA of this initiative.
 */
export async function saveHraChecklist(
  code: HraInitiative,
  changes: HraChange[],
  ctx: AuthContext,
): Promise<HraSaveResult> {
  if (ctx.role !== 'cpcqc_staff' && ctx.role !== 'cpcqc_admin') {
    throw new HttpError(403, 'Only CPCQC staff can record HRAs.');
  }
  const ids = [...new Set(changes.map((c) => c.taskId))];
  if (ids.length === 0) return { saved: 0, failed: [] };
  const tasks = new Map((await hraTasks(code)).filter((t) => ids.includes(t.taskId)).map((t) => [t.taskId, t]));
  const unknown = ids.filter((id) => !tasks.has(id));
  if (unknown.length > 0) {
    throw new HttpError(400, `${unknown.length} of these are not ${code} HRA tasks. Nothing was saved.`);
  }

  const result: HraSaveResult = { saved: 0, failed: [] };
  for (const c of changes) {
    const t = tasks.get(c.taskId)!;
    const target = c.set ? hraSetToTask(c.set) : { status: t.status, outcome: t.outcome };
    try {
      await manageTask(
        c.taskId,
        { ...target, ...(c.note !== undefined ? { staffNote: c.note } : {}) },
        ctx,
      );
      result.saved += 1;
    } catch (err) {
      result.failed.push({ hospital: t.hospitalName, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}
