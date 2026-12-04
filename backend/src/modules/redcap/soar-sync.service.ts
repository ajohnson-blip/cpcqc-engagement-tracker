/**
 * SOAR REDCap sync. Pulls the two SOAR forms (ntsv_cesarean_section +
 * no_ntsv_csections) from REDCap, runs the SOAR engagement logic (ported in
 * ./soar-engagement.ts), and maps the result onto each SOAR-active hospital's
 * MONTHLY data_submission task instances.
 *
 * Policy (chosen by CPCQC — strict, matches SPARK/NEST):
 *   - A month COUNTS only when it was submitted, complete, and on time
 *     (status=complete, outcome=on_time).
 *   - A valid No-NTSV (zero-case) attestation counts as a complete submission,
 *     so low-volume hospitals aren't penalized for having no eligible cases.
 *   - Complete but late → complete / late (recorded, doesn't count).
 *   - Submitted but any NTSV row fails completeness (or the attestation is
 *     incomplete) → needs_revision (recorded, doesn't count until fixed).
 *   - Nothing by the deadline → complete / not_submitted (documented miss).
 *   - Nothing yet, deadline not passed → left untouched (pending).
 *
 * Timeliness uses the task's due_on — CPCQC's official 2026 deadline sheet, the
 * authoritative source. The sheet lists "Submit June 2026 data" onward, so the
 * early-2026 months (which carry a pre-CSV same-month placeholder due date) fall
 * back to the computed 2nd-Friday-of-the-following-month rule.
 *
 * Dry-run previews; re-running is idempotent (recomputed from REDCap each time).
 */
import { and, eq } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { db, schema } from '@/db/index.js';
import { env } from '@/config/env.js';
import { HttpError } from '@/middleware/errors.js';
import { logger } from '@/config/logger.js';
import { exportRecords, exportMetadata } from './redcap.client.js';
import {
  attestationPeriodsFromDictionary,
  buildSoarGrid,
  hasUndefinedAttestationCode,
  monthDeadline,
  SOAR_MINIMUM_FIELDS,
  type SoarCell,
} from './soar-engagement.js';
import { soarCellsFromAssessments } from './cha-assessment.js';
import { chaRunForSync } from './cha-snapshot.service.js';
import { describeSource, type SyncDataSource } from './data-as-of.js';
import {
  dispositionToTask,
  isoDate,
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
 * Reporting periods under the pre-May 2026 grace: the operational definition of
 * "timely & complete" wasn't communicated to hospitals until May, so Jan–April
 * submissions are credited as complete + on time. (2026-specific.)
 */
const GRACE_PERIODS = new Set(['2026-01', '2026-02', '2026-03', '2026-04']);

/**
 * REDCap SOAR Data Access Group → our canonical hospital name. Only the 16
 * hospitals in the SOAR *active* (monthly) cohort are listed — those are the
 * sync targets. The other DAGs in the SOAR project (sustainability-track or not
 * enrolled) submit NTSV data too but have no monthly data-submission tasks, so
 * they're reported as skipped warnings. Names verified against production.
 */
export const SOAR_DAG_TO_HOSPITAL_NAME: Record<string, string> = {
  advent_health_avis: 'AdventHealth Avista',
  advent_health_cast: 'AdventHealth Castle Rock',
  advent_health_park: 'AdventHealth Parker',
  aspen_valley_hospi: 'Aspen Valley Hospital',
  longmont_united: 'CommonSpirit - Longmont United Hospital',
  st_anthony_north_h: 'CommonSpirit - St. Anthony North Hospital',
  st_elizabeth_hospi: 'CommonSpirit - St. Elizabeth Hospital',
  gunnison_valley_he: 'Gunnison Valley Health',
  mountain_ridge: 'HCA HealthONE Mountain Ridge',
  heart_of_the_rocki: 'Heart of The Rockies Regional Medical Center',
  good_samaritan_med: 'Intermountain Health Good Samaritan Hospital',
  saint_joseph_hospi: 'Intermountain Health Saint Joseph Hospital',
  prowers_medical_ce: 'Prowers Medical Center',
  southwest_health: 'Southwest Health System, Inc.',
  sterling_regional: 'Sterling Regional MedCenter',
  wray_community_dis: 'Wray Community District Hospital',
};

/**
 * SOAR DAGs that submit data but are NOT in the active monthly cohort and are
 * KNOWN + accounted for — sustainability-track or not enrolled — per CPCQC's
 * "SOAR Sustainability and Not Participation" list. These are expected skips, so
 * they're summarized as an info note rather than flagged as per-DAG warnings.
 * A seen DAG that's neither active nor here IS unexpected → a real warning.
 */
export const SOAR_KNOWN_NON_ACTIVE: Record<string, 'sustainability' | 'not_enrolled'> = {
  north_colorado_med: 'sustainability',
  medical_center_of: 'sustainability',
  vail_health_hospit: 'sustainability',
  valley_view_hospit: 'sustainability',
  uchealth_greeley: 'sustainability',
  denver_health: 'sustainability',
  medical_center_ofb: 'sustainability',
  poudre_valley_hosp: 'sustainability',
  swedish_medical_ce: 'sustainability',
  uchealth_yampa_val: 'sustainability',
  banner_fort_collin: 'sustainability',
  uc_health_highland: 'sustainability',
  montrose_memorial: 'sustainability',
  san_luis_valley_he: 'sustainability',
  uchealth_memorial: 'not_enrolled',
  saint_marys_hospit: 'not_enrolled',
  uchealth_longs_pea: 'not_enrolled',
  lutheran_medical_c: 'not_enrolled',
  platte_valley_medi: 'not_enrolled',
  delta_hospital: 'not_enrolled',
  community_hospital: 'not_enrolled',
};

export type SoarSyncCategory =
  | 'counting'
  | 'complete_late'
  | 'complete_nodate'
  | 'incomplete'
  | 'not_submitted'
  | 'pending';

type TaskStatus = 'not_started' | 'current_activities' | 'complete' | 'needs_revision';
type TaskOutcome = 'on_time' | 'late' | 'attended' | 'missed' | 'not_submitted' | null;

export interface SoarSyncRow {
  taskId: string;
  dagCode: string;
  hospitalId: string | null;
  hospitalName: string;
  period: string; // "2026-03"
  category: SoarSyncCategory;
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
  ntsvSubmitted: boolean;
  noNtsvSubmitted: boolean;
  /** The only submission is a valid zero-case attestation. */
  attestationOnly: boolean;
  dataComplete: boolean;
  ntsvRows: number;
  ntsvComplete: number;
  noNtsvRows: number;
  onTime: boolean | null;
  daysFromDeadline: number | null;
  /** The deadline this submission was judged against — shown beside a late
   *  date so a PM can weigh an exception without recomputing it. */
  deadline: string;
  /** The first record's date, which timeliness is judged on. */
  submissionDate: string | null;
  /** The last record's date. Display only: it does not change the status. */
  lastSubmissionDate: string | null;
  /** Incomplete rows grouped by REDCap record — which record is missing what.
   *  Empty unless the cell is incomplete. */
  /** Distinct patterns of missing fields, with how many records share each.
   *  No record identifiers: those stay in REDCap. */
  incompleteGroups: Array<{
    form: string;
    records: number;
    fields: Array<{ field: string; label: string }>;
  }>;
  currentStatus: TaskStatus;
  currentOutcome: TaskOutcome;
  newStatus: TaskStatus;
  newOutcome: TaskOutcome;
  willChange: boolean;
  note: string;
}

export interface SoarSyncResult {
  dryRun: boolean;
  fetchedAt: string;
  programYear: number;
  periodsInScope: string[];
  recordsFetched: number;
  /** Where the grid came from and how old it is. Always shown on the preview. */
  dataSource: SyncDataSource;
  rows: SoarSyncRow[];
  /** Genuinely actionable items (unexpected DAGs, future-date typos, etc.). */
  warnings: string[];
  /** Expected/informational notes (e.g. known non-active DAGs skipped). */
  notes: string[];
  counts: {
    willChange: number;
    counting: number;
    completeLate: number;
    incomplete: number;
    notSubmitted: number;
    pending: number;
    unchanged: number;
  };
}

interface Decision {
  category: SoarSyncCategory;
  status: TaskStatus;
  outcome: TaskOutcome;
  completedOn: string | null;
  leaveUntouched: boolean;
  note: string;
}

function decide(cell: SoarCell | undefined, deadline: string, today: string, graced: boolean): Decision {
  const deadlinePassed = today > deadline;
  const anySubmitted = !!cell && cell.submitted;

  // Pre-May 2026 grace: CPCQC didn't communicate the "timely & complete"
  // operational definition to hospital teams until May, so any Jan–April
  // submission is credited as complete + on time regardless of field-level
  // completeness or lateness. Non-submissions are unaffected (still not_submitted
  // / pending below).
  if (graced && anySubmitted) {
    return {
      category: 'counting',
      status: 'complete',
      outcome: 'on_time',
      completedOn: cell!.earliestSubmissionDate,
      leaveUntouched: false,
      note: `Submitted; pre-May 2026 grace (the "timely & complete" definition wasn't communicated to hospitals until May) — counts toward requirement.`,
    };
  }

  if (!anySubmitted) {
    if (deadlinePassed) {
      return {
        category: 'not_submitted',
        status: 'complete',
        outcome: 'not_submitted',
        completedOn: null,
        leaveUntouched: false,
        note: `No NTSV cases and no zero-case attestation; deadline ${deadline} has passed.`,
      };
    }
    return {
      category: 'pending',
      status: 'not_started',
      outcome: null,
      completedOn: null,
      leaveUntouched: true,
      note: `Not yet submitted (due ${deadline}).`,
    };
  }

  const c = cell!;
  const date = c.earliestSubmissionDate;
  const what = c.attestationOnly ? 'Zero-case attestation' : `${c.ntsv.nRows} NTSV case(s)`;

  if (c.dataComplete) {
    if (c.onTime === true) {
      return {
        category: 'counting',
        status: 'complete',
        outcome: 'on_time',
        completedOn: date,
        leaveUntouched: false,
        note: `${what} complete + on time (submitted ${date}). Counts toward requirement.`,
      };
    }
    if (c.onTime === false) {
      return {
        category: 'complete_late',
        status: 'complete',
        outcome: 'late',
        completedOn: date,
        leaveUntouched: false,
        note: `${what} complete but LATE (${date}, ${c.daysFromDeadline} days past ${deadline}). Does not count.`,
      };
    }
    return {
      category: 'complete_nodate',
      status: 'complete',
      outcome: null,
      completedOn: null,
      leaveUntouched: false,
      note: `${what} complete; no submission date (timeliness N/A). Counts toward requirement.`,
    };
  }

  // Submitted but not complete → needs_revision (does not count).
  const detail = c.attestationOnly
    ? 'zero-case attestation is missing a required field'
    : `NTSV cases ${c.ntsv.nComplete}/${c.ntsv.nRows} complete — not all rows pass`;
  const timing = c.onTime === true ? 'on time' : c.onTime === false ? `late (${c.daysFromDeadline}d)` : 'no date';
  return {
    category: 'incomplete',
    status: 'needs_revision',
    outcome: c.onTime === true ? 'on_time' : c.onTime === false ? 'late' : null,
    completedOn: null,
    leaveUntouched: false,
    note: `Submitted (${timing}) but INCOMPLETE — ${detail}. Does not count until complete.`,
  };
}


/**
 * Missing required fields, grouped by WHAT is missing rather than by record.
 *
 * PMs need to tell an abandoned entry (one record missing many fields) from a
 * scattered gap (many records each missing one) — those are different
 * conversations with the hospital. Grouping by form plus field-set keeps that
 * distinction while the record identifier stays in REDCap, which is where a PM
 * resolves it anyway. CPCQC's decision is that per-record detail does not leave
 * REDCap.
 */
function collectMissing(
  forms: Array<{ form: string; rollup: { incompleteRows: Array<{ recordId: string; missing: string[] }> } | undefined }>,
  labels: Map<string, string>,
): Array<{ form: string; records: number; fields: Array<{ field: string; label: string }> }> {
  const buckets = new Map<
    string,
    { form: string; records: number; fields: Array<{ field: string; label: string }> }
  >();
  for (const { form, rollup } of forms) {
    for (const r of rollup?.incompleteRows ?? []) {
      const sorted = [...r.missing].sort();
      const key = `${form}::${sorted.join(',')}`;
      const existing = buckets.get(key);
      if (existing) {
        existing.records += 1;
        continue;
      }
      buckets.set(key, {
        form,
        records: 1,
        fields: sorted.map((f) => ({ field: f, label: labels.get(f) ?? f })),
      });
    }
  }
  // Most-incomplete pattern first, then the most widespread.
  return [...buckets.values()].sort(
    (a, b) => b.fields.length - a.fields.length || b.records - a.records,
  );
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
      ...noteStamp(ti.staffNote, patch.note, 'redcap-soar-sync', now),
      payload: patch.payload,
      updatedBy: 'redcap-soar-sync',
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

export interface RunSoarSyncOptions {
  dryRun: boolean;
  programYear?: number;
  actorUserId?: string | null;
  /** PM overrides keyed by task instance id (apply only). */
  overrides?: Map<string, SyncOverride>;
  /**
   * Override the deployment's configured source. Only parity tooling should
   * pass this — normal runs take SYNC_SOURCE, because the source reflects what
   * the environment is equipped to do rather than a per-run preference.
   */
  source?: 'redcap' | 'cha';
  /**
   * CHA path only: build from this file rather than the newest. An apply
   * passes the snapshot its preview was built from, so what is applied is what
   * was reviewed even if a newer file arrived in between.
   */
  snapshotId?: string;
}

export async function runSoarRedcapSync(opts: RunSoarSyncOptions): Promise<SoarSyncResult> {
  // Paused by CPCQC — see sync-gate.ts. Checked here too, not only
  // at the route, so no other caller can reach REDCap while paused.
  assertSyncEnabled();
  const source = opts.source ?? env.SYNC_SOURCE;
  if (source === 'redcap' && !env.REDCAP_SOAR_TOKEN) {
    throw new HttpError(
      400,
      'REDCAP_SOAR_TOKEN is not configured on the server. Add it as a Render environment variable.',
    );
  }

  const programYear = opts.programYear ?? 2026;
  const today = new Date().toISOString().slice(0, 10);
  const fetchedAt = new Date().toISOString();

  // Field labels from the live data dictionary, so staff read "Date of
  // delivery" rather than delivery_date_1. REDCap path only: CHA's file
  // carries its own labels, and that path never contacts REDCap, whatever
  // tokens the environment happens to hold.
  //
  // The dictionary is also where No-NTSV attestation codes are defined — each
  // code names a month and a year — so on the REDCap path it is required.
  const fieldLabels = new Map<string, string>();
  const redcapToken = env.REDCAP_SOAR_TOKEN;
  let attestationPeriods = new Map<string, string>();
  if (source === 'redcap' && redcapToken) {
    let meta: Array<Record<string, unknown>>;
    try {
      meta = await exportMetadata({ token: redcapToken });
    } catch {
      throw new HttpError(
        502,
        'Could not read the SOAR data dictionary from REDCap. It says which month and year each No-NTSV ' +
          'attestation code means, so the sync cannot run without it. Try again shortly.',
      );
    }
    try {
      attestationPeriods = attestationPeriodsFromDictionary(meta);
    } catch (e) {
      throw new HttpError(409, e instanceof Error ? e.message : String(e));
    }
    for (const m of meta) {
      const name = String(m['field_name'] ?? '').trim();
      const label = String(m['field_label'] ?? '').replace(/<[^>]*>/g, '').trim();
      if (name && label) fieldLabels.set(name, label);
    }
  }

  const warnings: string[] = [];
  const notes: string[] = [];
  let grid: Map<string, SoarCell>;
  let recordsRead = 0;
  // Only the REDCap path has raw records; the DAG scan below is skipped on the
  // CHA path, where CHA's file reports unknown DAGs in its own warnings.
  let soarRecords: Array<Record<string, string | null | undefined>> = [];
  let dataSource: SyncDataSource;
  // Attestations whose code the dictionary does not define cannot be placed in
  // a month. Counted per DAG and reported, never guessed. (CHA's file reports
  // its own in its warnings.)
  const undefinedCodes = new Map<string, number>();
  if (source === 'cha') {
    // CHA keys by CHA id; the grid and the sync key by DAG, so build the
    // translation from the hospitals the tracker already knows.
    const chaIdToDag = new Map<string, string>();
    const allHospitals = await db.select().from(schema.hospitals);
    const byNameLower = new Map(allHospitals.map((h) => [h.name.toLowerCase(), h]));
    for (const [dag, name] of Object.entries(SOAR_DAG_TO_HOSPITAL_NAME)) {
      const cha = byNameLower.get(name.toLowerCase())?.chaHospitalId;
      if (cha) chaIdToDag.set(String(cha), dag);
    }
    const { run, warnings: runWarnings } = await chaRunForSync('SOAR', programYear, opts.snapshotId);
    const adapted = soarCellsFromAssessments(run.assessments, chaIdToDag);
    grid = adapted.cells;
    recordsRead = run.recordsRead ?? 0;
    dataSource = describeSource('cha', run.generatedAt, {
      snapshotId: run.snapshotId,
      generatorVersion: run.generatorVersion,
      methodologyVersion: run.methodologyVersion,
    });
    if (dataSource.stale) {
      warnings.push(
        `CHA's newest SOAR ${programYear} file is ${Math.floor(dataSource.ageHours)} hours old — at least one ` +
          `nightly run is missing. Check with CHA before applying.`,
      );
    }
    warnings.push(...runWarnings, ...run.warnings.map((w) => `CHA: ${w}`));
    // CHA's file covers every hospital in the REDCap project; only the active
    // cohort has monthly tasks. A hospital the tracker knows is an expected
    // skip, as the REDCap path treats known non-active DAGs; a CHA id no
    // hospital carries needs looking into.
    const knownChaIds = new Set(allHospitals.map((h) => h.chaHospitalId).filter(Boolean).map(String));
    let notActive = 0;
    for (const chaId of adapted.unmappedChaIds) {
      if (knownChaIds.has(chaId)) notActive += 1;
      else
        warnings.push(
          `CHA's file has SOAR data for CHA ID ${chaId}, which no tracker hospital carries — its rows were skipped.`,
        );
    }
    if (notActive > 0) {
      notes.push(
        `Skipped ${notActive} hospital${notActive === 1 ? '' : 's'} in CHA's file not in SOAR's active cohort — expected.`,
      );
    }
    notes.push(
      `Built from CHA's assessment file of ${run.generatedAt} (script ${run.generatorVersion}, methodology ` +
        `${run.methodologyVersion}, ${recordsRead} REDCap records read at CHA).`,
    );
  } else {
    // Guarded above, but narrow it here too: this deployment's whole reason for
    // holding a REDCap token is this call.
    if (!redcapToken) throw new HttpError(400, 'REDCAP_SOAR_TOKEN must be configured.');
    const records = await exportRecords({
      token: redcapToken,
      // Patient-level instruments: minimum necessary, not the whole form.
      fields: SOAR_MINIMUM_FIELDS,
    });
    soarRecords = records;
    recordsRead = records.length;
    grid = buildSoarGrid(records, { attestationPeriods, todayIso: today });
    for (const r of records) {
      if (!hasUndefinedAttestationCode(r, attestationPeriods)) continue;
      const dag = String(r['redcap_data_access_group'] ?? '').trim();
      undefinedCodes.set(dag, (undefinedCodes.get(dag) ?? 0) + 1);
    }
    // fetchedAt is taken before the read, so it is a safe "as of".
    dataSource = describeSource('redcap', fetchedAt);
  }

  const hospitals = await db.select().from(schema.hospitals);
  const hospitalsByName = new Map(hospitals.map((h) => [h.name.toLowerCase(), h]));
  const soar = await db.query.initiatives.findFirst({ where: eq(schema.initiatives.code, 'SOAR') });
  if (!soar) throw new HttpError(500, 'SOAR initiative not found in the database.');

  // Per-period official deadline from the task due dates (CPCQC's sheet). Used by
  // the scope filter; the per-task loop reads each task's own due_on directly.
  const dueRows = await db
    .select({ period: schema.taskInstances.period, dueOn: schema.taskInstances.dueOn })
    .from(schema.taskInstances)
    .innerJoin(schema.taskTemplates, eq(schema.taskTemplates.id, schema.taskInstances.taskTemplateId))
    .innerJoin(schema.programYears, eq(schema.programYears.id, schema.taskInstances.programYearId))
    .where(
      and(
        eq(schema.taskTemplates.initiativeId, soar.id),
        eq(schema.taskTemplates.taskType, 'data_submission'),
        eq(schema.programYears.year, programYear),
      ),
    );
  const periodDueOn = new Map<string, string>();
  for (const r of dueRows) if (r.dueOn) periodDueOn.set(r.period, isoDate(r.dueOn));

  // Authoritative deadline for a month = the sheet's due_on (where it's a real,
  // later-than-month-end date), else the computed 2nd-Friday-of-next-month rule.
  const deadlineFor = (period: string, dueOn: string | Date | null): string =>
    resolveDeadline(dueOn, periodEndIso(period), monthDeadline(programYear, parseInt(period.slice(5), 10)));

  // Scope to months that are actionable: the official deadline has passed, or
  // there's data.
  const periodsInScope = Array.from({ length: 12 }, (_, i) => `${programYear}-${String(i + 1).padStart(2, '0')}`)
    .filter((period) => {
      const deadline = deadlineFor(period, periodDueOn.get(period) ?? null);
      const hasData = [...grid.keys()].some((k) => k.endsWith(`::${period}`));
      return today > deadline || hasData;
    });

  const cohorts = await db
    .select()
    .from(schema.cohorts)
    .where(and(eq(schema.cohorts.initiativeId, soar.id), eq(schema.cohorts.track, 'active')));
  const coveringCohorts = cohorts.filter((c) => {
    const start = new Date(c.startDate).getUTCFullYear();
    const end = new Date(c.endDate).getUTCFullYear();
    return programYear >= start && programYear <= end;
  });

  const rows: SoarSyncRow[] = [];

  // DAGs with data that we DON'T sync. Known sustainability/not-enrolled DAGs are
  // expected → summarized as a note; a DAG that's neither active nor known is a
  // real "needs attention" item (possible new hospital / mis-labeled DAG).
  const seenDags = new Set(
    soarRecords.map((r) => String(r['redcap_data_access_group'] ?? '').trim()).filter(Boolean),
  );
  let sustainSkipped = 0;
  let notEnrolledSkipped = 0;
  for (const dag of seenDags) {
    if (dag === 'test' || dag in SOAR_DAG_TO_HOSPITAL_NAME) continue;
    const known = SOAR_KNOWN_NON_ACTIVE[dag];
    if (known === 'sustainability') sustainSkipped += 1;
    else if (known === 'not_enrolled') notEnrolledSkipped += 1;
    else
      warnings.push(
        `REDCap DAG "${dag}" has SOAR data but is neither in the active cohort nor the known sustainability/not-enrolled list — investigate (possible new or mis-labeled hospital).`,
      );
  }
  const totalSkipped = sustainSkipped + notEnrolledSkipped;
  if (totalSkipped > 0) {
    notes.push(
      `Skipped ${totalSkipped} known non-active DAG${totalSkipped === 1 ? '' : 's'} with SOAR data — expected (${sustainSkipped} sustainability, ${notEnrolledSkipped} not enrolled).`,
    );
  }

  for (const [dag, hospitalName] of Object.entries(SOAR_DAG_TO_HOSPITAL_NAME)) {
    const hospital = hospitalsByName.get(hospitalName.toLowerCase());
    if (!hospital) {
      warnings.push(`Mapped hospital "${hospitalName}" (DAG ${dag}) not found in the tracker — skipped.`);
      continue;
    }
    const undefinedCount = undefinedCodes.get(dag) ?? 0;
    if (undefinedCount > 0) {
      warnings.push(
        `${hospitalName}: ${undefinedCount} No-NTSV attestation${undefinedCount === 1 ? ' uses' : 's use'} a month ` +
          `code the SOAR data dictionary doesn't define, so ${undefinedCount === 1 ? 'it was' : 'they were'} not ` +
          `counted. Check the form's month choices in REDCap.`,
      );
    }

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
    if (!enrollment) {
      warnings.push(
        `${hospitalName} is in the SOAR REDCap project but has no SOAR-active enrollment for ${programYear} — skipped.`,
      );
      continue;
    }

    for (const period of periodsInScope) {
      const cell = grid.get(`${dag}::${period}`);

      if (cell && cell.futureDated > 0) {
        warnings.push(
          `${hospitalName} ${period}: ${cell.futureDated} NTSV row(s) have a future delivery_date — possible data-entry typo.`,
        );
      }
      if (cell?.invalidDate) {
        warnings.push(
          `${hospitalName} ${period}: a submission-date field isn't a valid date — timeliness may be affected. Fix the date in REDCap.`,
        );
      }
      // The CHA path reports the same two checks as counted notes.
      for (const note of cell?.notes ?? []) warnings.push(`${hospitalName} ${period}: ${note}`);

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
          warnings.push(`${hospitalName} has REDCap data for ${period} but no matching data-submission task — skipped.`);
        }
        continue;
      }

      // Authoritative deadline = this task's due_on (CPCQC sheet); early-2026
      // months fall back to the computed 2nd-Friday rule. Recompute timeliness
      // against it, overriding the grid's own computation.
      const deadline = deadlineFor(period, ti.dueOn);
      const subDate = cell?.earliestSubmissionDate ?? null;
      const tl = recomputeTimeliness(subDate, deadline);
      const effCell = cell
        ? { ...cell, deadline, onTime: tl.onTime, daysFromDeadline: tl.daysFromDeadline }
        : undefined;

      const decision = decide(effCell, deadline, today, GRACE_PERIODS.has(period));
      const override = opts.overrides?.get(ti.id);
      const priorOverride = readPriorOverride(ti);
      const finalized = ti.finalizedAt != null;
      const humanEdited = await statusSetByPerson(ti);

      // Precedence: FINALIZED (locked) > NEW override this session > PRIOR manual
      // override > HUMAN task-UI edit (staff curation — preserved) > computed.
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
        const t = dispositionToTask(override.disposition, subDate, today);
        finalStatus = t.status;
        finalOutcome = t.outcome;
        finalCompletedOn = t.completedOn;
        finalNote = override.comment.trim() || decision.note;
      } else if (priorOverride) {
        finalStatus = ti.status;
        finalOutcome = ti.outcome;
        finalCompletedOn = ti.completedOn;
        finalNote = ti.staffNote ?? decision.note;
      } else if (humanEdited) {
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
        period,
        category: decision.category,
        overridden: !!override,
        priorOverride,
        staffEdit: humanEdited,
        finalized,
        finalizedAt: ti.finalizedAt ? ti.finalizedAt.toISOString() : null,
        finalizedBy: ti.finalizedBy ?? null,
        ntsvSubmitted: cell?.ntsv.submitted ?? false,
        noNtsvSubmitted: cell?.noNtsv.submitted ?? false,
        attestationOnly: cell?.attestationOnly ?? false,
        dataComplete: cell?.dataComplete ?? false,
        ntsvRows: cell?.ntsv.nRows ?? 0,
        ntsvComplete: cell?.ntsv.nComplete ?? 0,
        noNtsvRows: cell?.noNtsv.nRows ?? 0,
        incompleteGroups:
          decision.category !== 'incomplete'
            ? []
            : // The assessment service sends them already grouped; the REDCap
              // path derives them from the records it read.
              (cell?.missingFieldGroups ??
              collectMissing(
                [
                  { form: 'NTSV', rollup: cell?.ntsv },
                  { form: 'No-NTSV attestation', rollup: cell?.noNtsv },
                ],
                fieldLabels,
              )),
        onTime: effCell?.onTime ?? null,
        daysFromDeadline: effCell?.daysFromDeadline ?? null,
        deadline,
        submissionDate: subDate,
        lastSubmissionDate: cell?.latestSubmissionDate ?? null,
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
              program: 'SOAR',
              period,
              ntsvSubmitted: cell?.ntsv.submitted ?? false,
              noNtsvSubmitted: cell?.noNtsv.submitted ?? false,
              attestationOnly: cell?.attestationOnly ?? false,
              dataComplete: cell?.dataComplete ?? false,
              ntsv: { rows: cell?.ntsv.nRows ?? 0, complete: cell?.ntsv.nComplete ?? 0 },
              noNtsvRows: cell?.noNtsv.nRows ?? 0,
              onTime: effCell?.onTime ?? null,
              daysFromDeadline: effCell?.daysFromDeadline ?? null,
              submissionDate: subDate,
              lastSubmissionDate: cell?.latestSubmissionDate ?? null,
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

  // One record per month an apply covered, saying what data it rested on.
  // Finalizing checks the latest, to catch data produced before the deadline
  // day ended. Per month rather than per task: an apply leaves unchanged tasks
  // untouched, yet the data confirmed them just the same.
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
          entityId: `SOAR:${period}`,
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
            `Applied SOAR ${period} from ` +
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
    unchanged: rows.filter((r) => !r.willChange).length,
  };

  logger.info(
    { dryRun: opts.dryRun, programYear, source, recordsFetched: recordsRead, ...counts },
    'SOAR REDCap sync complete',
  );

  return {
    dryRun: opts.dryRun,
    fetchedAt,
    programYear,
    periodsInScope,
    recordsFetched: recordsRead,
    dataSource,
    rows,
    warnings,
    notes,
    counts,
  };
}
