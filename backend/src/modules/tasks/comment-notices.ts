/**
 * Database side of task comments: naming who changed a comment, and emailing
 * the initiative's QI advisor when someone at a hospital comments.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db, schema } from '@/db/index.js';
import { frontendBaseUrl } from '@/config/env.js';
import { logger } from '@/config/logger.js';
import type { AuthContext } from '@/middleware/auth.js';
import { sendEmail } from '@/modules/notifications/notifications.service.js';
import { commentNoticeEmail, isUserId, type NoteAuthor } from './task-comments.js';

/** The people named in these `staff_note_updated_by` values, by user id. */
export async function loadNoteAuthors(by: Array<string | null>): Promise<Map<string, NoteAuthor>> {
  const ids = [...new Set(by.filter(isUserId))];
  if (ids.length === 0) return new Map();
  const users = await db
    .select({
      id: schema.users.id,
      firstName: schema.users.firstName,
      lastName: schema.users.lastName,
      email: schema.users.email,
      role: schema.users.role,
    })
    .from(schema.users)
    .where(inArray(schema.users.id, ids));
  return new Map(users.map((u) => [u.id, u]));
}

const HOSPITAL_ROLES = new Set(['hospital_user', 'hospital_admin']);

/** The shared QI inbox. Each notice names the initiative's QI advisor. */
export const COMMENT_NOTICE_TO = 'qi@cpcqc.org';

/**
 * Email the shared QI inbox that someone at the hospital commented, naming the
 * QI advisor(s) assigned to the task's initiative on the Team page. Only
 * hospital users' comments, and only when the text changed and isn't being
 * cleared. Sent even when no advisor is set, so no comment goes unseen. Never
 * throws: the comment is already saved, so a failure here is logged, not shown.
 */
export async function notifyAdvisorsOfComment(input: {
  taskId: string;
  comment: string | null;
  previous: string | null;
  ctx: AuthContext;
  at: Date;
}): Promise<void> {
  try {
    if (!HOSPITAL_ROLES.has(input.ctx.role)) return;
    if (!input.comment || input.comment === input.previous) return;

    const [row] = await db
      .select({
        period: schema.taskInstances.period,
        taskName: schema.taskTemplates.name,
        initiativeId: schema.initiatives.id,
        initiativeCode: schema.initiatives.code,
        initiativeName: schema.initiatives.name,
        hospitalId: schema.hospitals.id,
        hospitalName: schema.hospitals.name,
      })
      .from(schema.taskInstances)
      .innerJoin(schema.taskTemplates, eq(schema.taskTemplates.id, schema.taskInstances.taskTemplateId))
      .innerJoin(schema.initiatives, eq(schema.initiatives.id, schema.taskTemplates.initiativeId))
      .innerJoin(schema.enrollments, eq(schema.enrollments.id, schema.taskInstances.enrollmentId))
      .innerJoin(schema.hospitals, eq(schema.hospitals.id, schema.enrollments.hospitalId))
      .where(eq(schema.taskInstances.id, input.taskId))
      .limit(1);
    if (!row) return;

    const advisors = await db
      .selectDistinct({
        id: schema.users.id,
        email: schema.users.email,
        firstName: schema.users.firstName,
        lastName: schema.users.lastName,
      })
      .from(schema.staffInitiativeAssignments)
      .innerJoin(schema.users, eq(schema.users.id, schema.staffInitiativeAssignments.userId))
      .where(
        and(
          eq(schema.staffInitiativeAssignments.initiativeId, row.initiativeId),
          eq(schema.staffInitiativeAssignments.staffRole, 'qi_advisor'),
          isNull(schema.users.deactivatedAt),
        ),
      );

    const author = await db.query.users.findFirst({ where: eq(schema.users.id, input.ctx.userId) });
    const authorName =
      [author?.firstName, author?.lastName].filter((s) => s?.trim()).join(' ').trim() ||
      author?.email ||
      'Someone';

    const email = commentNoticeEmail({
      authorName,
      authorEmail: author?.email ?? 'no email on file',
      hospitalName: row.hospitalName,
      initiativeCode: row.initiativeCode,
      initiativeName: row.initiativeName,
      advisors: advisors
        .map((a) => ({
          name: [a.firstName, a.lastName].filter((s) => s?.trim()).join(' ').trim() || a.email,
          email: a.email,
        }))
        .sort((x, y) => x.name.localeCompare(y.name)),
      taskName: row.taskName,
      period: row.period,
      comment: input.comment,
      previous: input.previous,
      at: input.at,
      hospitalUrl: `${frontendBaseUrl()}/staff/hospitals/${row.hospitalId}`,
    });
    await sendEmail({
      toEmail: COMMENT_NOTICE_TO,
      kind: 'task.comment_notice',
      relatedTaskId: input.taskId,
      ...email,
    });
  } catch (err) {
    logger.error({ err, taskId: input.taskId }, 'Comment notice to the QI inbox failed');
  }
}
