/**
 * Wording shared by the annual report's PDF and spreadsheet methodology.
 */

/** The active tracks' data threshold. SPARK reported quarterly through 2026 and monthly from 2027. */
export function activeDataThreshold(year: number): string {
  return year >= 2027
    ? 'monthly data submissions (≥9 of 12 months, every initiative)'
    : 'monthly data submissions (TTT/SOAR/NEST all 12 months; SPARK ≥3 of 4 quarters)';
}
