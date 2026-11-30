import { describe, expect, it } from 'vitest';
import { defaultHraPeriod, hraSetToTask } from './hra-checklist-plan.js';

describe('hraSetToTask', () => {
  it('records what Manage task records for a readiness assessment', () => {
    expect(hraSetToTask('on_time')).toEqual({ status: 'complete', outcome: 'on_time' });
    expect(hraSetToTask('late')).toEqual({ status: 'complete', outcome: 'late' });
    expect(hraSetToTask('not_submitted')).toEqual({ status: 'complete', outcome: 'not_submitted' });
    expect(hraSetToTask('not_started')).toEqual({ status: 'not_started', outcome: null });
  });
});

describe('defaultHraPeriod', () => {
  const periods = [
    { period: '2026-Q1', dueOn: '2026-03-31' },
    { period: '2026-Q4', dueOn: '2026-12-01' },
    { period: '2027-Q1', dueOn: '2027-03-31' },
  ];

  it('opens on the quarter coming due', () => {
    expect(defaultHraPeriod(periods, '2026-11-30')).toBe('2026-Q4');
  });
  it('stays on it through the month after its deadline, while PMs record it', () => {
    expect(defaultHraPeriod(periods, '2026-12-20')).toBe('2026-Q4');
  });
  it('moves on as the next one comes due', () => {
    expect(defaultHraPeriod(periods, '2027-03-05')).toBe('2027-Q1');
  });
  it('opens on the earliest when none is due yet', () => {
    expect(defaultHraPeriod(periods, '2026-01-10')).toBe('2026-Q1');
    expect(defaultHraPeriod([], '2026-11-30')).toBeNull();
  });
});
