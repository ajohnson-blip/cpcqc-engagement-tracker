import { describe, expect, it } from 'vitest';
import { coloradoDay, windowState } from './enrollment-window.js';

describe('windowState', () => {
  const open = (iso: string) => windowState('2026-11-05', '2026-12-01', new Date(iso));

  it('stays open through 11:59 PM Mountain on the last day', () => {
    // Dec 1, 5:00 PM Mountain: already Dec 2 in UTC, which used to close it.
    expect(open('2026-12-02T00:00:00Z')).toBe('open');
    // Dec 1, 11:59 PM Mountain.
    expect(open('2026-12-02T06:59:59Z')).toBe('open');
  });
  it('closes at midnight Mountain', () => {
    // Dec 2, 12:00 AM Mountain.
    expect(open('2026-12-02T07:00:00Z')).toBe('after');
  });
  it('opens at midnight Mountain on the first day', () => {
    expect(open('2026-11-05T06:59:59Z')).toBe('before'); // Nov 4, 11:59 PM Mountain
    expect(open('2026-11-05T07:00:00Z')).toBe('open'); // Nov 5, 12:00 AM Mountain
  });
});

describe('coloradoDay', () => {
  it('follows daylight saving time', () => {
    // July: Mountain is UTC-6, so 5:59 AM UTC is still the previous evening.
    expect(coloradoDay(new Date('2026-07-15T05:59:00Z'))).toBe('2026-07-14');
    expect(coloradoDay(new Date('2026-07-15T06:00:00Z'))).toBe('2026-07-15');
  });
});
