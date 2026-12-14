'use client';

import { useProgramYears } from '@/lib/program-years';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  Download,
  FileText,
  FileSpreadsheet,
  Users,
  Copy,
  Check,
  Mail,
} from 'lucide-react';
import { api, apiFetch } from '@/lib/api';
import { RedcapAccessCard } from '@/components/redcap-access-card';
import type {
  InitiativeHospitalsResponse,
  ChampionContact,
  ChampionContactsResponse,
  CohortTag,
  EngagementResponse,
} from '@/lib/types';

const INITIATIVES = ['TTT', 'SPARK', 'SOAR', 'NEST'] as const;

// Earliest program year worth offering in the reports picker. No engagement
// backfill data exists for years before this, so a report for an earlier year
// would render an empty document. Lower this when prior-year backfill lands.
const EARLIEST_PROGRAM_YEAR = 2026;

interface HospitalLite {
  id: string;
  name: string;
}

export default function StaffReportsPage() {
  // Opens on the tracker's current year (the oldest not closed out) once known.
  const yearState = useProgramYears();
  const currentYear =
    yearState?.calendarYear ??
    Number(new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' }).slice(0, 4));
  const [picked, setProgramYear] = useState<number | null>(null);
  const programYear = Math.max(picked ?? yearState?.current ?? currentYear, EARLIEST_PROGRAM_YEAR);
  const [hospitals, setHospitals] = useState<HospitalLite[]>([]);
  const [selectedHospitalId, setSelectedHospitalId] = useState<string>('');

  useEffect(() => {
    // Reuse the staff per-initiative endpoint to pull all hospitals once.
    // Faster path would be a dedicated /hospitals?fields=id,name list — fine for v1.
    void Promise.all(
      INITIATIVES.map((code) =>
        api.get<InitiativeHospitalsResponse>(`/staff/initiatives/${code}/hospitals`).catch(() => null),
      ),
    ).then((all) => {
      const seen = new Map<string, HospitalLite>();
      for (const resp of all) {
        if (!resp) continue;
        for (const row of resp.hospitals) {
          if (!seen.has(row.hospital.id)) {
            seen.set(row.hospital.id, { id: row.hospital.id, name: row.hospital.name });
          }
        }
      }
      const list = Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name));
      setHospitals(list);
      if (list.length > 0) setSelectedHospitalId(list[0]!.id);
    });
  }, []);

  return (
    <div>
      <header className="mb-8">
        <h1 className="font-rounded text-3xl font-extrabold text-cpcqc-purple-dark">Reports</h1>
        <p className="mt-1 max-w-2xl text-cpcqc-purple-dark/70">
          Generate CDPHE annual compliance reports as PDF (for distribution) or XLSX (for
          downstream analysis). Per-hospital and per-initiative variants are also available.
        </p>
      </header>

      <div className="mb-6 inline-flex items-center gap-2 rounded-full bg-white p-1.5 shadow-sm ring-1 ring-cpcqc-purple-dark/10">
        <label className="px-3 text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark/70">
          Program year
        </label>
        <select
          value={programYear}
          onChange={(e) => setProgramYear(parseInt(e.target.value, 10))}
          className="rounded-full border border-cpcqc-purple-dark/15 bg-white px-3 py-1.5 text-sm font-semibold text-cpcqc-purple-dark"
        >
          {[currentYear - 1, currentYear, currentYear + 1]
            .filter((y) => y >= EARLIEST_PROGRAM_YEAR)
            .map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
        </select>
      </div>

      <EngagementPanel programYear={programYear} />

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">
        <ReportCard
          title="Annual report"
          description="The full CDPHE annual compliance report — every hospital × every enrollment, with per-initiative and per-hospital summaries, the engagement-metrics sheet, and the methodology appendix."
          paths={[
            { format: 'xlsx', href: `/api/reports/annual?programYear=${programYear}&format=xlsx` },
            { format: 'pdf', href: `/api/reports/annual?programYear=${programYear}&format=pdf` },
          ]}
        />

        <ReportCard
          title="By initiative"
          description="Scoped to a single initiative — useful for cohort reviews or initiative-specific check-ins."
          extra={
            <div className="mt-3 flex flex-col gap-2">
              {INITIATIVES.map((code) => (
                <InitiativeButtonGroup key={code} code={code} year={programYear} />
              ))}
            </div>
          }
        />

        <ReportCard
          title="By hospital"
          description="A single-hospital deep dive showing every enrollment that hospital holds and the requirement scores for each."
          extra={
            <div className="mt-3 flex flex-col gap-2">
              <select
                value={selectedHospitalId}
                onChange={(e) => setSelectedHospitalId(e.target.value)}
                className="rounded-lg border border-cpcqc-purple-dark/20 bg-white px-3 py-2 text-sm"
              >
                {hospitals.length === 0 && <option>Loading…</option>}
                {hospitals.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </select>
              <div className="flex gap-2">
                <DownloadButton
                  format="xlsx"
                  href={`/api/reports/hospital/${selectedHospitalId}?programYear=${programYear}&format=xlsx`}
                  disabled={!selectedHospitalId}
                />
                <DownloadButton
                  format="pdf"
                  href={`/api/reports/hospital/${selectedHospitalId}?programYear=${programYear}&format=pdf`}
                  disabled={!selectedHospitalId}
                />
              </div>
            </div>
          }
        />
      </div>

      <ChampionContactsCard />

      <RedcapAccessCard />

      <p className="mt-8 max-w-2xl text-xs text-cpcqc-purple-dark/60">
        Reports compile data from the engagement tracker on demand. For the legal end-of-year
        CDPHE submission, run after Dec 31 so every requirement is finalized as Met or Not Met.
      </p>
    </div>
  );
}

const CONTACT_INITIATIVES = ['all', 'TTT', 'SPARK', 'SOAR', 'NEST'] as const;
type ContactInitiative = (typeof CONTACT_INITIATIVES)[number];

// PMs asked to sort champions by role, e.g. to see every C-Suite Sponsor
// together. Any column header sorts; a second click reverses it.
type ContactSortKey = 'hospital' | 'initiative' | 'name' | 'role';
type ContactSort = { key: ContactSortKey; dir: 'asc' | 'desc' };

const contactField = (c: ChampionContact, key: ContactSortKey): string | null =>
  key === 'hospital' ? c.hospital : key === 'initiative' ? c.initiativeCode : key === 'name' ? c.name : c.role;

/**
 * Sorted by the chosen column, ignoring case, so "L&D champion" sits with
 * "L&D Champion". Blank values go last either way. Ties fall back to the
 * server's own order: hospital, initiative, name.
 */
function sortContacts(contacts: ChampionContact[], sort: ContactSort): ChampionContact[] {
  const cmp = (a: string | null, b: string | null) =>
    (a ?? '').localeCompare(b ?? '', 'en', { sensitivity: 'base', numeric: true });
  const blank = (v: string | null) => !v || !v.trim();
  return [...contacts].sort((a, b) => {
    const va = contactField(a, sort.key);
    const vb = contactField(b, sort.key);
    if (blank(va) !== blank(vb)) return blank(va) ? 1 : -1;
    const primary = cmp(va, vb) * (sort.dir === 'asc' ? 1 : -1);
    if (primary !== 0) return primary;
    return (
      cmp(a.hospital, b.hospital) ||
      cmp(a.initiativeCode ?? '~', b.initiativeCode ?? '~') ||
      cmp(a.name, b.name)
    );
  });
}

function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
}: {
  label: string;
  sortKey: ContactSortKey;
  sort: ContactSort;
  onSort: (key: ContactSortKey) => void;
}) {
  const active = sort.key === sortKey;
  const Icon = !active ? ArrowUpDown : sort.dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <th
      className="px-3 py-2"
      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`inline-flex items-center gap-1 uppercase tracking-wide hover:text-cpcqc-purple ${
          active ? 'text-cpcqc-purple-dark' : ''
        }`}
        title={`Sort by ${label.toLowerCase()}`}
      >
        {label}
        <Icon size={12} aria-hidden className={active ? '' : 'opacity-40'} />
      </button>
    </th>
  );
}

// The Roles filter narrows the list, and with it Copy emails and the CSV, to
// the roles ticked, e.g. "C-Suite" and "C-Suite Sponsor" together; none
// ticked means every role. Roles are typed by hand on enrollment forms, so
// spellings that differ only in case or spacing ("L&D champion", "L&D
// Champion") are one option, named by the commonest spelling.
const NO_ROLE = '__none__';
const roleKeyOf = (r: string | null) => (r ?? '').trim().toLowerCase() || NO_ROLE;

function roleOptions(contacts: ChampionContact[]): Array<{ key: string; label: string; count: number }> {
  const groups = new Map<string, Map<string, number>>();
  for (const c of contacts) {
    const key = roleKeyOf(c.role);
    const spelling = (c.role ?? '').trim() || 'No role';
    const g = groups.get(key) ?? new Map<string, number>();
    g.set(spelling, (g.get(spelling) ?? 0) + 1);
    groups.set(key, g);
  }
  return [...groups.entries()]
    .map(([key, spellings]) => {
      const ranked = [...spellings.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      return { key, label: ranked[0]![0], count: ranked.reduce((n, [, c]) => n + c, 0) };
    })
    .sort((a, b) =>
      a.key === NO_ROLE ? 1 : b.key === NO_ROLE ? -1 : a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }),
    );
}

type RoleOption = { key: string; label: string; count: number };

/** "All roles", the one or two roles ticked, or how many. */
function rolesSummary(picked: RoleOption[]): string {
  if (picked.length === 0) return 'All roles';
  if (picked.length <= 2) return picked.map((r) => r.label).join(' + ');
  return `${picked.length} roles`;
}

/** A button that opens a checklist of roles; ticking several combines them. */
function RolesFilter({
  options,
  picked,
  onChange,
  disabled,
}: {
  options: RoleOption[];
  picked: string[];
  onChange: (keys: string[]) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  // Closes on a click outside it or Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const chosen = options.filter((o) => picked.includes(o.key));
  const toggle = (key: string) =>
    onChange(picked.includes(key) ? picked.filter((k) => k !== key) : [...picked, key]);

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        className={`inline-flex max-w-xs items-center gap-1.5 rounded-full border px-3 py-2 text-sm font-semibold disabled:opacity-50 ${
          chosen.length > 0
            ? 'border-cpcqc-purple bg-cpcqc-purple/10 text-cpcqc-purple-dark'
            : 'border-cpcqc-purple-dark/20 bg-white text-cpcqc-purple-dark'
        }`}
      >
        <span className="truncate">Roles: {rolesSummary(chosen)}</span>
        <ChevronDown size={14} aria-hidden className="shrink-0" />
      </button>
      {open && (
        <div
          role="group"
          aria-label="Roles"
          className="absolute left-0 z-20 mt-2 max-h-80 w-72 overflow-auto rounded-xl bg-white p-2 shadow-lg ring-1 ring-cpcqc-purple-dark/10"
        >
          <div className="flex items-center justify-between px-2 py-1 text-xs">
            <span className="font-bold uppercase tracking-wide text-cpcqc-purple-dark/60">
              {chosen.length > 0 ? `${chosen.length} chosen` : 'All roles'}
            </span>
            {chosen.length > 0 && (
              <button
                type="button"
                onClick={() => onChange([])}
                className="font-bold uppercase tracking-wide text-cpcqc-purple hover:underline"
              >
                Clear
              </button>
            )}
          </div>
          {options.map((o) => (
            <label
              key={o.key}
              className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-cpcqc-purple-dark hover:bg-cpcqc-cream"
            >
              <input type="checkbox" checked={picked.includes(o.key)} onChange={() => toggle(o.key)} />
              <span className="flex-1">{o.label}</span>
              <span className="text-xs text-cpcqc-purple-dark/50">{o.count}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function csvCell(v: string | null): string {
  const s = (v ?? '').replace(/"/g, '""');
  return /[",\n]/.test(s) ? `"${s}"` : s;
}

function ChampionContactsCard() {
  const [initiative, setInitiative] = useState<ContactInitiative>('all');
  const [contacts, setContacts] = useState<ChampionContact[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [sort, setSort] = useState<ContactSort>({ key: 'hospital', dir: 'asc' });
  /** roleKeyOf values ticked; none means every role. */
  const [picked, setPicked] = useState<string[]>([]);
  const sorted = useMemo(() => (contacts ? sortContacts(contacts, sort) : null), [contacts, sort]);
  const roles = useMemo(() => (contacts ? roleOptions(contacts) : []), [contacts]);
  const chosenRoles = roles.filter((r) => picked.includes(r.key));
  // What the table shows, and what Copy emails and the CSV take.
  const visible = useMemo(
    () => (sorted && picked.length > 0 ? sorted.filter((c) => picked.includes(roleKeyOf(c.role))) : sorted),
    [sorted, picked],
  );

  // Switching initiative keeps the roles ticked that it has, and drops the rest.
  useEffect(() => {
    if (!contacts) return;
    const kept = picked.filter((k) => roles.some((r) => r.key === k));
    if (kept.length !== picked.length) setPicked(kept);
  }, [contacts, picked, roles]);

  function changeSort(key: ContactSortKey) {
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));
  }

  useEffect(() => {
    let cancelled = false;
    setContacts(null);
    setError(null);
    setCopied(false);
    const qp = initiative === 'all' ? '' : `?initiative=${initiative}`;
    api
      .get<ChampionContactsResponse>(`/reports/champion-contacts${qp}`)
      .then((d) => !cancelled && setContacts(d.contacts))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [initiative]);

  // De-duped, non-empty emails — what you'd paste into a To/BCC field.
  const emails = Array.from(
    new Set((visible ?? []).map((c) => c.email?.trim()).filter((e): e is string => !!e).map((e) => e.toLowerCase())),
  );
  const withEmail = (visible ?? []).filter((c) => c.email?.trim()).length;

  function downloadCsv() {
    if (!visible) return;
    const header = ['Hospital', 'Region', 'Initiative', 'Name', 'Role', 'Email', 'Phone'];
    // What is shown, in the order shown: only the roles ticked, if any.
    const lines = [
      header.join(','),
      ...visible.map((c) =>
        [c.hospital, c.region, c.initiativeCode, c.name, c.role, c.email, c.phone]
          .map(csvCell)
          .join(','),
      ),
    ];
    // Prepend a BOM so Excel reads UTF-8 correctly.
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const roleSlug =
      chosenRoles.length === 0
        ? ''
        : chosenRoles.length <= 2
          ? `-${chosenRoles.map((r) => slug(r.label)).join('-')}`
          : `-${chosenRoles.length}-roles`;
    a.download = `cpcqc-champion-contacts-${initiative}${roleSlug}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 1000);
  }

  async function copyEmails() {
    try {
      await navigator.clipboard.writeText(emails.join('; '));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Could not copy to clipboard.');
    }
  }

  return (
    // Not overflow-hidden, which would clip the Roles checklist when the list is
    // short; the top bar rounds its own corners instead.
    <section className="mt-10 rounded-2xl bg-white shadow-card ring-1 ring-cpcqc-purple-dark/5">
      <div className="h-1 w-full rounded-t-2xl bg-cpcqc-teal-dark" />
      <div className="p-5">
        <h2 className="inline-flex items-center gap-2 font-rounded text-lg font-extrabold text-cpcqc-purple-dark">
          <Users size={18} aria-hidden /> Champion contacts
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-cpcqc-purple-dark/70">
          The champion roster as a contact list — for emailing a cohort or building a mail
          merge. Filter by initiative and role, then download a CSV or copy every email at once.
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center gap-2 rounded-full bg-cpcqc-cream/60 p-1 ring-1 ring-cpcqc-purple-dark/10">
            {CONTACT_INITIATIVES.map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => setInitiative(code)}
                className={`rounded-full px-3 py-1 text-xs font-bold uppercase tracking-wide transition ${
                  initiative === code
                    ? 'bg-cpcqc-purple text-white'
                    : 'text-cpcqc-purple-dark hover:bg-cpcqc-purple/10'
                }`}
              >
                {code === 'all' ? 'All' : code}
              </button>
            ))}
          </div>

          <RolesFilter
            options={roles}
            picked={picked}
            onChange={setPicked}
            disabled={!contacts || roles.length === 0}
          />

          <button
            type="button"
            disabled={!visible || visible.length === 0}
            onClick={downloadCsv}
            className="inline-flex items-center gap-1.5 rounded-full bg-cpcqc-purple px-4 py-2 font-rounded text-sm font-bold uppercase tracking-wide text-white shadow-sm hover:bg-cpcqc-purple/90 disabled:opacity-50"
          >
            <FileSpreadsheet size={14} aria-hidden /> CSV <Download size={14} aria-hidden />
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
        </div>

        {error && (
          <div className="mt-4 rounded-lg bg-cpcqc-pink-dark/10 px-3 py-2 text-sm text-cpcqc-pink-dark">
            {error}
          </div>
        )}

        {contacts === null && !error ? (
          <p className="mt-4 text-sm text-cpcqc-purple-dark/60">Loading…</p>
        ) : contacts && contacts.length === 0 ? (
          <p className="mt-4 text-sm text-cpcqc-purple-dark/60">
            No champions on the roster for this filter.
          </p>
        ) : contacts ? (
          <>
            <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-cpcqc-purple-dark/60">
              {chosenRoles.length > 0 && visible
                ? `${visible.length} of ${contacts.length} contacts · ${rolesSummary(chosenRoles)} · ${withEmail} with email`
                : `${contacts.length} contact${contacts.length === 1 ? '' : 's'} · ${withEmail} with email`}
            </p>
            <div className="mt-2 max-h-96 overflow-auto rounded-xl border border-cpcqc-purple-dark/10">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 z-10 bg-cpcqc-cream text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark/70">
                  <tr>
                    <SortHeader label="Hospital" sortKey="hospital" sort={sort} onSort={changeSort} />
                    <SortHeader label="Initiative" sortKey="initiative" sort={sort} onSort={changeSort} />
                    <SortHeader label="Name" sortKey="name" sort={sort} onSort={changeSort} />
                    <SortHeader label="Role" sortKey="role" sort={sort} onSort={changeSort} />
                    <th className="px-3 py-2">Email</th>
                    <th className="px-3 py-2">Phone</th>
                  </tr>
                </thead>
                <tbody>
                  {(visible ?? []).map((c, i) => (
                    <tr key={i} className="border-t border-cpcqc-purple-dark/10">
                      <td className="px-3 py-2 text-cpcqc-purple-dark/80">{c.hospital}</td>
                      <td className="px-3 py-2 text-cpcqc-purple-dark/80">{c.initiativeCode ?? '—'}</td>
                      <td className="px-3 py-2 font-semibold text-cpcqc-purple-dark">{c.name}</td>
                      <td className="px-3 py-2 text-cpcqc-purple-dark/80">{c.role ?? '—'}</td>
                      <td className="px-3 py-2">
                        {c.email ? (
                          <a href={`mailto:${c.email}`} className="text-cpcqc-purple hover:underline">
                            {c.email}
                          </a>
                        ) : (
                          <span className="text-cpcqc-pink-dark/70">missing</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-cpcqc-purple-dark/80">{c.phone ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}

function ReportCard({
  title,
  description,
  paths,
  extra,
}: {
  title: string;
  description: string;
  paths?: Array<{ format: 'xlsx' | 'pdf'; href: string }>;
  extra?: React.ReactNode;
}) {
  return (
    <div className="overflow-hidden rounded-2xl bg-white shadow-card ring-1 ring-cpcqc-purple-dark/5">
      <div className="h-1 w-full bg-cpcqc-pink" />
      <div className="p-5">
        <h2 className="font-rounded text-lg font-extrabold text-cpcqc-purple-dark">{title}</h2>
        <p className="mt-1 text-sm text-cpcqc-purple-dark/70">{description}</p>
        {paths && (
          <div className="mt-4 flex gap-2">
            {paths.map((p) => (
              <DownloadButton key={p.format} format={p.format} href={p.href} />
            ))}
          </div>
        )}
        {extra}
      </div>
    </div>
  );
}

function InitiativeButtonGroup({ code, year }: { code: string; year: number }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-cpcqc-purple-dark/15 px-3 py-2">
      <span className="font-rounded text-sm font-bold uppercase tracking-wide text-cpcqc-purple-dark">
        {code}
      </span>
      <div className="flex gap-1.5">
        <SmallDownload format="xlsx" href={`/api/reports/initiative/${code}?programYear=${year}&format=xlsx`} />
        <SmallDownload format="pdf" href={`/api/reports/initiative/${code}?programYear=${year}&format=pdf`} />
      </div>
    </div>
  );
}

function DownloadButton({
  format,
  href,
  disabled,
}: {
  format: 'xlsx' | 'pdf';
  href: string;
  disabled?: boolean;
}) {
  const Icon = format === 'xlsx' ? FileSpreadsheet : FileText;
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => triggerDownload(href)}
      className="inline-flex items-center gap-1.5 rounded-full bg-cpcqc-purple px-4 py-2 font-rounded text-sm font-bold uppercase tracking-wide text-white shadow-sm hover:bg-cpcqc-purple/90 disabled:opacity-50"
    >
      <Icon size={14} aria-hidden />
      {format}
      <Download size={14} aria-hidden />
    </button>
  );
}

function SmallDownload({ format, href }: { format: 'xlsx' | 'pdf'; href: string }) {
  const Icon = format === 'xlsx' ? FileSpreadsheet : FileText;
  return (
    <button
      type="button"
      onClick={() => triggerDownload(href)}
      className="inline-flex items-center gap-1 rounded-full border border-cpcqc-purple-dark/20 px-3 py-1 text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark hover:bg-cpcqc-purple hover:text-white hover:border-cpcqc-purple"
    >
      <Icon size={12} aria-hidden />
      {format}
    </button>
  );
}

/**
 * Server returns binary with Content-Disposition: attachment. The auth header
 * has to be present so we use fetch + blob + simulated click rather than a
 * plain anchor.
 */
async function triggerDownload(url: string) {
  const res = await apiFetch(url);
  if (!res.ok) {
    alert(`Download failed (${res.status}). Check the server logs.`);
    return;
  }
  const cd = res.headers.get('Content-Disposition') ?? '';
  const m = /filename="([^"]+)"/.exec(cd);
  const filename = m?.[1] ?? 'report';
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}


/**
 * The five funder-facing engagement metrics, with the grant-report paragraph
 * ready to copy.
 *
 * These numbers get asked for by funders on their own schedule, and were
 * previously assembled by hand from several screens — which is how a figure
 * ends up in a grant report that no longer matches the tracker. The same
 * summary is written into the annual XLSX export.
 */
function EngagementPanel({ programYear }: { programYear: number }) {
  const [data, setData] = useState<EngagementResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [cohorts, setCohorts] = useState<CohortTag[]>([]);
  const [cohort, setCohort] = useState<string>('');

  useEffect(() => {
    // Cohorts are edited on the hospital page, so refetch alongside the
    // figures rather than caching a list that may be a grant cycle old.
    api
      .get<{ tags: CohortTag[] }>('/hospitals/tags')
      .then((d) => setCohorts(d.tags))
      .catch(() => setCohorts([]));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    const qs = new URLSearchParams({ programYear: String(programYear) });
    if (cohort) qs.set('cohort', cohort);
    api
      .get<EngagementResponse>(`/reports/engagement?${qs.toString()}`)
      .then((d) => !cancelled && setData(d))
      .catch((err: Error) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [programYear, cohort]);

  async function copy() {
    if (!data) return;
    await navigator.clipboard.writeText(data.narrative);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const pctText = (v: number | null) => (v === null ? 'n/a' : `${v}%`);

  return (
    <section className="mb-6 rounded-2xl bg-white p-5 shadow-card ring-1 ring-cpcqc-purple-dark/5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-rounded text-lg font-extrabold text-cpcqc-purple-dark">
            Engagement metrics
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-cpcqc-purple-dark/70">
            The five metrics CPCQC reports to funders, as participation rates. Included as a
            sheet in the annual XLSX export.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {cohorts.length > 0 && (
            <select
              value={cohort}
              onChange={(e) => setCohort(e.target.value)}
              className="rounded-full border border-cpcqc-purple-dark/15 bg-white px-3 py-1.5 text-xs font-semibold text-cpcqc-purple-dark"
              aria-label="Cohort"
            >
              <option value="">All hospitals</option>
              {cohorts.map((c) => (
                <option key={c.tag} value={c.tag}>
                  {c.tag} ({c.hospitals})
                </option>
              ))}
            </select>
          )}
          {data && (
          <button
            type="button"
            onClick={() => void copy()}
            className="inline-flex items-center gap-1.5 rounded-full bg-cpcqc-purple px-4 py-1.5 text-xs font-bold uppercase tracking-wide text-white hover:bg-cpcqc-purple/90"
          >
            {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
            {copied ? 'Copied' : 'Copy paragraph'}
          </button>
          )}
        </div>
      </div>

      {error && <p className="mt-3 text-sm text-cpcqc-pink-dark">{error}</p>}
      {!data && !error && <p className="mt-3 text-sm text-cpcqc-purple-dark/60">Loading…</p>}

      {data && (
        <>
          <p className="mt-4 rounded-xl bg-cpcqc-cream-dark/30 px-4 py-3 text-sm leading-relaxed text-cpcqc-purple-dark">
            {data.narrative}
          </p>

          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark/60">
                <tr>
                  <th className="py-1.5 pr-4">Metric</th>
                  <th className="py-1.5 pr-4">Rate</th>
                  <th className="py-1.5 pr-4">Basis</th>
                  <th className="py-1.5 pr-4">Incl. late</th>
                </tr>
              </thead>
              <tbody>
                {data.summary.overall.metrics.map((m) => (
                  <tr key={m.key} className="border-t border-cpcqc-purple-dark/10">
                    <td className="py-1.5 pr-4 text-cpcqc-purple-dark">{m.label}</td>
                    <td className="py-1.5 pr-4 font-semibold text-cpcqc-purple-dark">
                      {pctText(m.rate)}
                    </td>
                    <td className="py-1.5 pr-4 text-cpcqc-purple-dark/60">
                      {m.timely} of {m.expected}
                      {m.late > 0 ? ` · ${m.late} late, excluded` : ''}
                    </td>
                    <td className="py-1.5 pr-4 text-cpcqc-purple-dark/50">
                      {m.late > 0 ? pctText(m.rateInclLate) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark/60">
                <tr>
                  <th className="py-1.5 pr-4">Program</th>
                  <th className="py-1.5 pr-4">Hospitals</th>
                  {data.summary.overall.metrics.map((m) => (
                    <th key={m.key} className="py-1.5 pr-4">
                      {m.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.summary.byInitiative.map((scope) => (
                  <tr key={scope.initiativeCode} className="border-t border-cpcqc-purple-dark/10">
                    <td className="py-1.5 pr-4 font-semibold text-cpcqc-purple-dark">
                      {scope.initiativeCode}
                    </td>
                    <td className="py-1.5 pr-4 text-cpcqc-purple-dark/70">{scope.hospitals}</td>
                    {scope.metrics.map((m) => (
                      <td key={m.key} className="py-1.5 pr-4 text-cpcqc-purple-dark/80">
                        {pctText(m.rate)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-5 rounded-xl bg-cpcqc-purple/5 px-4 py-3">
            <h3 className="font-rounded text-sm font-extrabold uppercase tracking-wide text-cpcqc-purple-dark">
              SB24-175 — engagement in at least one initiative
            </h3>
            <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm text-cpcqc-purple-dark/80">
              <span>
                <strong className="text-cpcqc-purple-dark">
                  {data.summary.statutory.engagedInAtLeastOne} of {data.summary.statutory.hospitals}
                </strong>{' '}
                hospitals engaged in ≥1
              </span>
              <span>
                <strong className="text-cpcqc-purple-dark">
                  {data.summary.statutory.compliantInAtLeastOne}
                </strong>{' '}
                meeting or on track in ≥1
              </span>
              {data.summary.statutory.atRiskInAll > 0 && (
                <span className="text-cpcqc-orange-dark">
                  <strong>{data.summary.statutory.atRiskInAll}</strong> at risk across all
                </span>
              )}
              {data.summary.statutory.notEngaged > 0 && (
                <span className="text-cpcqc-pink-dark">
                  <strong>{data.summary.statutory.notEngaged}</strong> not enrolled in any
                </span>
              )}
            </div>
            <p className="mt-1.5 text-xs text-cpcqc-purple-dark/60">
              {data.summary.statutory.byInitiativeCount
                .map((b) => `${b.hospitals} in ${b.initiatives}`)
                .join(' · ')}{' '}
              initiative(s). The statute requires a minimum of one, so a hospital in four
              discharges the same duty as a hospital in one.
            </p>
          </div>

          <p className="mt-3 text-xs text-cpcqc-purple-dark/60">
            As of {data.summary.asOf}. A task counts once its deadline has passed or it is done.
            The reported rate counts only submissions that were timely <em>and</em> complete —
            late arrivals are excluded, as they do not meet the operational definition. Tasks
            recorded as missed or not submitted never count.
          </p>
        </>
      )}
    </section>
  );
}
