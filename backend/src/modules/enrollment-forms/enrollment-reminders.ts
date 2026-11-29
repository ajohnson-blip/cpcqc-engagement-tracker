/**
 * Reminders to hospitals that still owe an enrollment form: a preview of who
 * would get what, a test copy to the staff member sending, then the send, in
 * batches like the welcome emails, or scheduled for a later time.
 *
 * Who still owes a form comes from the chase list; who to remind, from who
 * each form was sent to (reminder-plan.ts); the wording, from
 * enrollment-emails.ts. Every reminder is recorded in
 * enrollment_form_reminders, which shows when a hospital was last reminded
 * and keeps a day's reminders from going twice.
 *
 * A scheduled send is handed to SendGrid now with the time to deliver it, so
 * it goes out even with no one at the tracker (the backend runs no jobs of its
 * own). Its reminders are recorded under that time, which keeps them out of
 * any other send until then and on the day itself, and lets the preview show
 * what is scheduled. The list is fixed when it is scheduled: a hospital that
 * files in between still gets it, which the final reminder's wording allows
 * for. All of a send's emails share one SendGrid batch, so they can be
 * cancelled together until 10 minutes before they go.
 */
import { and, eq, gt, inArray } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { db, schema } from '@/db/index.js';
import { HttpError } from '@/middleware/errors.js';
import type { AuthContext } from '@/middleware/auth.js';
import { env, frontendBaseUrl } from '@/config/env.js';
import { cancelSendBatch, createSendBatch, sendEmail } from '@/modules/notifications/notifications.service.js';
import { getEnrollmentStepWindow, type EnrollmentWindowState } from './enrollment-forms.service.js';
import { getStaffEnrollmentOverview } from './enrollment-forms.staff.js';
import { SHARED_ROSTER, savedSheetRows } from './enrollment-welcome.js';
import { enrollmentFormUrl, greetingFor, longDate, reminderEmail } from './enrollment-emails.js';
import { planReminders, type PlannedReminder } from './reminder-plan.js';
import { mountainLabel, mountainToUtc, scheduleProblem } from './reminder-schedule.js';
import { nameKey, type PlanNote } from './welcome-plan.js';

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A day as CPCQC counts it, in Colorado. */
const denverDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Denver' });

/** SendGrid stops accepting a cancel about this long before the send. */
const CANCEL_CUTOFF_MS = 10 * 60_000;

const SCHEDULED = 'enrollment_form.reminders_scheduled';
const CANCELLED = 'enrollment_form.reminders_schedule_cancelled';

interface ScheduledDiff {
  sendAt: string;
  batchId: string;
  notificationIds: string[];
}

export interface ReminderOptions {
  /** The last reminder before forms close: "Final reminder" wording. */
  final?: boolean;
}

export interface ReminderPreviewEmail extends PlannedReminder {
  subject: string;
  body: string;
  /** What recipients see: the email with each link named. */
  html: string;
}

export interface ScheduledReminders {
  sendAt: string;
  /** "Monday, November 30 at 8:00 AM Mountain time". */
  label: string;
  hospitals: string[];
  /** Still more than 10 minutes away, so it can be cancelled. */
  canCancel: boolean;
}

export interface ReminderPreview {
  programYear: number;
  window: EnrollmentWindowState;
  /** Why sending is refused right now, or null when it can go. */
  blocker: string | null;
  final: boolean;
  emails: ReminderPreviewEmail[];
  held: PlanNote[];
  skipped: PlanNote[];
  /** Sends scheduled and not yet gone, soonest first. */
  scheduled: ScheduledReminders[];
}

export async function previewReminders(
  programYear: number,
  ctx: AuthContext,
  opts: ReminderOptions = {},
): Promise<ReminderPreview> {
  const overview = await getStaffEnrollmentOverview(programYear, ctx);
  const [reminded, hospitals, sheet, window] = await Promise.all([
    db
      .select({
        hospitalId: schema.enrollmentFormReminders.hospitalId,
        code: schema.enrollmentFormReminders.initiativeCode,
        createdAt: schema.enrollmentFormReminders.createdAt,
      })
      .from(schema.enrollmentFormReminders)
      .where(eq(schema.enrollmentFormReminders.programYear, programYear)),
    db.select({ id: schema.hospitals.id, name: schema.hospitals.name }).from(schema.hospitals),
    savedSheetRows(programYear),
    getEnrollmentStepWindow(programYear),
  ]);

  const now = new Date();
  const plan = planReminders({
    outstanding: overview.coverage.flatMap((c) =>
      c.outstanding.map((h) => ({ hospitalId: h.id, hospitalName: h.name, code: c.initiativeCode })),
    ),
    sent: overview.sent.map((s) => ({
      hospitalId: s.hospital.id,
      code: s.initiativeCode,
      toEmail: s.toEmail,
      toName: s.toName,
      emailSent: s.emailSent,
      sentAt: s.sentAt,
    })),
    reminded: reminded.map((r) => ({ hospitalId: r.hospitalId, code: r.code, sentAt: denverDay(r.createdAt) })),
    hospitals,
    sharedRoster: SHARED_ROSTER,
    today: denverDay(now),
  });

  // A hospital with no interest form is reminded as a team, as it was welcomed.
  const noForm = new Set((sheet ?? []).filter((r) => r.filedInterestForm === false).map((r) => nameKey(r.hospital)));
  const base = frontendBaseUrl();
  const emails = plan.emails.map((e) => ({
    ...e,
    ...reminderEmail({
      recipientName: greetingFor(e.recipients.map((r) => r.name)),
      programYear,
      forTeam: noForm.has(nameKey(e.hospitals[0]!.name)),
      links: e.links.map((l) => ({
        code: l.code,
        hospitalName: l.hospitalName,
        url: enrollmentFormUrl(base, programYear, l.hospitalId, l.code),
      })),
      closesAt: window.closesAt,
      final: opts.final,
    }),
  }));

  // Reminders recorded under a time still to come are a scheduled send.
  const nameOf = new Map(hospitals.map((h) => [h.id, h.name]));
  const byTime = new Map<number, Set<string>>();
  for (const r of reminded) {
    const t = r.createdAt.getTime();
    if (t <= now.getTime()) continue;
    const set = byTime.get(t) ?? new Set<string>();
    set.add(nameOf.get(r.hospitalId) ?? r.hospitalId);
    byTime.set(t, set);
  }
  const scheduled = [...byTime.entries()]
    .sort(([a], [b]) => a - b)
    .map(([t, names]) => ({
      sendAt: new Date(t).toISOString(),
      label: mountainLabel(new Date(t)),
      hospitals: [...names].sort((a, b) => a.localeCompare(b)),
      canCancel: t - now.getTime() > CANCEL_CUTOFF_MS,
    }));

  const blocker =
    window.state === 'open'
      ? null
      : window.state === 'after'
        ? `The ${programYear} enrollment window closed on ${longDate(window.closesAt!)}.`
        : `The ${programYear} enrollment forms aren't open yet, so the links wouldn't work.`;

  return {
    programYear,
    window,
    blocker,
    final: !!opts.final,
    emails,
    held: plan.held,
    skipped: plan.skipped,
    scheduled,
  };
}

/** One reminder, sent to the staff member themselves, so they see what hospitals will. */
export async function sendReminderTest(
  programYear: number,
  index: number,
  ctx: AuthContext,
  opts: ReminderOptions = {},
): Promise<{ sentTo: string; emailSent: boolean }> {
  const e = (await previewReminders(programYear, ctx, opts)).emails[index];
  if (!e) throw new HttpError(400, 'There is no reminder at that position to test.');
  const me = ctx.userId
    ? await db.query.users.findFirst({ where: eq(schema.users.id, ctx.userId) })
    : undefined;
  if (!me?.email) throw new HttpError(400, 'Your account has no email address to send the test to.');
  const note =
    'Test copy. In the real send this goes to ' +
    `${e.recipients.map((r) => `${r.name} <${r.email}>`).join(', ')}.`;
  const result = await sendEmail({
    toEmail: me.email,
    fromEmail: env.EMAIL_FROM_ENROLLMENT,
    kind: 'enrollment.reminder_test',
    subject: `[Test] ${e.subject}`,
    body: `${note}\n\n${e.body}`,
    html: `<p style="font-family:Arial,Helvetica,sans-serif;color:#C1534E;">${escapeHtml(note)}</p>${e.html}`,
  });
  return { sentTo: me.email, emailSent: result.sent };
}

export interface ReminderSendResult {
  sent: number;
  failed: Array<{ hospital: string; toEmail: string; error: string | null }>;
  /** Still to send; the page calls again until it is 0. */
  remaining: number;
  /** For a scheduled send, when it goes ("Monday, November 30 at 8:00 AM Mountain time"). */
  scheduledFor?: string;
}

/**
 * Sends up to `max` of the planned reminders. The page calls again until none
 * remain: each call re-plans, and what has been reminded today drops out.
 *
 * With `sendAt` (a Colorado wall-clock time, "2026-11-30T08:00") it schedules
 * every planned reminder for then instead, in this one call, so they share a
 * batch that can be cancelled.
 */
export async function sendReminders(
  programYear: number,
  max: number,
  ctx: AuthContext,
  opts: ReminderOptions & { sendAt?: string } = {},
): Promise<ReminderSendResult> {
  const preview = await previewReminders(programYear, ctx, opts);
  if (preview.blocker) throw new HttpError(409, preview.blocker);

  let sendAt: Date | undefined;
  let batchId: string | undefined;
  if (opts.sendAt !== undefined) {
    sendAt = mountainToUtc(opts.sendAt) ?? undefined;
    if (!sendAt) throw new HttpError(400, 'That is not a date and time in Colorado. Pick both a date and a time.');
    const problem = scheduleProblem(sendAt, new Date(), preview.window.closesAt);
    if (problem) throw new HttpError(400, problem);
    if (preview.emails.length === 0) {
      throw new HttpError(
        409,
        'There is nothing to schedule: every hospital still owing a form was reminded today or already has a reminder scheduled.',
      );
    }
    const b = await createSendBatch();
    if ('error' in b) {
      throw new HttpError(
        502,
        `Nothing was scheduled. The email service would not set up a scheduled send (${b.error}). ` +
          'Its API key may need the Scheduled Sends permission. You can still send the reminders at that time.',
      );
    }
    batchId = b.batchId;
  }

  const batch = sendAt ? preview.emails : preview.emails.slice(0, max);
  const result: ReminderSendResult = {
    sent: 0,
    failed: [],
    remaining: preview.emails.length - batch.length,
    ...(sendAt ? { scheduledFor: mountainLabel(sendAt) } : {}),
  };
  const notificationIds: string[] = [];
  for (const e of batch) {
    const [first, ...rest] = e.recipients;
    const outcome = await sendEmail({
      toEmail: first!.email,
      alsoTo: rest.map((r) => r.email),
      fromEmail: env.EMAIL_FROM_ENROLLMENT,
      kind: 'enrollment.reminder',
      subject: e.subject,
      body: e.body,
      html: e.html,
      sendAt,
      batchId,
    });
    notificationIds.push(outcome.id);
    const ok = outcome.sent || !env.SENDGRID_API_KEY;
    if (ok) result.sent += 1;
    else {
      result.failed.push({
        hospital: e.hospitals[0]!.name,
        toEmail: e.recipients.map((r) => r.email).join(', '),
        error: outcome.error ?? null,
      });
    }
    // Recorded even when SendGrid refused it, so the same day's next batch
    // doesn't try it again; the Sent list's Resend reaches a fixed address.
    // A scheduled one is recorded under its send time, a refused one under
    // now: it is not going out then.
    const at = sendAt && ok ? sendAt : new Date();
    await db.insert(schema.enrollmentFormReminders).values(
      e.links.flatMap((l) =>
        e.recipients.map((r) => ({
          id: uuid(),
          programYear,
          hospitalId: l.hospitalId,
          initiativeCode: l.code,
          toEmail: r.email,
          toName: r.name,
          sentByUserId: ctx.userId ?? null,
          emailSent: outcome.sent,
          createdAt: at,
          updatedAt: at,
        })),
      ),
    );
  }

  await db.insert(schema.auditLog).values({
    id: uuid(),
    actorUserId: ctx.userId ?? null,
    actorRole: ctx.role,
    action: sendAt ? SCHEDULED : 'enrollment_form.reminders_sent',
    entityType: 'enrollment_window',
    entityId: String(programYear),
    diff: {
      programYear,
      emails: batch.length,
      failed: result.failed.length,
      remaining: result.remaining,
      final: !!opts.final,
      ...(sendAt ? { sendAt: sendAt.toISOString(), batchId, notificationIds } : {}),
    },
    note: sendAt
      ? `Scheduled ${batch.length} enrollment reminder(s) for ${mountainLabel(sendAt)}.`
      : `Sent ${batch.length} enrollment reminder(s).`,
  });

  return result;
}

/**
 * Cancels every scheduled send still to come. Refused within 10 minutes of a
 * send, when SendGrid can no longer stop it. Its reminders are removed, so
 * those hospitals are on the list again.
 */
export async function cancelScheduledReminders(
  programYear: number,
  ctx: AuthContext,
): Promise<{ cancelled: number }> {
  const now = new Date();
  const rows = await db
    .select({ action: schema.auditLog.action, diff: schema.auditLog.diff })
    .from(schema.auditLog)
    .where(
      and(
        inArray(schema.auditLog.action, [SCHEDULED, CANCELLED]),
        eq(schema.auditLog.entityType, 'enrollment_window'),
        eq(schema.auditLog.entityId, String(programYear)),
      ),
    );
  const done = new Set(
    rows.filter((r) => r.action === CANCELLED).flatMap((r) => (r.diff as { batchIds?: string[] }).batchIds ?? []),
  );
  const pending = rows
    .filter((r) => r.action === SCHEDULED)
    .map((r) => r.diff as Partial<ScheduledDiff>)
    .filter(
      (d): d is ScheduledDiff =>
        !!d.batchId && !!d.sendAt && new Date(d.sendAt) > now && !done.has(d.batchId),
    );
  if (pending.length === 0) throw new HttpError(404, 'There are no scheduled reminders to cancel.');
  const soon = pending.find((d) => new Date(d.sendAt).getTime() - now.getTime() <= CANCEL_CUTOFF_MS);
  if (soon) {
    throw new HttpError(
      409,
      `Too late to cancel: the reminders scheduled for ${mountainLabel(new Date(soon.sendAt))} go within ` +
        '10 minutes, and the email service can no longer stop them.',
    );
  }

  const cancelled: ScheduledDiff[] = [];
  for (const d of pending) {
    const r = await cancelSendBatch(d.batchId);
    if (!r.ok) {
      if (cancelled.length > 0) await recordCancel(programYear, cancelled, now, ctx);
      throw new HttpError(
        502,
        `The email service would not cancel the reminders scheduled for ${mountainLabel(new Date(d.sendAt))} ` +
          `(${r.error}). They are still scheduled.`,
      );
    }
    cancelled.push(d);
  }
  await recordCancel(programYear, cancelled, now, ctx);
  return { cancelled: cancelled.reduce((n, d) => n + d.notificationIds.length, 0) };
}

async function recordCancel(programYear: number, cancelled: ScheduledDiff[], now: Date, ctx: AuthContext) {
  const times = cancelled.map((d) => new Date(d.sendAt));
  await db.transaction(async (tx) => {
    for (const t of times) {
      await tx
        .delete(schema.enrollmentFormReminders)
        .where(
          and(
            eq(schema.enrollmentFormReminders.programYear, programYear),
            eq(schema.enrollmentFormReminders.createdAt, t),
            gt(schema.enrollmentFormReminders.createdAt, now),
          ),
        );
    }
    const ids = cancelled.flatMap((d) => d.notificationIds);
    if (ids.length > 0) {
      await tx
        .update(schema.notifications)
        .set({ sentAt: null, error: 'Cancelled before it was sent.', updatedAt: now })
        .where(inArray(schema.notifications.id, ids));
    }
    await tx.insert(schema.auditLog).values({
      id: uuid(),
      actorUserId: ctx.userId ?? null,
      actorRole: ctx.role,
      action: CANCELLED,
      entityType: 'enrollment_window',
      entityId: String(programYear),
      diff: { programYear, batchIds: cancelled.map((d) => d.batchId), sendAt: times.map((t) => t.toISOString()) },
      note: `Cancelled ${ids.length} scheduled enrollment reminder(s).`,
    });
  });
}
