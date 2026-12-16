import { describe, expect, it } from 'vitest';
import { buildQiNotesEmail, hasNotesToSend, initiativeShortName, longDate } from './qi-notes-content.js';

const payload = {
  sessionDate: '2026-12-10',
  housekeeping: 'Kickoff is Jan 7. Slides: https://example.org/kickoff',
  progress: 'Policy approved <for real>',
  priorities: 'Train night shift',
  nextSessionOn: '2027-03-04',
  aims: [
    {
      statement: 'Teach-back for 90% of discharges',
      tests: [{ change: 'Teach-back script', stage: 'act', decision: 'adopt', learning: 'Works on days' }],
    },
    { statement: 'Done already', tests: [], completedOn: '2026-11-01' },
  ],
};

const input = {
  hospitalName: 'Example Valley Hospital',
  initiativeName: 'Turning the Tide: Perinatal Substance Use',
  payload,
  sessionDate: '2026-12-10',
  fileNames: ['Kickoff handout.pdf'],
  trackerUrl: 'https://tracker.example.test/portal/enrollments/abc#qi-1-1s',
  senderName: 'Alex Rivera',
};

describe('the QI 1:1 notes email', () => {
  it('names the initiative in full words and the date', () => {
    expect(initiativeShortName('SPARK: Postpartum Discharge Transitions')).toBe('SPARK');
    expect(longDate('2027-01-07')).toBe('January 7, 2027');
    expect(buildQiNotesEmail(input).subject).toBe('Turning the Tide QI 1:1 notes: December 10, 2026');
  });

  it('leads with housekeeping, lists open aims only, and links to the tracker', () => {
    const { text } = buildQiNotesEmail(input);
    expect(text.indexOf('Housekeeping')).toBeLessThan(text.indexOf('Progress and successes'));
    expect(text).toContain('1. Teach-back for 90% of discharges');
    expect(text).toContain('   - Teach-back script (Act, Adopt): Works on days');
    expect(text).not.toContain('Done already');
    expect(text).toContain('Files in the tracker: Kickoff handout.pdf');
    expect(text).toContain('Next 1:1: March 4, 2027');
    expect(text).toContain(input.trackerUrl);
    expect(text).not.toMatch(/\bTT?T\b/);
  });

  it('escapes HTML and makes addresses clickable', () => {
    const { html } = buildQiNotesEmail(input);
    expect(html).toContain('Policy approved &lt;for real&gt;');
    expect(html).toContain('<a href="https://example.org/kickoff"');
    expect(html).not.toContain('<for real>');
  });

  it('has something to send only with notes or open aims', () => {
    expect(hasNotesToSend(payload)).toBe(true);
    expect(hasNotesToSend({ aims: [{ statement: 'x', tests: [], completedOn: '2026-01-01' }] })).toBe(false);
    expect(hasNotesToSend({ sessionDate: '2026-12-10' })).toBe(false);
  });
});
