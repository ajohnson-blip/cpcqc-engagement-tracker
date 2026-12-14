import { describe, expect, it } from 'vitest';
import {
  cohortCoversYear,
  coveredYears,
  currentProgramYear,
  judgedAsOf,
  programYearFinalAt,
} from './program-year.js';

describe('currentProgramYear', () => {
  it('keeps the old year through January, in Colorado time', () => {
    expect(currentProgramYear(new Date('2026-12-14T18:00:00Z'))).toBe(2026);
    // 11 PM Dec 31 in Colorado is already Jan 1 in UTC.
    expect(currentProgramYear(new Date('2027-01-01T06:00:00Z'))).toBe(2026);
    expect(currentProgramYear(new Date('2027-01-22T18:00:00Z'))).toBe(2026);
    // 11:59 PM Jan 31 in Colorado.
    expect(currentProgramYear(new Date('2027-02-01T06:59:00Z'))).toBe(2026);
  });

  it('switches at midnight Feb 1, Colorado time', () => {
    expect(currentProgramYear(new Date('2027-02-01T07:00:00Z'))).toBe(2027);
    expect(currentProgramYear(new Date('2027-06-30T18:00:00Z'))).toBe(2027);
  });
});

describe('programYearFinalAt', () => {
  it('is midnight Feb 1 of the next year, Colorado time', () => {
    expect(programYearFinalAt(2026).toISOString()).toBe('2027-02-01T07:00:00.000Z');
  });
});

describe('judgedAsOf', () => {
  const lastMoment = '2026-12-31T23:59:59.999Z';

  it('holds the year at Dec 31 during close-out', () => {
    expect(judgedAsOf(2026, new Date('2027-01-01T00:00:00Z')).toISOString()).toBe(lastMoment);
    expect(judgedAsOf(2026, new Date('2027-02-01T06:59:59Z')).toISOString()).toBe(lastMoment);
  });

  it('leaves the date alone during the year and once the year is final', () => {
    const june = new Date('2026-06-01T12:00:00Z');
    const feb = new Date('2027-02-01T07:00:00Z');
    expect(judgedAsOf(2026, june)).toBe(june);
    expect(judgedAsOf(2026, feb)).toBe(feb);
  });

  it('never holds back a year that is just starting', () => {
    const jan = new Date('2027-01-15T12:00:00Z');
    expect(judgedAsOf(2027, jan)).toBe(jan);
  });
});

describe('cohort years', () => {
  const oneYear = { startDate: '2026-01-01', endDate: '2026-12-31' };
  const twoYear = { startDate: '2026-01-01', endDate: '2027-12-31' };
  const next = { startDate: '2027-01-01', endDate: '2027-12-31' };

  it('knows which years a cohort covers', () => {
    expect(cohortCoversYear(oneYear, 2026)).toBe(true);
    expect(cohortCoversYear(oneYear, 2027)).toBe(false);
    expect(cohortCoversYear(twoYear, 2027)).toBe(true);
  });

  it('lists every year covered, oldest first', () => {
    expect(coveredYears([next, oneYear, twoYear])).toEqual([2026, 2027]);
    expect(coveredYears([])).toEqual([]);
  });
});
