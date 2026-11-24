/**
 * The daily check on CHA's assessment file (see cha-freshness.ts): reads the
 * newest file the tracker has stored and emails the configured recipients
 * when something is wrong. Called once a day by a Render cron job through
 * POST /integrations/cha/freshness-check.
 */
import { desc, eq } from 'drizzle-orm';
import { db, schema } from '@/db/index.js';
import { env } from '@/config/env.js';
import { logger } from '@/config/logger.js';
import { HttpError } from '@/middleware/errors.js';
import { sendEmail } from '@/modules/notifications/notifications.service.js';
import { assessFreshness, freshnessAlertEmail, type FreshnessResult, type NewestFile } from './cha-freshness.js';

export interface FreshnessCheckOutcome extends FreshnessResult {
  newestSnapshotId: string | null;
  /** True when an alert (or a requested test) went out. */
  emailed: boolean;
}

/** The newest file by when CHA produced it, with its runs. */
async function newestFile(): Promise<NewestFile | null> {
  const [file] = await db
    .select()
    .from(schema.chaSnapshots)
    .orderBy(desc(schema.chaSnapshots.generatedAt), desc(schema.chaSnapshots.receivedAt))
    .limit(1);
  if (!file) return null;
  const runs = await db
    .select({
      program: schema.chaSnapshotRuns.program,
      programYear: schema.chaSnapshotRuns.programYear,
      status: schema.chaSnapshotRuns.status,
      errorCode: schema.chaSnapshotRuns.errorCode,
      errorMessage: schema.chaSnapshotRuns.errorMessage,
    })
    .from(schema.chaSnapshotRuns)
    .where(eq(schema.chaSnapshotRuns.chaSnapshotId, file.id));
  return {
    snapshotId: file.snapshotId,
    generatedAt: file.generatedAt.toISOString(),
    receivedAt: file.receivedAt.toISOString(),
    generatorVersion: file.generatorVersion,
    runs,
  };
}

/**
 * Emails only when something is wrong, or when `test` asks for one anyway to
 * prove the path end to end. Throws when an email that should go out can't —
 * no recipients configured, or the send refused — so the cron run fails where
 * someone will see it rather than passing quietly.
 */
export async function runChaFreshnessCheck(
  opts: { test?: boolean; now?: Date } = {},
): Promise<FreshnessCheckOutcome> {
  const newest = await newestFile();
  const result = assessFreshness(newest, opts.now);
  const outcome: FreshnessCheckOutcome = { ...result, newestSnapshotId: newest?.snapshotId ?? null, emailed: false };

  logger.info(
    { ok: result.ok, stale: result.stale, problems: result.problems.length, snapshotId: outcome.newestSnapshotId },
    'CHA freshness check',
  );
  if (result.ok && !opts.test) return outcome;

  const bad = env.CHA_ALERT_TO.filter((a) => !/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(a));
  if (bad.length > 0) {
    throw new HttpError(503, `CHA_ALERT_TO has an entry that isn't an email address: ${bad.join(', ')}.`);
  }
  const [to, ...alsoTo] = env.CHA_ALERT_TO;
  if (!to) {
    throw new HttpError(
      503,
      `CHA_ALERT_TO is not set, so ${result.ok ? 'the test' : 'this alert'} could not be emailed: ` +
        (result.ok ? 'nothing is wrong right now.' : result.problems.join(' ')),
    );
  }
  const { subject, body } = freshnessAlertEmail(result, newest, { test: opts.test });
  const sent = await sendEmail({ toEmail: to, alsoTo, subject, body, kind: 'cha.freshness_alert' });
  if (!sent.sent) {
    const why = sent.error ?? (env.SENDGRID_API_KEY ? null : 'this deployment has no SENDGRID_API_KEY');
    throw new HttpError(502, `The ${opts.test ? 'test' : 'alert'} email could not be sent${why ? `: ${why}` : ''}.`);
  }
  return { ...outcome, emailed: true };
}
