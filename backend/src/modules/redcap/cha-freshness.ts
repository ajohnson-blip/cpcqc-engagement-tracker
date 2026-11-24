/**
 * Is CHA's nightly assessment file arriving, and did every program in it run?
 *
 * Layer C of the partition plan's alerting ("Failure handling and alerting"):
 * a script cannot report that it never ran, so the receiving side checks once
 * a day and emails CHA and CPCQC when the newest file is older than one missed
 * night explains, when a program's run in it failed, or when a program is
 * missing from it altogether. Previews already warn (layer B), but only when a
 * PM happens to look.
 *
 * Pure — no `@/` imports — so it is unit testable.
 */
import { STALE_AFTER_HOURS, fileAgeHours } from './data-as-of.js';

export const EXPECTED_PROGRAMS = ['SOAR', 'NEST', 'SPARK', 'TTT'] as const;

const PROGRAM_NAME: Record<string, string> = {
  SOAR: 'SOAR',
  NEST: 'NEST',
  SPARK: 'SPARK',
  TTT: 'Turning the Tide',
};

export interface NewestFile {
  snapshotId: string;
  generatedAt: string;
  receivedAt: string;
  generatorVersion: string;
  runs: Array<{
    program: string;
    programYear: number;
    status: string;
    errorCode: string | null;
    errorMessage: string | null;
  }>;
}

export interface FreshnessResult {
  ok: boolean;
  /** The file is older than one missed night explains (or none ever came). */
  stale: boolean;
  /** One sentence each, in the order they should be read. */
  problems: string[];
  /** Hours since the newest file was produced; null when none has arrived. */
  ageHours: number | null;
}

/** "Nov 24, 12:02 AM" in Mountain time, which is how CPCQC reads times. */
export function mountain(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    timeZone: 'America/Denver',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function assessFreshness(newest: NewestFile | null, now: Date = new Date()): FreshnessResult {
  if (!newest) {
    return {
      ok: false,
      stale: true,
      ageHours: null,
      problems: ['The tracker has not received any assessment file from CHA.'],
    };
  }
  const problems: string[] = [];
  const ageHours = fileAgeHours(newest.generatedAt, now);
  const stale = ageHours > STALE_AFTER_HOURS;
  if (stale) {
    problems.push(
      `CHA's newest assessment file was produced ${mountain(newest.generatedAt)} Mountain time, ` +
        `${Math.floor(ageHours)} hours ago. A file is expected every night, so at least one night's run is missing.`,
    );
  }
  for (const r of newest.runs) {
    if (r.status === 'ok') continue;
    const why = (r.errorMessage ?? '').trim().slice(0, 300);
    problems.push(
      `${PROGRAM_NAME[r.program] ?? r.program} ${r.programYear}: the run in that file failed` +
        `${r.errorCode ? ` (${r.errorCode})` : ''}${why ? `: ${why}` : '.'}`,
    );
  }
  for (const p of EXPECTED_PROGRAMS) {
    if (!newest.runs.some((r) => r.program === p)) {
      problems.push(`${PROGRAM_NAME[p]}: not in that file at all.`);
    }
  }
  return { ok: problems.length === 0, stale, ageHours, problems };
}

/** The alert, to CHA and CPCQC. Plain text: it goes to a technical audience. */
export function freshnessAlertEmail(
  result: FreshnessResult,
  newest: NewestFile | null,
  opts: { test?: boolean } = {},
): { subject: string; body: string } {
  const failed = newest?.runs.filter((r) => r.status !== 'ok').map((r) => PROGRAM_NAME[r.program] ?? r.program) ?? [];
  const missing = EXPECTED_PROGRAMS.filter((p) => newest && !newest.runs.some((r) => r.program === p)).map(
    (p) => PROGRAM_NAME[p]!,
  );
  const headline = !newest
    ? 'no file from CHA yet'
    : result.stale
      ? `CHA's nightly file is late (${Math.floor(result.ageHours ?? 0)} hours old)`
      : failed.length
        ? `${failed.join(', ')} failed in CHA's nightly file`
        : missing.length
          ? `${missing.join(', ')} missing from CHA's nightly file`
          : `CHA's nightly file arrived`;
  const subject = `${opts.test ? '[Test] ' : ''}Engagement Tracker: ${headline}`;

  const lines: string[] = [];
  if (opts.test) {
    lines.push(
      'This is a test of the daily check on CHA’s assessment file, sent on request. ' +
        (result.ok ? 'Nothing is wrong right now.' : 'It reports what the check found today.'),
      '',
    );
  }
  if (result.ok) {
    lines.push(
      `The newest file was produced ${mountain(newest!.generatedAt)} Mountain time and every program in it ran.`,
    );
  } else {
    lines.push('The daily check on CHA’s assessment file found:', '');
    for (const p of result.problems) lines.push(`- ${p}`);
  }
  if (newest) {
    lines.push(
      '',
      `Newest file: ${newest.snapshotId}, produced ${mountain(newest.generatedAt)}, received ` +
        `${mountain(newest.receivedAt)} (Mountain time), script ${newest.generatorVersion}.`,
    );
  }
  if (!result.ok) {
    lines.push(
      '',
      'What to check: the schedule that runs the assessment script in Fabric, and the script’s log for ' +
        'the last run. The script can be re-run at any time; the tracker ignores a file it has already received.',
      '',
      'Until a newer file arrives, sync previews in the Engagement Tracker Workspace use the older data and ' +
        'say how old it is.',
      '',
      'This check runs once a day and emails while a problem lasts.',
    );
  }
  return { subject, body: lines.join('\n') };
}
