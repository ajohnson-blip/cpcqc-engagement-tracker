import { describe, expect, it } from 'vitest';
import {
  evaluateProgramYear,
  yearProgressFraction,
  type ProgramYearThresholds,
  type ProgramYearProgress,
  type EvaluationContext,
} from './compliance.service.js';

// HRAs are required bi-annually for every initiative and track, so active and
// SPARK configs carry requiredAssessments: 2 just like sustainability.
const activeThresholds: ProgramYearThresholds = {
  requiredMeetings: 9,
  requiredAdvising: 4,
  requiredDataPeriods: 12,
  // Active monthly: 9 of 12 data submissions (3-month skip allowance).
  dataSubmissionsMin: 9,
  requiredAssessments: 2,
};

const sparkThresholds: ProgramYearThresholds = {
  requiredMeetings: 9,
  requiredAdvising: 4,
  requiredDataPeriods: 4,
  dataSubmissionsMin: 3, // ≥3 of 4 quarters
  requiredAssessments: 2,
};

const sustainabilityThresholds: ProgramYearThresholds = {
  requiredMeetings: 4,
  requiredAdvising: 2,
  requiredDataPeriods: 1,
  dataSubmissionsMin: 1,
  requiredAssessments: 2,
};

const enrolled = (overrides: Partial<ProgramYearProgress> = {}): ProgramYearProgress => ({
  meetingsAttended: 0,
  advisingCompleted: 0,
  dataSubmissionsCompleted: 0,
  assessmentsCompleted: 0,
  enrollmentStatus: 'enrolled',
  ...overrides,
});

const earlyInYear = (): EvaluationContext => ({ programYear: 2026, asOf: new Date('2026-02-15T12:00:00Z') });
const midYear = (): EvaluationContext => ({ programYear: 2026, asOf: new Date('2026-07-01T12:00:00Z') });
const lateInYear = (): EvaluationContext => ({ programYear: 2026, asOf: new Date('2026-11-15T12:00:00Z') });
// After the year has been closed out, so its results are final. Until then an
// ended year is still in close-out (see 'Close-out' below).
const afterYear = (): EvaluationContext => ({
  programYear: 2026,
  asOf: new Date('2027-02-15T12:00:00Z'),
  yearClosed: true,
});
const closeOut = (): EvaluationContext => ({ programYear: 2026, asOf: new Date('2027-01-15T12:00:00Z') });

describe('yearProgressFraction', () => {
  it('returns 0 before the year', () => {
    expect(yearProgressFraction(2026, new Date('2025-12-31T23:00:00Z'))).toBe(0);
  });
  it('returns 1 after the year', () => {
    expect(yearProgressFraction(2026, new Date('2027-02-01T00:00:00Z'))).toBe(1);
  });
  it('returns ~0.5 mid year', () => {
    const f = yearProgressFraction(2026, new Date('2026-07-02T12:00:00Z'));
    expect(f).toBeGreaterThan(0.49);
    expect(f).toBeLessThan(0.51);
  });
});

describe('active track — happy path', () => {
  it('fully on-track hospital is on_track or met at mid-year', () => {
    // The Q1 HRA deadline (Mar 31) has passed by mid-year, so a hospital that
    // is "fully on track" must have at least the Q1 HRA done — otherwise the
    // schedule-aware HRA evaluator (correctly) flips assessments to at_risk.
    const result = evaluateProgramYear(
      activeThresholds,
      enrolled({
        meetingsAttended: 5,
        advisingCompleted: 2,
        dataSubmissionsCompleted: 6,
        assessmentsCompleted: 1,
      }),
      midYear(),
    );
    expect(result.meetings.status).toBe('on_track');
    expect(result.advising.status).toBe('on_track');
    expect(result.dataSubmissions.status).toBe('on_track');
    expect(result.overall).toBe('on_track');
  });

  it('completing all requirements early returns met for each', () => {
    const result = evaluateProgramYear(
      activeThresholds,
      enrolled({
        meetingsAttended: 9,
        advisingCompleted: 4,
        dataSubmissionsCompleted: 12,
        assessmentsCompleted: 2,
      }),
      midYear(),
    );
    expect(result.meetings.status).toBe('met');
    expect(result.advising.status).toBe('met');
    expect(result.dataSubmissions.status).toBe('met');
    expect(result.assessments?.status).toBe('met');
    expect(result.overall).toBe('met');
  });
});

describe('Meetings and data — monthly milestone pace', () => {
  // Active cohorts meet monthly (9 required out of 12 months) and submit
  // data monthly (12 required). The engine now flags at_risk when a
  // hospital is behind floor(monthsEnded × required / 12).
  it('active hospital with 0 meetings in June is at_risk', () => {
    const result = evaluateProgramYear(
      activeThresholds,
      enrolled({ advisingCompleted: 1, assessmentsCompleted: 1 }),
      { programYear: 2026, asOf: new Date('2026-06-02T12:00:00Z') },
    );
    // 5 months ended (Jan–May), skip allowance = 3 → expected = max(0, 5-3) = 2.
    expect(result.meetings.status).toBe('at_risk');
    expect(result.meetings.expected).toBe(2);
  });

  it('active hospital exactly on pace for meetings stays on_track', () => {
    const result = evaluateProgramYear(
      activeThresholds,
      enrolled({
        meetingsAttended: 3,
        advisingCompleted: 1,
        dataSubmissionsCompleted: 5,
        assessmentsCompleted: 1,
      }),
      { programYear: 2026, asOf: new Date('2026-06-02T12:00:00Z') },
    );
    expect(result.meetings.status).toBe('on_track');
    expect(result.dataSubmissions.status).toBe('on_track');
  });

  it('active hospital behind on data flags at_risk independently', () => {
    const result = evaluateProgramYear(
      activeThresholds,
      enrolled({
        meetingsAttended: 3,
        advisingCompleted: 1,
        dataSubmissionsCompleted: 1,
        assessmentsCompleted: 1,
      }),
      { programYear: 2026, asOf: new Date('2026-06-02T12:00:00Z') },
    );
    // 5 months ended, skip allowance = 3 → expected = 2, completed = 1.
    expect(result.dataSubmissions.status).toBe('at_risk');
    expect(result.dataSubmissions.expected).toBe(2);
    expect(result.meetings.status).toBe('on_track');
  });

  it('sustainability meetings use quarterly milestones', () => {
    // 4 required, schedule = Q1+Q2+Q3+Q4. At June 2 only Q1 has passed.
    const result = evaluateProgramYear(
      sustainabilityThresholds,
      enrolled({ meetingsAttended: 1, advisingCompleted: 0, assessmentsCompleted: 1 }),
      { programYear: 2026, asOf: new Date('2026-06-02T12:00:00Z') },
    );
    expect(result.meetings.status).toBe('on_track');
    expect(result.meetings.expected).toBe(1);
  });
});

describe('QI advising — quarterly milestone schedule', () => {
  // Active hospitals attend one advising session per quarter (Q1, Q2, Q3, Q4).
  // The engine now flags at_risk when a quarter's deadline has passed without
  // a session, matching the policy and matching how HRAs are judged.
  it('active hospital with 0 sessions after Q1 deadline → at_risk (Wray case)', () => {
    // June 2, 2026 — Q1 ended Mar 31, no advising recorded.
    const result = evaluateProgramYear(
      activeThresholds,
      enrolled({ advisingCompleted: 0 }),
      { programYear: 2026, asOf: new Date('2026-06-02T12:00:00Z') },
    );
    expect(result.advising.status).toBe('at_risk');
    expect(result.advising.expected).toBe(1);
  });

  it('active hospital with 1 session after Q1 deadline → on_track (caught up)', () => {
    const result = evaluateProgramYear(
      activeThresholds,
      enrolled({ advisingCompleted: 1 }),
      { programYear: 2026, asOf: new Date('2026-06-02T12:00:00Z') },
    );
    expect(result.advising.status).toBe('on_track');
  });

  it('active hospital before any quarter deadline → on_track even at 0 sessions', () => {
    // Mid-February: Q1 ends Mar 31; no deadline passed yet.
    const result = evaluateProgramYear(
      activeThresholds,
      enrolled({ advisingCompleted: 0 }),
      { programYear: 2026, asOf: new Date('2026-02-15T12:00:00Z') },
    );
    expect(result.advising.status).toBe('on_track');
    expect(result.advising.expected).toBe(0);
  });

  it('sustainability hospital uses bi-annual schedule (Q2 + Q4)', () => {
    // June 2: Q2 (June 30) hasn't passed yet, so 0 sessions still on_track.
    const result = evaluateProgramYear(
      sustainabilityThresholds,
      enrolled({ advisingCompleted: 0, assessmentsCompleted: 1 }),
      { programYear: 2026, asOf: new Date('2026-06-02T12:00:00Z') },
    );
    expect(result.advising.status).toBe('on_track');
    // After Q2's June 30 deadline, 0 sessions flips to at_risk.
    const afterQ2 = evaluateProgramYear(
      sustainabilityThresholds,
      enrolled({ advisingCompleted: 0, assessmentsCompleted: 1 }),
      { programYear: 2026, asOf: new Date('2026-07-15T12:00:00Z') },
    );
    expect(afterQ2.advising.status).toBe('at_risk');
  });
});

describe('active track — at risk / not met', () => {
  it('hospital with no progress in November is at_risk on multiple axes', () => {
    // Late in year + zero progress = catastrophically behind.
    const result = evaluateProgramYear(activeThresholds, enrolled(), lateInYear());
    expect(result.meetings.status).toBe('at_risk');
    expect(result.advising.status).toBe('at_risk');
    expect(result.dataSubmissions.status).toBe('at_risk');
    expect(result.overall).toBe('at_risk');
  });

  it('after year ends with incomplete requirements is not_met', () => {
    const result = evaluateProgramYear(
      activeThresholds,
      // data: 8 < 9 required (the 9-of-12 minimum).
      enrolled({ meetingsAttended: 7, advisingCompleted: 3, dataSubmissionsCompleted: 8 }),
      afterYear(),
    );
    expect(result.meetings.status).toBe('not_met');
    expect(result.advising.status).toBe('not_met');
    expect(result.dataSubmissions.status).toBe('not_met');
    expect(result.overall).toBe('not_met');
  });

  it('early-in-year hospital with first month done is on_track', () => {
    // Mid-February (only Jan ended): under the new monthly-milestone rule a
    // hospital with 1 data submission (the Jan one) is caught up. Meetings
    // expect 0 by Feb 15 (floor(1 × 9 / 12) = 0), so 0 there is fine too.
    const result = evaluateProgramYear(
      activeThresholds,
      enrolled({ dataSubmissionsCompleted: 1 }),
      earlyInYear(),
    );
    expect(result.meetings.status).toBe('on_track');
    expect(result.dataSubmissions.status).toBe('on_track');
  });

  it('mid-year hospital exactly on pace stays on_track', () => {
    // July 1 (six month-ends passed): each milestone-aware evaluator wants the
    // hospital caught up to floor(6 × required / 12) — 4 meetings, 6 data
    // submissions, and 2 advising sessions (Q1 + Q2 quarterly deadlines).
    const result = evaluateProgramYear(
      activeThresholds,
      enrolled({ meetingsAttended: 4, advisingCompleted: 2, dataSubmissionsCompleted: 6 }),
      midYear(),
    );
    expect(result.meetings.status).toBe('on_track');
    expect(result.advising.status).toBe('on_track');
    expect(result.dataSubmissions.status).toBe('on_track');
  });
});

describe('SPARK quarterly data with 3-of-4 rule', () => {
  it('3 quarters submitted = met (even though 4 are possible)', () => {
    const result = evaluateProgramYear(
      sparkThresholds,
      enrolled({ meetingsAttended: 9, advisingCompleted: 4, dataSubmissionsCompleted: 3 }),
      afterYear(),
    );
    expect(result.dataSubmissions.status).toBe('met');
  });

  it('2 quarters submitted at year end = not_met for data', () => {
    const result = evaluateProgramYear(
      sparkThresholds,
      enrolled({ meetingsAttended: 9, advisingCompleted: 4, dataSubmissionsCompleted: 2 }),
      afterYear(),
    );
    expect(result.dataSubmissions.status).toBe('not_met');
  });
});

describe('sustainability track (SOAR 2026)', () => {
  it('meets the lower bar (4/2/1/2)', () => {
    const result = evaluateProgramYear(
      sustainabilityThresholds,
      enrolled({
        meetingsAttended: 4,
        advisingCompleted: 2,
        dataSubmissionsCompleted: 1,
        assessmentsCompleted: 2,
      }),
      afterYear(),
    );
    expect(result.overall).toBe('met');
    expect(result.assessments?.status).toBe('met');
  });

  it('missing one HRA after year end is not_met', () => {
    const result = evaluateProgramYear(
      sustainabilityThresholds,
      enrolled({
        meetingsAttended: 4,
        advisingCompleted: 2,
        dataSubmissionsCompleted: 1,
        assessmentsCompleted: 1,
      }),
      afterYear(),
    );
    expect(result.assessments?.status).toBe('not_met');
    expect(result.overall).toBe('not_met');
  });

  it('does not produce an assessments result when requiredAssessments is 0', () => {
    // The engine only evaluates HRAs when requiredAssessments > 0. (In production
    // every track now requires 2; this guards the zero branch directly.)
    const noHraThresholds: ProgramYearThresholds = { ...activeThresholds, requiredAssessments: 0 };
    const result = evaluateProgramYear(
      noHraThresholds,
      enrolled({ meetingsAttended: 9, advisingCompleted: 4, dataSubmissionsCompleted: 12 }),
      afterYear(),
    );
    expect(result.assessments).toBeUndefined();
  });
});

describe('withdrawn / unenrolled hospitals', () => {
  it('withdrawn hospital flags enrollment requirement', () => {
    const result = evaluateProgramYear(
      activeThresholds,
      enrolled({
        enrollmentStatus: 'withdrawn',
        meetingsAttended: 5,
        advisingCompleted: 2,
        dataSubmissionsCompleted: 6,
      }),
      midYear(),
    );
    expect(result.enrollment.status).toBe('at_risk');
    // Non-enrollment requirements are still evaluated independently
    expect(result.meetings.status).toBe('on_track');
  });
});

// ---------------------------------------------------------------------------
// Slot-based per-quarter milestones (advising 1:1s + quarterly cohort meetings).
// Regression for: a missed Q1 must flag at_risk even when a later quarter was
// completed early (the "Wray" case).
// ---------------------------------------------------------------------------
describe('slot-based quarterly milestones', () => {
  // June 18: Q1's deadline (Mar 31) has passed; Q2's (Jun 30) has not.
  const afterQ1BeforeQ2 = (extra: Partial<EvaluationContext> = {}): EvaluationContext => ({
    programYear: 2026,
    asOf: new Date('2026-06-18T12:00:00Z'),
    ...extra,
  });

  it('advising: missed Q1 is at_risk even though Q2 was done early (the Wray case)', () => {
    const progress = enrolled({ advisingCompleted: 1 }); // only the Q2 session counts
    // Count-based fallback (no per-quarter data) masks the miss as on_track…
    expect(
      evaluateProgramYear(activeThresholds, progress, afterQ1BeforeQ2()).advising.status,
    ).toBe('on_track');
    // …but slot-based sees Q1 specifically missing → at_risk.
    const result = evaluateProgramYear(
      activeThresholds,
      progress,
      afterQ1BeforeQ2({ advisingQuartersDone: ['Q2'] }),
    );
    expect(result.advising.status).toBe('at_risk');
  });

  it('advising: Q1 done on time is on_track', () => {
    const result = evaluateProgramYear(
      activeThresholds,
      enrolled({ advisingCompleted: 1 }),
      afterQ1BeforeQ2({ advisingQuartersDone: ['Q1'] }),
    );
    expect(result.advising.status).toBe('on_track');
  });

  it('advising: all four done by year end is met; a missed quarter is not_met', () => {
    expect(
      evaluateProgramYear(activeThresholds, enrolled({ advisingCompleted: 4 }), {
        programYear: 2026,
        asOf: new Date('2027-02-15T12:00:00Z'),
        yearClosed: true,
        advisingQuartersDone: ['Q1', 'Q2', 'Q3', 'Q4'],
      }).advising.status,
    ).toBe('met');
    expect(
      evaluateProgramYear(activeThresholds, enrolled({ advisingCompleted: 3 }), {
        programYear: 2026,
        asOf: new Date('2027-02-15T12:00:00Z'),
        yearClosed: true,
        advisingQuartersDone: ['Q1', 'Q2', 'Q3'],
      }).advising.status,
    ).toBe('not_met');
  });

  it('sustainability advising (Q2/Q4): not penalized in June — Q2 deadline has not passed', () => {
    const result = evaluateProgramYear(
      sustainabilityThresholds,
      enrolled(),
      afterQ1BeforeQ2({ advisingQuartersDone: [] }),
    );
    expect(result.advising.status).toBe('on_track');
  });

  it('quarterly cohort meetings: a missed Q1 meeting flags at_risk too', () => {
    const result = evaluateProgramYear(
      sustainabilityThresholds,
      enrolled({ meetingsAttended: 1 }),
      afterQ1BeforeQ2({ meetingQuartersDone: ['Q2'] }),
    );
    expect(result.meetings.status).toBe('at_risk');
  });
});

describe('Close-out', () => {
  // 8 of 9 data submissions on Jan 15: December data isn't due until Jan 8–22,
  // so the year isn't over for this hospital yet.
  const shortOnData = enrolled({
    meetingsAttended: 9,
    advisingCompleted: 4,
    dataSubmissionsCompleted: 8,
    assessmentsCompleted: 2,
  });

  it('does not mark a requirement not met before the year is closed out', () => {
    const r = evaluateProgramYear(activeThresholds, shortOnData, closeOut());
    expect(r.dataSubmissions.status).not.toBe('not_met');
    expect(r.overall).not.toBe('not_met');
  });

  it('judges the year as it stood on Dec 31 during January', () => {
    const jan = evaluateProgramYear(activeThresholds, shortOnData, closeOut());
    const dec31 = evaluateProgramYear(activeThresholds, shortOnData, {
      programYear: 2026,
      asOf: new Date('2026-12-31T23:59:59.999Z'),
    });
    expect(jan).toEqual(dec31);
  });

  it('stays provisional for as long as the year is open', () => {
    const r = evaluateProgramYear(activeThresholds, shortOnData, {
      programYear: 2026,
      asOf: new Date('2027-04-01T12:00:00Z'),
    });
    expect(r.dataSubmissions.status).not.toBe('not_met');
  });

  it('marks it not met once the year is closed out', () => {
    const r = evaluateProgramYear(activeThresholds, shortOnData, { ...closeOut(), yearClosed: true });
    expect(r.dataSubmissions.status).toBe('not_met');
  });

  it('counts December data that arrives in January', () => {
    const r = evaluateProgramYear(
      activeThresholds,
      { ...shortOnData, dataSubmissionsCompleted: 9 },
      closeOut(),
    );
    expect(r.dataSubmissions.status).toBe('met');
  });

  it('leaves the next year alone', () => {
    const r = evaluateProgramYear(activeThresholds, enrolled(), {
      programYear: 2027,
      asOf: new Date('2027-01-15T12:00:00Z'),
    });
    expect(r.enrollment.status).toBe('met');
    expect(r.overall).not.toBe('not_met');
  });
});
