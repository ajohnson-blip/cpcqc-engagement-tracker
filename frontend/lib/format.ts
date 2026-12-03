import { format, parseISO, isValid } from 'date-fns';
import type { TaskType } from './types';

export function fmtDate(iso: string | null | undefined, dateFormat = 'MMM d, yyyy'): string {
  if (!iso) return '—';
  const d = typeof iso === 'string' ? parseISO(iso) : iso;
  if (!isValid(d)) return iso ?? '—';
  return format(d, dateFormat);
}

/**
 * Whole days from UTC-today to a YYYY-MM-DD date. 0 = the date is today,
 * 1 = tomorrow, negative = in the past. UTC throughout to match how the
 * backend compares enrollment-window dates (bare DATE values, no tz).
 */
export function daysUntilUtc(iso: string): number {
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const t = new Date(`${iso}T00:00:00Z`);
  const targetUtc = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
  return Math.round((targetUtc - todayUtc) / 86_400_000);
}

/** "closes today" / "closes tomorrow" / "closes in N days" for a day count. */
export function closesInLabel(days: number): string {
  if (days <= 0) return 'closes today';
  if (days === 1) return 'closes tomorrow';
  return `closes in ${days} days`;
}

/**
 * A moment as Colorado sees it, wherever the reader is: "Dec 2, 2026, 3:14 PM MST".
 */
export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    timeZone: 'America/Denver',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
}

export function fmtPeriod(period: string): string {
  // "2026-Q1" → "Q1 2026"; "2026-03" → "Mar 2026"; "2026-annual" → "Annual 2026"
  const m = /^(\d{4})-(.+)$/.exec(period);
  if (!m) return period;
  const [, year, rest] = m;
  if (rest === 'annual') return `Annual ${year}`;
  if (/^Q[1-4]$/.test(rest!)) return `${rest} ${year}`;
  if (/^\d{2}$/.test(rest!)) {
    const monthNum = parseInt(rest!, 10);
    const monthName = format(new Date(2000, monthNum - 1, 1), 'MMM');
    return `${monthName} ${year}`;
  }
  return period;
}

export const TASK_TYPE_LABEL: Record<TaskType, string> = {
  enrollment_form: 'Enrollment Form',
  meeting_attendance: 'Meeting attendance',
  qi_advising: 'QI advising session',
  data_submission: 'Data submission',
  readiness_assessment: 'Readiness assessment',
  other: 'Other',
};
