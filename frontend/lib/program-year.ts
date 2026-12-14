/**
 * The program year the tracker treats as current. The old year stays current
 * through January, while its December data comes in, and the new year takes
 * over on Feb 1 (Colorado time). Mirrors backend/src/utils/program-year.ts.
 */
export const PROGRAM_YEAR_SWITCH_MONTH = 2;

export function currentProgramYear(now: Date = new Date()): number {
  const day = now.toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  return month < PROGRAM_YEAR_SWITCH_MONTH ? year - 1 : year;
}
