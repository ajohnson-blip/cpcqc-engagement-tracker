/**
 * Files attached to a QI 1:1: handouts (PDF) and data snapshots (PNG, JPG).
 *
 * Anyone who can see the 1:1 can add a file and open the files, as with its
 * notes and aims: CPCQC staff, and users at the 1:1's own hospital. A file can
 * be removed by whoever added it, or by CPCQC staff. Files stay with the 1:1
 * (and go if the task is ever deleted).
 *
 * A file's type is decided by its bytes, never by its name or the browser's
 * label, so nothing but a real PDF, PNG or JPG is stored or served.
 */
import { v4 as uuid } from 'uuid';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db, schema } from '@/db/index.js';
import { HttpError } from '@/middleware/errors.js';
import type { AuthContext } from '@/middleware/auth.js';
import { isStaff, loadVisibleTask } from './task-access.js';
import {
  MAX_ATTACHMENTS_PER_TASK,
  MAX_ATTACHMENT_BYTES,
  cleanFileName,
  detectAttachmentType,
} from './attachment-files.js';

export { MAX_ATTACHMENT_BYTES } from './attachment-files.js';

export interface AttachmentSummary {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  uploadedBy: string | null;
  /** "Jane Doe", or "Jane Doe, CPCQC" for staff. */
  uploadedByName: string | null;
  createdAt: string;
}

/** The files on these tasks (names and sizes, not the bytes), by task id. */
export async function loadAttachmentSummaries(
  taskIds: string[],
): Promise<Map<string, AttachmentSummary[]>> {
  const out = new Map<string, AttachmentSummary[]>();
  if (taskIds.length === 0) return out;
  const rows = await db
    .select({
      id: schema.taskAttachments.id,
      taskInstanceId: schema.taskAttachments.taskInstanceId,
      fileName: schema.taskAttachments.fileName,
      contentType: schema.taskAttachments.contentType,
      sizeBytes: schema.taskAttachments.sizeBytes,
      uploadedBy: schema.taskAttachments.uploadedBy,
      createdAt: schema.taskAttachments.createdAt,
      firstName: schema.users.firstName,
      lastName: schema.users.lastName,
      role: schema.users.role,
    })
    .from(schema.taskAttachments)
    .leftJoin(schema.users, eq(schema.users.id, schema.taskAttachments.uploadedBy))
    .where(inArray(schema.taskAttachments.taskInstanceId, [...new Set(taskIds)]))
    .orderBy(asc(schema.taskAttachments.createdAt));
  for (const r of rows) {
    const name = [r.firstName, r.lastName].filter(Boolean).join(' ').trim();
    const list = out.get(r.taskInstanceId) ?? [];
    list.push({
      id: r.id,
      fileName: r.fileName,
      contentType: r.contentType,
      sizeBytes: r.sizeBytes,
      uploadedBy: r.uploadedBy,
      uploadedByName: name ? (r.role?.startsWith('cpcqc_') ? `${name}, CPCQC` : name) : null,
      createdAt: r.createdAt.toISOString(),
    });
    out.set(r.taskInstanceId, list);
  }
  return out;
}

async function loadAdvisingTask(taskId: string, ctx: AuthContext) {
  const loaded = await loadVisibleTask(taskId, ctx);
  if (loaded.template.taskType !== 'qi_advising') {
    throw new HttpError(400, 'Files can be attached to QI 1:1s only.');
  }
  return loaded;
}

export async function addAttachment(
  taskId: string,
  bytes: Buffer,
  rawName: string,
  ctx: AuthContext,
): Promise<AttachmentSummary> {
  await loadAdvisingTask(taskId, ctx);
  if (bytes.length === 0) throw new HttpError(400, 'The file is empty.');
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw new HttpError(413, 'Files can be up to 10 MB.');
  const type = detectAttachmentType(bytes);
  if (!type) throw new HttpError(415, 'Only PDF, PNG and JPG files can be attached.');

  const existing = await db
    .select({ id: schema.taskAttachments.id })
    .from(schema.taskAttachments)
    .where(eq(schema.taskAttachments.taskInstanceId, taskId));
  if (existing.length >= MAX_ATTACHMENTS_PER_TASK) {
    throw new HttpError(409, `A 1:1 can hold up to ${MAX_ATTACHMENTS_PER_TASK} files. Remove one to add another.`);
  }

  const id = uuid();
  const fileName = cleanFileName(rawName, type);
  await db.transaction(async (tx) => {
    await tx.insert(schema.taskAttachments).values({
      id,
      taskInstanceId: taskId,
      fileName,
      contentType: type,
      sizeBytes: bytes.length,
      data: bytes,
      uploadedBy: ctx.userId,
    });
    await tx.insert(schema.auditLog).values({
      id: uuid(),
      actorUserId: ctx.userId,
      actorRole: ctx.role,
      action: 'task.attachment_add',
      entityType: 'task_instance',
      entityId: taskId,
      diff: { to: { attachmentId: id, fileName, contentType: type, sizeBytes: bytes.length } },
    });
  });
  const added = (await loadAttachmentSummaries([taskId])).get(taskId)?.find((a) => a.id === id);
  if (!added) throw new HttpError(500, 'The file was saved but could not be read back.');
  return added;
}

export async function getAttachment(taskId: string, attachmentId: string, ctx: AuthContext) {
  await loadVisibleTask(taskId, ctx);
  const row = await db.query.taskAttachments.findFirst({
    where: and(
      eq(schema.taskAttachments.id, attachmentId),
      eq(schema.taskAttachments.taskInstanceId, taskId),
    ),
  });
  if (!row) throw new HttpError(404, 'File not found');
  return row;
}

export async function removeAttachment(taskId: string, attachmentId: string, ctx: AuthContext) {
  await loadVisibleTask(taskId, ctx);
  const row = await db.query.taskAttachments.findFirst({
    columns: { id: true, fileName: true, uploadedBy: true },
    where: and(
      eq(schema.taskAttachments.id, attachmentId),
      eq(schema.taskAttachments.taskInstanceId, taskId),
    ),
  });
  if (!row) throw new HttpError(404, 'File not found');
  if (!isStaff(ctx) && row.uploadedBy !== ctx.userId) {
    throw new HttpError(403, 'Only the person who added this file, or CPCQC staff, can remove it.');
  }
  await db.transaction(async (tx) => {
    await tx.delete(schema.taskAttachments).where(eq(schema.taskAttachments.id, attachmentId));
    await tx.insert(schema.auditLog).values({
      id: uuid(),
      actorUserId: ctx.userId,
      actorRole: ctx.role,
      action: 'task.attachment_remove',
      entityType: 'task_instance',
      entityId: taskId,
      diff: { from: { attachmentId, fileName: row.fileName } },
    });
  });
}
