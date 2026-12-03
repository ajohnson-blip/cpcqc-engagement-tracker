/**
 * A task's comment (`staff_note`): when it last changed and who changed it,
 * and the email that tells an initiative's QI advisor a hospital commented.
 * Pure, so it's tested without a database; comment-notices.ts does the I/O.
 */
import { mountainLabel } from '../enrollment-forms/reminder-schedule.js';

/**
 * The columns to set alongside `staffNote` when a writer saves one. Nothing
 * when the text is unchanged (or not being written), so a save that only
 * changes a status keeps the comment's time; cleared with the comment.
 *
 * @param by A user id, or the writer's tag ('redcap-soar-sync', 'pm-data-importer').
 */
export function noteStamp(
  before: string | null,
  after: string | null | undefined,
  by: string,
  now: Date,
): { staffNoteUpdatedAt?: Date | null; staffNoteUpdatedBy?: string | null } {
  if (after === undefined || after === before) return {};
  if (after === null) return { staffNoteUpdatedAt: null, staffNoteUpdatedBy: null };
  return { staffNoteUpdatedAt: now, staffNoteUpdatedBy: by };
}

const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/i;

/** Whether `updatedBy` names a person (a user id) rather than a writer's tag. */
export function isUserId(by: string | null | undefined): by is string {
  return by != null && USER_ID.test(by);
}

export interface NoteAuthor {
  firstName: string | null;
  lastName: string | null;
  email: string;
  role: string;
}

/**
 * Who changed a comment, as the tracker shows it: "Jane Doe", "Kari Ricard,
 * CPCQC", "REDCap sync" or "Spreadsheet import". Null when unknown.
 */
export function noteAuthorLabel(by: string | null, user: NoteAuthor | undefined): string | null {
  if (!by) return null;
  if (by.startsWith('redcap-')) return 'REDCap sync';
  if (by === 'pm-data-importer') return 'Spreadsheet import';
  if (!user) return null;
  const name = [user.firstName, user.lastName].filter((s) => s?.trim()).join(' ').trim() || user.email;
  return user.role === 'cpcqc_staff' || user.role === 'cpcqc_admin' ? `${name}, CPCQC` : name;
}

/**
 * A task as a notice names it. Template names already say the month or quarter
 * ("Submit October NEST data") but not the year, so the year is added.
 */
export function taskTitle(taskName: string, period: string): string {
  const year = /^(\d{4})-/.exec(period)?.[1];
  return year ? `${taskName}, ${year}` : taskName;
}

export interface CommentNoticeInput {
  authorName: string;
  authorEmail: string;
  hospitalName: string;
  initiativeCode: string;
  initiativeName: string;
  taskName: string;
  period: string;
  comment: string;
  /** The comment it replaced, if there was one. */
  previous: string | null;
  at: Date;
  hospitalUrl: string;
}

/** The QI advisor's email about a hospital's comment. Plain text. */
export function commentNoticeEmail(input: CommentNoticeInput): { subject: string; body: string } {
  const task = taskTitle(input.taskName, input.period);
  const body = [
    `${input.authorName} (${input.authorEmail}) at ${input.hospitalName} ${
      input.previous ? 'updated a comment' : 'left a comment'
    } in the Engagement Tracker.`,
    '',
    `Initiative: ${input.initiativeName}`,
    `Task: ${task}`,
    `When: ${mountainLabel(input.at)}`,
    '',
    'Comment:',
    input.comment,
    ...(input.previous ? ['', 'It replaced:', input.previous] : []),
    '',
    `Open ${input.hospitalName} in the tracker:`,
    input.hospitalUrl,
    '',
    `You're getting this because you're the QI advisor for ${input.initiativeCode} in the Engagement Tracker.`,
  ].join('\n');
  return {
    subject: `[${input.initiativeCode}] ${input.previous ? 'Updated comment' : 'Comment'} from ${input.hospitalName}: ${task}`,
    body,
  };
}
