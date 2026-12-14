/**
 * When the tracker moves from one program year to the next.
 *
 * Program years run Jan 1 – Dec 31, but a year isn't done on Dec 31: its
 * December data is due in January (the last deadline, Turning the Tide's, is
 * around Jan 22). So the tracker keeps the old year as the default through
 * January and switches on Feb 1, Mountain time. Until then the old year is
 * judged as it stood on Dec 31, so nobody shows "not met" for December work
 * that isn't due yet; its results become final on Feb 1.
 *
 * The frontend mirrors this rule in frontend/lib/program-year.ts.
 */

/** The month (1-12) on whose 1st the new program year becomes current. */
export const PROGRAM_YEAR_SWITCH_MONTH = 2;

/** Hours Colorado is behind UTC in February (MST; no daylight saving then). */
const MOUNTAIN_FEB_OFFSET_HOURS = 7;

/** YYYY-MM-DD in Colorado for the given instant. */
function coloradoDate(asOf: Date): { year: number; month: number } {
  const day = asOf.toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
  return { year: Number(day.slice(0, 4)), month: Number(day.slice(5, 7)) };
}

/** The program year the tracker treats as current: 2026 through Jan 31, 2027. */
export function currentProgramYear(asOf: Date = new Date()): number {
  const { year, month } = coloradoDate(asOf);
  return month < PROGRAM_YEAR_SWITCH_MONTH ? year - 1 : year;
}

/** The instant a program year's results become final: the switch day, midnight Mountain time. */
export function programYearFinalAt(programYear: number): Date {
  return new Date(
    Date.UTC(programYear + 1, PROGRAM_YEAR_SWITCH_MONTH - 1, 1, MOUNTAIN_FEB_OFFSET_HOURS),
  );
}

/**
 * The moment a program year is judged at. During close-out (after Dec 31,
 * before the year is final) that is the year's last millisecond, so December
 * items still count as open; otherwise it's asOf unchanged.
 */
export function judgedAsOf(programYear: number, asOf: Date): Date {
  const yearEnd = Date.UTC(programYear + 1, 0, 1);
  const t = asOf.getTime();
  if (t >= yearEnd && t < programYearFinalAt(programYear).getTime()) {
    return new Date(yearEnd - 1);
  }
  return asOf;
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
