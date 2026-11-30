'use client';

/**
 * The HRA submission checklist, on an initiative's staff page: every enrolled hospital's
 * readiness assessment for one quarter, so a PM records the quarter in one
 * pass with REDCap open beside it, instead of opening each hospital's task.
 *
 * Choices are the task editor's own (on time, late, not submitted, reset), and
 * the server saves each row through the same function as Manage task, so the
 * result is identical. Nothing is saved until Save; leaving the page with
 * unsaved choices asks first.
 *
 * HRAs come due twice a year (Q1 and Q4), so the card is collapsed to a
 * one-line summary most of the year and opens by itself while a quarter is
 * in season (see openByDefault). A PM's own open or close is remembered in
 * this browser for that quarter only, so the next quarter opens again.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import clsx from 'clsx';
import { ChevronDown, ChevronRight, ClipboardCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { fmtDate } from '@/lib/format';
import { TaskStatusPill } from '@/components/status-pill';
import type { HraChecklist, HraChecklistRow, HraSaveResult, HraSet } from '@/lib/types';

const SETS: ReadonlyArray<{ value: HraSet; label: string }> = [
  { value: 'on_time', label: 'Submitted on time' },
  { value: 'late', label: 'Submitted late' },
  { value: 'not_submitted', label: 'Not submitted' },
  { value: 'not_started', label: 'Reset to not started' },
];

type Edit = { set?: HraSet; note?: string };

/** "2026-Q4" → "Q4 2026". */
const quarterLabel = (p: string) => p.replace(/^(\d{4})-(Q[1-4])$/, '$2 $1');

/** Today in Colorado, YYYY-MM-DD: deadlines are Colorado days. */
const coloradoToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' });

/** What a row's current status and outcome amount to, as a choice. */
function currentSet(r: HraChecklistRow): HraSet | null {
  if (r.status === 'not_started') return 'not_started';
  if (r.status === 'complete' && (r.outcome === 'on_time' || r.outcome === 'late' || r.outcome === 'not_submitted')) {
    return r.outcome;
  }
  return null;
}

/** `day` (YYYY-MM-DD) moved by `n` days. */
function shiftDay(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
}

/**
 * Open by itself while the quarter is in season: hospitals still not started,
 * and its due date from 30 days ahead to 60 days behind (time to record it
 * after the deadline). Otherwise only the summary line shows.
 */
function openByDefault(shown: { dueOn: string | null; notStarted: number } | null, today: string): boolean {
  if (!shown?.dueOn || shown.notStarted === 0) return false;
  return shown.dueOn <= shiftDay(today, 30) && shown.dueOn >= shiftDay(today, -60);
}

// A PM's own open/close, per initiative, for the quarter it was made on. In
// try/catch: storage can be unavailable (private windows, blocked site data),
// and the card must still work without it.
const storageKey = (code: string) => `hra-checklist-open:${code}`;
function rememberedOpen(code: string, period: string): boolean | null {
  try {
    const v = JSON.parse(window.localStorage.getItem(storageKey(code)) ?? 'null') as {
      period?: string;
      open?: boolean;
    } | null;
    return v?.period === period && typeof v.open === 'boolean' ? v.open : null;
  } catch {
    return null;
  }
}
function rememberOpen(code: string, period: string, open: boolean) {
  try {
    window.localStorage.setItem(storageKey(code), JSON.stringify({ period, open }));
  } catch {
    // Not remembered; it still opens and closes.
  }
}

/** The edit as the server should get it, or null when it changes nothing. */
function realChange(r: HraChecklistRow, e: Edit | undefined) {
  if (!e) return null;
  const set = e.set && e.set !== currentSet(r) ? e.set : undefined;
  const note = e.note !== undefined && e.note.trim() !== (r.note ?? '').trim() ? e.note.trim() || null : undefined;
  if (set === undefined && note === undefined) return null;
  return { taskId: r.taskId, ...(set ? { set } : {}), ...(note !== undefined ? { note } : {}) };
}

export function HraChecklistCard({ code }: { code: 'TTT' | 'SPARK' | 'SOAR' | 'NEST' }) {
  const [data, setData] = useState<HraChecklist | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'load' | 'save' | null>(null);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  /** Null until the first load says which quarter is shown. */
  const [open, setOpen] = useState<boolean | null>(null);

  const load = useCallback(
    async (period?: string) => {
      setBusy('load');
      setError(null);
      try {
        const q = period ? `?period=${encodeURIComponent(period)}` : '';
        setData(await api.get<HraChecklist>(`/staff/initiatives/${code}/hra${q}`));
        setEdits({});
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(null);
      }
    },
    [code],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const changes = useMemo(
    () => (data ? data.rows.map((r) => realChange(r, edits[r.taskId])).filter((c) => c !== null) : []),
    [data, edits],
  );

  // Unsaved choices are easy to lose by navigating away mid-quarter.
  useEffect(() => {
    if (changes.length === 0) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changes.length]);

  function edit(taskId: string, patch: Edit) {
    setMessage(null);
    setEdits((all) => ({ ...all, [taskId]: { ...all[taskId], ...patch } }));
  }

  function changePeriod(period: string) {
    if (changes.length > 0 && !window.confirm(`Discard ${changes.length} unsaved change${changes.length === 1 ? '' : 's'}?`)) {
      return;
    }
    setMessage(null);
    void load(period);
  }

  async function save() {
    if (!data || changes.length === 0) return;
    setBusy('save');
    setError(null);
    try {
      const r = await api.post<HraSaveResult>(`/staff/initiatives/${code}/hra`, { changes });
      setMessage(
        r.failed.length === 0
          ? { text: `Saved ${r.saved} change${r.saved === 1 ? '' : 's'}.`, ok: true }
          : {
              text:
                `Saved ${r.saved}; ${r.failed.length} failed: ` +
                r.failed.map((f) => `${f.hospital} (${f.error})`).join('; ') +
                '. Choose those again and save.',
              ok: false,
            },
      );
      await load(data.period ?? undefined);
    } catch (err) {
      setError(`${err instanceof Error ? err.message : String(err)} Nothing was saved.`);
    } finally {
      setBusy(null);
    }
  }

  const rows = data?.rows ?? [];
  const shown = data?.periods.find((p) => p.period === data.period) ?? null;

  // Decided once, on the first load: the PM's own choice for this quarter if
  // there is one, else whether the quarter is in season. Changing quarter in
  // the picker leaves it open.
  useEffect(() => {
    if (open !== null || !data) return;
    setOpen(
      data.period ? (rememberedOpen(code, data.period) ?? openByDefault(shown, coloradoToday())) : false,
    );
  }, [code, data, open, shown]);

  function toggle() {
    const next = !open;
    setOpen(next);
    if (data?.period) rememberOpen(code, data.period, next);
  }

  const pastDue = !!shown?.dueOn && coloradoToday() > shown.dueOn;
  const remaining = rows.filter((r) => r.status === 'not_started' && !edits[r.taskId]?.set);
  const severalTasks = new Set(rows.map((r) => r.taskName)).size > 1;
  const tally = {
    onTime: rows.filter((r) => currentSet(r) === 'on_time').length,
    late: rows.filter((r) => currentSet(r) === 'late').length,
    notSubmitted: rows.filter((r) => currentSet(r) === 'not_submitted').length,
    notStarted: rows.filter((r) => r.status === 'not_started').length,
  };

  return (
    <section className={clsx('mb-6 rounded-2xl bg-white shadow-card', open ? 'p-6' : 'px-6 py-4')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-rounded text-lg font-extrabold text-cpcqc-purple-dark">
            <button
              type="button"
              onClick={toggle}
              disabled={open === null}
              aria-expanded={!!open}
              className="flex flex-wrap items-center gap-2 text-left hover:text-cpcqc-purple"
            >
              {open ? <ChevronDown size={18} aria-hidden /> : <ChevronRight size={18} aria-hidden />}
              <ClipboardCheck size={18} aria-hidden /> HRA submission checklist
              {!open && (
                <span className="text-sm font-semibold text-cpcqc-purple-dark/60">
                  {!data
                    ? 'Loading…'
                    : !shown
                      ? 'No HRA tasks'
                      : `${quarterLabel(shown.period)}${shown.dueOn ? ` · due ${fmtDate(shown.dueOn, 'MMM d')}` : ''} · ${
                          shown.notStarted > 0 ? `${shown.notStarted} not started` : 'all recorded'
                        }${changes.length > 0 ? ` · ${changes.length} unsaved` : ''}`}
                </span>
              )}
            </button>
          </h2>
          {open && (
            <p className="mt-1 max-w-3xl text-sm text-cpcqc-purple-dark/70">
              Hospitals enter their Hospital Readiness Assessment in REDCap. Check each one there, choose its
              status here, then save. On time means in REDCap by the due date. Each row saves the same as
              Manage task on the hospital&rsquo;s page.
            </p>
          )}
        </div>
        {open && data && data.periods.length > 0 && (
          <select
            aria-label="Quarter"
            value={data.period ?? ''}
            onChange={(e) => changePeriod(e.target.value)}
            disabled={busy !== null}
            className="rounded-full border border-cpcqc-purple-dark/15 bg-white px-3 py-1.5 text-sm"
          >
            {[...data.periods].reverse().map((p) => (
              <option key={p.period} value={p.period}>
                {quarterLabel(p.period)}
                {p.dueOn ? ` · due ${fmtDate(p.dueOn, 'MMM d')}` : ''} · {p.notStarted} not started
              </option>
            ))}
          </select>
        )}
      </div>

      {error && (
        <p className="mt-3 rounded-lg bg-cpcqc-pink-dark/10 px-3 py-2 text-sm text-cpcqc-pink-dark">{error}</p>
      )}
      {open && data && data.periods.length === 0 && (
        <p className="mt-4 text-sm text-cpcqc-purple-dark/60">This initiative has no HRA tasks.</p>
      )}

      {open && data && rows.length > 0 && (
        <>
          <p className="mt-4 text-sm text-cpcqc-purple-dark">
            <strong>
              {quarterLabel(data.period!)}
              {shown?.dueOn ? `, due ${fmtDate(shown.dueOn)}` : ''}:
            </strong>{' '}
            {tally.onTime} on time · {tally.late} late · {tally.notSubmitted} not submitted ·{' '}
            <span className={tally.notStarted > 0 ? 'font-bold text-cpcqc-orange-dark' : ''}>
              {tally.notStarted} not started
            </span>
          </p>

          <div className="mt-3 overflow-x-auto rounded-xl border border-cpcqc-purple-dark/10">
            <table className="w-full text-left text-sm">
              <thead className="bg-cpcqc-cream-dark/40 text-xs uppercase tracking-wide text-cpcqc-purple-dark/70">
                <tr>
                  <th className="px-3 py-2">Hospital</th>
                  <th className="px-3 py-2">Now</th>
                  <th className="px-3 py-2">Set to</th>
                  <th className="px-3 py-2">Comment</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const e = edits[r.taskId];
                  const changed = realChange(r, e) !== null;
                  return (
                    <tr
                      key={r.taskId}
                      className={clsx('border-t border-cpcqc-purple-dark/10 align-top', changed && 'bg-amber-50')}
                    >
                      <td className="px-3 py-2">
                        <Link
                          href={`/staff/hospitals/${r.hospitalId}`}
                          className="font-semibold text-cpcqc-purple-dark hover:text-cpcqc-purple hover:underline"
                        >
                          {r.hospitalName}
                        </Link>
                        {(severalTasks || r.track === 'sustainability') && (
                          <span className="block text-xs text-cpcqc-purple-dark/60">
                            {r.track === 'sustainability' ? 'Sustainability · ' : ''}
                            {r.taskName}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <TaskStatusPill status={r.status} outcome={r.outcome} taskType="readiness_assessment" />
                        {r.completedOn && r.outcome !== 'not_submitted' && (
                          <span className="mt-0.5 block text-xs text-cpcqc-purple-dark/60">
                            Recorded {fmtDate(r.completedOn, 'MMM d')}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <select
                          aria-label={`Set ${r.hospitalName} to`}
                          value={e?.set ?? ''}
                          onChange={(ev) => edit(r.taskId, { set: (ev.target.value || undefined) as HraSet | undefined })}
                          disabled={busy !== null}
                          className={clsx(
                            'rounded-md border px-2 py-1 text-xs font-semibold',
                            e?.set ? 'border-amber-400 bg-amber-50 text-amber-900' : 'border-cpcqc-purple-dark/20 bg-white',
                          )}
                        >
                          <option value="">No change</option>
                          {SETS.map((s) => (
                            <option key={s.value} value={s.value}>
                              {s.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="text"
                          aria-label={`Comment for ${r.hospitalName}`}
                          value={e?.note ?? r.note ?? ''}
                          onChange={(ev) => edit(r.taskId, { note: ev.target.value })}
                          disabled={busy !== null}
                          placeholder="Optional"
                          className="w-full min-w-[12rem] rounded-md border border-cpcqc-purple-dark/20 px-2 py-1 text-xs"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void save()}
              disabled={busy !== null || changes.length === 0}
              className="rounded-full bg-cpcqc-purple px-4 py-1.5 text-xs font-bold uppercase tracking-wide text-white hover:bg-cpcqc-purple/90 disabled:opacity-50"
            >
              {busy === 'save'
                ? 'Saving…'
                : changes.length === 0
                  ? 'No changes to save'
                  : `Save ${changes.length} change${changes.length === 1 ? '' : 's'}`}
            </button>
            {changes.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setEdits({});
                  setMessage(null);
                }}
                disabled={busy !== null}
                className="text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark/60 hover:underline"
              >
                Discard changes
              </button>
            )}
            {/* Only once the deadline has passed, and it only fills in the
                choices: the PM still reviews them and saves. */}
            {pastDue && remaining.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  for (const r of remaining) edit(r.taskId, { set: 'not_submitted' });
                }}
                disabled={busy !== null}
                className="rounded-full border border-cpcqc-purple/30 px-3 py-1 text-xs font-bold uppercase tracking-wide text-cpcqc-purple hover:bg-cpcqc-purple hover:text-white disabled:opacity-50"
              >
                Set the other {remaining.length} to Not submitted
              </button>
            )}
            {message && (
              <span className={clsx('text-sm', message.ok ? 'text-cpcqc-teal-dark' : 'text-cpcqc-pink-dark')}>
                {message.text}
              </span>
            )}
          </div>
        </>
      )}
    </section>
  );
}
