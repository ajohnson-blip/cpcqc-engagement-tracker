'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  ChevronLeft,
  Mail,
  Phone,
  MapPin,
  FileText,
  ChevronDown,
  ChevronUp,
  Plus,
  Pencil,
  Trash2,
  Tag,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import type { HospitalDetailResponse, HospitalStaffMember, TaskRow } from '@/lib/types';
import { ComplianceTile } from '@/components/compliance-tile';
import { RequirementStatusPill } from '@/components/status-pill';
import { TaskTable } from '@/components/task-table';
import { QiAdvisingPanel } from '@/components/qi-advising-panel';
import { RosterMemberModal } from '@/components/roster-member-modal';
import { fmtDate } from '@/lib/format';
import { useProgramYears } from '@/lib/program-years';

interface RosterEditorState {
  // The initiative bucket the row belongs to (null = unaffiliated). For Add
  // mode this is the group the "+ Add" button was clicked under; for Edit it's
  // the row's existing initiative.
  initiative: { id: string; code: string; name: string } | null;
  // null = Add mode; HospitalStaffMember = Edit mode.
  member: HospitalStaffMember | null;
}

export default function StaffHospitalDetailPage() {
  const params = useParams<{ id: string }>();
  const [data, setData] = useState<HospitalDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Task lists, keyed by enrollmentId: current enrollments' load with the
  // page, withdrawn ones on first expand; cached after that. Null = loading;
  // [] = loaded, no tasks.
  const [tasksByEnrollment, setTasksByEnrollment] = useState<Record<string, TaskRow[] | null>>({});
  const [expandedEnrollment, setExpandedEnrollment] = useState<string | null>(null);
  const [showWithdrawn, setShowWithdrawn] = useState(false);
  const yearState = useProgramYears();
  const [collapsedRosterGroups, setCollapsedRosterGroups] = useState<Set<string>>(new Set());
  const [rosterEditor, setRosterEditor] = useState<RosterEditorState | null>(null);
  const [deletingMemberId, setDeletingMemberId] = useState<string | null>(null);

  function applyRosterSaved(saved: HospitalStaffMember) {
    setData((prev) => {
      if (!prev) return prev;
      const existing = prev.staffMembers.find((m) => m.id === saved.id);
      const nextMembers = existing
        ? prev.staffMembers.map((m) => (m.id === saved.id ? saved : m))
        : [...prev.staffMembers, saved];
      return { ...prev, staffMembers: nextMembers };
    });
  }

  async function handleDeleteMember(memberId: string, displayName: string) {
    // Plain window.confirm — accessible, keyboard-friendly, no extra modal.
    // Explicit so a misclick isn't an accidental removal. Nothing brings a
    // removed entry back automatically; someone would have to add them again.
    if (!window.confirm(`Remove ${displayName} from this hospital's roster?`)) {
      return;
    }
    setDeletingMemberId(memberId);
    try {
      await api.del(`/staff/hospitals/${params.id}/staff/${memberId}`);
      setData((prev) =>
        prev ? { ...prev, staffMembers: prev.staffMembers.filter((m) => m.id !== memberId) } : prev,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete.');
    } finally {
      setDeletingMemberId(null);
    }
  }

  function toggleRosterGroup(id: string) {
    setCollapsedRosterGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function loadTasks(enrollmentId: string) {
    setTasksByEnrollment((prev) => ({ ...prev, [enrollmentId]: null }));
    api
      .get<{ tasks: TaskRow[] }>(`/tasks/enrollment/${enrollmentId}`)
      .then((res) =>
        setTasksByEnrollment((prev) => ({ ...prev, [enrollmentId]: res.tasks })),
      )
      .catch((err: Error) => setError(err.message));
  }

  function toggleEnrollmentTasks(enrollmentId: string) {
    if (expandedEnrollment === enrollmentId) {
      setExpandedEnrollment(null);
      return;
    }
    setExpandedEnrollment(enrollmentId);
    if (tasksByEnrollment[enrollmentId] !== undefined) return; // already loading/loaded
    loadTasks(enrollmentId);
  }

  function handleTaskUpdated(enrollmentId: string, updated: TaskRow) {
    setTasksByEnrollment((prev) => {
      const list = prev[enrollmentId];
      if (!list) return prev;
      return { ...prev, [enrollmentId]: list.map((t) => (t.id === updated.id ? updated : t)) };
    });
    // Refresh hospital detail so the compliance tiles reflect the new state.
    void api
      .get<HospitalDetailResponse>(`/staff/hospitals/${params.id}`)
      .then((d) => setData(d));
  }

  useEffect(() => {
    let cancelled = false;
    api
      .get<HospitalDetailResponse>(`/staff/hospitals/${params.id}`)
      .then((d) => {
        if (cancelled) return;
        setData(d);
        // Current enrollments' tasks load with the page, for their QI 1:1
        // summaries; withdrawn ones still wait for "Manage tasks".
        for (const e of d.enrollments) if (e.status !== 'withdrawn') loadTasks(e.enrollmentId);
      })
      .catch((err: Error) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [params.id]);

  if (error) {
    return (
      <div className="rounded-xl bg-cpcqc-pink-dark/10 p-4 text-sm text-cpcqc-pink-dark">
        {error}
      </div>
    );
  }
  if (!data) {
    return (
      <div className="rounded-xl bg-white p-8 text-center text-cpcqc-purple-dark/60 shadow-sm">
        Loading…
      </div>
    );
  }

  const { hospital, enrollments, staffMembers, recentAudit } = data;
  const addressLine = [
    hospital.addressLine1,
    hospital.addressLine2,
    [hospital.city, hospital.state, hospital.postalCode].filter(Boolean).join(', '),
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="space-y-8">
      <Link
        href="/staff"
        className="inline-flex items-center gap-1 text-sm font-semibold text-cpcqc-purple-dark/70 hover:text-cpcqc-purple"
      >
        <ChevronLeft size={16} aria-hidden /> Overview
      </Link>

      <CohortTags hospitalId={params.id} />

      {/* Hospital header */}
      <header className="overflow-hidden rounded-2xl bg-white shadow-card ring-1 ring-cpcqc-purple-dark/5">
        <div className="h-1.5 w-full bg-cpcqc-pink" />
        <div className="p-6">
          <h1 className="font-rounded text-3xl font-extrabold text-cpcqc-purple-dark">
            {hospital.name}
          </h1>
          <div className="mt-3 grid grid-cols-1 gap-3 text-sm text-cpcqc-purple-dark/80 sm:grid-cols-2">
            {addressLine && (
              <div className="flex items-start gap-2">
                <MapPin size={16} aria-hidden className="mt-0.5 text-cpcqc-purple-dark/60" />
                <span>{addressLine}</span>
              </div>
            )}
            {hospital.defaultContactName && (
              <div className="flex items-start gap-2">
                <Mail size={16} aria-hidden className="mt-0.5 text-cpcqc-purple-dark/60" />
                <span>
                  {hospital.defaultContactName}
                  {hospital.defaultContactEmail && (
                    <>
                      {' · '}
                      <a
                        href={`mailto:${hospital.defaultContactEmail}`}
                        className="text-cpcqc-purple hover:underline"
                      >
                        {hospital.defaultContactEmail}
                      </a>
                    </>
                  )}
                </span>
              </div>
            )}
            {hospital.region && (
              <div className="flex items-start gap-2">
                <FileText size={16} aria-hidden className="mt-0.5 text-cpcqc-purple-dark/60" />
                <span>Region: {hospital.region}</span>
              </div>
            )}
            {hospital.cmsId && (
              <div className="flex items-start gap-2">
                <FileText size={16} aria-hidden className="mt-0.5 text-cpcqc-purple-dark/60" />
                <span>CMS ID: {hospital.cmsId}</span>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Enrollments — withdrawn ones hidden by default so historical or
          mis-classified records don't clutter the current view (e.g., a
          hospital reclassified from SOAR sustainability to SOAR active still
          carries the old withdrawn enrollment for the audit trail). */}
      {(() => {
        const visibleEnrollments = showWithdrawn
          ? enrollments
          : enrollments.filter((e) => e.status !== 'withdrawn');
        const withdrawnCount = enrollments.length - enrollments.filter((e) => e.status !== 'withdrawn').length;
        // An enrollment whose program years have all been closed out folds
        // away at the bottom so open work comes first, and stays readable
        // there. Until a year is closed out it shows in full, beside the next.
        const closedYears = yearState?.closed ?? [];
        const yearClosed = (y: number) => closedYears.includes(y);
        const isClosed = (e: (typeof enrollments)[number]) =>
          e.programYears.length > 0 && e.programYears.every((py) => yearClosed(py.programYear));
        const openEnrollments = visibleEnrollments.filter((e) => !isClosed(e));
        const closedEnrollments = visibleEnrollments.filter(isClosed);
        const foldedYears = Array.from(
          new Set(closedEnrollments.flatMap((e) => e.programYears.map((py) => py.programYear))),
        )
          .sort((a, b) => a - b)
          .join(', ');
        const renderEnrollment = (e: (typeof enrollments)[number]) => (
            <div
              key={e.enrollmentId}
              className="overflow-hidden rounded-2xl bg-white shadow-card ring-1 ring-cpcqc-purple-dark/5"
            >
              <div className="h-1 w-full bg-cpcqc-purple/20" />
              <div className="p-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      {e.initiative?.emoji && <span aria-hidden className="text-xl">{e.initiative.emoji}</span>}
                      <h3 className="font-rounded text-xl font-extrabold text-cpcqc-purple-dark">
                        {e.initiative?.name ?? '(Unknown initiative)'}
                      </h3>
                    </div>
                    <p className="mt-1 text-sm text-cpcqc-purple-dark/70">
                      {e.cohort?.label}
                      {e.cohort?.track === 'sustainability' && (
                        <span className="ml-2 inline-flex items-center rounded-full bg-cpcqc-teal/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-cpcqc-teal-dark">
                          Sustainability
                        </span>
                      )}
                    </p>
                    {e.currentStage && (
                      <p className="mt-1 text-sm text-cpcqc-purple-dark/70">
                        Current stage:{' '}
                        <span className="font-semibold text-cpcqc-purple-dark">
                          {e.currentStage.name}
                        </span>
                      </p>
                    )}
                    <p className="mt-1 text-xs text-cpcqc-purple-dark/60">
                      Enrolled {fmtDate(e.enrolledOn)}
                      {e.withdrawnOn ? ` · Withdrawn ${fmtDate(e.withdrawnOn)}` : ''}
                    </p>
                  </div>
                  <Link
                    href={`/staff/initiatives/${e.initiative?.code ?? ''}`}
                    className="rounded-full border border-cpcqc-purple/30 px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-cpcqc-purple hover:bg-cpcqc-purple hover:text-white"
                  >
                    Cohort list →
                  </Link>
                </div>

                <div className="mt-5 space-y-4">
                  {e.programYears.map((py) => {
                    const tiles = (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <ComplianceTile label="Enrollment" result={py.result.enrollment} boolean />
                        <ComplianceTile label="Meetings" result={py.result.meetings} />
                        <ComplianceTile label="QI Advising" result={py.result.advising} />
                        <ComplianceTile label="Data Submissions" result={py.result.dataSubmissions} />
                        {py.result.assessments && (
                          <ComplianceTile label="Readiness Assessments" result={py.result.assessments} />
                        )}
                      </div>
                    );
                    // A closed-out year of an enrollment that carries on (Turning
                    // the Tide's 2026 once closed out) folds under its heading.
                    if (yearClosed(py.programYear) && !isClosed(e)) {
                      return (
                        <details key={py.programYearId} className="rounded-xl bg-cpcqc-cream-dark/30 p-4">
                          <summary className="cursor-pointer">
                            <span className="inline-flex w-[calc(100%-1.25rem)] items-center justify-between gap-3 align-middle">
                              <span className="font-rounded text-sm font-bold uppercase tracking-wide text-cpcqc-purple-dark">
                                Program year {py.programYear} (closed)
                              </span>
                              <RequirementStatusPill status={py.result.overall} />
                            </span>
                          </summary>
                          <div className="mt-3">{tiles}</div>
                        </details>
                      );
                    }
                    return (
                      <div key={py.programYearId} className="rounded-xl bg-cpcqc-cream-dark/30 p-4">
                        <div className="mb-3 flex items-center justify-between gap-3">
                          <span className="font-rounded text-sm font-bold uppercase tracking-wide text-cpcqc-purple-dark">
                            Program year {py.programYear}
                          </span>
                          <RequirementStatusPill status={py.result.overall} />
                        </div>
                        {tiles}
                      </div>
                    );
                  })}
                </div>

                {tasksByEnrollment[e.enrollmentId] && (
                  <QiAdvisingPanel
                    embedded
                    tasks={tasksByEnrollment[e.enrollmentId] ?? []}
                    enrollmentId={e.enrollmentId}
                    onTaskUpdated={(updated) => handleTaskUpdated(e.enrollmentId, updated)}
                  />
                )}

                {/* Tasks (loaded with the page, or on first expand if withdrawn) */}
                <div className="mt-5">
                  <button
                    type="button"
                    onClick={() => toggleEnrollmentTasks(e.enrollmentId)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-cpcqc-purple/30 px-3.5 py-1.5 font-rounded text-xs font-bold uppercase tracking-wide text-cpcqc-purple hover:bg-cpcqc-purple hover:text-white"
                  >
                    {expandedEnrollment === e.enrollmentId ? (
                      <>
                        <ChevronUp size={14} aria-hidden /> Hide tasks
                      </>
                    ) : (
                      <>
                        <ChevronDown size={14} aria-hidden /> Manage tasks
                      </>
                    )}
                  </button>

                  {expandedEnrollment === e.enrollmentId && (
                    <div className="mt-4">
                      {tasksByEnrollment[e.enrollmentId] === null ? (
                        <div className="rounded-xl bg-white p-6 text-center text-sm text-cpcqc-purple-dark/60 shadow-sm">
                          Loading tasks…
                        </div>
                      ) : tasksByEnrollment[e.enrollmentId]?.length === 0 ? (
                        <div className="rounded-xl bg-white p-6 text-center text-sm text-cpcqc-purple-dark/60 shadow-sm">
                          No tasks for this enrollment yet.
                        </div>
                      ) : (
                        <TaskTable
                          tasks={tasksByEnrollment[e.enrollmentId] ?? []}
                          onTaskUpdated={(updated) => handleTaskUpdated(e.enrollmentId, updated)}
                          groupByStage
                        />
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
        );
        return (
      <section className="space-y-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-rounded text-lg font-bold uppercase tracking-wide text-cpcqc-purple-dark/80">
            Enrollments
          </h2>
          {withdrawnCount > 0 && (
            <button
              type="button"
              onClick={() => setShowWithdrawn((v) => !v)}
              className="rounded-full border border-cpcqc-purple-dark/15 px-3 py-1 text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark hover:bg-cpcqc-purple-dark/5"
            >
              {showWithdrawn
                ? `Hide ${withdrawnCount} withdrawn`
                : `Show ${withdrawnCount} withdrawn`}
            </button>
          )}
        </div>
        {visibleEnrollments.length === 0 ? (
          <div className="rounded-2xl bg-white p-6 text-center text-cpcqc-purple-dark/70 shadow-sm">
            {enrollments.length === 0
              ? 'No enrollments yet.'
              : 'No active enrollments. Click "Show withdrawn" above to see historical ones.'}
          </div>
        ) : (
          <>
            {openEnrollments.map(renderEnrollment)}
            {closedEnrollments.length > 0 && (
              <details className="rounded-2xl bg-white/60 p-4 ring-1 ring-cpcqc-purple-dark/5">
                <summary className="cursor-pointer font-rounded text-sm font-bold uppercase tracking-wide text-cpcqc-purple-dark/80">
                  {foldedYears} (closed) · {closedEnrollments.length} enrollment
                  {closedEnrollments.length === 1 ? '' : 's'}
                </summary>
                <div className="mt-4 space-y-6">{closedEnrollments.map(renderEnrollment)}</div>
              </details>
            )}
          </>
        )}
      </section>
        );
      })()}

      {/* Staff roster */}
      {(() => {
        // The same person can be a champion for multiple initiatives at a
        // hospital, and each champion belongs to exactly one initiative. Group
        // the roster by initiative so it's visually scannable on hospitals
        // enrolled in 3-4 programs (instead of a single 12-row flat table
        // where the affiliation is hidden).
        //
        // Groups are derived from BOTH enrolled initiatives AND existing staff
        // members so an empty initiative still shows up with an "Add" button
        // (e.g. a hospital just enrolled in NEST with no champions yet).
        const initiativeMeta = new Map<
          string,
          { id: string; code: string; name: string; brandColor: string | null }
        >();
        for (const e of enrollments) {
          if (e.initiative) initiativeMeta.set(e.initiative.id, e.initiative);
        }
        const groups = new Map<string, typeof staffMembers>();
        for (const [id] of initiativeMeta) groups.set(id, []);
        for (const m of staffMembers) {
          const key = m.initiativeId ?? '__unaffiliated__';
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key)!.push(m);
        }
        const orderedGroups = Array.from(groups.entries())
          .map(([id, members]) => ({
            id,
            initiative: initiativeMeta.get(id) ?? null,
            members: [...members].sort((a, b) => a.name.localeCompare(b.name)),
          }))
          .sort((a, b) => (a.initiative?.code ?? 'ZZ').localeCompare(b.initiative?.code ?? 'ZZ'));

        if (orderedGroups.length === 0) return null;

        return (
          <section>
            <h2 className="mb-3 font-rounded text-lg font-bold uppercase tracking-wide text-cpcqc-purple-dark/80">
              Hospital roster
            </h2>
            <div className="space-y-4">
              {orderedGroups.map((g) => {
                const collapsed = collapsedRosterGroups.has(g.id);
                return (
                <div
                  key={g.id}
                  className="overflow-hidden rounded-2xl bg-white shadow-card ring-1 ring-cpcqc-purple-dark/5"
                >
                  <div
                    className="flex items-center justify-between gap-2 border-b border-cpcqc-purple-dark/10 px-4 py-2"
                    style={
                      g.initiative?.brandColor
                        ? { backgroundColor: `${g.initiative.brandColor}15` }
                        : undefined
                    }
                  >
                    <button
                      type="button"
                      onClick={() => toggleRosterGroup(g.id)}
                      aria-expanded={!collapsed}
                      className="-mx-2 flex flex-1 items-center gap-2 rounded-lg px-2 py-1 text-left hover:bg-cpcqc-purple-dark/5"
                    >
                      <span className="font-rounded text-sm font-extrabold uppercase tracking-wide text-cpcqc-purple-dark">
                        {g.initiative ? `${g.initiative.code} · ${g.initiative.name}` : 'Unaffiliated'}
                      </span>
                      <span className="text-xs text-cpcqc-purple-dark/60">
                        {g.members.length} {g.members.length === 1 ? 'person' : 'people'}
                      </span>
                      {collapsed ? (
                        <ChevronDown size={16} className="ml-auto text-cpcqc-purple-dark/60" aria-hidden />
                      ) : (
                        <ChevronUp size={16} className="ml-auto text-cpcqc-purple-dark/60" aria-hidden />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setRosterEditor({ initiative: g.initiative, member: null })
                      }
                      className="inline-flex items-center gap-1 rounded-full border border-cpcqc-purple-dark/20 bg-white px-2.5 py-1 text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark hover:bg-cpcqc-purple hover:text-white hover:border-cpcqc-purple"
                    >
                      <Plus size={12} aria-hidden /> Add
                    </button>
                  </div>
                  {!collapsed && (
                    g.members.length === 0 ? (
                      <p className="px-4 py-3 text-sm italic text-cpcqc-purple-dark/60">
                        No roster entries yet — click <strong>Add</strong> above to enter the
                        first champion.
                      </p>
                    ) : (
                      <table className="w-full text-left">
                        <thead className="bg-cpcqc-cream-dark/40 text-xs font-bold uppercase tracking-wide text-cpcqc-purple-dark/70">
                          <tr>
                            <th className="px-4 py-2">Name</th>
                            <th className="px-4 py-2">Role</th>
                            <th className="px-4 py-2">Contact</th>
                            <th className="w-px px-4 py-2 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {g.members.map((s) => (
                            <tr key={s.id} className="border-t border-cpcqc-purple-dark/10">
                              <td className="px-4 py-2.5 font-semibold text-cpcqc-purple-dark">{s.name}</td>
                              <td className="px-4 py-2.5 text-sm text-cpcqc-purple-dark/80">{s.role ?? '—'}</td>
                              <td className="px-4 py-2.5 text-sm">
                                {s.email && (
                                  <a
                                    href={`mailto:${s.email}`}
                                    className="inline-flex items-center gap-1 text-cpcqc-purple hover:underline"
                                  >
                                    <Mail size={12} aria-hidden /> {s.email}
                                  </a>
                                )}
                                {s.phone && (
                                  <span className="ml-3 inline-flex items-center gap-1 text-cpcqc-purple-dark/80">
                                    <Phone size={12} aria-hidden /> {s.phone}
                                  </span>
                                )}
                              </td>
                              <td className="whitespace-nowrap px-4 py-2.5 text-right">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRosterEditor({ initiative: g.initiative, member: s })
                                  }
                                  className="mr-1 inline-flex items-center rounded-full p-1.5 text-cpcqc-purple-dark/60 hover:bg-cpcqc-purple/10 hover:text-cpcqc-purple"
                                  aria-label={`Edit ${s.name}`}
                                  title="Edit"
                                >
                                  <Pencil size={14} aria-hidden />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteMember(s.id, s.name)}
                                  disabled={deletingMemberId === s.id}
                                  className="inline-flex items-center rounded-full p-1.5 text-cpcqc-purple-dark/60 hover:bg-cpcqc-pink-dark/10 hover:text-cpcqc-pink-dark disabled:opacity-40"
                                  aria-label={`Remove ${s.name}`}
                                  title="Remove"
                                >
                                  <Trash2 size={14} aria-hidden />
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )
                  )}
                </div>
                );
              })}
            </div>
          </section>
        );
      })()}

      {rosterEditor && (
        <RosterMemberModal
          hospitalId={hospital.id}
          initiative={rosterEditor.initiative}
          member={rosterEditor.member}
          onClose={() => setRosterEditor(null)}
          onSaved={applyRosterSaved}
        />
      )}

      {/* Recent audit log */}
      {recentAudit.length > 0 && (
        <section>
          <h2 className="mb-3 font-rounded text-lg font-bold uppercase tracking-wide text-cpcqc-purple-dark/80">
            Recent activity
          </h2>
          <div className="overflow-hidden rounded-2xl bg-white shadow-card ring-1 ring-cpcqc-purple-dark/5">
            <ul className="divide-y divide-cpcqc-purple-dark/10">
              {recentAudit.map((a) => (
                <li key={a.id} className="flex items-start justify-between gap-4 px-4 py-3 text-sm">
                  <div>
                    <span className="font-rounded font-bold uppercase tracking-wide text-cpcqc-purple-dark">
                      {a.action.replace(/\./g, ' › ')}
                    </span>
                    {a.note && <p className="mt-0.5 text-cpcqc-purple-dark/70">{a.note}</p>}
                  </div>
                  <span className="whitespace-nowrap text-xs text-cpcqc-purple-dark/60">
                    {fmtDate(a.createdAt, 'MMM d, yyyy · h:mm a')}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
    </div>
  );
}


/**
 * Cohort tags for this hospital — the groupings CPCQC reports on as a set
 * (a grant's scholarship recipients, say).
 *
 * Editable here rather than on the reports page because membership belongs to
 * the hospital, and because a cohort whose membership only CPCQC's developer
 * can change is one that quietly goes stale between grant cycles.
 */
function CohortTags({ hospitalId }: { hospitalId: string }) {
  const [tags, setTags] = useState<string[] | null>(null);
  const [known, setKnown] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<{ tags: string[] }>(`/hospitals/${hospitalId}/tags`)
      .then((d) => setTags(d.tags))
      .catch((e: Error) => setError(e.message));
    api
      .get<{ tags: Array<{ tag: string }> }>('/hospitals/tags')
      .then((d) => setKnown(d.tags.map((t) => t.tag)))
      .catch(() => setKnown([]));
  }, [hospitalId]);

  async function save(next: string[]) {
    setSaving(true);
    setError(null);
    try {
      const res = await api.put<{ tags: string[] }>(`/hospitals/${hospitalId}/tags`, {
        tags: next,
      });
      setTags(res.tags);
      setDraft('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save cohort tags.');
    } finally {
      setSaving(false);
    }
  }

  if (tags === null) return null;

  const suggestions = known.filter((k) => !tags.some((t) => t.toLowerCase() === k.toLowerCase()));

  return (
    <div className="mb-4 rounded-2xl bg-white p-4 shadow-card ring-1 ring-cpcqc-purple-dark/5">
      <div className="flex items-center gap-2">
        <Tag size={14} aria-hidden className="text-cpcqc-purple-dark/60" />
        <h2 className="font-rounded text-sm font-extrabold uppercase tracking-wide text-cpcqc-purple-dark">
          Cohort tags
        </h2>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {tags.length === 0 && (
          <span className="text-sm italic text-cpcqc-purple-dark/50">None</span>
        )}
        {tags.map((t) => (
          <span
            key={t}
            className="inline-flex items-center gap-1 rounded-full bg-cpcqc-purple/15 px-2.5 py-0.5 text-xs font-bold uppercase tracking-wide text-cpcqc-purple"
          >
            {t}
            <button
              type="button"
              disabled={saving}
              aria-label={`Remove ${t}`}
              onClick={() => void save(tags.filter((x) => x !== t))}
              className="text-cpcqc-purple/70 hover:text-cpcqc-purple disabled:opacity-50"
            >
              <X size={11} aria-hidden />
            </button>
          </span>
        ))}
      </div>

      <form
        className="mt-3 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim()) void save([...tags, draft]);
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          list={`cohort-suggestions-${hospitalId}`}
          placeholder="Add a cohort…"
          disabled={saving}
          className="rounded-full border border-cpcqc-purple-dark/15 px-3 py-1.5 text-sm text-cpcqc-purple-dark"
        />
        {/* Existing cohorts offered as suggestions so the same group does not
            end up under two slightly different names. */}
        <datalist id={`cohort-suggestions-${hospitalId}`}>
          {suggestions.map((k) => (
            <option key={k} value={k} />
          ))}
        </datalist>
        <button
          type="submit"
          disabled={saving || !draft.trim()}
          className="rounded-full bg-cpcqc-purple px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-white hover:bg-cpcqc-purple/90 disabled:opacity-50"
        >
          Add
        </button>
      </form>

      {error && <p className="mt-2 text-sm text-cpcqc-pink-dark">{error}</p>}
    </div>
  );
}
