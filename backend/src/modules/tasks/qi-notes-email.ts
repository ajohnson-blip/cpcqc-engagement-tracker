/**
 * Emailing a hospital team its QI 1:1 notes: the housekeeping, call notes,
 * open aims with their PDSA tests, the files' names and the next 1:1, with a
 * link to the tracker, where the files themselves stay behind the sign-in.
 *
 * CPCQC staff send it from the 1:1, to people they pick from the hospital's
 * contacts for that initiative. One email to the whole team; replies go to
 * the staff member who sent it, who is copied.
 */
import { v4 as uuid } from 'uuid';
import { and, eq, sql } from 'drizzle-orm';
import { db, schema } from '@/db/index.js';
import { frontendBaseUrl } from '@/config/env.js';
import { HttpError } from '@/middleware/errors.js';
import type { AuthContext } from '@/middleware/auth.js';
import { sendEmail } from '@/modules/notifications/notifications.service.js';
import { buildQiNotesEmail, hasNotesToSend } from './qi-notes-content.js';
import { isStaff, loadVisibleTask } from './task-access.js';
import { loadAttachmentSummaries } from './task-attachments.js';

function asRecord(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : {};
}

async function loadForSending(taskId: string, ctx: AuthContext) {
  if (!isStaff(ctx)) throw new HttpError(403, 'Only CPCQC staff can email 1:1 notes.');
  const loaded = await loadVisibleTask(taskId, ctx);
  if (loaded.template.taskType !== 'qi_advising') {
    throw new HttpError(400, 'Only QI 1:1s have notes to send.');
  }
  const cohort = await db.query.cohorts.findFirst({
    where: eq(schema.cohorts.id, loaded.enrollment.cohortId),
  });
  if (!cohort) throw new HttpError(500, 'Enrollment references a missing cohort');
  return { ...loaded, cohort };
}

/** The hospital's contacts for the 1:1's initiative that have an email. */
async function contactsFor(hospitalId: string, initiativeId: string) {
  const rows = await db
    .select({
      id: schema.hospitalStaffMembers.id,
      name: schema.hospitalStaffMembers.name,
      role: schema.hospitalStaffMembers.role,
      email: schema.hospitalStaffMembers.email,
    })
    .from(schema.hospitalStaffMembers)
    .where(
      and(
        eq(schema.hospitalStaffMembers.hospitalId, hospitalId),
        eq(schema.hospitalStaffMembers.initiativeId, initiativeId),
        sql`coalesce(trim(${schema.hospitalStaffMembers.email}), '') <> ''`,
      ),
    )
    .orderBy(schema.hospitalStaffMembers.name);
  // One entry per address: the same person can be listed under two roles.
  const seen = new Set<string>();
  return rows
    .map((r) => ({ ...r, email: r.email!.trim() }))
    .filter((r) => {
      const key = r.email.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export interface NotesSent {
  at: string;
  byName: string;
  count: number;
}

/** Who the notes can go to, and when they were last sent. Staff only. */
export async function listNoteRecipients(taskId: string, ctx: AuthContext) {
  const { task, enrollment, cohort } = await loadForSending(taskId, ctx);
  const recipients = await contactsFor(enrollment.hospitalId, cohort.initiativeId);
  const sent = asRecord(task.payload)['notesSent'];
  return { recipients, lastSent: (sent && typeof sent === 'object' ? sent : null) as NotesSent | null };
}

/** The advisor's own wording for the email; blank parts get the standard wording. */
export interface NotesWording {
  subject?: string;
  opening?: string;
}

/** The email for a 1:1's saved notes, to the chosen contacts. Staff only. */
async function composeQiNotes(taskId: string, recipientIds: string[], wording: NotesWording, ctx: AuthContext) {
  const { task, enrollment, cohort } = await loadForSending(taskId, ctx);
  const payload = asRecord(task.payload);
  if (!hasNotesToSend(payload)) {
    throw new HttpError(400, 'This 1:1 has no notes or open aims to send yet.');
  }
  const contacts = await contactsFor(enrollment.hospitalId, cohort.initiativeId);
  const chosen = contacts.filter((c) => recipientIds.includes(c.id));
  if (chosen.length === 0) throw new HttpError(400, 'Pick at least one person to send the notes to.');
  if (chosen.length !== new Set(recipientIds).size) {
    throw new HttpError(400, 'Some of the people picked are not on this hospital’s team for the initiative.');
  }

  const [hospital, initiative, sender, files] = await Promise.all([
    db.query.hospitals.findFirst({ where: eq(schema.hospitals.id, enrollment.hospitalId) }),
    db.query.initiatives.findFirst({ where: eq(schema.initiatives.id, cohort.initiativeId) }),
    db.query.users.findFirst({ where: eq(schema.users.id, ctx.userId) }),
    loadAttachmentSummaries([taskId]),
  ]);
  const senderName = [sender?.firstName, sender?.lastName].filter(Boolean).join(' ').trim() || 'CPCQC';
  const sessionDate =
    typeof payload['sessionDate'] === 'string' && payload['sessionDate']
      ? (payload['sessionDate'] as string)
      : new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' });

  const email = buildQiNotesEmail({
    hospitalName: hospital?.name ?? 'Hospital',
    initiativeName: initiative?.name ?? 'QI',
    payload,
    sessionDate,
    fileNames: (files.get(taskId) ?? []).map((f) => f.fileName),
    trackerUrl: `${frontendBaseUrl()}/portal/enrollments/${enrollment.id}#qi-1-1s`,
    senderName,
    subject: wording.subject,
    opening: wording.opening,
  });
  return { email, chosen, sender, senderName };
}

/** The email exactly as it would go, for the advisor to check first. Sends nothing. */
export async function previewQiNotes(taskId: string, recipientIds: string[], wording: NotesWording, ctx: AuthContext) {
  const { email, chosen, sender } = await composeQiNotes(taskId, recipientIds, wording, ctx);
  return {
    subject: email.subject,
    opening: email.opening,
    html: email.html,
    to: chosen.map((c) => ({ name: c.name, email: c.email })),
    cc: sender?.email ?? null,
  };
}

/** Email the 1:1's saved notes to the chosen contacts. Staff only. */
export async function sendQiNotes(taskId: string, recipientIds: string[], wording: NotesWording, ctx: AuthContext) {
  const { email, chosen, sender, senderName } = await composeQiNotes(taskId, recipientIds, wording, ctx);

  const [first, ...rest] = chosen.map((c) => c.email);
  const result = await sendEmail({
    toEmail: first!,
    alsoTo: rest,
    cc: sender?.email ? [sender.email] : [],
    replyTo: sender?.email ? { email: sender.email, name: senderName } : undefined,
    subject: email.subject,
    body: email.text,
    html: email.html,
    kind: 'qi_notes',
    userId: ctx.userId,
    relatedTaskId: taskId,
  });
  if (result.error) {
    throw new HttpError(502, 'The email service did not accept the notes. Please try again.');
  }

  const notesSent: NotesSent = { at: new Date().toISOString(), byName: senderName, count: chosen.length };
  await db.transaction(async (tx) => {
    // Merge in the database, so a hospital's edit saved meanwhile isn't lost.
    await tx
      .update(schema.taskInstances)
      .set({
        payload: sql`coalesce(${schema.taskInstances.payload}, '{}'::jsonb) || ${JSON.stringify({ notesSent })}::jsonb`,
      })
      .where(eq(schema.taskInstances.id, taskId));
    await tx.insert(schema.auditLog).values({
      id: uuid(),
      actorUserId: ctx.userId,
      actorRole: ctx.role,
      action: 'task.advising_notes_sent',
      entityType: 'task_instance',
      entityId: taskId,
      diff: { to: { recipients: chosen.length, staffMemberIds: chosen.map((c) => c.id) } },
      note: `Notification ${result.id}`,
    });
  });
  return notesSent;
}
