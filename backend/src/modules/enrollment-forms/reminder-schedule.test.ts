import { describe, expect, it } from 'vitest';
import { mountainLabel, mountainToUtc, mountainWallClock, scheduleProblem } from './reminder-schedule.js';

describe('mountainToUtc', () => {
  it('reads a Colorado time in winter (UTC-7)', () => {
    expect(mountainToUtc('2026-11-30T08:00')!.toISOString()).toBe('2026-11-30T15:00:00.000Z');
  });
  it('reads a Colorado time in summer (UTC-6)', () => {
    expect(mountainToUtc('2026-07-15T08:00')!.toISOString()).toBe('2026-07-15T14:00:00.000Z');
  });
  it('uses the right offset on the day clocks change', () => {
    // 2026-11-01: clocks fall back at 2 AM; 8 AM is already standard time.
    expect(mountainToUtc('2026-11-01T08:00')!.toISOString()).toBe('2026-11-01T15:00:00.000Z');
    // 2026-03-08: clocks spring forward at 2 AM; 8 AM is daylight time.
    expect(mountainToUtc('2026-03-08T08:00')!.toISOString()).toBe('2026-03-08T14:00:00.000Z');
  });
  it('refuses a time that does not exist or is malformed', () => {
    expect(mountainToUtc('2026-03-08T02:30')).toBeNull(); // skipped by spring-forward
    expect(mountainToUtc('2026-11-30 08:00')).toBeNull();
    expect(mountainToUtc('2026-11-30T8:00')).toBeNull();
    expect(mountainToUtc('2026-02-30T08:00')).toBeNull();
  });
  it('round-trips through the wall clock', () => {
    expect(mountainWallClock(mountainToUtc('2026-11-30T08:00')!)).toBe('2026-11-30T08:00');
  });
});

describe('mountainLabel', () => {
  it('names the day and time as CPCQC reads them', () => {
    expect(mountainLabel(new Date('2026-11-30T15:00:00Z'))).toBe('Monday, November 30 at 8:00 AM Mountain time');
  });
});

describe('scheduleProblem', () => {
  // Sunday, Nov 29, 2026, 1 PM Mountain.
  const now = new Date('2026-11-29T20:00:00Z');
  const monday8 = mountainToUtc('2026-11-30T08:00')!;

  it('accepts Monday 8 AM before forms close on Dec 1', () => {
    expect(scheduleProblem(monday8, now, '2026-12-01')).toBeNull();
  });
  it('wants time left to cancel', () => {
    expect(scheduleProblem(new Date(now.getTime() + 5 * 60_000), now, '2026-12-01')).toMatch(/at least 15 minutes/);
    expect(scheduleProblem(new Date(now.getTime() - 60_000), now, '2026-12-01')).toMatch(/at least 15 minutes/);
  });
  it('keeps within what the email service will hold', () => {
    expect(scheduleProblem(mountainToUtc('2026-12-03T08:00')!, now, null)).toMatch(/at most 72 hours/);
  });
  it('refuses a time after the forms close', () => {
    expect(scheduleProblem(mountainToUtc('2026-12-02T08:00')!, now, '2026-12-01')).toMatch(/after the enrollment forms close/);
  });
});
