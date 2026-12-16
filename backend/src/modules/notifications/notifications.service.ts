/**
 * Notifications service — outbound email.
 *
 * Implementation strategy:
 *  - Every send is recorded in `notifications` for audit and retry.
 *  - In development (or when SENDGRID_API_KEY is unset), email is logged to the
 *    server log instead of being sent. The DB row is still created so we can
 *    verify the call site triggered correctly.
 *  - In production with SENDGRID_API_KEY set, we POST to SendGrid's v3 API.
 */
import { v4 as uuid } from 'uuid';
import { eq } from 'drizzle-orm';
import { env } from '@/config/env.js';
import { logger } from '@/config/logger.js';
import { db, schema } from '@/db/index.js';

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  /** MIME type, e.g. 'application/pdf'. */
  type: string;
}

export interface SendEmailInput {
  toEmail: string;
  /** Further addresses on the same To line, e.g. a hospital's initiative team.
   *  Each sees the others, which is the point: one email to the team, not one
   *  each, so the team files one form. */
  alsoTo?: string[];
  subject: string;
  /** Copied, e.g. the QI advisor who sent a team its 1:1 notes. Addresses
   *  already on the To line are left off (SendGrid refuses duplicates). */
  cc?: string[];
  /** Where replies go, e.g. the QI advisor rather than the tracker's address. */
  replyTo?: { email: string; name?: string };
  /** Plain text: always sent, and what the notifications log keeps. */
  body: string;
  /** The same email as HTML, sent alongside the text, e.g. to name links. */
  html?: string;
  kind: string;
  userId?: string | null;
  relatedTaskId?: string | null;
  /** Base64-encoded into the SendGrid payload. Keep the total well under
   *  SendGrid's ~30 MB limit — CE certificates are a few hundred KB each. */
  attachments?: EmailAttachment[];
  /** Override the sending address for this message. Must be on a domain
   *  authenticated in SendGrid, or DMARC fails and it is quarantined.
   *  Defaults to EMAIL_FROM. */
  fromEmail?: string;
  /**
   * Values to keep out of the stored copy and the log — a one-time link or a
   * credential. The email itself is sent intact; the `notifications` row and
   * the dev log preview show a placeholder instead.
   */
  redact?: string[];
  /**
   * Deliver at this time instead of now. SendGrid holds the email, up to 72
   * hours ahead, and the notifications row records this as its sent time.
   */
  sendAt?: Date;
  /** A SendGrid batch (createSendBatch), so the scheduled send can be cancelled. */
  batchId?: string;
}

function redacted(text: string, values: string[] | undefined): string {
  let out = text;
  for (const v of values ?? []) if (v) out = out.split(v).join('[removed from the log]');
  return out;
}

export async function sendEmail(
  input: SendEmailInput,
): Promise<{ id: string; sent: boolean; error?: string }> {
  const id = uuid();
  const now = new Date();

  const storedBody = redacted(input.body, input.redact);

  const to = [input.toEmail, ...(input.alsoTo ?? [])];
  const onTo = new Set(to.map((e) => e.toLowerCase()));
  const cc = [...new Set((input.cc ?? []).map((e) => e.trim()).filter((e) => e && !onTo.has(e.toLowerCase())))];

  await db.insert(schema.notifications).values({
    id,
    userId: input.userId ?? null,
    toEmail: cc.length ? `${to.join(', ')}; cc ${cc.join(', ')}` : to.join(', '),
    kind: input.kind,
    subject: input.subject,
    body: storedBody,
    relatedTaskId: input.relatedTaskId ?? null,
    createdAt: now,
    updatedAt: now,
  });

  if (!env.SENDGRID_API_KEY) {
    logger.info(
      {
        notification: {
          id,
          to: to.join(', '),
          subject: input.subject,
          kind: input.kind,
          ...(input.sendAt ? { scheduledFor: input.sendAt.toISOString() } : {}),
          previewBody: storedBody.length > 500 ? storedBody.slice(0, 500) + '…' : storedBody,
        },
      },
      'Email send skipped (no SENDGRID_API_KEY); logged only',
    );
    return { id, sent: false };
  }

  try {
    const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.SENDGRID_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        personalizations: [
          { to: to.map((email) => ({ email })), ...(cc.length ? { cc: cc.map((email) => ({ email })) } : {}) },
        ],
        from: { email: input.fromEmail ?? env.EMAIL_FROM, name: 'CPCQC Engagement Tracker' },
        ...(input.replyTo ? { reply_to: input.replyTo } : {}),
        subject: input.subject,
        // Text first, then HTML: SendGrid requires that order.
        content: [
          { type: 'text/plain', value: input.body },
          ...(input.html ? [{ type: 'text/html', value: input.html }] : []),
        ],
        // Click tracking OFF. SendGrid otherwise rewrites every link through a
        // shared tracking host (u*.ct.sendgrid.net), which breaks these emails
        // in three ways: hospital mail security blocks that domain as a phishing
        // pattern (Longmont United's confirmation link failed exactly this way),
        // the rewritten URL is unreadable so a recipient cannot retype it, and a
        // link that does not match the sender's domain looks like phishing to the
        // reader. Nothing here is marketing — these are confirmation and
        // password-reset links — so the click data has no use to set against that.
        tracking_settings: { click_tracking: { enable: false, enable_text: false } },
        ...(input.sendAt ? { send_at: Math.floor(input.sendAt.getTime() / 1000) } : {}),
        ...(input.batchId ? { batch_id: input.batchId } : {}),
        ...(input.attachments?.length
          ? {
              attachments: input.attachments.map((a) => ({
                filename: a.filename,
                type: a.type,
                disposition: 'attachment',
                content: a.content.toString('base64'),
              })),
            }
          : {}),
      }),
    });

    if (!res.ok) {
      const errorText = await res.text();
      logger.error({ status: res.status, errorText }, 'SendGrid send failed');
      const error = `SendGrid ${res.status}: ${errorText.slice(0, 500)}`;
      await db
        .update(schema.notifications)
        .set({ error, updatedAt: new Date() })
        .where(eqId(id));
      return { id, sent: false, error };
    }

    await db
      .update(schema.notifications)
      .set({ sentAt: input.sendAt ?? new Date(), updatedAt: new Date() })
      .where(eqId(id));
    return { id, sent: true };
  } catch (err) {
    logger.error({ err }, 'SendGrid send threw');
    const error = err instanceof Error ? err.message.slice(0, 500) : 'unknown error';
    await db
      .update(schema.notifications)
      .set({ error, updatedAt: new Date() })
      .where(eqId(id));
    return { id, sent: false, error };
  }
}

function eqId(id: string) {
  return eq(schema.notifications.id, id);
}

/**
 * A SendGrid batch for a scheduled send: every email scheduled with it can be
 * cancelled together (cancelSendBatch). Without an email service this returns
 * a local id, so scheduling works end to end in development.
 */
export async function createSendBatch(): Promise<{ batchId: string } | { error: string }> {
  if (!env.SENDGRID_API_KEY) return { batchId: `local-${uuid()}` };
  try {
    const res = await fetch('https://api.sendgrid.com/v3/mail/batch', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.SENDGRID_API_KEY}` },
    });
    const text = await res.text();
    if (!res.ok) return { error: `SendGrid ${res.status}: ${text.slice(0, 300)}` };
    const batchId = (JSON.parse(text) as { batch_id?: unknown }).batch_id;
    return typeof batchId === 'string' && batchId ? { batchId } : { error: 'SendGrid returned no batch id.' };
  } catch (err) {
    return { error: err instanceof Error ? err.message.slice(0, 300) : 'unknown error' };
  }
}

/**
 * Cancels every email scheduled with a batch. SendGrid accepts this until
 * about 10 minutes before the send time.
 */
export async function cancelSendBatch(batchId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!env.SENDGRID_API_KEY) {
    logger.info({ batchId }, 'Scheduled send cancelled (no SENDGRID_API_KEY); logged only');
    return { ok: true };
  }
  try {
    const res = await fetch('https://api.sendgrid.com/v3/user/scheduled_sends', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.SENDGRID_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ batch_id: batchId, status: 'cancel' }),
    });
    if (res.ok) return { ok: true };
    return { ok: false, error: `SendGrid ${res.status}: ${(await res.text()).slice(0, 300)}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message.slice(0, 300) : 'unknown error' };
  }
}
