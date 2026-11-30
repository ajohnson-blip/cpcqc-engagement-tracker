/**
 * Whether the enrollment forms are open, by the Colorado calendar.
 *
 * The window's dates are Colorado days: forms due December 1 can be filed
 * until 11:59 PM Mountain that day. It was once judged by the UTC date, which
 * turns over at 5 PM Mountain in winter (6 PM in summer), so on the last day
 * forms closed that evening and a hospital finishing one was turned away.
 *
 * Pure, so it is testable without a database.
 */

/** The date in Colorado, YYYY-MM-DD. */
export function coloradoDay(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
}

/** Before the first day, on any day from first to last inclusive, or after the last. */
export function windowState(
  opensAt: string,
  closesAt: string,
  now: Date = new Date(),
): 'before' | 'open' | 'after' {
  const today = coloradoDay(now);
  return today < opensAt ? 'before' : today > closesAt ? 'after' : 'open';
}
