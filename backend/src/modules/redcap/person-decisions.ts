/**
 * Whether a person set a task's status, read from its audit history — the
 * database half of isPersonDecision (sync-overrides.ts), shared by every sync.
 */
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db, schema } from '@/db/index.js';
import { STATUS_WRITE_ACTIONS, isHumanEdit, isPersonDecision } from './sync-overrides.js';

/**
 * True when the task's status is a person's decision the sync must keep.
 * Queries only when a person wrote the task last, which is the rare case, so
 * a sync over tasks only systems have written costs nothing extra.
 */
export async function statusSetByPerson(task: { id: string; updatedBy: string | null }): Promise<boolean> {
  if (!isHumanEdit(task.updatedBy)) return false;
  const [last] = await db
    .select({ action: schema.auditLog.action })
    .from(schema.auditLog)
    .where(
      and(
        eq(schema.auditLog.entityType, 'task_instance'),
        eq(schema.auditLog.entityId, task.id),
        inArray(schema.auditLog.action, [...STATUS_WRITE_ACTIONS]),
      ),
    )
    .orderBy(desc(schema.auditLog.createdAt))
    .limit(1);
  return isPersonDecision(task.updatedBy, last?.action ?? null);
}
