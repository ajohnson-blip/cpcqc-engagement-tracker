import { describe, expect, it } from 'vitest';
import {
  calendarYear,
  cohortCoversYear,
  coveredYears,
  defaultProgramYear,
  judgedAsOf,
  hospitalsSeeCohort,
  hospitalsSeeYear,
} from './program-year.js';

describe('calendarYear', () => {
  it('uses Colorado time', () => {
    // 11 PM Dec 31 in Colorado is already Jan 1 in UTC.
    expect(calendarYear(new Date('2027-01-01T06:00:00Z'))).toBe(2026);
    expect(calendarYear(new Date('2027-01-01T07:00:00Z'))).toBe(2027);
  });
});

describe('defaultProgramYear', () => {
  const years = [2026, 2027];
  const jan = new Date('2027-01-15T18:00:00Z');

  it('stays on the old year while it is open, even after Dec 31', () => {
    expect(defaultProgramYear(years, new Set(), new Date('2026-12-14T18:00:00Z'))).toBe(2026);
    expect(defaultProgramYear(years, new Set(), jan)).toBe(2026);
    expect(defaultProgramYear(years, new Set(), new Date('2027-04-01T18:00:00Z'))).toBe(2026);
  });

  it('moves on once the old year is closed out', () => {
    expect(defaultProgramYear(years, new Set([2026]), jan)).toBe(2027);
  });

  it('never opens on a year that has not started', () => {
    expect(defaultProgramYear([2027], new Set(), new Date('2026-12-14T18:00:00Z'))).toBe(2026);
  });

  it('falls back to the calendar year', () => {
    expect(defaultProgramYear([], new Set(), jan)).toBe(2027);
    expect(defaultProgramYear(years, new Set([2026, 2027]), jan)).toBe(2027);
  });
});

describe('judgedAsOf', () => {
  const lastMoment = '2026-12-31T23:59:59.999Z';

  it('holds an ended, open year at Dec 31', () => {
    expect(judgedAsOf(2026, new Date('2027-01-01T00:00:00Z'), false).toISOString()).toBe(lastMoment);
    expect(judgedAsOf(2026, new Date('2027-05-01T00:00:00Z'), false).toISOString()).toBe(lastMoment);
  });

  it('leaves the date alone during the year and once the year is closed', () => {
    const june = new Date('2026-06-01T12:00:00Z');
    const feb = new Date('2027-02-01T07:00:00Z');
    expect(judgedAsOf(2026, june, false)).toBe(june);
    expect(judgedAsOf(2026, feb, true)).toBe(feb);
  });

  it('never holds back a year that is just starting', () => {
    const jan = new Date('2027-01-15T12:00:00Z');
    expect(judgedAsOf(2027, jan, false)).toBe(jan);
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

describe('what hospitals see before a year starts', () => {
  const dec = new Date('2026-12-14T19:00:00Z');
  const newYearsEveEvening = new Date('2027-01-01T03:00:00Z'); // 8 PM Dec 31 in Colorado
  const newYearsDay = new Date('2027-01-01T08:00:00Z'); // 1 AM Jan 1 in Colorado

  it('shows a program year from its Jan 1, Colorado time', () => {
    expect(hospitalsSeeYear(2026, dec)).toBe(true);
    expect(hospitalsSeeYear(2027, dec)).toBe(false);
    expect(hospitalsSeeYear(2027, newYearsEveEvening)).toBe(false);
    expect(hospitalsSeeYear(2027, newYearsDay)).toBe(true);
  });

  it('shows a cohort from its start date', () => {
    const c2027 = { startDate: '2027-01-01' };
    expect(hospitalsSeeCohort(c2027, newYearsEveEvening)).toBe(false);
    expect(hospitalsSeeCohort(c2027, newYearsDay)).toBe(true);
    expect(hospitalsSeeCohort({ startDate: '2026-01-01' }, dec)).toBe(true);
  });
});
