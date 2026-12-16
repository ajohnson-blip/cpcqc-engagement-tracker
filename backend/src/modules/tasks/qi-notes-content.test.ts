import { describe, expect, it } from 'vitest';
import { buildQiNotesEmail, hasNotesToSend, initiativeShortName, longDate, standardWording } from './qi-notes-content.js';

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
        expect(text.indexOf('HOUSEKEEPING')).toBeLessThan(text.indexOf('PROGRESS AND SUCCESSES'));
    expect(text).toContain('Aim 1: Teach-back for 90% of discharges');
    expect(text).toContain('   - Teach-back script (Act, Adopt): Works on days');
    expect(text).not.toContain('Done already');
    expect(text).toContain('FILES IN THE TRACKER\n   - Kickoff handout.pdf');
    expect(text).toContain('NEXT 1:1: March 4, 2027');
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

  it('starts with the standard wording, which the advisor can change', () => {
    const standard = standardWording(input);
    expect(standard.opening).toBe(
      'Hello Example Valley Hospital team,\n\nHere are the notes from your Turning the Tide QI 1:1 on December 10, 2026.',
    );
    const plain = buildQiNotesEmail(input);
    expect(plain.subject).toBe(standard.subject);
    expect(plain.opening).toBe(standard.opening);
    expect(plain.text.startsWith(standard.opening)).toBe(true);

    const own = buildQiNotesEmail({
      ...input,
      subject: '  Notes   from today  ',
      opening: 'Hi Maria and Jo,\n\nThanks for a great call! See <this>: www.example.test/agenda',
    });
    expect(own.subject).toBe('Notes from today');
    expect(own.text.startsWith('Hi Maria and Jo,')).toBe(true);
    expect(own.html).toContain('<p style="margin:0 0 12px;">Hi Maria and Jo,</p>');
    expect(own.html).toContain('See &lt;this&gt;: <a href="https://www.example.test/agenda"');
    expect(own.html).not.toContain('Hello Example Valley Hospital team');

    // Blank means the standard wording.
    expect(buildQiNotesEmail({ ...input, subject: ' ', opening: '\n' }).opening).toBe(standard.opening);
  });
});
