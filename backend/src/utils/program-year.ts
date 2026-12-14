/**
 * How the tracker handles more than one program year at a time.
 *
 * Program years run Jan 1 – Dec 31, but a year isn't done on Dec 31: its
 * December data is due in January, and CPCQC reports it to CDPHE only once
 * every task is settled. Meanwhile the next year's cohorts start (onboarding
 * in early January). So both years run side by side, and an ended year stays
 * OPEN until a CPCQC admin closes it out (program_year_closeouts):
 *
 *   - An open year that has ended is judged as it stood on Dec 31, so nobody
 *     shows "not met" for December work that is still coming in.
 *   - Closing it makes its results final.
 *   - Staff screens default to the oldest open year that has started (2026
 *     until it's closed out, then 2027) and offer a switch to the others.
 *
 * These are the pure rules; program-years.service.ts reads the closed years.
 */

/** The calendar year in Colorado at the given instant. */
export function calendarYear(asOf: Date = new Date()): number {
  return Number(asOf.toLocaleDateString('en-CA', { timeZone: 'America/Denver' }).slice(0, 4));
}

/**
 * The program year staff screens open on: the oldest year that has started and
 * isn't closed. With nothing open, the calendar year.
 */
export function defaultProgramYear(
  years: readonly number[],
  closed: ReadonlySet<number>,
  asOf: Date = new Date(),
): number {
  const now = calendarYear(asOf);
  const open = years.filter((y) => y <= now && !closed.has(y)).sort((a, b) => a - b);
  return open[0] ?? now;
}

/**
 * The moment a program year is judged at. Once the year has ended and until it
 * is closed out, that is the year's last millisecond (so December items still
 * count as open); otherwise asOf unchanged.
 */
export function judgedAsOf(programYear: number, asOf: Date, closed: boolean): Date {
  if (closed) return asOf;
  const yearEnd = Date.UTC(programYear + 1, 0, 1);
  return asOf.getTime() >= yearEnd ? new Date(yearEnd - 1) : asOf;
}

/** Whether a cohort's dates cover the given program year. */
export function cohortCoversYear(
  cohort: { startDate: string | Date; endDate: string | Date },
  programYear: number,
): boolean {
  const start = new Date(cohort.startDate).getUTCFullYear();
  const end = new Date(cohort.endDate).getUTCFullYear();
  return start <= programYear && programYear <= end;
}

/** Every program year the given cohorts cover, oldest first. */
export function coveredYears(
  cohorts: Array<{ startDate: string | Date; endDate: string | Date }>,
): number[] {
  const years = new Set<number>();
  for (const c of cohorts) {
    const start = new Date(c.startDate).getUTCFullYear();
    const end = new Date(c.endDate).getUTCFullYear();
    for (let y = start; y <= end; y++) years.add(y);
  }
  return Array.from(years).sort((a, b) => a - b);
}

/** Today's date in Colorado, YYYY-MM-DD. */
export function coloradoToday(asOf: Date = new Date()): string {
  return asOf.toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
}

/**
 * Whether hospitals see a program year yet: from its Jan 1, Colorado time.
 * Staff see every year, so a new year's cohorts can be loaded and checked in
 * December before hospitals see them.
 */
export function hospitalsSeeYear(year: number, asOf: Date = new Date()): boolean {
  return year <= calendarYear(asOf);
}

/** Whether hospitals see a cohort yet: from its start date, Colorado time. */
export function hospitalsSeeCohort(cohort: { startDate: string }, asOf: Date = new Date()): boolean {
  return cohort.startDate <= coloradoToday(asOf);
}
