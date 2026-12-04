-- When a task's comment (staff_note) last changed, and who changed it, so the
-- tracker can show "Dec 2, 2026, 3:14 PM · Jane Doe" beside it. Set by every
-- writer from here on; cleared with the comment.
ALTER TABLE "task_instances" ADD COLUMN IF NOT EXISTS "staff_note_updated_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "task_instances" ADD COLUMN IF NOT EXISTS "staff_note_updated_by" text;
--> statement-breakpoint
-- Backfill existing comments from the audit log. The comment box (task.note),
-- a staff save (task.manage) and a sync apply (task.redcap_sync) each record
-- the comment's text as it was saved; the newest row whose text differs from
-- the row before it is when the current text was written. A staff save with no
-- note (e.g. the HRA checklist) left the comment alone, so it is skipped. The
-- PM spreadsheet import doesn't record the comment, so a comment it last wrote
-- matches nothing and stays unstamped. Only rows still null are touched, so
-- this is safe to run again.
WITH history AS (
  SELECT a.entity_id, a.created_at, a.action, a.actor_user_id, a.note,
         lag(a.note) OVER (PARTITION BY a.entity_id ORDER BY a.created_at, a.id) AS prev_note
  FROM audit_log a
  WHERE a.entity_type = 'task_instance'
    AND (a.action IN ('task.note', 'task.redcap_sync') OR (a.action = 'task.manage' AND a.note IS NOT NULL))
), last_change AS (
  SELECT DISTINCT ON (entity_id) entity_id, created_at, action, actor_user_id, note
  FROM history
  WHERE prev_note IS DISTINCT FROM note
  ORDER BY entity_id, created_at DESC
)
UPDATE "task_instances" ti
SET "staff_note_updated_at" = lc.created_at,
    "staff_note_updated_by" = CASE WHEN lc.action = 'task.redcap_sync' THEN 'redcap-sync' ELSE lc.actor_user_id END
FROM last_change lc
WHERE ti.id = lc.entity_id
  AND ti.staff_note IS NOT NULL
  AND ti.staff_note = lc.note
  AND ti.staff_note_updated_at IS NULL;
