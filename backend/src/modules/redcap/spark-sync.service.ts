/**
 * SPARK REDCap sync. Pulls the quarterly_measures form straight from REDCap,
 * runs Luis Montes' engagement logic (ported in ./spark-engagement.ts), and
 * maps the result onto each SPARK-active hospital's quarterly data_submission
 * task instances.
 *
 * Policy (chosen by CPCQC):
 *   - Only a COMPLETE + ON-TIME submission counts toward the requirement
 *     (status=complete, outcome=on_time).
 *   - Complete but late  → complete / late (recorded, doesn't count).
 *   - Submitted but incomplete → needs_revision (recorded with missing fields,
 *     doesn't count until the gaps are filled).
 *   - No submission after the deadline → complete / not_submitted (documented miss).
 *   - No submission before the deadline → left untouched (not yet due).
 *
 * Always runnable as a dry-run (preview) — the staff UI previews first, then
 * applies. Re-running is idempotent: every cell is recomputed from REDCap.
 *
 * On a deployment with SYNC_SOURCE=cha the grid comes from CHA's nightly
 * assessment file instead, and REDCap is never contacted — see the SOAR sync,
 * which this follows.
 */
import { and, eq } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { db, schema } from '@/db/index.js';
import { env } from '@/config/env.js';
import { HttpError } from '@/middleware/errors.js';
import { logger } from '@/config/logger.js';
import { exportRecords } from './redcap.client.js';
import {
  buildSparkGrid,
  competingRecordCount,
  DEADLINES,
  eventToQuarter,
  rowHasData,
  SPARK_MINIMUM_FIELDS,
  F_EVENT,
  type RedcapRow,
  type SparkCell,
  type MissingBySection,
} from './spark-engagement.js';
import { sparkCellsFromAssessments } from './cha-assessment.js';
import { chaRunForSync } from './cha-snapshot.service.js';
import { describeSource, type SyncDataSource } from './data-as-of.js';
import {
  dispositionToTask,
  periodEndIso,
  resolveDeadline,
  recomputeTimeliness,
  toIsoDateOrNull,
  type SyncOverride,
  type SyncDisposition,
} from './sync-overrides.js';
import { statusSetByPerson } from './person-decisions.js';
import { assertSyncEnabled } from './sync-gate.js';
import { noteStamp } from '@/modules/tasks/task-comments.js';

/** A prior PM override recorded in a task's payload, if any. */
function readPriorOverride(
  ti: typeof schema.taskInstances.$inferSelect,
): { disposition: SyncDisposition; comment: string } | null {
  const ov = (ti.payload as { override?: { disposition?: SyncDisposition; comment?: string } } | null)
    ?.override;
  if (!ov?.disposition) return null;
  return { disposition: ov.disposition, comment: ov.comment ?? '' };
}

/**
 * REDCap SPARK Data Access Group → our canonical hospital name. Verified against
 * production: REDCap DAG labels differ from CHA canonical names (system prefixes,
 * "Medical Center"/"Interquest" suffixes), so we map deliberately rather than
 * fuzzy-match. The "test" DAG is ignored by the grid builder. If a hospital is
 * renamed, the sync reports it as unmapped and this constant is updated.
 */
export const SPARK_DAG_TO_HOSPITAL_NAME: Record<string, string> = {
  adventhealth_avist: 'AdventHealth Avista',
  denver_health: 'Denver Health Medical Center',
  east_morgan_county: 'East Morgan County Hospital',
  longmont_united_ho: 'CommonSpirit - Longmont United Hospital',
  mercy_hospital: 'CommonSpirit - Mercy Hospital',
  montrose_regional: 'Montrose Regional Health',
  parkview_medical_c: 'UCHealth Parkview Medical Center',
  san_luis_valley_he: 'San Luis Valley Health',
  st_anthony_summit: 'CommonSpirit - St. Anthony Summit Hospital',
  st_elizabeth_hospi: 'CommonSpirit - St. Elizabeth Hospital',
  st_francis_hospita: 'CommonSpirit - St. Francis Hospital - Interquest',
  st_thomas_more_hos: 'CommonSpirit - St. Thomas More Hospital',
  valley_view_hospit: 'Valley View Hospital',
  wray_community_dis: 'Wray Community District Hospital',
};

export type SparkSyncCategory =
  | 'counting' // complete + on-time → counts
  | 'complete_late' // complete but late → recorded, no count
  | 'complete_nodate' // complete, no @TODAY date → counts (timeliness N/A)
  | 'incomplete' // submitted but missing fields → needs_revision
  | 'not_submitted' // nothing by the deadline → documented miss
  | 'pending'; // nothing yet, but not yet due → left untouched

type TaskStatus = 'not_started' | 'current_activities' | 'complete' | 'needs_revision';
type TaskOutcome = 'on_time' | 'late' | 'attended' | 'missed' | 'not_submitted' | null;

export interface SparkSyncRow {
  taskId: string;
  dagCode: string;
  hospitalId: string | null;
  hospitalName: string;
  quarter: string;
  category: SparkSyncCategory;
  /** True when a PM override (not the computed value) is being applied. */
  overridden: boolean;
  /** A prior manual override already stored on this task (preserved by the sync). */
  priorOverride: { disposition: SyncDisposition; comment: string } | null;
  /** A person set the stored status in task management, so the sync keeps it unless overridden here. */
  staffEdit: boolean;
  /** Finalized (locked): the sync leaves it alone; the preview shows it read-only. */
  finalized: boolean;
  finalizedAt: string | null;
  finalizedBy: string | null;
  submitted: boolean;
  complete: boolean;
  pctComplete: number | null;
  onTime: boolean | null;
  daysFromDeadline: number | null;
  /** The deadline this submission was judged against — shown beside a late
   *  date so a PM can weigh an exception without recomputing it. */
  deadline: string;
  submissionDate: string | null;
  missingTotal: number;
  missingSummary: string | null;
  duplicateRecords: boolean;
  /** How many competing records existed; which one won stays in REDCap. */
  competingRecordCount: number;
  currentStatus: TaskStatus;
  currentOutcome: TaskOutcome;
  newStatus: TaskStatus;
  newOutcome: TaskOutcome;
  willChange: boolean;
  note: string;
}

export interface SparkSyncResult {
  dryRun: boolean;
  fetchedAt: string;
  programYear: number;
  quartersInScope: string[];
  recordsFetched: number;
  /** Where the grid came from and how old it is. Always shown on the preview. */
  dataSource: SyncDataSource;
  rows: SparkSyncRow[];
  /** Actionable items (unexpected DAGs or events, unusable dates, etc.). */
  warnings: string[];
  /** Expected/informational notes (e.g. which CHA file the grid came from). */
  notes: string[];
  counts: {
    willChange: number;
    counting: number;
    completeLate: number;
    incomplete: number;
    notSubmitted: number;
    pending: number;
    duplicates: number;
    unchanged: number;
  };
}

function missingSummary(m: MissingBySection): string | null {
  if (m.total === 0) return null;
  const parts: string[] = [];
  if (m.denom.length) parts.push(`denom ${m.denom.length}`);
  if (m.ssdoh.length) parts.push(`SSDoH ${m.ssdoh.length}`);
  if (m.pmhc.length) parts.push(`PMHC ${m.pmhc.length}`);
  if (m.ipv.length) parts.push(`IPV ${m.ipv.length}`);
  if (m.other.length) parts.push(`other ${m.other.length}`);
  return parts.join(', ');
}

interface Decision {
  category: SparkSyncCategory;
  status: TaskStatus;
  outcome: TaskOutcome;
  completedOn: string | null;
  leaveUntouched: boolean;
  note: string;
}

function decide(cell: SparkCell | undefined, deadline: string | null, today: string): Decision {
  const deadlinePassed = deadline ? today > deadline : false;

  if (!cell || !cell.submitted) {
    if (deadlinePassed) {
      return {
        category: 'not_submitted',
        status: 'complete',
        outcome: 'not_submitted',
        completedOn: null,
        leaveUntouched: false,
        note: `No REDCap submission; deadline ${deadline} has passed.`,
      };
    }
    return {
      category: 'pending',
      status: 'not_started',
      outcome: null,
      completedOn: null,
      leaveUntouched: true,
      note: deadline ? `Not yet submitted (due ${deadline}).` : 'Not yet submitted.',
    };
  }

  // Deliberately a count, not the record ID. Per-record detail stays in REDCap:
  // a PM resolving duplicates works in REDCap, and naming the record here would
  // put a REDCap identifier in the tracker's database for no added benefit.
  const dupSuffix = cell.duplicateRecords
    ? ` ⚠ ${competingRecordCount(cell)} competing records for this period; the most complete was used. Resolve in REDCap.`
    : '';
  const ms = missingSummary(cell.missing);

  if (cell.complete) {
    if (cell.onTime === true) {
      return {
        category: 'counting',
        status: 'complete',
        outcome: 'on_time',
        completedOn: cell.submissionDate,
        leaveUntouched: false,
        note: `Complete + on time (submitted ${cell.submissionDate}). Counts toward requirement.${dupSuffix}`,
      };
    }
    if (cell.onTime === false) {
      return {
        category: 'complete_late',
        status: 'complete',
        outcome: 'late',
        completedOn: cell.submissionDate,
        leaveUntouched: false,
        note: `Complete but LATE (submitted ${cell.submissionDate}, ${cell.daysFromDeadline} days past ${deadline}). Does not count.${dupSuffix}`,
      };
    }
    // Complete, no @TODAY date → timeliness N/A. Counts (outcome left null).
    return {
      category: 'complete_nodate',
      status: 'complete',
      outcome: null,
      completedOn: null,
      leaveUntouched: false,
      note: `Complete; no submission date in REDCap (timeliness N/A). Counts toward requirement.${dupSuffix}`,
    };
  }

  // Submitted but incomplete → recorded, does not count.
  const timing =
    cell.onTime === true
      ? 'on time'
      : cell.onTime === false
        ? `late (${cell.daysFromDeadline}d)`
        : 'no date';
  return {
    category: 'incomplete',
    status: 'needs_revision',
    outcome: cell.onTime === true ? 'on_time' : cell.onTime === false ? 'late' : null,
    completedOn: null,
    leaveUntouched: false,
    note: `Submitted (${timing}) but INCOMPLETE — ${cell.pctComplete}% complete, ${cell.missing.total} field(s) missing${ms ? ` (${ms})` : ''}. Does not count until complete.${dupSuffix}`,
  };
}

async function updateTaskInstance(
  ti: typeof schema.taskInstances.$inferSelect,
  patch: { status: TaskStatus; outcome: TaskOutcome; completedOn: string | null; note: string; payload: Record<string, unknown> },
  actorUserId: string | null,
): Promise<void> {
  const now = new Date();
  await db
    .update(schema.taskInstances)
    .set({
      status: patch.status,
      outcome: patch.outcome,
      completedOn: toIsoDateOrNull(patch.completedOn),
      staffNote: patch.note,
      ...noteStamp(ti.staffNote, patch.note, 'redcap-spark-sync', now),
      payload: patch.payload,
      updatedBy: 'redcap-spark-sync',
      updatedAt: now,
    })
    .where(eq(schema.taskInstances.id, ti.id));

  await db.insert(schema.auditLog).values({
    id: uuid(),
    actorUserId,
    actorRole: 'system_import',
    action: 'task.redcap_sync',
    entityType: 'task_instance',
    entityId: ti.id,
    diff: {
      from: { status: ti.status, outcome: ti.outcome },
      to: { status: patch.status, outcome: patch.outcome },
    },
    note: patch.note,
  });
}

export interface RunSparkSyncOptions {
  dryRun: boolean;
  programYear?: number;
  actorUserId?: string | null;
  /** PM overrides keyed by task instance id (apply only). */
  overrides?: Map<string, SyncOverride>;
  /** Override the deployment's configured source. Parity tooling only. */
  source?: 'redcap' | 'cha';
  /**
   * CHA path only: build from this file rather than the newest. An apply
   * passes the snapshot its preview was built from, so what is applied is what
   * was reviewed even if a newer file arrived in between.
   */
  snapshotId?: string;
}

export async function runSparkRedcapSync(opts: RunSparkSyncOptions): Promise<SparkSyncResult> {
  // Paused by CPCQC — see sync-gate.ts. Checked here too, not only
  // at the route, so no other caller can reach REDCap while paused.
  assertSyncEnabled();
  const source = opts.source ?? env.SYNC_SOURCE;
  if (source === 'redcap' && !env.REDCAP_SPARK_TOKEN) {
    throw new HttpError(
      400,
      'REDCAP_SPARK_TOKEN is not configured on the server. Add it as a Render environment variable.',
    );
  }

  const programYear = opts.programYear ?? 2026;
  const quartersInScope = [1, 2, 3, 4].map((q) => `${programYear}-Q${q}`);
  const today = new Date().toISOString().slice(0, 10);
  const fetchedAt = new Date().toISOString();

  const warnings: string[] = [];
  const notes: string[] = [];
  let grid: Map<string, SparkCell>;
  let recordsRead = 0;
  // Only the REDCap path has raw records; the event and DAG scans below are
  // skipped on the CHA path, where CHA's file reports both in its warnings.
  let records: RedcapRow[] = [];
  let dataSource: SyncDataSource;
  if (source === 'cha') {
    // CHA keys by CHA id; the grid and the sync key by DAG.
    const chaIdToDag = new Map<string, string>();
    const allHospitals = await db.select().from(schema.hospitals);
    const byNameLower = new Map(allHospitals.map((h) => [h.name.toLowerCase(), h]));
    for (const [dag, name] of Object.entries(SPARK_DAG_TO_HOSPITAL_NAME)) {
      const cha = byNameLower.get(name.toLowerCase())?.chaHospitalId;
      if (cha) chaIdToDag.set(String(cha), dag);
    }
    const { run, warnings: runWarnings } = await chaRunForSync('SPARK', programYear, opts.snapshotId);
    const adapted = sparkCellsFromAssessments(run.assessments, chaIdToDag);
    grid = adapted.cells;
    recordsRead = run.recordsRead ?? 0;
    dataSource = describeSource('cha', run.generatedAt, {
      snapshotId: run.snapshotId,
      generatorVersion: run.generatorVersion,
      methodologyVersion: run.methodologyVersion,
    });
    if (dataSource.stale) {
      warnings.push(
        `CHA's newest SPARK ${programYear} file is ${Math.floor(dataSource.ageHours)} hours old — at least one ` +
          `nightly run is missing. Check with CHA before applying.`,
      );
    }
    warnings.push(...runWarnings, ...run.warnings.map((w) => `CHA: ${w}`));
    // A hospital the tracker knows but SPARK does not track is an expected
    // skip; a CHA id no hospital carries needs looking into.
    const knownChaIds = new Set(allHospitals.map((h) => h.chaHospitalId).filter(Boolean).map(String));
    let notActive = 0;
    for (const chaId of adapted.unmappedChaIds) {
      if (knownChaIds.has(chaId)) notActive += 1;
      else
        warnings.push(
          `CHA's file has SPARK data for CHA ID ${chaId}, which no tracker hospital carries — its rows were skipped.`,
        );
    }
    if (notActive > 0) {
      notes.push(
        `Skipped ${notActive} hospital${notActive === 1 ? '' : 's'} in CHA's file not in SPARK's active cohort — expected.`,
      );
    }
    notes.push(
      `Built from CHA's assessment file of ${run.generatedAt} (script ${run.generatorVersion}, methodology ` +
        `${run.methodologyVersion}, ${recordsRead} REDCap records read at CHA).`,
    );
  } else {
    // Guarded above, but narrow it here too: this deployment's whole reason for
    // holding a REDCap token is this call.
    if (!env.REDCAP_SPARK_TOKEN) throw new HttpError(400, 'REDCAP_SPARK_TOKEN must be configured.');
    records = await exportRecords({
      token: env.REDCAP_SPARK_TOKEN,
      // Named fields only, not the whole quarterly_measures form.
      fields: SPARK_MINIMUM_FIELDS,
    });
    recordsRead = records.length;
    grid = buildSparkGrid(records);
    // fetchedAt is taken before the read, so it is a safe "as of".
    dataSource = describeSource('redcap', fetchedAt);
  }

  // Lookups.
  const hospitals = await db.select().from(schema.hospitals);
  const hospitalsByName = new Map(hospitals.map((h) => [h.name.toLowerCase(), h]));
  const spark = await db.query.initiatives.findFirst({ where: eq(schema.initiatives.code, 'SPARK') });
  if (!spark) throw new HttpError(500, 'SPARK initiative not found in the database.');

  // SPARK active cohorts covering the program year.
  const cohorts = await db
    .select()
    .from(schema.cohorts)
    .where(and(eq(schema.cohorts.initiativeId, spark.id), eq(schema.cohorts.track, 'active')));
  const coveringCohorts = cohorts.filter((c) => {
    const start = new Date(c.startDate).getUTCFullYear();
    const end = new Date(c.endDate).getUTCFullYear();
    return programYear >= start && programYear <= end;
  });

  const rows: SparkSyncRow[] = [];
  // The deadline each quarter was judged against, for the per-quarter apply record.
  const quarterDeadline = new Map<string, string>();

  // Safety net: a data-bearing quarterly event (…_data…) that maps to no quarter
  // is being SILENTLY DROPPED — exactly the bug where "aprjune" wasn't recognized
  // and all of Q2 vanished. Surface it loudly instead of losing the data.
  const unrecognizedEvents = new Set<string>();
  for (const r of records) {
    const ev = String(r[F_EVENT] ?? '').trim();
    if (!ev || !/_data/.test(ev) || eventToQuarter(ev) !== null || !rowHasData(r)) continue;
    unrecognizedEvents.add(ev);
  }
  for (const ev of unrecognizedEvents) {
    warnings.push(
      `REDCap event "${ev}" has SPARK data but isn't recognized as a quarter — its submissions are being SKIPPED. The event→quarter mapping needs updating.`,
    );
  }

  // DAGs present in REDCap that we don't have a mapping for (besides 'test').
  const seenDags = new Set(
    records.map((r) => String(r['redcap_data_access_group'] ?? '').trim()).filter(Boolean),
  );
  for (const dag of seenDags) {
    if (dag === 'test') continue;
    if (!(dag in SPARK_DAG_TO_HOSPITAL_NAME)) {
      warnings.push(`REDCap DAG "${dag}" has data but is not mapped to a hospital — skipped.`);
    }
  }

  for (const [dag, hospitalName] of Object.entries(SPARK_DAG_TO_HOSPITAL_NAME)) {
    const hospital = hospitalsByName.get(hospitalName.toLowerCase());
    if (!hospital) {
      warnings.push(`Mapped hospital "${hospitalName}" (DAG ${dag}) not found in the tracker — skipped.`);
      continue;
    }

    // Resolve the SPARK-active enrollment for this hospital + program year.
    let enrollment: typeof schema.enrollments.$inferSelect | undefined;
    for (const c of coveringCohorts) {
      const e = await db.query.enrollments.findFirst({
        where: and(
          eq(schema.enrollments.hospitalId, hospital.id),
          eq(schema.enrollments.cohortId, c.id),
        ),
      });
      if (e) {
        enrollment = e;
        break;
      }
    }
    if (!enrollment) {
      warnings.push(
        `${hospitalName} is in the SPARK REDCap project but has no SPARK-active enrollment for ${programYear} — skipped.`,
      );
      continue;
    }

    for (const quarter of quartersInScope) {
      const cell = grid.get(`${dag}::${quarter}`);

      // Find the quarterly data_submission task instance for this enrollment.
      const tiRows = await db
        .select({ ti: schema.taskInstances })
        .from(schema.taskInstances)
        .innerJoin(
          schema.taskTemplates,
          eq(schema.taskTemplates.id, schema.taskInstances.taskTemplateId),
        )
        .where(
          and(
            eq(schema.taskInstances.enrollmentId, enrollment.id),
            eq(schema.taskInstances.period, quarter),
            eq(schema.taskTemplates.taskType, 'data_submission'),
          ),
        )
        .limit(1);
      const ti = tiRows[0]?.ti;
      if (!ti) {
        // Only warn if there is actually data for this quarter we couldn't land.
        if (cell) {
          warnings.push(
            `${hospitalName} has REDCap data for ${quarter} but no matching data-submission task — skipped.`,
          );
        }
        continue;
      }

      // Authoritative deadline = this task's due_on (CPCQC sheet: SPARK Q2–Q4 =
      // 7/7, 10/7, 1/7), else the computed rule (Q1 isn't in the sheet). Recompute
      // timeliness against it, overriding the grid's own computation.
      const deadline = resolveDeadline(
        ti.dueOn,
        periodEndIso(quarter),
        DEADLINES[quarter]?.deadline ?? periodEndIso(quarter),
      );
      if (!quarterDeadline.has(quarter)) quarterDeadline.set(quarter, deadline);
      const tl = recomputeTimeliness(cell?.submissionDate ?? null, deadline);
      const effCell = cell ? { ...cell, onTime: tl.onTime, daysFromDeadline: tl.daysFromDeadline } : undefined;

      if (cell?.invalidDate) {
        warnings.push(
          `${hospitalName} ${quarter}: the submission-date field isn't a valid date — timeliness can't be determined, so it counts as no-date. Fix the date in REDCap.`,
        );
      }
      // The CHA path reports the same check as a counted note.
      for (const note of cell?.notes ?? []) warnings.push(`${hospitalName} ${quarter}: ${note}`);

      const decision = decide(effCell, deadline, today);
      const override = opts.overrides?.get(ti.id);
      const priorOverride = readPriorOverride(ti);
      const finalized = ti.finalizedAt != null;
      const humanEdited = await statusSetByPerson(ti);

      // Precedence: FINALIZED (locked) is untouchable; then a NEW override this
      // session wins; then a PRIOR manual override is preserved; then a HUMAN
      // task-UI edit is preserved (staff curation — the sync never recomputes
      // over a human decision); else the computed value.
      let finalStatus: TaskStatus;
      let finalOutcome: TaskOutcome;
      let finalCompletedOn: string | null;
      let finalNote: string;
      if (finalized) {
        finalStatus = ti.status;
        finalOutcome = ti.outcome;
        finalCompletedOn = ti.completedOn;
        finalNote = ti.staffNote ?? decision.note;
      } else if (override) {
        const t = dispositionToTask(override.disposition, cell?.submissionDate ?? null, today);
        finalStatus = t.status;
        finalOutcome = t.outcome;
        finalCompletedOn = t.completedOn;
        finalNote = override.comment.trim() || decision.note;
      } else if (priorOverride) {
        // Preserve the stored manual override untouched.
        finalStatus = ti.status;
        finalOutcome = ti.outcome;
        finalCompletedOn = ti.completedOn;
        finalNote = ti.staffNote ?? decision.note;
      } else if (humanEdited) {
        // Preserve a manual task-UI edit untouched.
        finalStatus = ti.status;
        finalOutcome = ti.outcome;
        finalCompletedOn = ti.completedOn;
        finalNote = ti.staffNote ?? decision.note;
      } else if (decision.leaveUntouched) {
        finalStatus = ti.status;
        finalOutcome = ti.outcome;
        finalCompletedOn = ti.completedOn;
        finalNote = decision.note;
      } else {
        finalStatus = decision.status;
        finalOutcome = decision.outcome;
        finalCompletedOn = decision.completedOn;
        finalNote = decision.note;
      }

      const willChange =
        finalStatus !== ti.status ||
        finalOutcome !== ti.outcome ||
        (!!override && finalNote !== (ti.staffNote ?? ''));

      rows.push({
        taskId: ti.id,
        dagCode: dag,
        hospitalId: hospital.id,
        hospitalName,
        quarter,
        category: decision.category,
        overridden: !!override,
        priorOverride,
        staffEdit: humanEdited,
        finalized,
        finalizedAt: ti.finalizedAt ? ti.finalizedAt.toISOString() : null,
        finalizedBy: ti.finalizedBy ?? null,
        submitted: cell?.submitted ?? false,
        complete: cell?.complete ?? false,
        pctComplete: cell ? cell.pctComplete : null,
        onTime: effCell?.onTime ?? null,
        daysFromDeadline: effCell?.daysFromDeadline ?? null,
        deadline,
        submissionDate: cell?.submissionDate ?? null,
        missingTotal: cell?.missing.total ?? 0,
        missingSummary: cell ? missingSummary(cell.missing) : null,
        duplicateRecords: cell?.duplicateRecords ?? false,
        competingRecordCount: cell ? competingRecordCount(cell) : 0,
        currentStatus: ti.status,
        currentOutcome: ti.outcome,
        newStatus: finalStatus,
        newOutcome: finalOutcome,
        willChange,
        note: finalNote,
      });

      if (!opts.dryRun && willChange) {
        await updateTaskInstance(
          ti,
          {
            status: finalStatus,
            outcome: finalOutcome,
            completedOn: finalCompletedOn,
            note: finalNote,
            payload: {
              source: 'REDCap',
              event: quarter,
              quarter,
              submitted: cell?.submitted ?? false,
              complete: cell?.complete ?? false,
              pctComplete: cell?.pctComplete ?? null,
              onTime: effCell?.onTime ?? null,
              daysFromDeadline: effCell?.daysFromDeadline ?? null,
              submissionDate: cell?.submissionDate ?? null,
              missing: cell?.missing ?? null,
              duplicateRecords: cell?.duplicateRecords ?? false,
              competingRecordCount: cell ? competingRecordCount(cell) : 0,
              syncedAt: fetchedAt,
              // Which data this state came from — on the CHA path, which file.
              dataSource: {
                kind: dataSource.kind,
                snapshotId: dataSource.snapshotId,
                generatedAt: dataSource.generatedAt,
              },
              ...(override
                ? {
                    override: {
                      disposition: override.disposition,
                      comment: override.comment,
                      computedCategory: decision.category,
                      byUserId: opts.actorUserId ?? null,
                    },
                  }
                : {}),
            },
          },
          opts.actorUserId ?? null,
        );
      }
    }
  }

  // One record per quarter an apply covered, saying what data it rested on,
  // for finalize's check that the data could not have missed a deadline-day
  // submission. As in the SOAR sync.
  if (!opts.dryRun && quartersInScope.length > 0) {
    await db.insert(schema.auditLog).values(
      quartersInScope.map((quarter) => {
        const changed = rows.filter((r) => r.quarter === quarter && r.willChange).length;
        return {
          id: uuid(),
          actorUserId: opts.actorUserId ?? null,
          actorRole: 'cpcqc_staff',
          action: 'redcap.sync_applied',
          entityType: 'task_period',
          entityId: `SPARK:${quarter}`,
          diff: {
            dataSource: {
              kind: dataSource.kind,
              snapshotId: dataSource.snapshotId,
              generatedAt: dataSource.generatedAt,
            },
            deadline: quarterDeadline.get(quarter) ?? DEADLINES[quarter]?.deadline ?? periodEndIso(quarter),
            changed,
          },
          note:
            `Applied SPARK ${quarter} from ` +
            (dataSource.kind === 'cha' ? `CHA's file of ${dataSource.generatedAt}` : `REDCap, read ${dataSource.generatedAt}`) +
            ` (${changed} task${changed === 1 ? '' : 's'} changed).`,
        };
      }),
    );
  }

  const counts = {
    willChange: rows.filter((r) => r.willChange).length,
    counting: rows.filter((r) => r.category === 'counting' || r.category === 'complete_nodate').length,
    completeLate: rows.filter((r) => r.category === 'complete_late').length,
    incomplete: rows.filter((r) => r.category === 'incomplete').length,
    notSubmitted: rows.filter((r) => r.category === 'not_submitted').length,
    pending: rows.filter((r) => r.category === 'pending').length,
    duplicates: rows.filter((r) => r.duplicateRecords).length,
    unchanged: rows.filter((r) => !r.willChange).length,
  };

  logger.info(
    { dryRun: opts.dryRun, programYear, source, recordsFetched: recordsRead, ...counts },
    'SPARK REDCap sync complete',
  );

  return {
    dryRun: opts.dryRun,
    fetchedAt,
    programYear,
    quartersInScope,
    recordsFetched: recordsRead,
    dataSource,
    rows,
    warnings,
    notes,
    counts,
  };
}
