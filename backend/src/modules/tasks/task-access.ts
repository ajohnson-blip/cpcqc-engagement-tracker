/**
 * Who may see and change a task. CPCQC staff: every hospital. Hospital users:
 * their own hospital's tasks only.
 */
import { eq } from 'drizzle-orm';
import { db, schema } from '@/db/index.js';
import { HttpError } from '@/middleware/errors.js';
import type { AuthContext } from '@/middleware/auth.js';

export function isStaff(ctx: AuthContext): boolean {
  return ctx.role === 'cpcqc_staff' || ctx.role === 'cpcqc_admin';
}

export function assertCanReadEnrollment(hospitalId: string, ctx: AuthContext) {
  if (isStaff(ctx)) return;
  if (ctx.hospitalIds.includes(hospitalId)) return;
  throw new HttpError(403, 'Forbidden: not your hospital');
}

/**
 * A task with its template and enrollment, once the user is allowed to see
 * it. 404 for a task that doesn't exist; 403 for another hospital's.
 */
export async function loadVisibleTask(taskId: string, ctx: AuthContext) {
  const task = await db.query.taskInstances.findFirst({
    where: eq(schema.taskInstances.id, taskId),
  });
  if (!task) throw new HttpError(404, 'Task not found');
  const [template, enrollment] = await Promise.all([
    db.query.taskTemplates.findFirst({ where: eq(schema.taskTemplates.id, task.taskTemplateId) }),
    db.query.enrollments.findFirst({ where: eq(schema.enrollments.id, task.enrollmentId) }),
  ]);
  if (!template || !enrollment) throw new HttpError(500, 'Task references a missing record');
  assertCanReadEnrollment(enrollment.hospitalId, ctx);
  return { task, template, enrollment };
}
