import { fmtDateTime } from '@/lib/format';
import type { TaskRow } from '@/lib/types';

/**
 * When a task's comment last changed and who changed it: "Dec 2, 2026, 3:14 PM
 * MST · Jane Doe". Nothing for a comment older than the tracker's record of it.
 */
export function NoteStamp({
  task,
  prefix,
  className = 'text-xs text-cpcqc-purple-dark/55',
}: {
  task: Pick<TaskRow, 'staffNote' | 'staffNoteUpdatedAt' | 'staffNoteBy'>;
  /** e.g. "Last changed" in a modal; the table shows the bare time. */
  prefix?: string;
  className?: string;
}) {
  if (!task.staffNote || !task.staffNoteUpdatedAt) return null;
  const when = fmtDateTime(task.staffNoteUpdatedAt);
  return (
    // A span, not a p: it sits inside the comment box's <label>.
    <span className={`block ${className}`}>
      {prefix ? `${prefix} ` : ''}
      <time dateTime={task.staffNoteUpdatedAt}>{when}</time>
      {task.staffNoteBy ? ` · ${task.staffNoteBy}` : ''}
    </span>
  );
}
