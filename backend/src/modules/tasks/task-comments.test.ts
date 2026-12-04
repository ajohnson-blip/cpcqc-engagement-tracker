import { describe, expect, it } from 'vitest';
import { commentNoticeEmail, noteAuthorLabel, noteStamp, taskTitle } from './task-comments.js';

const NOW = new Date('2026-12-02T22:14:00Z'); // 3:14 PM in Colorado
const USER = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('noteStamp', () => {
  it('stamps a new or changed comment', () => {
    expect(noteStamp(null, 'Call me', USER, NOW)).toEqual({ staffNoteUpdatedAt: NOW, staffNoteUpdatedBy: USER });
    expect(noteStamp('Old', 'New', 'redcap-soar-sync', NOW)).toEqual({
      staffNoteUpdatedAt: NOW,
      staffNoteUpdatedBy: 'redcap-soar-sync',
    });
  });

  it('leaves the time alone when the text is unchanged or not being written', () => {
    expect(noteStamp('Same', 'Same', USER, NOW)).toEqual({});
    expect(noteStamp('Kept', undefined, USER, NOW)).toEqual({});
    expect(noteStamp(null, undefined, USER, NOW)).toEqual({});
  });

  it('clears the time with the comment', () => {
    expect(noteStamp('Gone', null, USER, NOW)).toEqual({ staffNoteUpdatedAt: null, staffNoteUpdatedBy: null });
  });
});

describe('noteAuthorLabel', () => {
  const hospitalUser = { firstName: 'Jane', lastName: 'Doe', email: 'jane@ex-001.example.test', role: 'hospital_user' };

  it('names a hospital user, and marks CPCQC staff', () => {
    expect(noteAuthorLabel(USER, hospitalUser)).toBe('Jane Doe');
    expect(noteAuthorLabel(USER, { ...hospitalUser, role: 'cpcqc_staff' })).toBe('Jane Doe, CPCQC');
  });

  it('falls back to the email when the account has no name', () => {
    expect(noteAuthorLabel(USER, { ...hospitalUser, firstName: null, lastName: ' ' })).toBe(
      'jane@ex-001.example.test',
    );
  });

  it('names the sync and the import', () => {
    expect(noteAuthorLabel('redcap-ttt-sync', undefined)).toBe('REDCap sync');
    expect(noteAuthorLabel('redcap-sync', undefined)).toBe('REDCap sync');
    expect(noteAuthorLabel('pm-data-importer', undefined)).toBe('Spreadsheet import');
  });

  it('is null when nobody is known', () => {
    expect(noteAuthorLabel(null, undefined)).toBeNull();
    expect(noteAuthorLabel(USER, undefined)).toBeNull();
  });
});

describe('taskTitle', () => {
  it('adds the year the template name leaves out', () => {
    expect(taskTitle('Submit September SOAR data', '2026-09')).toBe('Submit September SOAR data, 2026');
    expect(taskTitle('Submit SOAR annual enrollment form', '2027-annual')).toBe(
      'Submit SOAR annual enrollment form, 2027',
    );
    expect(taskTitle('Odd task', 'odd')).toBe('Odd task');
  });
});

describe('commentNoticeEmail', () => {
  const base = {
    authorName: 'Jane Doe',
    authorEmail: 'jane@ex-001.example.test',
    hospitalName: 'Example Hospital',
    initiativeCode: 'SOAR',
    initiativeName: 'SOAR: Primary Cesarean Reduction',
    advisors: [{ name: 'Pat Advisor', email: 'pat@cpcqc.example.test' }],
    taskName: 'Submit September SOAR data',
    period: '2026-09',
    comment: 'We had zero primary cesareans in September.',
    previous: null,
    at: NOW,
    hospitalUrl: 'https://tracker.example.test/staff/hospitals/h1',
  };

  it('names the advisor, says who commented, on what, when, and links to the hospital', () => {
    const { subject, body } = commentNoticeEmail(base);
    expect(subject).toBe('[SOAR · Pat Advisor] Comment from Example Hospital: Submit September SOAR data, 2026');
    expect(body).toContain('QI advisor: Pat Advisor (pat@cpcqc.example.test)');
    expect(body).toContain('Jane Doe (jane@ex-001.example.test) at Example Hospital left a comment');
    expect(body).toContain('Task: Submit September SOAR data, 2026');
    expect(body).toContain('When: Wednesday, December 2 at 3:14 PM Mountain time');
    expect(body).toContain('Comment:\nWe had zero primary cesareans in September.');
    expect(body).toContain('https://tracker.example.test/staff/hospitals/h1');
    expect(body).not.toContain('It replaced');
  });

  it('shows what an updated comment replaced', () => {
    const { subject, body } = commentNoticeEmail({ ...base, previous: 'Data coming soon.' });
    expect(subject).toBe('[SOAR · Pat Advisor] Updated comment from Example Hospital: Submit September SOAR data, 2026');
    expect(body).toContain('updated a comment in the Engagement Tracker');
    expect(body).toContain('It replaced:\nData coming soon.');
  });

  it('names two advisors, or says none is set', () => {
    const two = commentNoticeEmail({
      ...base,
      advisors: [
        { name: 'Pat Advisor', email: 'pat@cpcqc.example.test' },
        { name: 'Sam Advisor', email: 'sam@cpcqc.example.test' },
      ],
    });
    expect(two.subject).toMatch(/^\[SOAR · Pat Advisor and Sam Advisor\] /);
    expect(two.body).toContain('QI advisor: Pat Advisor (pat@cpcqc.example.test), Sam Advisor (sam@cpcqc.example.test)');

    const none = commentNoticeEmail({ ...base, advisors: [] });
    expect(none.subject).toMatch(/^\[SOAR\] Comment from /);
    expect(none.body).toContain('QI advisor: none set for SOAR on the Team page');
  });
});
