/**
 * Turning the Tide (TtT) REDCap sync — the most involved of the four programs.
 *
 * Pulls BOTH TtT projects and reconciles them:
 *   - monthly HOSPITAL form → aggregate screening counts (incl. positive SUD
 *     screens) + report-level completeness + submission time
 *   - PATIENT-level form → one row per patient (PHI; we only ever COUNT rows)
 * and joins them on CHA_ID via the crosswalk (DAGs are NOT a safe cross-project
 * key — see ttt-crosswalk.ts).
 *
 * Completeness is two layers: required fields non-blank, AND the linkage rule
 * (each positive screen should have a patient form). Only the linkage FLOOR
 * (≥1 form when positives > 0) is pass/fail; the IDEAL (one-per-positive) is
 * reported but never fails a hospital.
 *
 * Deadline = the task's due_on (CPCQC's sheet — which makes Dec 2026 data due
 * 2027-01-22, a deliberate 4th-Friday exception), falling back to the computed
 * 3rd-Friday-of-the-following-month rule for periods the sheet doesn't list.
 *
 * Active cohort = the tracker's TtT enrollment (NOT the crosswalk's Active_2026
 * flag, which is inverted on Littleton/Good Samaritan).
 *
 * On a deployment with SYNC_SOURCE=cha the grids come from CHA's nightly
 * assessment file instead — CHA counts the patient forms, so no patient-level
 * record ever reaches the tracker — and REDCap is never contacted. Everything
 * from step 5 on is the same for both paths.
 */
import { and, eq } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { db, schema } from '@/db/index.js';
import { env } from '@/config/env.js';
import { HttpError } from '@/middleware/errors.js';
import { logger } from '@/config/logger.js';
import { exportRecords, exportMetadata, exportLog } from './redcap.client.js';
import {
  MONTHLY_HOSPITAL_FORM,
  PATIENT_MINIMUM_FIELDS,
  MONTH_REPORTING_FIELD,
  POSITIVE_SCREEN_FIELD,
  F_DAG,
  F_RECORD_ID,
  REQUIRED_FIELDS_EXCLUDE,
  PRE_CRITERIA_PERIODS,
  monthCodeToPeriod,
  monthDeadline,
  patientPeriod,
  patientEligible,
  checkCompleteness,
  linkageFloorMet,
  linkageIdealMet,
  classifyTtt,
  isValidDate,
  type EligibilityMode,
  type TttHospitalCell,
  type TttSyncCategory,
} from './ttt-engagement.js';
import {
  TTT_HOSPITALS,
  TTT_NON_HOSPITAL_DAGS,
  DAG_TO_CHA_ID,
  normalizeHospitalName,
} from './ttt-crosswalk.js';
import {
  DENVER_HEALTH_CHA_ID,
  DYADIC_MINIMUM_FIELDS,
  countDenverHealthDyadicForms,
} from './ttt-dyadic.js';
import {
  dispositionToTask,
  isoDate,
  periodEndIso,
  resolveDeadline,
  toIsoDateOrNull,
  type SyncOverride,
  type SyncDisposition,
} from './sync-overrides.js';
import { statusSetByPerson } from './person-decisions.js';
import { assertSyncEnabled } from './sync-gate.js';
import { tttCellsFromAssessments } from './cha-assessment.js';
import { chaRunForSync } from './cha-snapshot.service.js';
import { describeSource, type SyncDataSource } from './data-as-of.js';
import { noteStamp } from '@/modules/tasks/task-comments.js';

type TaskStatus = 'not_started' | 'current_activities' | 'complete' | 'needs_revision';
type TaskOutcome = 'on_time' | 'late' | 'attended' | 'missed' | 'not_submitted' | null;

function readPriorOverride(
  ti: typeof schema.taskInstances.$inferSelect,
): { disposition: SyncDisposition; comment: string } | null {
  const ov = (ti.payload as { override?: { disposition?: SyncDisposition; comment?: string } } | null)
    ?.override;
  if (!ov?.disposition) return null;
  return { disposition: ov.disposition, comment: ov.comment ?? '' };
}

function toNum(v: unknown): number {
  const n = Number(String(v ?? '').trim());
  return Number.isFinite(n) ? n : 0;
}

/** What writing a computed category does to the task. */
function categoryToTask(
  category: TttSyncCategory,
  submissionDate: string | null,
): { status: TaskStatus; outcome: TaskOutcome; completedOn: string | null; leaveUntouched: boolean } {
  switch (category) {
    case 'pre_criteria':
      // Before the May-2026 criteria: never re-score. Preserve whatever the PM
      // recorded (workbook import or task UI alike).
      return { status: 'not_started', outcome: null, completedOn: null, leaveUntouched: true };
    case 'counting':
    case 'below_ideal': // floor met — still counts; the shortfall is a note only
      return { status: 'complete', outcome: 'on_time', completedOn: submissionDate, leaveUntouched: false };
    case 'complete_late':
      return { status: 'complete', outcome: 'late', completedOn: submissionDate, leaveUntouched: false };
    case 'complete_nodate':
      return { status: 'complete', outcome: null, completedOn: null, leaveUntouched: false };
    case 'incomplete':
      return { status: 'needs_revision', outcome: null, completedOn: null, leaveUntouched: false };
    case 'not_submitted':
      return { status: 'complete', outcome: 'not_submitted', completedOn: null, leaveUntouched: false };
    case 'pending':
      return { status: 'not_started', outcome: null, completedOn: null, leaveUntouched: true };
  }
}

export interface TttSyncRow {
  taskId: string;
  chaId: number;
  hospitalId: string | null;
  hospitalName: string;
  period: string;
  category: TttSyncCategory;
  overridden: boolean;
  priorOverride: { disposition: SyncDisposition; comment: string } | null;
  /** A person set the stored status in task management, so the sync keeps it unless overridden here. */
  staffEdit: boolean;
  finalized: boolean;
  finalizedAt: string | null;
  finalizedBy: string | null;
  submitted: boolean;
  reportComplete: boolean;
  missingFields: string[];
  positiveScreens: number;
  patientForms: number;
  shortfall: number;
  linkageFloor: boolean;
  linkageIdeal: boolean;
  onTime: boolean | null;
  submissionDate: string | null;
  deadline: string;
  currentStatus: TaskStatus;
  currentOutcome: TaskOutcome;
  newStatus: TaskStatus;
  newOutcome: TaskOutcome;
  willChange: boolean;
  note: string;
}

export interface TttSyncResult {
  dryRun: boolean;
  fetchedAt: string;
  programYear: number;
  eligibilityMode: EligibilityMode;
  periodsInScope: string[];
  /** Rows read from REDCap — on the CHA path, at CHA. */
  recordsFetched: number;
  /** Where the grids came from, and on the CHA path how old the file is. */
  dataSource: SyncDataSource;
  /** REDCap path only; null on the CHA path, where CHA read them. */
  hospitalRecords: number | null;
  patientRecords: number | null;
  requiredFieldCount: number | null;
  rows: TttSyncRow[];
  warnings: string[];
  notes: string[];
  counts: {
    willChange: number;
    preCriteria: number;
    counting: number;
    belowIdeal: number;
    completeLate: number;
    incomplete: number;
    notSubmitted: number;
    pending: number;
    unchanged: number;
    linkageGaps: number;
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
      ...noteStamp(ti.staffNote, patch.note, 'redcap-ttt-sync', now),
      payload: patch.payload,
      updatedBy: 'redcap-ttt-sync',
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
    diff: { from: { status: ti.status, outcome: ti.outcome }, to: { status: patch.status, outcome: patch.outcome } },
    note: patch.note,
  });
}

export interface RunTttSyncOptions {
  dryRun: boolean;
  programYear?: number;
  actorUserId?: string | null;
  overrides?: Map<string, SyncOverride>;
  /** CPCQC's choice is 'derived' (catches forms with a substance but a blank
   *  eligibility checkbox). Configurable for a strict-explicit cut, on the
   *  REDCap path only. */
  eligibilityMode?: EligibilityMode;
  /** Override the deployment's configured source. Parity tooling only. */
  source?: 'redcap' | 'cha';
  /**
   * CHA path only: build from this file rather than the newest. An apply
   * passes the snapshot its preview was built from, so what is applied is what
   * was reviewed even if a newer file arrived in between.
   */
  snapshotId?: string;
}

/** What the sync decides from, whichever path read it. */
interface TttGrids {
  hospitalCells: Map<string, TttHospitalCell>;
  patientCounts: Map<string, number>;
  /** REDCap path only: what was read, for the preview. */
  hospitalRecords: number | null;
  patientRecords: number | null;
  requiredFieldCount: number | null;
  recordsFetched: number;
}

/**
 * The REDCap path: read the hospital project (with its dictionary and log),
 * the patient project and, for Denver Health, CHoSEN Dyadic, and build the
 * grids. Warnings and notes are appended to the caller's lists.
 */
async function readFromRedcap(
  programYear: number,
  eligibilityMode: EligibilityMode,
  warnings: string[],
  notes: string[],
): Promise<TttGrids> {
  if (!env.REDCAP_TTT_HOSPITAL_TOKEN || !env.REDCAP_TTT_PATIENT_TOKEN) {
    throw new HttpError(
      400,
      'REDCAP_TTT_HOSPITAL_TOKEN and REDCAP_TTT_PATIENT_TOKEN must both be configured (TtT spans two projects).',
    );
  }

  // ---- 1. Pull both projects + the dictionary + the audit log --------------
  const hospitalRows = await exportRecords({
    token: env.REDCAP_TTT_HOSPITAL_TOKEN,
    form: MONTHLY_HOSPITAL_FORM,
  });
  // PHI project: request only the fields the count needs, never the whole
  // instrument. `fields` without `form` — see PATIENT_MINIMUM_FIELDS.
  const patientRows = await exportRecords({
    token: env.REDCAP_TTT_PATIENT_TOKEN,
    fields: [...PATIENT_MINIMUM_FIELDS],
  });

  // Required fields come from the live data dictionary: required_field='y' on the
  // monthly instrument, minus @HIDDEN/retired and the documented excludes.
  const metadata = await exportMetadata({ token: env.REDCAP_TTT_HOSPITAL_TOKEN });
  const requiredFields = metadata
    .filter((m) => String(m['required_field'] ?? '').trim().toLowerCase() === 'y')
    .filter((m) => !m['form_name'] || m['form_name'] === MONTHLY_HOSPITAL_FORM)
    .filter((m) => !/@HIDDEN/i.test(String(m['field_annotation'] ?? '')))
    .map((m) => String(m['field_name'] ?? '').trim())
    .filter((f) => f && !REQUIRED_FIELDS_EXCLUDE.has(f));
  notes.push(`Required fields from the REDCap dictionary: ${requiredFields.length} (after @HIDDEN + excludes).`);

  // Submission time = earliest "Create Record" log entry for the record.
  const submittedAtByRecord = new Map<string, string>();
  try {
    const log = await exportLog({
      token: env.REDCAP_TTT_HOSPITAL_TOKEN,
      beginTime: `${programYear}-01-01 00:00`,
    });
    for (const entry of log) {
      if (!/create/i.test(String(entry['action'] ?? ''))) continue;
      const rec = String(entry['record'] ?? '').trim();
      const ts = String(entry['timestamp'] ?? '').trim().slice(0, 10);
      if (!rec || !isValidDate(ts)) continue;
      const prior = submittedAtByRecord.get(rec);
      if (!prior || ts < prior) submittedAtByRecord.set(rec, ts);
    }
  } catch (err) {
    warnings.push(
      `REDCap log API unavailable (${err instanceof Error ? err.message : String(err)}) — submission times unknown, so timeliness reads N/A this run.`,
    );
  }

  // ---- 2. Unrecognized DAGs: log, never silently drop ---------------------
  const seenDags = new Set<string>();
  for (const r of [...hospitalRows, ...patientRows]) {
    const d = String(r[F_DAG] ?? '').trim();
    if (d) seenDags.add(d);
  }
  let expectedSkips = 0;
  for (const dag of seenDags) {
    if (DAG_TO_CHA_ID.has(dag)) continue;
    if (TTT_NON_HOSPITAL_DAGS.has(dag)) {
      expectedSkips += 1;
      continue;
    }
    warnings.push(
      `REDCap DAG "${dag}" has TtT data but is not in the crosswalk — investigate (possible new hospital or DAG rename). Its rows are being skipped.`,
    );
  }
  if (expectedSkips > 0) {
    notes.push(`${expectedSkips} non-TtT DAG(s) in the shared projects skipped — expected.`);
  }

  // ---- 3. Hospital grid: (CHA_ID, period) -> aggregate --------------------
  const hospitalCells = new Map<string, TttHospitalCell>();
  for (const r of hospitalRows) {
    const chaId = DAG_TO_CHA_ID.get(String(r[F_DAG] ?? '').trim());
    if (chaId === undefined) continue;
    const period = monthCodeToPeriod(r[MONTH_REPORTING_FIELD]);
    if (!period || !period.startsWith(String(programYear))) continue;
    const key = `${chaId}::${period}`;
    const cur =
      hospitalCells.get(key) ?? { positives: 0, complete: false, missing: [], submissionDate: null, nRecords: 0 };
    const res = checkCompleteness(r, requiredFields);
    cur.positives += toNum(r[POSITIVE_SCREEN_FIELD]);
    // A hospital-month is complete if ANY of its records is complete (Luis's rule).
    cur.complete = cur.complete || res.complete;
    for (const f of res.missing) if (!cur.missing.includes(f)) cur.missing.push(f);
    cur.nRecords += 1;
    const ts = submittedAtByRecord.get(String(r[F_RECORD_ID] ?? '').trim());
    if (ts && (!cur.submissionDate || ts < cur.submissionDate)) cur.submissionDate = ts;
    hospitalCells.set(key, cur);
  }

  // ---- 4. Eligible patient forms: (CHA_ID, period) -> count ---------------
  // NB: PHI project — we only ever count rows, never read identifiers.
  const patientCounts = new Map<string, number>();
  let eligibleTotal = 0;
  for (const r of patientRows) {
    const chaId = DAG_TO_CHA_ID.get(String(r[F_DAG] ?? '').trim());
    if (chaId === undefined) continue;
    const period = patientPeriod(r);
    if (!period || !period.startsWith(String(programYear))) continue;
    if (!patientEligible(r, eligibilityMode)) continue;
    const key = `${chaId}::${period}`;
    patientCounts.set(key, (patientCounts.get(key) ?? 0) + 1);
    eligibleTotal += 1;
  }
  notes.push(`Eligible ${programYear} patient forms (mode=${eligibilityMode}): ${eligibleTotal}.`);

  // ---- 4b. Denver Health CHoSEN Dyadic patch ------------------------------
  // DH (CHA 428) enters its patient forms in the CHoSEN Dyadic project, not the
  // TtT patient project — so they're absent from patientCounts and DH would
  // false-flag a linkage gap every month. Pull DH's eligible Dyadic maternal
  // forms and fold their per-period counts into DH's totals. DH ONLY. If the
  // Dyadic token isn't configured this whole block no-ops (with a note).
  if (!env.REDCAP_TTT_DYADIC_TOKEN) {
    notes.push(
      'CHoSEN Dyadic not configured (REDCAP_TTT_DYADIC_TOKEN unset) — Denver Health patient forms counted from the TtT project only, so DH may show a linkage gap.',
    );
  } else {
    const dhDag = env.REDCAP_TTT_DYADIC_DH_DAG.trim();
    try {
      const dyadicRows = await exportRecords({
        token: env.REDCAP_TTT_DYADIC_TOKEN,
        fields: [...DYADIC_MINIMUM_FIELDS], // PHI project — minimum necessary, not the whole form
        includeRecordId: false, // Dyadic's record-ID field name may differ; we only count rows
        // Dyadic may be hosted on a different REDCap instance; falls back to the
        // shared CPCQC API URL when the override isn't set.
        apiUrl: env.REDCAP_TTT_DYADIC_API_URL ?? env.REDCAP_API_URL,
      });
      // Shared project — keep ONLY DH's rows (its Dyadic DAG spelling).
      const dhRows = dyadicRows.filter((r) => String(r[F_DAG] ?? '').trim() === dhDag);
      if (dhRows.length === 0) {
        warnings.push(
          `CHoSEN Dyadic returned ${dyadicRows.length} maternal row(s) but none matched Denver Health's DAG "${dhDag}" — DH linkage NOT patched. Verify REDCAP_TTT_DYADIC_DH_DAG matches the Dyadic project's DAG spelling.`,
        );
      } else {
        const dh = countDenverHealthDyadicForms(dhRows, programYear, eligibilityMode);
        for (const [period, n] of dh.countsByPeriod) {
          const key = `${DENVER_HEALTH_CHA_ID}::${period}`;
          patientCounts.set(key, (patientCounts.get(key) ?? 0) + n);
        }
        notes.push(
          `Denver Health CHoSEN Dyadic patch: folded in ${dh.eligibleTotal} eligible maternal form(s) across ${dh.countsByPeriod.size} month(s) (from ${dh.dhRows} DH Dyadic rows, mode=${eligibilityMode}).`,
        );
      }
    } catch (err) {
      warnings.push(
        `CHoSEN Dyadic pull failed (${err instanceof Error ? err.message : String(err)}) — Denver Health linkage NOT patched this run.`,
      );
    }
  }

  return {
    hospitalCells,
    patientCounts,
    hospitalRecords: hospitalRows.length,
    patientRecords: patientRows.length,
    requiredFieldCount: requiredFields.length,
    recordsFetched: hospitalRows.length + patientRows.length,
  };
}

export async function runTttRedcapSync(opts: RunTttSyncOptions): Promise<TttSyncResult> {
  // Paused by CPCQC — see sync-gate.ts. Checked here too, not only
  // at the route, so no other caller can reach REDCap while paused.
  assertSyncEnabled();
  const source = opts.source ?? env.SYNC_SOURCE;
  const programYear = opts.programYear ?? 2026;
  const eligibilityMode = opts.eligibilityMode ?? 'derived';
  if (source === 'cha' && eligibilityMode !== 'derived') {
    // CHA counts patient forms; it applies CPCQC's rule and no other.
    throw new HttpError(400, "CHA's file counts patient forms by the derived eligibility rule only.");
  }
  const today = new Date().toISOString().slice(0, 10);
  const fetchedAt = new Date().toISOString();
  const warnings: string[] = [];
  const notes: string[] = [];

  let grids: TttGrids;
  let dataSource: SyncDataSource;
  if (source === 'cha') {
    const { run, warnings: runWarnings } = await chaRunForSync('TTT', programYear, opts.snapshotId);
    grids = {
      ...tttCellsFromAssessments(run.assessments),
      hospitalRecords: null,
      patientRecords: null,
      requiredFieldCount: null,
      recordsFetched: run.recordsRead ?? 0,
    };
    dataSource = describeSource('cha', run.generatedAt, {
      snapshotId: run.snapshotId,
      generatorVersion: run.generatorVersion,
      methodologyVersion: run.methodologyVersion,
    });
    if (dataSource.stale) {
      warnings.push(
        `CHA's newest TtT ${programYear} file is ${Math.floor(dataSource.ageHours)} hours old — at least one ` +
          `nightly run is missing. Check with CHA before applying.`,
      );
    }
    warnings.push(...runWarnings, ...run.warnings.map((w) => `CHA: ${w}`));
    // CHA lists every hospital its crosswalk knows; the tracker's enrollment
    // decides who is scored. A CHA id the tracker's crosswalk lacks entirely
    // needs looking into.
    const known = new Set(TTT_HOSPITALS.map((h) => String(h.chaId)));
    for (const chaId of [...new Set(run.assessments.map((a) => a.cha_id))].sort()) {
      if (!known.has(chaId)) {
        warnings.push(
          `CHA's file has TtT data for CHA ID ${chaId}, which the tracker's TtT crosswalk does not list — its rows were skipped.`,
        );
      }
    }
    notes.push(
      `Built from CHA's assessment file of ${run.generatedAt} (script ${run.generatorVersion}, methodology ` +
        `${run.methodologyVersion}, ${grids.recordsFetched} REDCap records read at CHA). Patient forms are ` +
        `counted at CHA; none are read here.`,
    );
  } else {
    grids = await readFromRedcap(programYear, eligibilityMode, warnings, notes);
    // fetchedAt is taken before the reads, so it is a safe "as of".
    dataSource = describeSource('redcap', fetchedAt);
  }
  const { hospitalCells, patientCounts } = grids;

  // ---- 5. Tracker: initiative, enrollments, due dates ---------------------
  const ttt = await db.query.initiatives.findFirst({ where: eq(schema.initiatives.code, 'TTT') });
  if (!ttt) throw new HttpError(500, 'TTT initiative not found in the database.');

  const cohorts = await db
    .select()
    .from(schema.cohorts)
    .where(and(eq(schema.cohorts.initiativeId, ttt.id), eq(schema.cohorts.track, 'active')));
  const coveringCohorts = cohorts.filter((c) => {
    const start = new Date(c.startDate).getUTCFullYear();
    const end = new Date(c.endDate).getUTCFullYear();
    return programYear >= start && programYear <= end;
  });

  const hospitals = await db.select().from(schema.hospitals);
  const hospitalsByName = new Map(hospitals.map((h) => [normalizeHospitalName(h.name), h]));

  const dueRows = await db
    .select({ period: schema.taskInstances.period, dueOn: schema.taskInstances.dueOn })
    .from(schema.taskInstances)
    .innerJoin(schema.taskTemplates, eq(schema.taskTemplates.id, schema.taskInstances.taskTemplateId))
    .innerJoin(schema.programYears, eq(schema.programYears.id, schema.taskInstances.programYearId))
    .where(
      and(
        eq(schema.taskTemplates.initiativeId, ttt.id),
        eq(schema.taskTemplates.taskType, 'data_submission'),
        eq(schema.programYears.year, programYear),
      ),
    );
  const periodDueOn = new Map<string, string>();
  for (const r of dueRows) if (r.dueOn) periodDueOn.set(r.period, isoDate(r.dueOn));

  /** Sheet's due_on where it's a real deadline (Dec 2026 → 2027-01-22), else the
   *  computed 3rd-Friday-of-the-following-month rule. */
  const deadlineFor = (period: string, dueOn: string | Date | null): string =>
    resolveDeadline(dueOn, periodEndIso(period), monthDeadline(programYear, parseInt(period.slice(5), 10)));

  const periodsInScope = Array.from({ length: 12 }, (_, i) => `${programYear}-${String(i + 1).padStart(2, '0')}`)
    .filter((period) => {
      const deadline = deadlineFor(period, periodDueOn.get(period) ?? null);
      const hasData =
        [...hospitalCells.keys()].some((k) => k.endsWith(`::${period}`)) ||
        [...patientCounts.keys()].some((k) => k.endsWith(`::${period}`));
      return today > deadline || hasData;
    });

  // ---- 6. Walk the tracker's TtT-enrolled hospitals -----------------------
  const rows: TttSyncRow[] = [];

  for (const xw of TTT_HOSPITALS) {
    const hospital = hospitalsByName.get(normalizeHospitalName(xw.trackerName));
    if (!hospital) continue; // not a tracker hospital at all

    let enrollment: typeof schema.enrollments.$inferSelect | undefined;
    for (const c of coveringCohorts) {
      const e = await db.query.enrollments.findFirst({
        where: and(eq(schema.enrollments.hospitalId, hospital.id), eq(schema.enrollments.cohortId, c.id)),
      });
      if (e) {
        enrollment = e;
        break;
      }
    }
    // No TtT enrollment → not in the 2026 cohort (expected for the 6 the
    // crosswalk lists but CPCQC didn't enroll). Silent unless it has data.
    if (!enrollment) {
      const hasData = [...hospitalCells.keys()].some((k) => k.startsWith(`${xw.chaId}::`));
      if (hasData) {
        notes.push(`${xw.trackerName} (CHA ${xw.chaId}) has TtT data but no ${programYear} TtT enrollment — skipped.`);
      }
      continue;
    }

    for (const period of periodsInScope) {
      const key = `${xw.chaId}::${period}`;
      const cell = hospitalCells.get(key);
      const patientForms = patientCounts.get(key) ?? 0;

      const tiRows = await db
        .select({ ti: schema.taskInstances })
        .from(schema.taskInstances)
        .innerJoin(schema.taskTemplates, eq(schema.taskTemplates.id, schema.taskInstances.taskTemplateId))
        .where(
          and(
            eq(schema.taskInstances.enrollmentId, enrollment.id),
            eq(schema.taskInstances.period, period),
            eq(schema.taskTemplates.taskType, 'data_submission'),
          ),
        )
        .limit(1);
      const ti = tiRows[0]?.ti;
      if (!ti) {
        if (cell) {
          warnings.push(`${xw.trackerName} has TtT data for ${period} but no matching data-submission task — skipped.`);
        }
        continue;
      }

      // CHA's per-hospital diagnostics are counts; shown with the hospital.
      for (const note of cell?.notes ?? []) warnings.push(`${xw.trackerName} ${period}: ${note}`);

      const deadline = deadlineFor(period, ti.dueOn);
      const submitted = !!cell;
      const positives = cell?.positives ?? 0;
      const submissionDate = cell?.submissionDate ?? null;
      const onTime = submissionDate ? submissionDate <= deadline : null;
      const floor = linkageFloorMet(positives, patientForms);
      const ideal = linkageIdealMet(positives, patientForms);

      const scored = classifyTtt({
        submitted,
        deadlinePassed: today > deadline,
        onTime,
        complete: cell?.complete ?? false,
        missing: cell?.missing ?? [],
        linkageFloor: floor,
        linkageIdeal: ideal,
        positiveScreens: positives,
        patientForms,
      });
      // Jan–Apr 2026 predate CPCQC's criteria: report what REDCap shows, but
      // never re-score — the PM's recorded status stands.
      const decision = PRE_CRITERIA_PERIODS.has(period)
        ? {
            category: 'pre_criteria' as const,
            reasons: [
              'Before the May 2026 "timely & complete" criteria — not scored; the status the PM recorded stands.',
            ],
            shortfall: scored.shortfall,
          }
        : scored;
      const computed = categoryToTask(decision.category, submissionDate);

      const override = opts.overrides?.get(ti.id);
      const priorOverride = readPriorOverride(ti);
      const finalized = ti.finalizedAt != null;
      const humanEdited = await statusSetByPerson(ti);

      // Precedence: FINALIZED > NEW override this session > PRIOR override >
      // HUMAN task-UI edit > leave-untouched (pending / pre-criteria) > computed.
      let finalStatus: TaskStatus;
      let finalOutcome: TaskOutcome;
      let finalCompletedOn: string | null;
      let finalNote: string;
      if (finalized) {
        finalStatus = ti.status;
        finalOutcome = ti.outcome;
        finalCompletedOn = ti.completedOn;
        finalNote = ti.staffNote ?? decision.reasons.join(' ');
      } else if (override) {
        const t = dispositionToTask(override.disposition, submissionDate, today);
        finalStatus = t.status;
        finalOutcome = t.outcome;
        finalCompletedOn = t.completedOn;
        finalNote = override.comment.trim() || decision.reasons.join(' ');
      } else if (priorOverride || humanEdited) {
        finalStatus = ti.status;
        finalOutcome = ti.outcome;
        finalCompletedOn = ti.completedOn;
        finalNote = ti.staffNote ?? decision.reasons.join(' ');
      } else if (computed.leaveUntouched) {
        finalStatus = ti.status;
        finalOutcome = ti.outcome;
        finalCompletedOn = ti.completedOn;
        finalNote = decision.reasons.join(' ');
      } else {
        finalStatus = computed.status;
        finalOutcome = computed.outcome;
        finalCompletedOn = computed.completedOn;
        finalNote = decision.reasons.join(' ');
      }

      const willChange =
        finalStatus !== ti.status ||
        finalOutcome !== ti.outcome ||
        (!!override && finalNote !== (ti.staffNote ?? ''));

      rows.push({
        taskId: ti.id,
        chaId: xw.chaId,
        hospitalId: hospital.id,
        hospitalName: xw.trackerName,
        period,
        category: decision.category,
        overridden: !!override,
        priorOverride,
        staffEdit: humanEdited,
        finalized,
        finalizedAt: ti.finalizedAt ? ti.finalizedAt.toISOString() : null,
        finalizedBy: ti.finalizedBy ?? null,
        submitted,
        reportComplete: cell?.complete ?? false,
        missingFields: cell?.missing ?? [],
        positiveScreens: positives,
        patientForms,
        shortfall: decision.shortfall,
        linkageFloor: floor,
        linkageIdeal: ideal,
        onTime,
        submissionDate,
        deadline,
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
              program: 'TTT',
              period,
              chaId: xw.chaId,
              submitted,
              reportComplete: cell?.complete ?? false,
              missingFields: cell?.missing ?? [],
              positiveScreens: positives,
              patientForms,
              shortfall: decision.shortfall,
              linkageFloor: floor,
              linkageIdeal: ideal,
              eligibilityMode,
              onTime,
              submissionDate,
              deadline,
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

  // One record per month an apply covered, saying what data it rested on, for
  // finalize's check that the data could not have missed a deadline-day
  // submission. As in the other syncs.
  if (!opts.dryRun && periodsInScope.length > 0) {
    await db.insert(schema.auditLog).values(
      periodsInScope.map((period) => {
        const changed = rows.filter((r) => r.period === period && r.willChange).length;
        return {
          id: uuid(),
          actorUserId: opts.actorUserId ?? null,
          actorRole: 'cpcqc_staff',
          action: 'redcap.sync_applied',
          entityType: 'task_period',
          entityId: `TTT:${period}`,
          diff: {
            dataSource: {
              kind: dataSource.kind,
              snapshotId: dataSource.snapshotId,
              generatedAt: dataSource.generatedAt,
            },
            deadline: deadlineFor(period, periodDueOn.get(period) ?? null),
            changed,
          },
          note:
            `Applied TtT ${period} from ` +
            (dataSource.kind === 'cha' ? `CHA's file of ${dataSource.generatedAt}` : `REDCap, read ${dataSource.generatedAt}`) +
            ` (${changed} task${changed === 1 ? '' : 's'} changed).`,
        };
      }),
    );
  }

  const preCriteriaCount = rows.filter((r) => r.category === 'pre_criteria').length;
  if (preCriteriaCount > 0) {
    notes.push(
      `${preCriteriaCount} hospital-month(s) in Jan–Apr 2026 left untouched — they predate the May criteria, so the status the PM recorded stands.`,
    );
  }

  const counts = {
    willChange: rows.filter((r) => r.willChange).length,
    preCriteria: preCriteriaCount,
    counting: rows.filter((r) => r.category === 'counting' || r.category === 'complete_nodate').length,
    belowIdeal: rows.filter((r) => r.category === 'below_ideal').length,
    completeLate: rows.filter((r) => r.category === 'complete_late').length,
    incomplete: rows.filter((r) => r.category === 'incomplete').length,
    notSubmitted: rows.filter((r) => r.category === 'not_submitted').length,
    pending: rows.filter((r) => r.category === 'pending').length,
    unchanged: rows.filter((r) => !r.willChange).length,
    linkageGaps: rows.filter((r) => r.submitted && !r.linkageFloor).length,
  };

  logger.info(
    {
      dryRun: opts.dryRun,
      programYear,
      source,
      recordsFetched: grids.recordsFetched,
      requiredFields: grids.requiredFieldCount,
      ...counts,
    },
    'TtT REDCap sync complete',
  );

  return {
    dryRun: opts.dryRun,
    fetchedAt,
    programYear,
    eligibilityMode,
    periodsInScope,
    recordsFetched: grids.recordsFetched,
    dataSource,
    hospitalRecords: grids.hospitalRecords,
    patientRecords: grids.patientRecords,
    requiredFieldCount: grids.requiredFieldCount,
    rows,
    warnings,
    notes,
    counts,
  };
}
