/**
 * The HRA checklist's rules: which quarter it opens on, and what each choice
 * records on a task. The choices are the task editor's own for a readiness
 * assessment (manage-task-modal.tsx), so a checklist save and a Manage task
 * save leave a task exactly the same.
 *
 * Pure, so it is testable without a database.
 */

export type HraSet = 'on_time' | 'late' | 'not_submitted' | 'not_started';

export const HRA_SETS: ReadonlyArray<{ value: HraSet; label: string }> = [
  { value: 'on_time', label: 'Submitted on time' },
  { value: 'late', label: 'Submitted late' },
  { value: 'not_submitted', label: 'Not submitted' },
  { value: 'not_started', label: 'Reset to not started' },
];

/** The status and outcome a choice writes, as Manage task sends them. */
export function hraSetToTask(set: HraSet): {
  status: 'complete' | 'not_started';
  outcome: 'on_time' | 'late' | 'not_submitted' | null;
} {
  return set === 'not_started' ? { status: 'not_started', outcome: null } : { status: 'complete', outcome: set };
}

/**
 * The quarter the checklist opens on: the latest one due by a month from
 * today, which is the one PMs are recording around its deadline (Q4, due
 * Dec 1, through December), else the earliest there is. Periods are
 * "2026-Q4"; due dates and today are YYYY-MM-DD.
 */
export function defaultHraPeriod(
  periods: ReadonlyArray<{ period: string; dueOn: string | null }>,
  today: string,
): string | null {
  if (periods.length === 0) return null;
  const horizon = addDays(today, 30);
  const due = periods
    .filter((p) => p.dueOn !== null && p.dueOn <= horizon)
    .sort((a, b) => a.dueOn!.localeCompare(b.dueOn!) || a.period.localeCompare(b.period));
  if (due.length > 0) return due[due.length - 1]!.period;
  return [...periods].sort((a, b) => a.period.localeCompare(b.period))[0]!.period;
}

function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
}
