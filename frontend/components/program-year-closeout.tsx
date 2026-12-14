'use client';

/**
 * Closing out an ended program year, on the staff overview. The year stays
 * open (late work counts, statuses provisional) until a CPCQC admin closes it;
 * this shows what's still open so the team can finish it first.
 */
import { useEffect, useState } from 'react';
import { CheckCircle2, Lock } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { fmtDateTime } from '@/lib/format';
import { forgetProgramYears } from '@/lib/program-years';
import type { ProgramYearCloseout } from '@/lib/types';

export function ProgramYearCloseoutCard({
  programYear,
  onChanged,
}: {
  programYear: number;
  /** After closing or reopening, so the page can reload. */
  onChanged: () => void;
}) {
  const { user } = useAuth();
  const isAdmin = user?.role === 'cpcqc_admin';
  const [data, setData] = useState<ProgramYearCloseout | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .get<ProgramYearCloseout>(`/staff/program-years/${programYear}/closeout`)
      .then((d) => !cancelled && setData(d))
      .catch((err: Error) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [programYear]);

  async function act(action: 'close' | 'reopen') {
    if (!data) return;
    const question =
      action === 'close'
        ? `Close out ${programYear}?\n\n` +
          (data.totalOpen > 0
            ? `${data.totalOpen} of its tasks are still open. `
            : 'All of its tasks are done. ') +
          `Its statuses become final: a requirement still short counts as not met. ` +
          `The tracker then opens on the next year. An admin can reopen it.`
        : `Reopen ${programYear}? Its statuses go back to provisional until it's closed out again.`;
    if (!window.confirm(question)) return;
    setBusy(true);
    setError(null);
    try {
      setData(await api.post<ProgramYearCloseout>(`/staff/program-years/${programYear}/${action}`));
      forgetProgramYears();
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!data) {
    return error ? <p className="text-sm text-cpcqc-pink-dark">{error}</p> : null;
  }

  if (data.closed) {
    return (
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-cpcqc-teal-dark/10 p-4 ring-1 ring-cpcqc-teal-dark/20">
        <p className="flex items-center gap-2 text-sm text-cpcqc-purple-dark">
          <Lock size={16} aria-hidden className="text-cpcqc-teal-dark" />
          {programYear} was closed out {fmtDateTime(data.closed.closedAt)}
          {data.closed.closedBy ? ` by ${data.closed.closedBy}` : ''}; its results are final.
        </p>
        {isAdmin && (
          <button
            type="button"
            disabled={busy}
            onClick={() => act('reopen')}
            className="rounded-full border border-cpcqc-purple/30 px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-cpcqc-purple hover:bg-cpcqc-purple hover:text-white disabled:opacity-50"
          >
            Reopen {programYear}
          </button>
        )}
        {error && <p className="w-full text-sm text-cpcqc-pink-dark">{error}</p>}
      </section>
    );
  }

  return (
    <section className="overflow-hidden rounded-2xl bg-white shadow-card ring-1 ring-cpcqc-purple-dark/5">
      <div className="h-1 w-full bg-cpcqc-yellow" />
      <div className="space-y-4 p-6">
        <div>
          <h2 className="font-rounded text-xl font-extrabold text-cpcqc-purple-dark">
            Closing out {programYear}
          </h2>
          <p className="mt-1 max-w-3xl text-sm text-cpcqc-purple-dark/70">
            {programYear} has ended but stays open, so December data and late work still count and
            its statuses stay provisional. Close it out once its last tasks are done: its results
            then become final for reporting to CDPHE, and the tracker opens on the next year.
          </p>
        </div>

        {data.totalOpen === 0 ? (
          <p className="flex items-center gap-2 text-sm font-semibold text-cpcqc-teal-dark">
            <CheckCircle2 size={16} aria-hidden /> Every {programYear} task is done.
          </p>
        ) : (
          <table className="w-full max-w-md text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-cpcqc-purple-dark/60">
                <th className="py-1 font-bold">Initiative</th>
                <th className="py-1 text-right font-bold">Open tasks</th>
                <th className="py-1 text-right font-bold">Past due</th>
              </tr>
            </thead>
            <tbody>
              {data.openTasks.map((r) => (
                <tr key={r.initiativeCode} className="border-t border-cpcqc-purple-dark/10">
                  <td className="py-1.5 font-semibold text-cpcqc-purple-dark">{r.initiativeCode}</td>
                  <td className="py-1.5 text-right tabular-nums">{r.open}</td>
                  <td className="py-1.5 text-right tabular-nums">{r.pastDue}</td>
                </tr>
              ))}
              <tr className="border-t border-cpcqc-purple-dark/20 font-bold">
                <td className="py-1.5">Total</td>
                <td className="py-1.5 text-right tabular-nums">{data.totalOpen}</td>
                <td className="py-1.5 text-right tabular-nums">
                  {data.openTasks.reduce((n, r) => n + r.pastDue, 0)}
                </td>
              </tr>
            </tbody>
          </table>
        )}

        <div className="flex flex-wrap items-center gap-3">
          {isAdmin ? (
            <button
              type="button"
              disabled={busy || !data.ended}
              onClick={() => act('close')}
              className="rounded-full bg-cpcqc-purple px-4 py-2 text-xs font-bold uppercase tracking-wide text-white hover:bg-cpcqc-purple-dark disabled:opacity-50"
            >
              Close out {programYear}
            </button>
          ) : (
            <p className="text-xs text-cpcqc-purple-dark/60">A CPCQC admin closes the year out.</p>
          )}
          {error && <p className="text-sm text-cpcqc-pink-dark">{error}</p>}
        </div>
      </div>
    </section>
  );
}
