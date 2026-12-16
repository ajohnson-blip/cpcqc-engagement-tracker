'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Upload,
  FileSpreadsheet,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Database,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { PreviewDownload } from '@/components/preview-download';
import type {
  SparkSyncResult,
  SparkSyncRow,
  SparkSyncCategory,
  NestSyncResult,
  NestSyncRow,
  NestSyncCategory,
  SoarSyncResult,
  SoarSyncRow,
  SoarSyncCategory,
  TttSyncResult,
  TttSyncRow,
  TttSyncCategory,
  SyncDisposition,
  SyncDataSource,
} from '@/lib/types';

interface RowError {
  sheet: string;
  rowNumber: number;
  reason: string;
}

interface PmImportResult {
  dryRun: boolean;
  counts: { applied: number; skipped: number };
  errors: RowError[];
  stagesChanged: number;
  touchedEnrollmentIds: string[];
  missingSheets: string[];
  ignoredSheets: string[];
}

/**
 * Pause notice for REDCap syncing.
 *
 * Shown at the top of the page so a PM learns about the pause before clicking
 * Run, rather than from an error after. The backend enforces the pause; this
 * only explains it.
 */
function RedcapPauseBanner() {
  const [paused, setPaused] = useState<{ message: string } | null>(null);
  useEffect(() => {
    apiFetch('/api/staff/imports/redcap/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && d.enabled === false) setPaused({ message: d.message });
      })
      .catch(() => {
        /* status is advisory; the server still refuses a paused sync */
      });
  }, []);
  if (!paused) return null;
  return (
    <div
      role="status"
      className="mb-6 rounded-xl border-2 border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
    >
      <p className="font-rounded font-extrabold uppercase tracking-wide">REDCap sync paused</p>
      <p className="mt-1">{paused.message}</p>
    </div>
  );
}

/**
 * Where this deployment's syncs read from: REDCap directly, or CHA's nightly
 * file. For labels only — the server decides the source. Null until known.
 */
function useSyncSource(): 'redcap' | 'cha' | null {
  const [source, setSource] = useState<'redcap' | 'cha' | null>(null);
  useEffect(() => {
    apiFetch('/api/staff/imports/redcap/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.source === 'redcap' || d?.source === 'cha') setSource(d.source);
      })
      .catch(() => {
        /* labels fall back to REDCap's wording */
      });
  }, []);
  return source;
}

/**
 * When a preview's data was produced. Always shown: CHA's file is up to a day
 * old by design, and nobody should mistake it for a live read.
 */
function DataAsOf({
  source,
  recordsFetched,
  fetchedAt,
}: {
  source?: SyncDataSource;
  recordsFetched: number;
  fetchedAt: string;
}) {
  if (!source || source.kind === 'redcap') {
    return (
      <span className="text-xs text-cpcqc-purple-dark/60">
        {recordsFetched} REDCap rows · pulled {new Date(fetchedAt).toLocaleString()}
      </span>
    );
  }
  const hours = Math.floor(source.ageHours);
  const age = hours < 1 ? 'under an hour ago' : `${hours} hour${hours === 1 ? '' : 's'} ago`;
  return (
    <span className={`text-xs ${source.stale ? 'font-bold text-red-700' : 'text-cpcqc-purple-dark/60'}`}>
      CHA file produced {new Date(source.generatedAt).toLocaleString()} ({age}) · {recordsFetched} REDCap
      rows read at CHA{source.stale ? ' · older than expected' : ''}
    </span>
  );
}

export default function StaffImportsPage() {
  const [file, setFile] = useState<File | null>(null);
  const [dryRun, setDryRun] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState<PmImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleUpload() {
    if (!file) return;
    setUploading(true);
    setError(null);
    setResult(null);
    try {
      const res = await apiFetch(
        `/api/staff/imports/pm-workbook?dryRun=${dryRun ? 'true' : 'false'}`,
        {
          method: 'POST',
          headers: {
            'Content-Type':
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          },
          body: file,
        },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as
          | { error?: { message?: string } }
          | null;
        throw new Error(body?.error?.message ?? `Upload failed (${res.status})`);
      }
      const data = (await res.json()) as PmImportResult;
      setResult(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setUploading(false);
    }
  }

  return (
    <div>
      <RedcapPauseBanner />
      <header className="mb-8">
        <h1 className="font-rounded text-3xl font-extrabold text-cpcqc-purple-dark">
          Monthly Meeting and QI 1:1 Attendance Upload
        </h1>
        <p className="mt-1 max-w-2xl text-cpcqc-purple-dark/70">
          Upload the updated spreadsheet (.xlsx) to record monthly meeting attendance and
          1:1 QI advising sessions, from its Meeting Attendance and QI Advising sheets. Safe
          to upload the same file more than once: rows that already exist are updated to
          match it, and nothing is ever deleted, so a corrected re-upload fixes a typo.
        </p>
        <p className="mt-3 max-w-2xl rounded-lg bg-cpcqc-cream-dark/50 px-3 py-2 text-sm text-cpcqc-purple-dark/85">
          <strong>Marking attendance:</strong> mark a hospital &ldquo;attended&rdquo; when at least
          one of its representatives was present for at least 50 minutes, as tracked by Zoom
          records. One representative for each initiative the hospital is enrolled in is preferred,
          but one is enough to count.
        </p>
      </header>

      <section className="rounded-2xl bg-white p-6 shadow-card ring-1 ring-cpcqc-purple-dark/5">
        <h2 className="font-rounded text-lg font-extrabold text-cpcqc-purple-dark">
          1. Choose a spreadsheet
        </h2>
        <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center">
          <input
            ref={inputRef}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setResult(null);
              setError(null);
            }}
            className="block w-full text-sm text-cpcqc-purple-dark file:mr-3 file:rounded-full file:border-0 file:bg-cpcqc-purple file:px-4 file:py-2 file:font-rounded file:text-sm file:font-bold file:uppercase file:tracking-wide file:text-white hover:file:bg-cpcqc-purple/90"
          />
          {file && (
            <button
              type="button"
              onClick={() => {
                setFile(null);
                setResult(null);
                setError(null);
                if (inputRef.current) inputRef.current.value = '';
              }}
              className="rounded-full border border-cpcqc-purple-dark/15 px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark hover:bg-cpcqc-purple-dark/5"
            >
              Clear
            </button>
          )}
        </div>
        {file && (
          <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-cpcqc-purple-dark/70">
            <FileSpreadsheet size={14} aria-hidden />
            {file.name} · {(file.size / 1024).toFixed(0)} KB
          </p>
        )}

        <h2 className="mt-6 font-rounded text-lg font-extrabold text-cpcqc-purple-dark">
          2. Dry run or apply
        </h2>
        <label className="mt-3 flex items-center gap-2 text-sm text-cpcqc-purple-dark">
          <input
            type="checkbox"
            checked={dryRun}
            onChange={(e) => {
              setDryRun(e.target.checked);
              setResult(null);
            }}
            className="h-4 w-4 rounded border-cpcqc-purple-dark/30 text-cpcqc-purple focus:ring-cpcqc-purple"
          />
          <span>
            <span className="font-bold">Dry run</span> — preview what would change without
            writing to the database. Recommended on first upload.
          </span>
        </label>

        <div className="mt-6 flex items-center gap-3">
          <button
            type="button"
            disabled={!file || uploading}
            onClick={handleUpload}
            className="inline-flex items-center gap-2 rounded-full bg-cpcqc-purple px-5 py-2.5 font-rounded text-sm font-bold uppercase tracking-wide text-white shadow-sm hover:bg-cpcqc-purple/90 disabled:opacity-50"
          >
            <Upload size={16} aria-hidden />
            {uploading
              ? 'Uploading…'
              : dryRun
                ? 'Run dry-run import'
                : 'Apply import'}
          </button>
          {!dryRun && file && (
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-cpcqc-pink">
              <AlertTriangle size={14} aria-hidden />
              This will write to the production database.
            </span>
          )}
        </div>
      </section>

      {error && (
        <div className="mt-6 rounded-2xl bg-red-50 p-5 ring-1 ring-red-200">
          <h3 className="font-rounded text-base font-extrabold text-red-700">
            Upload failed
          </h3>
          <p className="mt-1 text-sm text-red-700/90">{error}</p>
        </div>
      )}

      {result && <ResultPanel result={result} />}

      <SparkRedcapSync />

      <NestRedcapSync />

      <SoarRedcapSync />

      <TttRedcapSync />
    </div>
  );
}

function ResultPanel({ result }: { result: PmImportResult }) {
  const hasErrors = result.errors.length > 0;
  return (
    <section className="mt-6 rounded-2xl bg-white p-6 shadow-card ring-1 ring-cpcqc-purple-dark/5">
      <h2 className="font-rounded text-lg font-extrabold text-cpcqc-purple-dark">
        {result.dryRun ? 'Dry-run results' : 'Import results'}
      </h2>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <Stat
          label={result.dryRun ? 'Would apply' : 'Applied'}
          value={result.counts.applied}
          tone="positive"
        />
        <Stat
          label={result.dryRun ? 'Stages would change' : 'Stages changed'}
          value={result.stagesChanged}
        />
        <Stat label="Errors" value={result.errors.length} tone={hasErrors ? 'warn' : 'neutral'} />
      </div>

      {result.missingSheets.length > 0 && (
        <p className="mt-4 text-xs text-cpcqc-purple-dark/70">
          Sheets not found in the upload (skipped): {result.missingSheets.join(', ')}.
        </p>
      )}

      {(result.ignoredSheets ?? []).length > 0 && (
        <p className="mt-4 rounded-xl bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-200">
          Not imported: {result.ignoredSheets.join(', ')}. This upload records monthly meetings
          and QI 1:1s only — record those in each hospital&rsquo;s tasks in the tracker.
        </p>
      )}

      {hasErrors ? (
        <div className="mt-5">
          <h3 className="font-rounded text-sm font-extrabold uppercase tracking-wide text-cpcqc-purple-dark">
            First {Math.min(result.errors.length, 40)} error
            {result.errors.length === 1 ? '' : 's'}
          </h3>
          <ul className="mt-2 max-h-96 overflow-y-auto rounded-xl border border-cpcqc-purple-dark/10 bg-cpcqc-cream/50 p-3 text-xs">
            {result.errors.slice(0, 40).map((e, i) => (
              <li key={i} className="border-b border-cpcqc-purple-dark/5 py-1.5 last:border-b-0">
                <span className="font-semibold text-cpcqc-purple-dark">
                  [{e.sheet} row {e.rowNumber}]
                </span>{' '}
                <span className="text-cpcqc-purple-dark/80">{e.reason}</span>
              </li>
            ))}
          </ul>
          {result.errors.length > 40 && (
            <p className="mt-2 text-xs text-cpcqc-purple-dark/60">
              …and {result.errors.length - 40} more.
            </p>
          )}
        </div>
      ) : (
        <p className="mt-5 inline-flex items-center gap-1.5 text-sm text-emerald-700">
          <CheckCircle2 size={16} aria-hidden />
          No row errors.{' '}
          {result.dryRun ? 'Uncheck Dry run and re-upload to apply.' : 'Refresh the dashboard to see updated counts.'}
        </p>
      )}
    </section>
  );
}

function Stat({
  label,
  value,
  tone = 'neutral',
}: {
  label: string;
  value: number;
  tone?: 'neutral' | 'positive' | 'warn';
}) {
  const toneClass =
    tone === 'positive'
      ? 'text-emerald-700'
      : tone === 'warn'
        ? 'text-amber-700'
        : 'text-cpcqc-purple-dark';
  return (
    <div className="rounded-xl border border-cpcqc-purple-dark/10 bg-cpcqc-cream/40 p-3">
      <div className="text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark/60">
        {label}
      </div>
      <div className={`mt-1 font-rounded text-2xl font-extrabold ${toneClass}`}>{value}</div>
    </div>
  );
}

// =====================================================================
// SPARK · REDCap sync
// =====================================================================

const CATEGORY_META: Record<
  SparkSyncCategory,
  { label: string; className: string }
> = {
  counting: { label: 'Counts', className: 'bg-emerald-100 text-emerald-800' },
  complete_nodate: { label: 'Counts (no date)', className: 'bg-emerald-100 text-emerald-800' },
  complete_late: { label: 'Late', className: 'bg-amber-100 text-amber-800' },
  incomplete: { label: 'Incomplete', className: 'bg-orange-100 text-orange-800' },
  not_submitted: { label: 'Not submitted', className: 'bg-red-100 text-red-700' },
  pending: { label: 'Pending', className: 'bg-slate-100 text-slate-600' },
};

// ---- Human-in-the-loop overrides (shared by both REDCap sync cards) ----

const SYNC_DISPOSITIONS: ReadonlyArray<{ value: SyncDisposition; label: string }> = [
  { value: 'counts', label: 'Counts' },
  { value: 'late', label: 'Late' },
  { value: 'incomplete', label: 'Incomplete' },
  { value: 'not_submitted', label: 'Not submitted' },
  { value: 'pending', label: 'Pending' },
];

function categoryToDisposition(category: string): SyncDisposition {
  switch (category) {
    case 'counting':
    case 'complete_nodate':
    // TtT: the linkage floor is met, so it counts — the one-per-positive ideal
    // is a non-blocking note, not a failure.
    case 'below_ideal':
      return 'counts';
    case 'complete_late':
      return 'late';
    case 'incomplete':
      return 'incomplete';
    case 'not_submitted':
      return 'not_submitted';
    default:
      return 'pending';
  }
}

type OverrideMap = Record<string, { disposition?: SyncDisposition; comment?: string }>;

type OverrideRow = {
  taskId: string;
  category: string;
  priorOverride: { disposition: SyncDisposition; comment: string } | null;
  staffEdit: boolean;
  currentStatus: string;
  currentOutcome: string | null;
};

/** The status a row defaults to, which is the one Apply writes if nobody
 *  touches the row: a prior manual override, else a status a person set in
 *  task management (the sync keeps both), else the freshly computed value.
 *
 *  It once showed the computed value for a staff-kept row too, so a preview
 *  could read "Counts" while Apply kept "Not started" — St. Elizabeth's SOAR
 *  September, held by a hospital's comment, looked fixed and never was. */
function defaultDisposition(row: OverrideRow): SyncDisposition {
  if (row.priorOverride) return row.priorOverride.disposition;
  if (row.staffEdit) return statusToDisposition(row.currentStatus, row.currentOutcome);
  return categoryToDisposition(row.category);
}

/** Build the overrides array to POST: exactly the rows the PM touched this
 *  session. Untouched rows (incl. prior overrides) are left for the server,
 *  which preserves prior overrides and computes the rest. */
function buildOverridesPayload(
  rows: ReadonlyArray<OverrideRow>,
  overrides: OverrideMap,
): Array<{ taskId: string; disposition: SyncDisposition; comment: string }> {
  const byId = new Map(rows.map((r) => [r.taskId, r]));
  const out: Array<{ taskId: string; disposition: SyncDisposition; comment: string }> = [];
  for (const taskId of Object.keys(overrides)) {
    const r = byId.get(taskId);
    if (!r) continue;
    out.push({
      taskId,
      disposition: overrides[taskId]?.disposition ?? defaultDisposition(r),
      comment: overrides[taskId]?.comment ?? r.priorOverride?.comment ?? '',
    });
  }
  return out;
}

/** Editable status + comment cells for a preview row (disabled once applied). */
function OverrideCells({
  row,
  overrides,
  setOverrides,
  editable,
}: {
  row: OverrideRow;
  overrides: OverrideMap;
  setOverrides: (fn: (o: OverrideMap) => OverrideMap) => void;
  editable: boolean;
}) {
  const computedDef = categoryToDisposition(row.category);
  const touched = !!overrides[row.taskId];
  const disposition = overrides[row.taskId]?.disposition ?? defaultDisposition(row);
  const comment = overrides[row.taskId]?.comment ?? row.priorOverride?.comment ?? '';
  // "Overridden" = the value that will apply differs from what REDCap computed.
  const overridden = disposition !== computedDef;
  const preserved = !!row.priorOverride && !touched;
  const staffKept = !row.priorOverride && row.staffEdit && !touched;
  // A kept status already has its reason on the task; ask for one only when
  // the PM picks something new here.
  const wantsRationale = overridden && !preserved && !staffKept;
  return (
    <>
      <td className="px-3 py-2">
        <select
          value={disposition}
          disabled={!editable}
          onChange={(e) =>
            setOverrides((o) => ({
              ...o,
              [row.taskId]: { ...o[row.taskId], disposition: e.target.value as SyncDisposition },
            }))
          }
          className={`rounded-md border px-2 py-1 text-xs font-semibold disabled:opacity-70 ${
            overridden ? 'border-amber-400 bg-amber-50 text-amber-900' : 'border-cpcqc-purple-dark/20 bg-white'
          }`}
        >
          {SYNC_DISPOSITIONS.map((d) => (
            <option key={d.value} value={d.value}>
              {d.label}
            </option>
          ))}
        </select>
        {preserved && (
          <div className="mt-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-700">
            manual · preserved
          </div>
        )}
        {staffKept && (
          <div
            className="mt-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-700"
            title="Someone set this status in task management, so Apply keeps it. Pick a different status here to replace it."
          >
            staff edit · kept
          </div>
        )}
      </td>
      <td className="px-3 py-2">
        <input
          type="text"
          value={comment}
          disabled={!editable}
          placeholder={wantsRationale ? 'Rationale (required)' : 'Rationale…'}
          onChange={(e) =>
            setOverrides((o) => ({
              ...o,
              [row.taskId]: { ...o[row.taskId], comment: e.target.value },
            }))
          }
          className={`w-44 rounded-md border px-2 py-1 text-xs disabled:opacity-70 ${
            wantsRationale && !comment.trim()
              ? 'border-amber-400 bg-amber-50'
              : 'border-cpcqc-purple-dark/20 bg-white'
          }`}
        />
      </td>
    </>
  );
}

function statusToDisposition(status: string, outcome: string | null): SyncDisposition {
  if (status === 'not_started') return 'pending';
  if (status === 'needs_revision') return 'incomplete';
  if (status === 'complete') {
    if (outcome === 'late') return 'late';
    if (outcome === 'not_submitted') return 'not_submitted';
    return 'counts';
  }
  return 'pending';
}

function dispositionLabel(d: SyncDisposition): string {
  return SYNC_DISPOSITIONS.find((o) => o.value === d)?.label ?? d;
}

function fmtShort(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/**
 * Date-only ISO ("2026-08-19") → "Aug 19".
 *
 * Parsed at UTC noon and rendered in UTC: fmtShort above takes full ISO
 * timestamps, and feeding it a bare date would roll the day backwards in any
 * timezone behind UTC — which is every timezone CPCQC works in.
 */
function fmtDay(iso: string | null): string {
  if (!iso) return '';
  return new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/** Whole days from `from` to `to`, both date-only ISO. */
function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${to.slice(0, 10)}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

/**
 * When a submission arrived, and — when it was late — how late, against which
 * deadline.
 *
 * A PM weighing an exception needs all three: "late" alone doesn't separate a
 * hospital that missed by a day from one that missed by three weeks, and the
 * deadline moves per period, so it can't be carried in your head. Two of the
 * four programs showed a bare date and two showed nothing at all.
 *
 * SOAR also passes `lastDate`. Its records are entered case by case, and the
 * status is judged on the first, so the first alone can read "on time" while
 * later cases came in after the deadline. When the two differ both are shown,
 * and a last entry past the due date is called out. Display only: the status
 * does not change.
 */
function SubmittedCell({
  submissionDate,
  lastDate,
  submitted,
  onTime,
  deadline,
  daysFromDeadline,
}: {
  submissionDate: string | null;
  lastDate?: string | null;
  submitted: boolean;
  onTime: boolean | null;
  deadline: string;
  /** Authoritative where the sync supplies it (it accounts for grace periods);
   *  derived from the dates otherwise. */
  daysFromDeadline?: number | null;
}) {
  if (!submissionDate) {
    return <td className="px-3 py-2 text-cpcqc-purple-dark/80">{submitted ? '(no date)' : '—'}</td>;
  }
  const late = onTime === false;
  const days = daysFromDeadline ?? daysBetween(deadline, submissionDate);
  const span = !!lastDate && lastDate.slice(0, 10) !== submissionDate.slice(0, 10);
  // Worth flagging only when the status reads on time: a late month is late already.
  const lastPastDue = span && !late && lastDate!.slice(0, 10) > deadline.slice(0, 10);
  return (
    <td className="px-3 py-2">
      <div className={late ? 'font-semibold text-cpcqc-orange-dark' : 'text-cpcqc-purple-dark/80'}>
        {span && <span className="text-xs font-normal text-cpcqc-purple-dark/60">First </span>}
        {fmtDay(submissionDate)}
      </div>
      {late && (
        <div className="text-xs text-cpcqc-orange-dark/80">
          {days}d late · due {fmtDay(deadline)}
        </div>
      )}
      {span && (
        <div
          className={`text-xs ${lastPastDue ? 'font-semibold text-amber-700' : 'text-cpcqc-purple-dark/60'}`}
          title={
            lastPastDue
              ? 'The status is judged on the first record. This last record came in after the due date.'
              : undefined
          }
        >
          Last {fmtDay(lastDate!)}
          {lastPastDue && ` · ${daysBetween(deadline, lastDate!)}d after due ${fmtDay(deadline)}`}
        </div>
      )}
    </td>
  );
}

/** Read-only status + comment cells for a finalized (locked) row. */
function LockedCells({
  row,
}: {
  row: { newStatus: string; newOutcome: string | null; note: string; finalizedAt: string | null; finalizedBy: string | null };
}) {
  return (
    <>
      <td className="px-3 py-2">
        <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2 py-0.5 text-xs font-bold text-slate-700">
          🔒 {dispositionLabel(statusToDisposition(row.newStatus, row.newOutcome))}
        </span>
        <div className="mt-0.5 text-[10px] uppercase tracking-wide text-slate-500">
          Finalized {fmtShort(row.finalizedAt)}
          {row.finalizedBy ? ` · ${row.finalizedBy}` : ''}
        </div>
      </td>
      <td className="px-3 py-2 text-xs text-cpcqc-purple-dark/60">{row.note}</td>
    </>
  );
}

/** Read-only cells for a period that predates the scoring criteria. The sync
 *  never rewrites these, so whatever the PM recorded stands. */
function PreCriteriaCells({
  row,
}: {
  row: { newStatus: string; newOutcome: string | null; note: string };
}) {
  return (
    <>
      <td className="px-3 py-2">
        <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2 py-0.5 text-xs font-bold text-slate-700">
          {dispositionLabel(statusToDisposition(row.newStatus, row.newOutcome))}
        </span>
        <div className="mt-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
          PM record · kept
        </div>
      </td>
      <td className="px-3 py-2 text-xs text-cpcqc-purple-dark/60">{row.note}</td>
    </>
  );
}

/**
 * Tasks the sync hasn't settled — not started, or sent back for revision.
 * Finalizing a period freezes these where they stand, so they decide both
 * whether locking needs a deliberate confirmation and whether a locked period
 * may be hidden.
 */
function unresolvedIn(rows: Array<{ currentStatus: string }>): number {
  // currentStatus, not newStatus: locking freezes what is stored now, not what
  // a preview says the sync would store. Counting the preview disagreed with
  // the server's own check, so a month could show nothing to confirm and then
  // be refused.
  //
  // And only not_started. needs_revision is a decision — a PM looked at an
  // incomplete submission and recorded it — so counting it here told PMs they
  // hadn't reviewed months they had just reviewed.
  return rows.filter((r) => r.currentStatus === 'not_started').length;
}

/** Hospitals a PM has judged incomplete. A decision, not unfinished business. */
function needsRevisionIn(rows: Array<{ currentStatus: string }>): number {
  return rows.filter((r) => r.currentStatus === 'needs_revision').length;
}

type NotStartedRow = {
  hospitalName: string;
  currentStatus: string;
  staffEdit: boolean;
  priorOverride: unknown;
};

/**
 * Not-started hospitals, by why. `kept`: someone chose Not started, in task
 * management or as an override here, and the sync keeps that, so re-syncing
 * can't move it. `open`: nothing has set a status, so a sync can.
 */
function notStartedIn(rows: ReadonlyArray<NotStartedRow>): { open: string[]; kept: string[] } {
  const open: string[] = [];
  const kept: string[] = [];
  for (const r of rows) {
    if (r.currentStatus !== 'not_started') continue;
    (r.staffEdit || r.priorOverride != null ? kept : open).push(r.hospitalName);
  }
  return { open, kept };
}

/**
 * Shown on a locked month the sync never settled. Without it the month simply
 * looked empty: hospitals appeared to have submitted nothing, with no clue on
 * screen that a lock — not the data — was the reason.
 *
 * Names the hospitals and splits them by cause. It used to call every one
 * "never synced" and give one fix, unlock, sync, apply, which can't move a
 * status someone set by hand: SOAR's September was unlocked, re-synced and
 * locked again on Nov 23, 2026 with St. Elizabeth still stuck.
 */
function FrozenNotice({ rows }: { rows: ReadonlyArray<NotStartedRow> }) {
  const { open, kept } = notStartedIn(rows);
  return (
    <div className="mt-2 rounded-xl bg-cpcqc-orange-dark/10 px-3 py-2 text-xs text-cpcqc-orange-dark">
      <strong>
        This month is finalized with {open.length + kept.length} of {rows.length} hospitals at Not
        started.
      </strong>
      {open.length > 0 && (
        <>
          <span className="mt-1 block">
            <strong>Never synced: {open.join(', ')}.</strong> Frozen showing “nothing submitted”, and
            the lock stops the sync correcting {open.length === 1 ? 'it' : 'them'}.
          </span>
          {/* Spelled out as steps because the prose version was read as
              "unlock, then finalize again" — the sync in the middle is the only
              step that actually changes anything, and skipping it re-locks the
              same frozen month. */}
          <span className="mt-1 block">
            To fix: <strong>1.</strong> Unlock month · <strong>2.</strong> Run the sync and click{' '}
            <strong>Apply</strong> · <strong>3.</strong> Finalize again. Unlocking on its own changes
            nothing — step 2 is what fills {open.length === 1 ? 'it' : 'them'} in.
          </span>
        </>
      )}
      {kept.length > 0 && (
        <span className="mt-1 block">
          <strong>Set by staff: {kept.join(', ')}.</strong> Someone chose Not started, so the sync
          keeps it and re-syncing won’t change it. If that’s wrong, change the hospital’s task
          directly. There’s no need to unlock the month for that.
        </span>
      )}
    </div>
  );
}

/** Per-month lock control shown in each period-group header. */
/**
 * Finalized periods are locked — the sync can't change them and there's nothing
 * to act on, so they're hidden by default to keep the live months in view.
 * Hidden, never dropped: staff still need to check what was finalized, and a
 * count that silently disappeared would look like data loss.
 */
function FinalizedToggle({
  hiddenCount,
  showing,
  onToggle,
}: {
  hiddenCount: number;
  showing: boolean;
  onToggle: () => void;
}) {
  if (hiddenCount === 0) return null;
  return (
    <button
      type="button"
      onClick={onToggle}
      className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-cpcqc-purple-dark/20 px-3 py-1 text-xs font-semibold text-cpcqc-purple-dark/70 transition hover:bg-cpcqc-purple/5"
    >
      {showing
        ? `Hide ${hiddenCount} finalized period${hiddenCount === 1 ? '' : 's'}`
        : `${hiddenCount} finalized period${hiddenCount === 1 ? '' : 's'} hidden — show`}
    </button>
  );
}

function FinalizeButton({
  program,
  period,
  finalized,
  unresolvedCount = 0,
  staffKeptCount = 0,
  needsRevisionCount = 0,
  totalCount = 0,
  onDone,
}: {
  program: 'SPARK' | 'NEST' | 'SOAR' | 'TTT';
  period: string;
  finalized: boolean;
  /** Tasks at Not started, whatever the reason. */
  unresolvedCount?: number;
  /** Of those, the ones someone set to Not started by hand; a sync keeps them. */
  staffKeptCount?: number;
  /** Tasks a PM has marked incomplete. Locking keeps them that way. */
  needsRevisionCount?: number;
  totalCount?: number;
  onDone: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  async function toggle() {
    // Finalizing stops the sync touching the month, so locking one that isn't
    // settled freezes those tasks as-is. A plain confirm was not enough here:
    // SOAR 2026-07 was locked through this dialog with 12 of 16 tasks not
    // started, which left twelve hospitals recorded as having submitted
    // nothing for July and put the month beyond the sync's reach. So an
    // unsettled month now costs a typed word; a settled one still costs a
    // click.
    let acknowledgeUnresolved = false;
    if (!finalized) {
      if (unresolvedCount > 0) {
        const neverSynced = unresolvedCount - staffKeptCount;
        const typed = window.prompt(
          `${unresolvedCount} of ${totalCount} hospitals in ${program} ${period} are at Not started.\n\n` +
            `Finalizing freezes them that way. Those hospitals will keep seeing "nothing ` +
            `submitted" for this month, and the sync cannot correct it while the month is locked.\n\n` +
            (neverSynced > 0
              ? `${neverSynced} ${neverSynced === 1 ? 'has' : 'have'} never been synced. If you have not ` +
                `already: close this, run the sync and click Apply, then finalize.\n\n`
              : '') +
            (staffKeptCount > 0
              ? `${staffKeptCount} ${staffKeptCount === 1 ? 'was' : 'were'} set to Not started by staff ` +
                `(marked "staff edit · kept" in the preview), and a sync won't change ` +
                `${staffKeptCount === 1 ? 'it' : 'them'}. If that's wrong, change the hospital's task.\n\n`
              : '') +
            `To lock the month as-is anyway, type FINALIZE.`,
        );
        if (typed?.trim().toUpperCase() !== 'FINALIZE') return;
        acknowledgeUnresolved = true;
      } else {
        // Name the needs-revision hospitals rather than staying silent about
        // them: they are the ones a PM most expects the lock to preserve.
        const kept =
          needsRevisionCount > 0
            ? `\n\n${needsRevisionCount} hospital${needsRevisionCount === 1 ? ' is' : 's are'} ` +
              `marked incomplete. Locking keeps that as the record for this month.`
            : '';
        if (
          !window.confirm(
            `Finalize ${program} ${period}?${kept}\n\nYou can unlock it again afterwards.`,
          )
        ) {
          return;
        }
      }
    }
    setBusy(true);
    try {
      const send = (acknowledgeEarlyData: boolean) =>
        apiFetch('/api/staff/imports/redcap/finalize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            program,
            period,
            finalize: !finalized,
            acknowledgeUnresolved,
            acknowledgeEarlyData,
          }),
        });
      let res = await send(false);
      if (!res.ok) {
        // The server refuses an unacknowledged lock and says why; show that
        // rather than a bare status code.
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string; details?: { reason?: string } };
        } | null;
        // Synced from data produced before the deadline day ended: a late
        // deadline-day submission may be missing. Said once; the PM decides.
        if (res.status === 409 && body?.error?.details?.reason === 'data_predates_deadline') {
          if (!window.confirm(`${body.error.message}\n\nLock the month anyway?`)) return;
          res = await send(true);
          if (!res.ok) {
            const retry = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
            throw new Error(retry?.error?.message ?? `Finalize failed (${res.status})`);
          }
        } else {
          throw new Error(body?.error?.message ?? `Finalize failed (${res.status})`);
        }
      }
      await onDone();
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void toggle()}
      className={`rounded-full px-3 py-1 text-xs font-bold uppercase tracking-wide disabled:opacity-50 ${
        finalized
          ? 'border border-slate-300 text-slate-600 hover:bg-slate-100'
          : 'bg-cpcqc-teal-dark text-white hover:bg-cpcqc-teal-dark/90'
      }`}
    >
      {busy ? '…' : finalized ? '🔓 Unlock month' : '🔒 Finalize month'}
    </button>
  );
}

function SparkRedcapSync() {
  const fromCha = useSyncSource() === 'cha';
  const [loading, setLoading] = useState<false | 'preview' | 'apply'>(false);
  const [result, setResult] = useState<SparkSyncResult | null>(null);
  const [showFinalized, setShowFinalized] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<OverrideMap>({});

  async function run(dryRun: boolean) {
    setLoading(dryRun ? 'preview' : 'apply');
    setError(null);
    try {
      const res = await apiFetch(`/api/staff/imports/redcap/spark?dryRun=${dryRun ? 'true' : 'false'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: dryRun
          ? undefined
          : JSON.stringify({
              overrides: buildOverridesPayload(result?.rows ?? [], overrides),
              // Apply the CHA file that was previewed, not whichever is newest now.
              snapshotId: result?.dataSource?.snapshotId ?? undefined,
            }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? `Sync failed (${res.status})`);
      }
      if (dryRun) setOverrides({}); // fresh preview clears prior edits
      setResult((await res.json()) as SparkSyncResult);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  const editable = result?.dryRun ?? false;
  const overrideCount = result ? buildOverridesPayload(result.rows, overrides).length : 0;
  const byQuarter = (result?.rows ?? []).reduce<Record<string, SparkSyncRow[]>>((acc, r) => {
    (acc[r.quarter] ??= []).push(r);
    return acc;
  }, {});

  // A period is finalized as a unit, so the first row answers for all of them.
  // Counts only what is actually hidden — a period frozen with unresolved
  // tasks stays on screen, so counting it here would make the toggle lie.
  const finalizedPeriodCount = (result?.quartersInScope ?? []).filter((k) => {
    const rs = byQuarter[k] ?? [];
    return rs.length > 0 && rs[0]?.finalized && unresolvedIn(rs) === 0;
  }).length;

  return (
    <section className="mt-10 border-t border-cpcqc-purple-dark/10 pt-8">
      <header className="mb-4">
        <h1 className="inline-flex items-center gap-2 font-rounded text-3xl font-extrabold text-cpcqc-purple-dark">
          <Database size={26} aria-hidden /> SPARK · {fromCha ? 'sync from CHA' : 'REDCap sync'}
        </h1>
        <p className="mt-1 max-w-2xl text-cpcqc-purple-dark/70">
          {fromCha
            ? "Build SPARK's quarterly status from the assessment file CHA produces from REDCap each night, and update each hospital's data-submission tasks."
            : 'Pull SPARK quarterly data straight from REDCap and update each hospital’s data-submission tasks — no spreadsheet needed.'}{' '}
          A submission counts only when it is{' '}
          <strong>complete and on time</strong>. In the preview you can <strong>override any
          status</strong> and add a rationale before applying; nothing is written until you apply.
        </p>
      </header>

      <div className="rounded-2xl bg-white p-6 shadow-card ring-1 ring-cpcqc-purple-dark/5">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={loading !== false}
            onClick={() => void run(true)}
            className="inline-flex items-center gap-2 rounded-full bg-cpcqc-purple px-5 py-2.5 font-rounded text-sm font-bold uppercase tracking-wide text-white shadow-sm hover:bg-cpcqc-purple/90 disabled:opacity-50"
          >
            <RefreshCw size={16} aria-hidden className={loading === 'preview' ? 'animate-spin' : ''} />
            {fromCha
              ? loading === 'preview'
                ? 'Reading CHA’s file…'
                : 'Preview from CHA’s file'
              : loading === 'preview'
                ? 'Pulling from REDCap…'
                : 'Preview from REDCap'}
          </button>

          {result && !result.dryRun ? (
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700">
              <CheckCircle2 size={16} aria-hidden /> Applied {result.counts.willChange} change
              {result.counts.willChange === 1 ? '' : 's'}.
            </span>
          ) : (
            result && (
              <button
                type="button"
                disabled={loading !== false}
                onClick={() => void run(false)}
                className="inline-flex items-center gap-2 rounded-full bg-cpcqc-pink px-5 py-2.5 font-rounded text-sm font-bold uppercase tracking-wide text-white shadow-sm hover:bg-cpcqc-pink/90 disabled:opacity-50"
              >
                <AlertTriangle size={16} aria-hidden />
                {loading === 'apply' ? 'Applying…' : 'Apply changes'}
              </button>
            )
          )}
          {result && result.dryRun && overrideCount > 0 && (
            <span className="text-xs font-semibold text-amber-700">
              {overrideCount} manual override{overrideCount === 1 ? '' : 's'} pending
            </span>
          )}
        </div>

        {error && (
          <div className="mt-4 rounded-xl bg-red-50 p-4 text-sm text-red-700 ring-1 ring-red-200">
            {error}
          </div>
        )}
      </div>

      {result && (
        <div className="mt-6 rounded-2xl bg-white p-6 shadow-card ring-1 ring-cpcqc-purple-dark/5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-rounded text-lg font-extrabold text-cpcqc-purple-dark">
              {result.dryRun ? 'Dry-run preview' : 'Applied'} · {result.programYear}
            </h2>
            <DataAsOf source={result.dataSource} recordsFetched={result.recordsFetched} fetchedAt={result.fetchedAt} />
          </div>

          <PreviewDownload program="SPARK" result={result} />
          <div className="mt-3 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Stat
              label={result.dryRun ? 'Will change' : 'Changed'}
              value={result.counts.willChange}
              tone={result.counts.willChange > 0 ? 'positive' : 'neutral'}
            />
            <Stat label="Counting" value={result.counts.counting} tone="positive" />
            <Stat label="Incomplete" value={result.counts.incomplete} tone="warn" />
            <Stat label="Late" value={result.counts.completeLate} tone="warn" />
            <Stat label="Not submitted" value={result.counts.notSubmitted} />
            <Stat
              label="Dup records"
              value={result.counts.duplicates}
              tone={result.counts.duplicates > 0 ? 'warn' : 'neutral'}
            />
          </div>

          {result.warnings.length > 0 && (
            <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4">
              <h3 className="flex items-center gap-1.5 font-rounded text-sm font-extrabold text-amber-800">
                <AlertTriangle size={14} aria-hidden /> {result.warnings.length} item
                {result.warnings.length === 1 ? '' : 's'} need attention
              </h3>
              <ul className="mt-2 space-y-1 text-xs text-amber-900/90">
                {result.warnings.map((w, i) => (
                  <li key={i}>• {w}</li>
                ))}
              </ul>
            </div>
          )}

          {(result.notes ?? []).length > 0 && (
            <div className="mt-5 rounded-xl border border-cpcqc-purple-dark/10 bg-cpcqc-cream/40 p-4">
              <h3 className="font-rounded text-sm font-extrabold text-cpcqc-purple-dark/70">
                Expected / informational
              </h3>
              <ul className="mt-2 space-y-1 text-xs text-cpcqc-purple-dark/70">
                {result.notes.map((n, i) => (
                  <li key={i}>• {n}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-5 space-y-6">
            {result.quartersInScope.map((q) => {
              const rows = byQuarter[q] ?? [];
              if (rows.length === 0) return null;
              const finalized = rows[0]?.finalized ?? false;
              const unresolvedCount = unresolvedIn(rows);
              // A month frozen mid-review is not signed off, and hiding it is
              // how SOAR's July went missing: locked with 12 of 16 tasks not
              // started, it vanished from the page that would have shown why.
              // Only settled months are hidden.
              if (finalized && !showFinalized && unresolvedCount === 0) return null;
              return (
                <div key={q}>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-rounded text-sm font-extrabold uppercase tracking-wide text-cpcqc-purple-dark">
                      {q}
                    </h3>
                    <FinalizeButton
                      program="SPARK"
                      period={q}
                      finalized={finalized}
                      unresolvedCount={unresolvedCount}
                      staffKeptCount={notStartedIn(rows).kept.length}
                      needsRevisionCount={needsRevisionIn(rows)}
                      totalCount={rows.length}
                      onDone={() => run(true)}
                    />
                  </div>
                  {finalized && unresolvedCount > 0 && (
                    <FrozenNotice rows={rows} />
                  )}
                  <div className="mt-2 overflow-x-auto rounded-xl border border-cpcqc-purple-dark/10">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-cpcqc-cream/40 text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark/70">
                        <tr>
                          <th className="px-3 py-2">Hospital</th>
                          <th className="px-3 py-2">System</th>
                          <th className="px-3 py-2">Status (override)</th>
                          <th className="px-3 py-2">Comments</th>
                          <th className="px-3 py-2">Submitted</th>
                          <th className="px-3 py-2">%</th>
                          <th className="px-3 py-2">Detail</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r) => {
                          const meta = CATEGORY_META[r.category];
                          const isOverridden =
                            (overrides[r.taskId]?.disposition ?? defaultDisposition(r)) !==
                            categoryToDisposition(r.category);
                          return (
                            <tr
                              key={`${r.dagCode}-${r.quarter}`}
                              className={`border-t border-cpcqc-purple-dark/10 ${
                                isOverridden ? 'bg-amber-50' : r.willChange ? 'bg-cpcqc-purple/5' : ''
                              }`}
                            >
                              <td className="px-3 py-2 font-semibold text-cpcqc-purple-dark">
                                {r.hospitalName}
                                {r.duplicateRecords && (
                                  <span className="ml-1 text-amber-600" title="Multiple competing REDCap records">
                                    ⚠
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2">
                                <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-bold ${meta.className}`}>
                                  {meta.label}
                                </span>
                              </td>
                              {r.finalized ? (
                                <LockedCells row={r} />
                              ) : (
                                <OverrideCells
                                  row={r}
                                  overrides={overrides}
                                  setOverrides={setOverrides}
                                  editable={editable}
                                />
                              )}
                              <SubmittedCell
                                submissionDate={r.submissionDate}
                                submitted={r.submitted}
                                onTime={r.onTime}
                                deadline={r.deadline}
                                daysFromDeadline={r.daysFromDeadline}
                              />
                              <td className="px-3 py-2 text-cpcqc-purple-dark/80">
                                {r.pctComplete === null ? '—' : `${r.pctComplete}%`}
                              </td>
                              <td className="px-3 py-2 text-xs text-cpcqc-purple-dark/70">{r.note}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })}
          </div>

          <FinalizedToggle
            hiddenCount={finalizedPeriodCount}
            showing={showFinalized}
            onToggle={() => setShowFinalized((v) => !v)}
          />
        </div>
      )}
    </section>
  );
}

// =====================================================================
// NEST · REDCap sync (monthly; two forms; strict completeness)
// =====================================================================

const NEST_CATEGORY_META: Record<NestSyncCategory, { label: string; className: string }> = {
  counting: { label: 'Counts', className: 'bg-emerald-100 text-emerald-800' },
  complete_nodate: { label: 'Counts (no date)', className: 'bg-emerald-100 text-emerald-800' },
  complete_late: { label: 'Late', className: 'bg-amber-100 text-amber-800' },
  incomplete: { label: 'Incomplete', className: 'bg-orange-100 text-orange-800' },
  not_submitted: { label: 'Not submitted', className: 'bg-red-100 text-red-700' },
  pending: { label: 'Pending', className: 'bg-slate-100 text-slate-600' },
};

/**
 * The "why incomplete" cell.
 *
 * Grouped by WHAT is missing, not by record: a PM needs to tell an abandoned
 * entry (one record missing many fields) from a scattered gap (many records
 * each missing one), and the record count per pattern carries that. Record
 * identifiers stay in REDCap, where the fix is made.
 */
function DetailCell({
  note,
  incompleteGroups,
}: {
  note: string;
  incompleteGroups?: Array<{
    form: string;
    records: number;
    fields: Array<{ field: string; label: string }>;
  }>;
}) {
  const groups = incompleteGroups ?? [];
  const affected = groups.reduce((n, g) => n + g.records, 0);
  return (
    <td className="px-3 py-2 text-xs text-cpcqc-purple-dark/70">
      <span>{note}</span>
      {groups.length > 0 && (
        <details className="mt-1">
          <summary className="cursor-pointer font-semibold text-cpcqc-purple hover:underline">
            Why incomplete — {affected} record{affected === 1 ? '' : 's'}
          </summary>
          <ul className="mt-1 space-y-1.5 border-l-2 border-cpcqc-purple/20 pl-2">
            {groups.map((g, i) => (
              <li key={`${g.form}-${i}`}>
                <span className="font-semibold text-cpcqc-purple-dark/80">
                  {g.records} record{g.records === 1 ? '' : 's'}
                </span>
                <span className="text-cpcqc-purple-dark/50"> · {g.form}</span>
                <ul className="mt-0.5 list-disc pl-4 text-cpcqc-purple-dark/60">
                  {g.fields.map((f) => (
                    <li key={f.field}>
                      {f.label} <code className="text-cpcqc-purple-dark/40">{f.field}</code>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-cpcqc-purple-dark/50">Open REDCap to see which records.</p>
        </details>
      )}
    </td>
  );
}

function NestRedcapSync() {
  const fromCha = useSyncSource() === 'cha';
  const [loading, setLoading] = useState<false | 'preview' | 'apply'>(false);
  const [result, setResult] = useState<NestSyncResult | null>(null);
  const [showFinalized, setShowFinalized] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<OverrideMap>({});

  async function run(dryRun: boolean) {
    setLoading(dryRun ? 'preview' : 'apply');
    setError(null);
    try {
      const res = await apiFetch(`/api/staff/imports/redcap/nest?dryRun=${dryRun ? 'true' : 'false'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: dryRun
          ? undefined
          : JSON.stringify({
              overrides: buildOverridesPayload(result?.rows ?? [], overrides),
              // Apply the CHA file that was previewed, not whichever is newest now.
              snapshotId: result?.dataSource?.snapshotId ?? undefined,
            }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? `Sync failed (${res.status})`);
      }
      if (dryRun) setOverrides({});
      setResult((await res.json()) as NestSyncResult);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  const editable = result?.dryRun ?? false;
  const overrideCount = result ? buildOverridesPayload(result.rows, overrides).length : 0;
  const byPeriod = (result?.rows ?? []).reduce<Record<string, NestSyncRow[]>>((acc, r) => {
    (acc[r.period] ??= []).push(r);
    return acc;
  }, {});

  // A period is finalized as a unit, so the first row answers for all of them.
  // Counts only what is actually hidden — a period frozen with unresolved
  // tasks stays on screen, so counting it here would make the toggle lie.
  const finalizedPeriodCount = (result?.periodsInScope ?? []).filter((k) => {
    const rs = byPeriod[k] ?? [];
    return rs.length > 0 && rs[0]?.finalized && unresolvedIn(rs) === 0;
  }).length;

  return (
    <section className="mt-10 border-t border-cpcqc-purple-dark/10 pt-8">
      <header className="mb-4">
        <h1 className="inline-flex items-center gap-2 font-rounded text-3xl font-extrabold text-cpcqc-purple-dark">
          <Database size={26} aria-hidden /> NEST · {fromCha ? 'sync from CHA' : 'REDCap sync'}
        </h1>
        <p className="mt-1 max-w-2xl text-cpcqc-purple-dark/70">
          {fromCha
            ? "Build NEST's monthly status (safe-sleep audit + chart reviews) from the assessment file CHA produces from REDCap each night."
            : 'Pull NEST monthly data (safe-sleep audit + chart reviews) straight from REDCap.'}{' '}
          A month counts only when <strong>both forms are submitted, every row is complete, and it&rsquo;s on
          time</strong>. In the preview you can <strong>override any status</strong> and add a
          rationale before applying; nothing is written until you apply.
        </p>
      </header>

      <div className="rounded-2xl bg-white p-6 shadow-card ring-1 ring-cpcqc-purple-dark/5">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={loading !== false}
            onClick={() => void run(true)}
            className="inline-flex items-center gap-2 rounded-full bg-cpcqc-purple px-5 py-2.5 font-rounded text-sm font-bold uppercase tracking-wide text-white shadow-sm hover:bg-cpcqc-purple/90 disabled:opacity-50"
          >
            <RefreshCw size={16} aria-hidden className={loading === 'preview' ? 'animate-spin' : ''} />
            {fromCha
              ? loading === 'preview'
                ? 'Reading CHA’s file…'
                : 'Preview from CHA’s file'
              : loading === 'preview'
                ? 'Pulling from REDCap…'
                : 'Preview from REDCap'}
          </button>

          {result && !result.dryRun ? (
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700">
              <CheckCircle2 size={16} aria-hidden /> Applied {result.counts.willChange} change
              {result.counts.willChange === 1 ? '' : 's'}.
            </span>
          ) : (
            result && (
              <button
                type="button"
                disabled={loading !== false}
                onClick={() => void run(false)}
                className="inline-flex items-center gap-2 rounded-full bg-cpcqc-pink px-5 py-2.5 font-rounded text-sm font-bold uppercase tracking-wide text-white shadow-sm hover:bg-cpcqc-pink/90 disabled:opacity-50"
              >
                <AlertTriangle size={16} aria-hidden />
                {loading === 'apply' ? 'Applying…' : 'Apply changes'}
              </button>
            )
          )}
          {result && result.dryRun && overrideCount > 0 && (
            <span className="text-xs font-semibold text-amber-700">
              {overrideCount} manual override{overrideCount === 1 ? '' : 's'} pending
            </span>
          )}
        </div>

        {error && (
          <div className="mt-4 rounded-xl bg-red-50 p-4 text-sm text-red-700 ring-1 ring-red-200">
            {error}
          </div>
        )}
      </div>

      {result && (
        <div className="mt-6 rounded-2xl bg-white p-6 shadow-card ring-1 ring-cpcqc-purple-dark/5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-rounded text-lg font-extrabold text-cpcqc-purple-dark">
              {result.dryRun ? 'Dry-run preview' : 'Applied'} · {result.programYear}
            </h2>
            <DataAsOf source={result.dataSource} recordsFetched={result.recordsFetched} fetchedAt={result.fetchedAt} />
          </div>

          <PreviewDownload program="NEST" result={result} />
          <div className="mt-3 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Stat
              label={result.dryRun ? 'Will change' : 'Changed'}
              value={result.counts.willChange}
              tone={result.counts.willChange > 0 ? 'positive' : 'neutral'}
            />
            <Stat label="Counting" value={result.counts.counting} tone="positive" />
            <Stat label="Incomplete" value={result.counts.incomplete} tone="warn" />
            <Stat label="Late" value={result.counts.completeLate} tone="warn" />
            <Stat label="Not submitted" value={result.counts.notSubmitted} />
            <Stat label="Pending" value={result.counts.pending} />
          </div>

          {result.warnings.length > 0 && (
            <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4">
              <h3 className="flex items-center gap-1.5 font-rounded text-sm font-extrabold text-amber-800">
                <AlertTriangle size={14} aria-hidden /> {result.warnings.length} item
                {result.warnings.length === 1 ? '' : 's'} need attention
              </h3>
              <ul className="mt-2 space-y-1 text-xs text-amber-900/90">
                {result.warnings.map((w, i) => (
                  <li key={i}>• {w}</li>
                ))}
              </ul>
            </div>
          )}

          {(result.notes ?? []).length > 0 && (
            <div className="mt-5 rounded-xl border border-cpcqc-purple-dark/10 bg-cpcqc-cream/40 p-4">
              <h3 className="font-rounded text-sm font-extrabold text-cpcqc-purple-dark/70">
                Expected / informational
              </h3>
              <ul className="mt-2 space-y-1 text-xs text-cpcqc-purple-dark/70">
                {result.notes.map((n, i) => (
                  <li key={i}>• {n}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-5 space-y-6">
            {result.periodsInScope.map((p) => {
              const rows = byPeriod[p] ?? [];
              if (rows.length === 0) return null;
              const finalized = rows[0]?.finalized ?? false;
              const unresolvedCount = unresolvedIn(rows);
              // A month frozen mid-review is not signed off, and hiding it is
              // how SOAR's July went missing: locked with 12 of 16 tasks not
              // started, it vanished from the page that would have shown why.
              // Only settled months are hidden.
              if (finalized && !showFinalized && unresolvedCount === 0) return null;
              return (
                <div key={p}>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-rounded text-sm font-extrabold uppercase tracking-wide text-cpcqc-purple-dark">
                      {p}
                    </h3>
                    <FinalizeButton
                      program="NEST"
                      period={p}
                      finalized={finalized}
                      unresolvedCount={unresolvedCount}
                      staffKeptCount={notStartedIn(rows).kept.length}
                      needsRevisionCount={needsRevisionIn(rows)}
                      totalCount={rows.length}
                      onDone={() => run(true)}
                    />
                  </div>
                  {finalized && unresolvedCount > 0 && (
                    <FrozenNotice rows={rows} />
                  )}
                  <div className="mt-2 overflow-x-auto rounded-xl border border-cpcqc-purple-dark/10">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-cpcqc-cream/40 text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark/70">
                        <tr>
                          <th className="px-3 py-2">Hospital</th>
                          <th className="px-3 py-2">System</th>
                          <th className="px-3 py-2">Status (override)</th>
                          <th className="px-3 py-2">Comments</th>
                          <th className="px-3 py-2">SSP</th>
                          <th className="px-3 py-2">Chart</th>
                          <th className="px-3 py-2">Submitted</th>
                          <th className="px-3 py-2">Detail</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r) => {
                          const meta = NEST_CATEGORY_META[r.category];
                          const isOverridden =
                            (overrides[r.taskId]?.disposition ?? defaultDisposition(r)) !==
                            categoryToDisposition(r.category);
                          return (
                            <tr
                              key={`${r.dagCode}-${r.period}`}
                              className={`border-t border-cpcqc-purple-dark/10 ${
                                isOverridden ? 'bg-amber-50' : r.willChange ? 'bg-cpcqc-purple/5' : ''
                              }`}
                            >
                              <td className="px-3 py-2 font-semibold text-cpcqc-purple-dark">
                                {r.hospitalName}
                              </td>
                              <td className="px-3 py-2">
                                <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-bold ${meta.className}`}>
                                  {meta.label}
                                </span>
                              </td>
                              {r.finalized ? (
                                <LockedCells row={r} />
                              ) : (
                                <OverrideCells
                                  row={r}
                                  overrides={overrides}
                                  setOverrides={setOverrides}
                                  editable={editable}
                                />
                              )}
                              <td className="px-3 py-2 text-cpcqc-purple-dark/80">
                                {r.sspSubmitted ? `${r.sspComplete}/${r.sspRows}` : '—'}
                              </td>
                              <td className="px-3 py-2 text-cpcqc-purple-dark/80">
                                {r.chartSubmitted ? `${r.chartComplete}/${r.chartRows}` : '—'}
                              </td>
                              <SubmittedCell
                                submissionDate={r.submissionDate}
                                submitted={r.sspSubmitted || r.chartSubmitted}
                                onTime={r.onTime}
                                deadline={r.deadline}
                                daysFromDeadline={r.daysFromDeadline}
                              />
                              <DetailCell note={r.note} incompleteGroups={r.incompleteGroups} />
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })}
          </div>

          <FinalizedToggle
            hiddenCount={finalizedPeriodCount}
            showing={showFinalized}
            onToggle={() => setShowFinalized((v) => !v)}
          />
        </div>
      )}
    </section>
  );
}

// =====================================================================
// SOAR · REDCap sync (monthly; patient-level NTSV + No-NTSV attestation)
// =====================================================================

const SOAR_CATEGORY_META: Record<SoarSyncCategory, { label: string; className: string }> = {
  counting: { label: 'Counts', className: 'bg-emerald-100 text-emerald-800' },
  complete_nodate: { label: 'Counts (no date)', className: 'bg-emerald-100 text-emerald-800' },
  complete_late: { label: 'Late', className: 'bg-amber-100 text-amber-800' },
  incomplete: { label: 'Incomplete', className: 'bg-orange-100 text-orange-800' },
  not_submitted: { label: 'Not submitted', className: 'bg-red-100 text-red-700' },
  pending: { label: 'Pending', className: 'bg-slate-100 text-slate-600' },
};

function SoarRedcapSync() {
  const fromCha = useSyncSource() === 'cha';
  const [loading, setLoading] = useState<false | 'preview' | 'apply'>(false);
  const [result, setResult] = useState<SoarSyncResult | null>(null);
  const [showFinalized, setShowFinalized] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<OverrideMap>({});

  async function run(dryRun: boolean) {
    setLoading(dryRun ? 'preview' : 'apply');
    setError(null);
    try {
      const res = await apiFetch(`/api/staff/imports/redcap/soar?dryRun=${dryRun ? 'true' : 'false'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: dryRun
          ? undefined
          : JSON.stringify({
              overrides: buildOverridesPayload(result?.rows ?? [], overrides),
              // Apply the CHA file that was previewed, not whichever is newest now.
              snapshotId: result?.dataSource?.snapshotId ?? undefined,
            }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? `Sync failed (${res.status})`);
      }
      if (dryRun) setOverrides({});
      setResult((await res.json()) as SoarSyncResult);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  const editable = result?.dryRun ?? false;
  const overrideCount = result ? buildOverridesPayload(result.rows, overrides).length : 0;
  const byPeriod = (result?.rows ?? []).reduce<Record<string, SoarSyncRow[]>>((acc, r) => {
    (acc[r.period] ??= []).push(r);
    return acc;
  }, {});

  // A period is finalized as a unit, so the first row answers for all of them.
  // Counts only what is actually hidden — a period frozen with unresolved
  // tasks stays on screen, so counting it here would make the toggle lie.
  const finalizedPeriodCount = (result?.periodsInScope ?? []).filter((k) => {
    const rs = byPeriod[k] ?? [];
    return rs.length > 0 && rs[0]?.finalized && unresolvedIn(rs) === 0;
  }).length;

  return (
    <section className="mt-10 border-t border-cpcqc-purple-dark/10 pt-8">
      <header className="mb-4">
        <h1 className="inline-flex items-center gap-2 font-rounded text-3xl font-extrabold text-cpcqc-purple-dark">
          <Database size={26} aria-hidden /> SOAR · {fromCha ? 'sync from CHA' : 'REDCap sync'}
        </h1>
        <p className="mt-1 max-w-2xl text-cpcqc-purple-dark/70">
          {fromCha
            ? "Build SOAR's monthly status from the assessment file CHA produces from REDCap each night. "
            : 'Pull SOAR monthly NTSV cesarean data straight from REDCap. '}
          A month counts when{' '}
          <strong>every NTSV case is complete and on time</strong> — or when the hospital files a{' '}
          <strong>zero-case attestation</strong> (No-NTSV). On time is judged on the{' '}
          <strong>first case entered</strong> for the month; when cases came in on different
          days, the last entry date shows beneath it. In the preview you can{' '}
          <strong>override any status</strong> and add a rationale before applying; nothing is
          written until you apply.
        </p>
      </header>

      <div className="rounded-2xl bg-white p-6 shadow-card ring-1 ring-cpcqc-purple-dark/5">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={loading !== false}
            onClick={() => void run(true)}
            className="inline-flex items-center gap-2 rounded-full bg-cpcqc-purple px-5 py-2.5 font-rounded text-sm font-bold uppercase tracking-wide text-white shadow-sm hover:bg-cpcqc-purple/90 disabled:opacity-50"
          >
            <RefreshCw size={16} aria-hidden className={loading === 'preview' ? 'animate-spin' : ''} />
            {fromCha
              ? loading === 'preview'
                ? 'Reading CHA’s file…'
                : 'Preview from CHA’s file'
              : loading === 'preview'
                ? 'Pulling from REDCap…'
                : 'Preview from REDCap'}
          </button>

          {result && !result.dryRun ? (
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700">
              <CheckCircle2 size={16} aria-hidden /> Applied {result.counts.willChange} change
              {result.counts.willChange === 1 ? '' : 's'}.
            </span>
          ) : (
            result && (
              <button
                type="button"
                disabled={loading !== false}
                onClick={() => void run(false)}
                className="inline-flex items-center gap-2 rounded-full bg-cpcqc-pink px-5 py-2.5 font-rounded text-sm font-bold uppercase tracking-wide text-white shadow-sm hover:bg-cpcqc-pink/90 disabled:opacity-50"
              >
                <AlertTriangle size={16} aria-hidden />
                {loading === 'apply' ? 'Applying…' : 'Apply changes'}
              </button>
            )
          )}
          {result && result.dryRun && overrideCount > 0 && (
            <span className="text-xs font-semibold text-amber-700">
              {overrideCount} manual override{overrideCount === 1 ? '' : 's'} pending
            </span>
          )}
        </div>

        {error && (
          <div className="mt-4 rounded-xl bg-red-50 p-4 text-sm text-red-700 ring-1 ring-red-200">
            {error}
          </div>
        )}
      </div>

      {result && (
        <div className="mt-6 rounded-2xl bg-white p-6 shadow-card ring-1 ring-cpcqc-purple-dark/5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-rounded text-lg font-extrabold text-cpcqc-purple-dark">
              {result.dryRun ? 'Dry-run preview' : 'Applied'} · {result.programYear}
            </h2>
            <DataAsOf source={result.dataSource} recordsFetched={result.recordsFetched} fetchedAt={result.fetchedAt} />
          </div>

          <PreviewDownload program="SOAR" result={result} />
          <div className="mt-3 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Stat
              label={result.dryRun ? 'Will change' : 'Changed'}
              value={result.counts.willChange}
              tone={result.counts.willChange > 0 ? 'positive' : 'neutral'}
            />
            <Stat label="Counting" value={result.counts.counting} tone="positive" />
            <Stat label="Incomplete" value={result.counts.incomplete} tone="warn" />
            <Stat label="Late" value={result.counts.completeLate} tone="warn" />
            <Stat label="Not submitted" value={result.counts.notSubmitted} />
            <Stat label="Pending" value={result.counts.pending} />
          </div>

          {result.warnings.length > 0 && (
            <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4">
              <h3 className="flex items-center gap-1.5 font-rounded text-sm font-extrabold text-amber-800">
                <AlertTriangle size={14} aria-hidden /> {result.warnings.length} item
                {result.warnings.length === 1 ? '' : 's'} need attention
              </h3>
              <ul className="mt-2 space-y-1 text-xs text-amber-900/90">
                {result.warnings.map((w, i) => (
                  <li key={i}>• {w}</li>
                ))}
              </ul>
            </div>
          )}

          {result.notes.length > 0 && (
            <div className="mt-5 rounded-xl border border-cpcqc-purple-dark/10 bg-cpcqc-cream/40 p-4">
              <h3 className="font-rounded text-sm font-extrabold text-cpcqc-purple-dark/70">
                Expected / informational
              </h3>
              <ul className="mt-2 space-y-1 text-xs text-cpcqc-purple-dark/70">
                {result.notes.map((n, i) => (
                  <li key={i}>• {n}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-5 space-y-6">
            {result.periodsInScope.map((p) => {
              const rows = byPeriod[p] ?? [];
              if (rows.length === 0) return null;
              const finalized = rows[0]?.finalized ?? false;
              const unresolvedCount = unresolvedIn(rows);
              // A month frozen mid-review is not signed off, and hiding it is
              // how SOAR's July went missing: locked with 12 of 16 tasks not
              // started, it vanished from the page that would have shown why.
              // Only settled months are hidden.
              if (finalized && !showFinalized && unresolvedCount === 0) return null;
              return (
                <div key={p}>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-rounded text-sm font-extrabold uppercase tracking-wide text-cpcqc-purple-dark">
                      {p}
                    </h3>
                    <FinalizeButton
                      program="SOAR"
                      period={p}
                      finalized={finalized}
                      unresolvedCount={unresolvedCount}
                      staffKeptCount={notStartedIn(rows).kept.length}
                      needsRevisionCount={needsRevisionIn(rows)}
                      totalCount={rows.length}
                      onDone={() => run(true)}
                    />
                  </div>
                  {finalized && unresolvedCount > 0 && (
                    <FrozenNotice rows={rows} />
                  )}
                  <div className="mt-2 overflow-x-auto rounded-xl border border-cpcqc-purple-dark/10">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-cpcqc-cream/40 text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark/70">
                        <tr>
                          <th className="px-3 py-2">Hospital</th>
                          <th className="px-3 py-2">System</th>
                          <th className="px-3 py-2">Status (override)</th>
                          <th className="px-3 py-2">Comments</th>
                          <th className="px-3 py-2">NTSV cases</th>
                          <th className="px-3 py-2">Submitted</th>
                          <th className="px-3 py-2">Detail</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r) => {
                          const meta = SOAR_CATEGORY_META[r.category];
                          const isOverridden =
                            (overrides[r.taskId]?.disposition ?? defaultDisposition(r)) !==
                            categoryToDisposition(r.category);
                          return (
                            <tr
                              key={`${r.dagCode}-${r.period}`}
                              className={`border-t border-cpcqc-purple-dark/10 ${
                                isOverridden ? 'bg-amber-50' : r.willChange ? 'bg-cpcqc-purple/5' : ''
                              }`}
                            >
                              <td className="px-3 py-2 font-semibold text-cpcqc-purple-dark">
                                {r.hospitalName}
                              </td>
                              <td className="px-3 py-2">
                                <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-bold ${meta.className}`}>
                                  {meta.label}
                                </span>
                              </td>
                              {r.finalized ? (
                                <LockedCells row={r} />
                              ) : (
                                <OverrideCells
                                  row={r}
                                  overrides={overrides}
                                  setOverrides={setOverrides}
                                  editable={editable}
                                />
                              )}
                              <td className="px-3 py-2 text-cpcqc-purple-dark/80">
                                {r.ntsvSubmitted
                                  ? `${r.ntsvComplete}/${r.ntsvRows}`
                                  : r.noNtsvSubmitted
                                    ? '0 (attested)'
                                    : '—'}
                              </td>
                              <SubmittedCell
                                submissionDate={r.submissionDate}
                                lastDate={r.lastSubmissionDate}
                                submitted={r.ntsvSubmitted || r.noNtsvSubmitted}
                                onTime={r.onTime}
                                deadline={r.deadline}
                                daysFromDeadline={r.daysFromDeadline}
                              />
                              <DetailCell note={r.note} incompleteGroups={r.incompleteGroups} />
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })}
          </div>

          <FinalizedToggle
            hiddenCount={finalizedPeriodCount}
            showing={showFinalized}
            onToggle={() => setShowFinalized((v) => !v)}
          />
        </div>
      )}
    </section>
  );
}

// =====================================================================
// TtT · REDCap sync (TWO projects, cross-linked on CHA_ID)
// =====================================================================

const TTT_CATEGORY_META: Record<TttSyncCategory, { label: string; className: string }> = {
  pre_criteria: { label: 'Pre-criteria · not scored', className: 'bg-slate-100 text-slate-600' },
  counting: { label: 'Counts', className: 'bg-emerald-100 text-emerald-800' },
  below_ideal: { label: 'Counts · below ideal', className: 'bg-emerald-50 text-emerald-700' },
  complete_nodate: { label: 'Counts (no date)', className: 'bg-emerald-100 text-emerald-800' },
  complete_late: { label: 'Late', className: 'bg-amber-100 text-amber-800' },
  incomplete: { label: 'Incomplete', className: 'bg-orange-100 text-orange-800' },
  not_submitted: { label: 'Not submitted', className: 'bg-red-100 text-red-700' },
  pending: { label: 'Pending', className: 'bg-slate-100 text-slate-600' },
};

function TttRedcapSync() {
  const fromCha = useSyncSource() === 'cha';
  const [loading, setLoading] = useState<false | 'preview' | 'apply'>(false);
  const [result, setResult] = useState<TttSyncResult | null>(null);
  const [showFinalized, setShowFinalized] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<OverrideMap>({});

  async function run(dryRun: boolean) {
    setLoading(dryRun ? 'preview' : 'apply');
    setError(null);
    try {
      const res = await apiFetch(`/api/staff/imports/redcap/ttt?dryRun=${dryRun ? 'true' : 'false'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: dryRun
          ? undefined
          : JSON.stringify({
              overrides: buildOverridesPayload(result?.rows ?? [], overrides),
              // Apply the CHA file that was previewed, not whichever is newest now.
              snapshotId: result?.dataSource?.snapshotId ?? undefined,
            }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? `Sync failed (${res.status})`);
      }
      if (dryRun) setOverrides({});
      setResult((await res.json()) as TttSyncResult);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  const editable = result?.dryRun ?? false;
  const overrideCount = result ? buildOverridesPayload(result.rows, overrides).length : 0;
  const byPeriod = (result?.rows ?? []).reduce<Record<string, TttSyncRow[]>>((acc, r) => {
    (acc[r.period] ??= []).push(r);
    return acc;
  }, {});

  // A period is finalized as a unit, so the first row answers for all of them.
  // Counts only what is actually hidden — a period frozen with unresolved
  // tasks stays on screen, so counting it here would make the toggle lie.
  const finalizedPeriodCount = (result?.periodsInScope ?? []).filter((k) => {
    const rs = byPeriod[k] ?? [];
    return rs.length > 0 && rs[0]?.finalized && unresolvedIn(rs) === 0;
  }).length;

  return (
    <section className="mt-10 border-t border-cpcqc-purple-dark/10 pt-8">
      <header className="mb-4">
        <h1 className="inline-flex items-center gap-2 font-rounded text-3xl font-extrabold text-cpcqc-purple-dark">
          <Database size={26} aria-hidden /> TtT · {fromCha ? 'sync from CHA' : 'REDCap sync'}
        </h1>
        <p className="mt-1 max-w-2xl text-cpcqc-purple-dark/70">
          {fromCha
            ? "Build TtT's monthly status from the assessment file CHA produces each night from the monthly hospital form and the patient-level forms, which CHA counts — none are read here. "
            : 'Turning the Tide spans two REDCap projects — the monthly hospital form and the patient-level form — joined on CHA_ID. '}
          A month counts when the report is complete, on time, and{' '}
          <strong>each positive SUD screen has a patient form</strong> (the floor is at least one;
          falling short of one-per-positive is flagged but still counts). Override any status with a
          rationale before applying; nothing is written until you apply.
        </p>
      </header>

      <div className="rounded-2xl bg-white p-6 shadow-card ring-1 ring-cpcqc-purple-dark/5">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={loading !== false}
            onClick={() => void run(true)}
            className="inline-flex items-center gap-2 rounded-full bg-cpcqc-purple px-5 py-2.5 font-rounded text-sm font-bold uppercase tracking-wide text-white shadow-sm hover:bg-cpcqc-purple/90 disabled:opacity-50"
          >
            <RefreshCw size={16} aria-hidden className={loading === 'preview' ? 'animate-spin' : ''} />
            {fromCha
              ? loading === 'preview'
                ? 'Reading CHA’s file…'
                : 'Preview from CHA’s file'
              : loading === 'preview'
                ? 'Pulling both projects…'
                : 'Preview from REDCap'}
          </button>

          {result && !result.dryRun ? (
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700">
              <CheckCircle2 size={16} aria-hidden /> Applied {result.counts.willChange} change
              {result.counts.willChange === 1 ? '' : 's'}.
            </span>
          ) : (
            result && (
              <button
                type="button"
                disabled={loading !== false}
                onClick={() => void run(false)}
                className="inline-flex items-center gap-2 rounded-full bg-cpcqc-pink px-5 py-2.5 font-rounded text-sm font-bold uppercase tracking-wide text-white shadow-sm hover:bg-cpcqc-pink/90 disabled:opacity-50"
              >
                <AlertTriangle size={16} aria-hidden />
                {loading === 'apply' ? 'Applying…' : 'Apply changes'}
              </button>
            )
          )}
          {result && result.dryRun && overrideCount > 0 && (
            <span className="text-xs font-semibold text-amber-700">
              {overrideCount} manual override{overrideCount === 1 ? '' : 's'} pending
            </span>
          )}
        </div>

        {error && (
          <div className="mt-4 rounded-xl bg-red-50 p-4 text-sm text-red-700 ring-1 ring-red-200">{error}</div>
        )}
      </div>

      {result && (
        <div className="mt-6 rounded-2xl bg-white p-6 shadow-card ring-1 ring-cpcqc-purple-dark/5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-rounded text-lg font-extrabold text-cpcqc-purple-dark">
              {result.dryRun ? 'Dry-run preview' : 'Applied'} · {result.programYear}
            </h2>
            {result.dataSource?.kind === 'cha' ? (
              <DataAsOf source={result.dataSource} recordsFetched={result.recordsFetched} fetchedAt={result.fetchedAt} />
            ) : (
              <span className="text-xs text-cpcqc-purple-dark/60">
                {result.hospitalRecords} hospital · {result.patientRecords} patient rows ·{' '}
                {result.requiredFieldCount} required fields · eligibility={result.eligibilityMode} · pulled{' '}
                {new Date(result.fetchedAt).toLocaleString()}
              </span>
            )}
          </div>

          <PreviewDownload program="TTT" result={result} />
          <div className="mt-3 grid gap-3 sm:grid-cols-3 lg:grid-cols-7">
            <Stat
              label={result.dryRun ? 'Will change' : 'Changed'}
              value={result.counts.willChange}
              tone={result.counts.willChange > 0 ? 'positive' : 'neutral'}
            />
            <Stat label="Pre-criteria" value={result.counts.preCriteria} />
            <Stat label="Counting" value={result.counts.counting} tone="positive" />
            <Stat label="Below ideal" value={result.counts.belowIdeal} />
            <Stat label="Late" value={result.counts.completeLate} tone="warn" />
            <Stat label="Incomplete" value={result.counts.incomplete} tone="warn" />
            <Stat
              label="Linkage gaps"
              value={result.counts.linkageGaps}
              tone={result.counts.linkageGaps > 0 ? 'warn' : 'neutral'}
            />
          </div>

          {result.warnings.length > 0 && (
            <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4">
              <h3 className="flex items-center gap-1.5 font-rounded text-sm font-extrabold text-amber-800">
                <AlertTriangle size={14} aria-hidden /> {result.warnings.length} item
                {result.warnings.length === 1 ? '' : 's'} need attention
              </h3>
              <ul className="mt-2 space-y-1 text-xs text-amber-900/90">
                {result.warnings.map((w, i) => (
                  <li key={i}>• {w}</li>
                ))}
              </ul>
            </div>
          )}

          {result.notes.length > 0 && (
            <div className="mt-5 rounded-xl border border-cpcqc-purple-dark/10 bg-cpcqc-cream/40 p-4">
              <h3 className="font-rounded text-sm font-extrabold text-cpcqc-purple-dark/70">
                Expected / informational
              </h3>
              <ul className="mt-2 space-y-1 text-xs text-cpcqc-purple-dark/70">
                {result.notes.map((n, i) => (
                  <li key={i}>• {n}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-5 space-y-6">
            {result.periodsInScope.map((p) => {
              const rows = byPeriod[p] ?? [];
              if (rows.length === 0) return null;
              const finalized = rows[0]?.finalized ?? false;
              const unresolvedCount = unresolvedIn(rows);
              // A month frozen mid-review is not signed off, and hiding it is
              // how SOAR's July went missing: locked with 12 of 16 tasks not
              // started, it vanished from the page that would have shown why.
              // Only settled months are hidden.
              if (finalized && !showFinalized && unresolvedCount === 0) return null;
              return (
                <div key={p}>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-rounded text-sm font-extrabold uppercase tracking-wide text-cpcqc-purple-dark">
                      {p}
                    </h3>
                    <FinalizeButton
                      program="TTT"
                      period={p}
                      finalized={finalized}
                      unresolvedCount={unresolvedCount}
                      staffKeptCount={notStartedIn(rows).kept.length}
                      needsRevisionCount={needsRevisionIn(rows)}
                      totalCount={rows.length}
                      onDone={() => run(true)}
                    />
                  </div>
                  {finalized && unresolvedCount > 0 && (
                    <FrozenNotice rows={rows} />
                  )}
                  <div className="mt-2 overflow-x-auto rounded-xl border border-cpcqc-purple-dark/10">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-cpcqc-cream/40 text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark/70">
                        <tr>
                          <th className="px-3 py-2">Hospital</th>
                          <th className="px-3 py-2">System</th>
                          <th className="px-3 py-2">Status (override)</th>
                          <th className="px-3 py-2">Comments</th>
                          <th className="px-3 py-2">+ Screens</th>
                          <th className="px-3 py-2">Patient forms</th>
                          <th className="px-3 py-2">Submitted</th>
                          <th className="px-3 py-2">Detail</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r) => {
                          const meta = TTT_CATEGORY_META[r.category];
                          const isOverridden =
                            (overrides[r.taskId]?.disposition ?? defaultDisposition(r)) !==
                            categoryToDisposition(r.category);
                          const floorFailed = r.submitted && !r.linkageFloor;
                          return (
                            <tr
                              key={`${r.chaId}-${r.period}`}
                              className={`border-t border-cpcqc-purple-dark/10 ${
                                isOverridden ? 'bg-amber-50' : r.willChange ? 'bg-cpcqc-purple/5' : ''
                              }`}
                            >
                              <td className="px-3 py-2 font-semibold text-cpcqc-purple-dark">
                                {r.hospitalName}
                              </td>
                              <td className="px-3 py-2">
                                <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-bold ${meta.className}`}>
                                  {meta.label}
                                </span>
                              </td>
                              {r.finalized ? (
                                <LockedCells row={r} />
                              ) : r.category === 'pre_criteria' ? (
                                <PreCriteriaCells row={r} />
                              ) : (
                                <OverrideCells
                                  row={r}
                                  overrides={overrides}
                                  setOverrides={setOverrides}
                                  editable={editable}
                                />
                              )}
                              <td className="px-3 py-2 text-cpcqc-purple-dark/80">{r.positiveScreens}</td>
                              <td className="px-3 py-2 text-cpcqc-purple-dark/80">
                                {r.patientForms}
                                {floorFailed && (
                                  <span className="ml-1 font-bold text-red-600" title="Positive screens but no eligible patient form">
                                    ⚠
                                  </span>
                                )}
                                {!floorFailed && r.shortfall > 0 && (
                                  <span className="ml-1 text-[10px] font-semibold uppercase tracking-wide text-amber-700">
                                    short {r.shortfall}
                                  </span>
                                )}
                              </td>
                              {/* TTT carries no daysFromDeadline; the cell derives it. */}
                              <SubmittedCell
                                submissionDate={r.submissionDate}
                                submitted={r.submitted}
                                onTime={r.onTime}
                                deadline={r.deadline}
                              />
                              <td className="px-3 py-2 text-xs text-cpcqc-purple-dark/70">{r.note}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })}
          </div>

          <FinalizedToggle
            hiddenCount={finalizedPeriodCount}
            showing={showFinalized}
            onToggle={() => setShowFinalized((v) => !v)}
          />
        </div>
      )}
    </section>
  );
}
