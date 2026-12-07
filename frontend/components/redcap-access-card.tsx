'use client';

/**
 * Reports → REDCap access requests: who each hospital's enrollment form asked
 * CPCQC to give REDCap data entry or QI dashboard access, for the data team.
 * The champion roster can't answer this: it holds no access requests and no
 * year. Built from the forms on every load, so it's never out of date.
 */
import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Download, FileSpreadsheet, KeyRound, Mail } from 'lucide-react';
import { api, apiFetch } from '@/lib/api';
import { fmtDate, fmtDateTime } from '@/lib/format';
import type { AccessReportResponse } from '@/lib/types';

const INITIATIVES = ['all', 'TTT', 'SPARK', 'SOAR', 'NEST'] as const;
type Initiative = (typeof INITIATIVES)[number];

const ACCESS = [
  { key: 'any', label: 'Any access' },
  { key: 'redcap', label: 'REDCap data entry' },
  { key: 'dashboard', label: 'QI dashboard' },
] as const;
type Access = (typeof ACCESS)[number]['key'];

function Pills<K extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: ReadonlyArray<{ key: K; label: string }>;
  value: K;
  onChange: (k: K) => void;
  label: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex items-center gap-1 rounded-full bg-cpcqc-cream/60 p-1 ring-1 ring-cpcqc-purple-dark/10"
    >
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          aria-pressed={value === o.key}
          onClick={() => onChange(o.key)}
          className={`rounded-full px-3 py-1 text-xs font-bold uppercase tracking-wide transition ${
            value === o.key ? 'bg-cpcqc-purple text-white' : 'text-cpcqc-purple-dark hover:bg-cpcqc-purple/10'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function RedcapAccessCard() {
  const [year, setYear] = useState<number | null>(null);
  const [data, setData] = useState<AccessReportResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [initiative, setInitiative] = useState<Initiative>('all');
  const [access, setAccess] = useState<Access>('any');
  const [newOnly, setNewOnly] = useState(false);
  const [copied, setCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);

  // No year until the first answer: the server starts on the newest year with forms.
  useEffect(() => {
    let cancelled = false;
    setError(null);
    api
      .get<AccessReportResponse>(`/reports/redcap-access${year ? `?programYear=${year}` : ''}`)
      .then((d) => {
        if (cancelled) return;
        setData(d);
        if (year === null) setYear(d.programYear);
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [year]);

  const inScope = <T extends { initiativeCode: string; newToInitiative: boolean }>(r: T) =>
    (initiative === 'all' || r.initiativeCode === initiative) && (!newOnly || r.newToInitiative);

  // A few hundred rows at most, so filtered on each render.
  const people = (data?.people ?? []).filter(
    (p) => inScope(p) && (access === 'any' || (access === 'redcap' ? p.redcap : p.dashboard)),
  );
  const forms = (data?.hospitals ?? []).filter(inScope);
  const toCheck = forms.filter((h) => h.needsAttention);
  const continuing = forms.filter((h) => h.tttContinuation).length;
  const emails = Array.from(new Set(people.map((p) => p.email.trim().toLowerCase()).filter(Boolean)));

  async function copyEmails() {
    try {
      await navigator.clipboard.writeText(emails.join('; '));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Could not copy to clipboard.');
    }
  }

  // The whole year, every initiative: the workbook has its own filters.
  async function download() {
    if (!data) return;
    setDownloading(true);
    try {
      const res = await apiFetch(`/api/reports/redcap-access?programYear=${data.programYear}&format=xlsx`);
      if (!res.ok) throw new Error(`Download failed (${res.status}).`);
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1];
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await res.blob());
      a.download = name ?? `cpcqc-${data.programYear}-redcap-access-requests.xlsx`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(a.href);
        a.remove();
      }, 1000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDownloading(false);
    }
  }

  const redcapCount = people.filter((p) => p.redcap).length;
  const dashboardCount = people.filter((p) => p.dashboard).length;

  return (
    <section className="mt-10 overflow-hidden rounded-2xl bg-white shadow-card ring-1 ring-cpcqc-purple-dark/5">
      <div className="h-1 w-full bg-cpcqc-purple" />
      <div className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="inline-flex items-center gap-2 font-rounded text-lg font-extrabold text-cpcqc-purple-dark">
              <KeyRound size={18} aria-hidden /> REDCap access requests
            </h2>
            <p className="mt-1 max-w-2xl text-sm text-cpcqc-purple-dark/70">
              Who each hospital&apos;s enrollment form asked CPCQC to give REDCap data entry or QI
              dashboard access, with the hospital&apos;s REDCap data access group. Always current:
              it reads the forms each time, including edits made with an edit link.
            </p>
          </div>
          {data && data.years.length > 1 && (
            <label className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark/70">
              Enrollment year
              <select
                value={year ?? ''}
                onChange={(e) => setYear(parseInt(e.target.value, 10))}
                className="rounded-full border border-cpcqc-purple-dark/15 bg-white px-3 py-1.5 text-sm font-semibold normal-case tracking-normal text-cpcqc-purple-dark"
              >
                {data.years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Pills
            label="Initiative"
            options={INITIATIVES.map((k) => ({ key: k, label: k === 'all' ? 'All' : k }))}
            value={initiative}
            onChange={setInitiative}
          />
          <Pills label="Access" options={ACCESS} value={access} onChange={setAccess} />
          <label className="inline-flex items-center gap-2 text-sm text-cpcqc-purple-dark">
            <input type="checkbox" checked={newOnly} onChange={(e) => setNewOnly(e.target.checked)} />
            New to initiative only
          </label>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={!data || downloading}
            onClick={() => void download()}
            className="inline-flex items-center gap-1.5 rounded-full bg-cpcqc-purple px-4 py-2 font-rounded text-sm font-bold uppercase tracking-wide text-white shadow-sm hover:bg-cpcqc-purple/90 disabled:opacity-50"
            title="Every initiative for the year, with a sheet per hospital and notes on how to read it"
          >
            <FileSpreadsheet size={14} aria-hidden /> {downloading ? 'Preparing…' : 'XLSX'}{' '}
            <Download size={14} aria-hidden />
          </button>
          <button
            type="button"
            disabled={emails.length === 0}
            onClick={() => void copyEmails()}
            className="inline-flex items-center gap-1.5 rounded-full border border-cpcqc-purple-dark/20 px-4 py-2 text-sm font-bold uppercase tracking-wide text-cpcqc-purple-dark hover:bg-cpcqc-purple-dark/5 disabled:opacity-50"
          >
            {copied ? <Check size={14} aria-hidden /> : <Mail size={14} aria-hidden />}
            {copied ? 'Copied' : `Copy ${emails.length} email${emails.length === 1 ? '' : 's'}`}
          </button>
          {data && (
            <p className="text-sm text-cpcqc-purple-dark/70">
              {people.length} {people.length === 1 ? 'person' : 'people'} from {forms.length}{' '}
              {data.programYear} form{forms.length === 1 ? '' : 's'} · {redcapCount} REDCap data entry ·{' '}
              {dashboardCount} QI dashboard · as of {fmtDateTime(data.generatedAt)}
            </p>
          )}
        </div>

        {error && (
          <div className="mt-4 rounded-lg bg-cpcqc-pink-dark/10 px-3 py-2 text-sm text-cpcqc-pink-dark">{error}</div>
        )}

        {toCheck.length > 0 && (
          <details className="mt-4 rounded-xl bg-cpcqc-orange/10 px-4 py-3 ring-1 ring-cpcqc-orange-dark/20">
            <summary className="cursor-pointer text-sm font-bold text-cpcqc-purple-dark">
              <AlertTriangle size={14} aria-hidden className="mr-1.5 inline text-cpcqc-orange-dark" />
              {toCheck.length} form{toCheck.length === 1 ? '' : 's'} to check: no data access group yet, or no
              REDCap request
            </summary>
            <ul className="mt-2 space-y-1 text-sm text-cpcqc-purple-dark">
              {toCheck.map((h) => (
                <li key={`${h.initiativeCode}:${h.hospitalId}`}>
                  <span className="font-bold">{h.initiativeCode}</span> · {h.hospitalName}
                  {h.newToInitiative && (
                    <span className="ml-1.5 rounded-full bg-cpcqc-teal/15 px-2 py-0.5 text-xs font-bold text-cpcqc-teal-dark">
                      New
                    </span>
                  )}
                  <span className="text-cpcqc-purple-dark/70">
                    {' '}
                    — {h.notes.filter((n) => !n.startsWith('Continuing')).join(' ')}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}

        {continuing > 0 && (
          <p className="mt-3 text-sm text-cpcqc-purple-dark/70">
            {continuing} continuing Turning the Tide hospital{continuing === 1 ? '' : 's'} attested instead of
            re-enrolling, so {continuing === 1 ? 'its form lists' : 'their forms list'} no one to give access.
          </p>
        )}

        {!data && !error ? (
          <p className="mt-4 text-sm text-cpcqc-purple-dark/60">Loading…</p>
        ) : data && people.length === 0 ? (
          <p className="mt-4 text-sm text-cpcqc-purple-dark/60">No access requests for this filter.</p>
        ) : data ? (
          <div className="mt-4 max-h-[36rem] overflow-auto rounded-xl ring-1 ring-cpcqc-purple-dark/10">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-cpcqc-cream text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark/70">
                <tr>
                  <th className="px-3 py-2">Initiative</th>
                  <th className="px-3 py-2">Hospital · data access group</th>
                  <th className="px-3 py-2">Person</th>
                  <th className="px-3 py-2">Email</th>
                  <th className="px-3 py-2">Role</th>
                  <th className="px-3 py-2 text-center">REDCap</th>
                  <th className="px-3 py-2 text-center">Dashboard</th>
                  <th className="px-3 py-2">Form updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-cpcqc-purple-dark/5">
                {people.map((p) => (
                  <tr key={`${p.initiativeCode}:${p.hospitalId}:${p.email || p.name}`} className="align-top">
                    <td className="px-3 py-2 font-bold text-cpcqc-purple-dark">{p.initiativeCode}</td>
                    <td className="px-3 py-2 text-cpcqc-purple-dark">
                      {p.hospitalName}
                      {p.newToInitiative && (
                        <span className="ml-1.5 rounded-full bg-cpcqc-teal/15 px-2 py-0.5 text-xs font-bold text-cpcqc-teal-dark">
                          New
                        </span>
                      )}
                      <div className="font-mono text-xs text-cpcqc-purple-dark/60">
                        {p.dag ?? <span className="font-sans italic text-cpcqc-orange-dark">No group yet</span>}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-cpcqc-purple-dark">
                      {p.name}
                      {p.title && <div className="text-xs text-cpcqc-purple-dark/60">{p.title}</div>}
                    </td>
                    <td className="px-3 py-2 text-cpcqc-purple-dark">
                      {p.email || <span className="italic text-cpcqc-purple-dark/50">No email</span>}
                    </td>
                    <td className="px-3 py-2 text-cpcqc-purple-dark/80">
                      {p.roles.join(', ')}
                      {p.primary && <div className="text-xs text-cpcqc-purple-dark/60">Primary contact</div>}
                    </td>
                    <td className="px-3 py-2 text-center">{p.redcap ? <Check size={16} className="inline text-cpcqc-teal-dark" aria-label="Yes" /> : ''}</td>
                    <td className="px-3 py-2 text-center">{p.dashboard ? <Check size={16} className="inline text-cpcqc-teal-dark" aria-label="Yes" /> : ''}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-cpcqc-purple-dark/70">{fmtDate(p.formUpdatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </section>
  );
}
