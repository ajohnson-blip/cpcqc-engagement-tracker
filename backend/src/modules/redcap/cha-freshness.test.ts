import { describe, expect, it } from 'vitest';
import { assessFreshness, freshnessAlertEmail, type NewestFile } from './cha-freshness.js';

const run = (program: string, status = 'ok', extra: Partial<NewestFile['runs'][number]> = {}) => ({
  program,
  programYear: 2026,
  status,
  errorCode: null,
  errorMessage: null,
  ...extra,
});

const file = (over: Partial<NewestFile> = {}): NewestFile => ({
  snapshotId: 'ex-snapshot-001',
  // 12:02 AM Mountain time on Nov 24.
  generatedAt: '2026-11-24T07:02:51Z',
  receivedAt: '2026-11-24T07:04:10Z',
  generatorVersion: '0.6.0-example',
  runs: [run('SOAR'), run('NEST'), run('SPARK'), run('TTT')],
  ...over,
});

// 8 AM Mountain the same morning, when the cron job runs.
const morning = new Date('2026-11-24T15:00:00Z');

describe('assessFreshness', () => {
  it('is fine when last night’s file arrived and every program ran', () => {
    const r = assessFreshness(file(), morning);
    expect(r).toMatchObject({ ok: true, stale: false, problems: [] });
    expect(r.ageHours).toBeCloseTo(7.95, 1);
  });

  it('flags a file older than one missed night explains', () => {
    const r = assessFreshness(file(), new Date('2026-11-25T15:00:00Z'));
    expect(r.ok).toBe(false);
    expect(r.stale).toBe(true);
    expect(r.problems[0]).toBe(
      "CHA's newest assessment file was produced Nov 24, 12:02 AM Mountain time, 31 hours ago. " +
        "A file is expected every night, so at least one night's run is missing.",
    );
  });

  it('flags a program whose run failed, and one missing from the file', () => {
    const r = assessFreshness(
      file({
        runs: [
          run('SOAR'),
          run('NEST'),
          run('TTT', 'error', { errorCode: 'redcap_unavailable', errorMessage: 'REDCap did not respond.' }),
        ],
      }),
      morning,
    );
    expect(r).toMatchObject({ ok: false, stale: false });
    expect(r.problems).toEqual([
      'Turning the Tide 2026: the run in that file failed (redcap_unavailable): REDCap did not respond.',
      'SPARK: not in that file at all.',
    ]);
  });

  it('flags a tracker that has never received a file', () => {
    expect(assessFreshness(null, morning)).toEqual({
      ok: false,
      stale: true,
      ageHours: null,
      problems: ['The tracker has not received any assessment file from CHA.'],
    });
  });
});

describe('freshnessAlertEmail', () => {
  it('leads with lateness, lists the problems and says what to check', () => {
    const late = new Date('2026-11-26T15:00:00Z');
    const f = file();
    const { subject, body } = freshnessAlertEmail(assessFreshness(f, late), f);
    expect(subject).toBe("Engagement Tracker: CHA's nightly file is late (55 hours old)");
    expect(body).toContain('- CHA');
    expect(body).toContain('Newest file: ex-snapshot-001, produced Nov 24, 12:02 AM, received Nov 24, 12:04 AM');
    expect(body).toContain('the schedule that runs the assessment script in Fabric');
    expect(body).toContain('emails while a problem lasts');
  });

  it('names the failed programs when the file itself is on time', () => {
    const f = file({ runs: [run('SOAR', 'error'), run('NEST'), run('SPARK'), run('TTT', 'error')] });
    expect(freshnessAlertEmail(assessFreshness(f, morning), f).subject).toBe(
      "Engagement Tracker: SOAR, Turning the Tide failed in CHA's nightly file",
    );
  });

  it('says all is well in a requested test', () => {
    const f = file();
    const { subject, body } = freshnessAlertEmail(assessFreshness(f, morning), f, { test: true });
    expect(subject).toBe("[Test] Engagement Tracker: CHA's nightly file arrived");
    expect(body).toContain('Nothing is wrong right now.');
    expect(body).toContain('every program in it ran');
    expect(body).not.toContain('What to check');
  });
});
