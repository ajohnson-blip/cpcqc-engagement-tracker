/**
 * Monthly Meeting and QI 1:1 Attendance Upload — the reusable service.
 *
 * Reads two sheets of a PM spreadsheet (produced by `build_pm_data_entry.py`)
 * and maps each row onto the matching TaskInstance:
 *
 *   - Meeting Attendance  → meeting_attendance, period YYYY-MM for active
 *                           cohorts and YYYY-Qx for sustainability (derived
 *                           from the meeting date). Annual Forum credits ALL
 *                           the hospital's active enrollments.
 *   - QI Advising (1:1s)  → qi_advising, period YYYY-Qx.
 *
 * The spreadsheet's other sheets (Enrollment Forms, Data Submissions, HRA
 * Completions) are no longer imported; if present they are listed in the
 * result as ignored. Those tasks are recorded in the tracker.
 *
 * Idempotent: re-running updates the same TaskInstances; duplicate rows are
 * safe. No deletes — to undo a row, edit the TaskInstance directly in the UI.
 *
 * Called by:
 *   - scripts/import-pm-engagement-data.ts (CLI wrapper)
 *   - POST /staff/imports/pm-workbook (staff upload endpoint)
 */
import ExcelJS from 'exceljs';
import { v4 as uuid } from 'uuid';
import { and, eq } from 'drizzle-orm';
import { db, schema } from '@/db/index.js';
import { quarterOf } from '@/utils/period.js';
import { computeCurrentStageForEnrollment } from '@/modules/stages/stage-resolver.js';
import { parseAttendanceNote } from './attendance-note.js';
import { noteStamp } from '@/modules/tasks/task-comments.js';

export interface PmImportResult {
  dryRun: boolean;
  counts: { applied: number; skipped: number };
  errors: Array<{ sheet: string; rowNumber: number; reason: string }>;
  stagesChanged: number;
  /** Enrollment IDs that had at least one row applied — useful for the caller. */
  touchedEnrollmentIds: string[];
  /** Sheet names that were expected but not present in the workbook. */
  missingSheets: string[];
  /** Sheets the PM spreadsheet still carries that this upload no longer reads. */
  ignoredSheets: string[];
}

/** The sheets this upload reads, and how. */
const IMPORTED_SHEETS: Array<[string, (ctx: ProcessContext, ws: ExcelJS.Worksheet) => Promise<void>]> = [
  ['Meeting Attendance', processMeetingAttendance],
  ['QI Advising', processQiAdvising],
];

/**
 * Sheets the upload once imported. Their tasks are now recorded in the
 * tracker itself (data submissions by the REDCap syncs), so they are read for
 * their names only.
 */
const NO_LONGER_IMPORTED_SHEETS = ['Enrollment Forms', 'Data Submissions', 'HRA Completions'];

// ---------- Cell helpers ----------

/**
 * Recursively unwrap an ExcelJS cell value to a plain string. Handles strings,
 * numbers, dates, rich-text runs ({ richText: [{ text, ... }] }), hyperlinks
 * ({ text, hyperlink }), formula results ({ result, ... }), AND the nested
 * shape produced when a hyperlink's display text is itself rich-text
 * (e.g. mailto: cells in the PM workbooks).
 */
function extractText(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    const obj = v as Record<string, unknown>;
    if (Array.isArray(obj['richText'])) {
      return (obj['richText'] as Array<{ text?: unknown }>)
        .map((r) => extractText(r.text))
        .join('');
    }
    if ('text' in obj) return extractText(obj['text']);
    if ('result' in obj) return extractText(obj['result']);
  }
  return String(v);
}

function cellString(cell: ExcelJS.Cell): string {
  return extractText(cell.value).trim();
}

function isExampleRow(notes: string): boolean {
  return /example row/i.test(notes);
}

function normalizeDate(s: string): string | null {
  if (!s) return null;
  // Already YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  // M/D/YYYY or MM/DD/YYYY
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) {
    const [, mo, d, y] = m;
    return `${y}-${mo!.padStart(2, '0')}-${d!.padStart(2, '0')}`;
  }
  // Excel might also produce "YYYY-MM-DDTHH:MM:SS" or similar
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (iso) return iso[1]!;
  return null;
}

function quarterOfDate(iso: string): string {
  const d = new Date(iso + 'T00:00:00Z');
  return `${d.getUTCFullYear()}-Q${quarterOf(d)}`;
}

// ---------- Lookups ----------

interface Lookups {
  initiativesByCode: Map<string, string>;
  hospitalsByName: Map<string, string>;
}

async function loadLookups(): Promise<Lookups> {
  const inits = await db.select().from(schema.initiatives);
  const hosps = await db.select().from(schema.hospitals);
  return {
    initiativesByCode: new Map(inits.map((i) => [i.code, i.id])),
    hospitalsByName: new Map(hosps.map((h) => [h.name.toLowerCase(), h.id])),
  };
}

async function findActiveEnrollment(
  hospitalId: string,
  initiativeId: string,
  track: 'active' | 'sustainability',
  year: number,
): Promise<typeof schema.enrollments.$inferSelect | null> {
  // Find cohorts of this initiative+track whose start_date..end_date covers `year`.
  const cohorts = await db
    .select()
    .from(schema.cohorts)
    .where(and(eq(schema.cohorts.initiativeId, initiativeId), eq(schema.cohorts.track, track)));
  const matching = cohorts.filter((c) => {
    const start = new Date(c.startDate).getUTCFullYear();
    const end = new Date(c.endDate).getUTCFullYear();
    return year >= start && year <= end;
  });
  if (matching.length === 0) return null;
  // Find enrollment for this hospital in any matching cohort
  for (const c of matching) {
    const e = await db.query.enrollments.findFirst({
      where: and(
        eq(schema.enrollments.hospitalId, hospitalId),
        eq(schema.enrollments.cohortId, c.id),
      ),
    });
    if (e) return e;
  }
  return null;
}

async function findTaskInstance(
  enrollmentId: string,
  taskType: typeof schema.taskTemplates.$inferSelect.taskType,
  period: string,
): Promise<typeof schema.taskInstances.$inferSelect | null> {
  const rows = await db
    .select({ ti: schema.taskInstances })
    .from(schema.taskInstances)
    .innerJoin(
      schema.taskTemplates,
      eq(schema.taskTemplates.id, schema.taskInstances.taskTemplateId),
    )
    .where(
      and(
        eq(schema.taskInstances.enrollmentId, enrollmentId),
        eq(schema.taskInstances.period, period),
        eq(schema.taskTemplates.taskType, taskType),
      ),
    )
    .limit(1);
  return rows[0]?.ti ?? null;
}

async function updateTaskInstance(
  ti: typeof schema.taskInstances.$inferSelect,
  patch: {
    status?: 'not_started' | 'complete' | 'current_activities' | 'needs_revision';
    outcome?: 'on_time' | 'late' | 'attended' | 'missed' | 'not_submitted' | null;
    completedOn?: string | null;
    payload?: Record<string, unknown>;
    attachmentUrl?: string | null;
    staffNote?: string | null;
  },
  actorNote: string,
): Promise<void> {
  const now = new Date();
  await db
    .update(schema.taskInstances)
    .set({
      ...(patch.status !== undefined && { status: patch.status }),
      ...(patch.outcome !== undefined && { outcome: patch.outcome }),
      ...(patch.completedOn !== undefined && { completedOn: patch.completedOn }),
      ...(patch.payload !== undefined && { payload: patch.payload }),
      ...(patch.attachmentUrl !== undefined && { attachmentUrl: patch.attachmentUrl }),
      ...(patch.staffNote !== undefined && { staffNote: patch.staffNote }),
      ...noteStamp(ti.staffNote, patch.staffNote, 'pm-data-importer', now),
      updatedBy: 'pm-data-importer',
      updatedAt: now,
    })
    .where(eq(schema.taskInstances.id, ti.id));

  await db.insert(schema.auditLog).values({
    id: uuid(),
    actorUserId: null,
    actorRole: 'system_import',
    action: 'task.import',
    entityType: 'task_instance',
    entityId: ti.id,
    diff: { from: { status: ti.status }, to: { status: patch.status ?? ti.status } },
    note: actorNote,
  });
}

// ---------- Per-sheet processors ----------

interface RowError {
  sheet: string;
  rowNumber: number;
  reason: string;
}

interface Counts {
  applied: number;
  skipped: number;
}

interface ProcessContext {
  lookups: Lookups;
  errors: RowError[];
  counts: Counts;
  dryRun: boolean;
  /** Enrollment IDs that had at least one row applied; used for the
   *  post-import stage-advancement pass. */
  touchedEnrollments: Set<string>;
}

const VALID_INITIATIVES = new Set(['TTT', 'SPARK', 'SOAR', 'NEST']);
const VALID_TRACKS = new Set<'active' | 'sustainability'>(['active', 'sustainability']);

function readRows(
  sheet: ExcelJS.Worksheet,
  headerRow = 1,
): Array<{ rowNumber: number; cells: string[] }> {
  const rows: Array<{ rowNumber: number; cells: string[] }> = [];
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber <= headerRow) return;
    const cells: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cells[colNumber - 1] = cellString(cell);
    });
    // Skip entirely empty rows
    if (cells.every((c) => !c)) return;
    rows.push({ rowNumber, cells });
  });
  return rows;
}

/**
 * Auto-detect which row is the header on PM-workbook data sheets. Some sheets
 * (HRA Completions, Meeting Attendance, Data Submissions) ship with a row-1
 * instruction banner from time to time — and the next workbook release will
 * drop it again. Rather than flipping the header constant by hand, look for
 * the first row in the top three that contains the `requiredColumn` cell.
 */
function detectHeaderRow(
  sheet: ExcelJS.Worksheet,
  requiredColumn = 'Hospital',
): number {
  for (let r = 1; r <= 3; r++) {
    const row = sheet.getRow(r);
    let found = false;
    row.eachCell({ includeEmpty: false }, (cell) => {
      if (cellString(cell) === requiredColumn) found = true;
    });
    if (found) return r;
  }
  return 1;
}

function validateBasics(
  ctx: ProcessContext,
  sheet: string,
  rowNumber: number,
  initiative: string,
  track: string,
  hospital: string,
): { initiativeId: string; track: 'active' | 'sustainability'; hospitalId: string } | null {
  if (!VALID_INITIATIVES.has(initiative)) {
    ctx.errors.push({ sheet, rowNumber, reason: `Unknown initiative "${initiative}"` });
    return null;
  }
  if (!VALID_TRACKS.has(track as 'active' | 'sustainability')) {
    ctx.errors.push({ sheet, rowNumber, reason: `Unknown track "${track}"` });
    return null;
  }
  const initiativeId = ctx.lookups.initiativesByCode.get(initiative);
  if (!initiativeId) {
    ctx.errors.push({
      sheet,
      rowNumber,
      reason: `Initiative "${initiative}" not in database — run db:seed first`,
    });
    return null;
  }
  const hospitalId = ctx.lookups.hospitalsByName.get(hospital.toLowerCase());
  if (!hospitalId) {
    ctx.errors.push({
      sheet,
      rowNumber,
      reason: `Hospital "${hospital}" not in database — names must match the Hospital Roster sheet exactly`,
    });
    return null;
  }
  return { initiativeId, track: track as 'active' | 'sustainability', hospitalId };
}

async function processMeetingAttendance(ctx: ProcessContext, sheet: ExcelJS.Worksheet) {
  const SHEET = 'Meeting Attendance';
  // Autodetect header row — workbook releases sometimes prepend an instruction
  // banner (row 1 = banner, row 2 = header); other releases ship just the
  // header on row 1.
  for (const { rowNumber, cells } of readRows(sheet, detectHeaderRow(sheet))) {
    // Columns (6): Hospital, Initiative, Track, Meeting Month (YYYY-MM),
    // Meeting Type, Notes.
    const [hospital, initiative, track, meetingMonthRaw, meetingType, notes] = cells;
    if (isExampleRow(notes ?? '')) continue;
    const meetingMonth = (meetingMonthRaw ?? '').trim();
    // Accept either YYYY-MM (e.g., "2026-02") or YYYY-MM-DD (e.g., "2026-02-12").
    // Excel cells formatted as dates serialize to ISO YYYY-MM-DD via cellString();
    // some PMs also typed first-of-month dates as a convenience. Both are valid.
    const dateMatch = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(meetingMonth);
    if (!dateMatch) {
      ctx.errors.push({
        sheet: SHEET,
        rowNumber,
        reason: `Invalid Meeting Month "${meetingMonthRaw}" — use YYYY-MM (e.g., 2026-02) or YYYY-MM-DD.`,
      });
      continue;
    }
    const year = parseInt(dateMatch[1]!, 10);
    const monthStr = dateMatch[2]!;
    const monthNum = parseInt(monthStr, 10);
    // Derive both periods. Active cohorts use monthly templates ("2026-01");
    // SOAR sustainability still uses quarterly ("2026-Q1").
    const qNum = Math.ceil(monthNum / 3);
    const monthlyPeriod = `${year}-${monthStr}`;
    const quarterlyPeriod = `${year}-Q${qNum}`;
    // If a full date was supplied, use it as the meetingDate. Otherwise, use
    // end-of-month as the canonical completedOn (the importer treats this as
    // the recorded date of the attendance event).
    let meetingDate: string;
    if (dateMatch[3]) {
      meetingDate = `${year}-${monthStr}-${dateMatch[3]}`;
    } else {
      const monthEndDays: Record<number, number> = { 1: 31, 2: 28, 3: 31, 4: 30, 5: 31, 6: 30, 7: 31, 8: 31, 9: 30, 10: 31, 11: 30, 12: 31 };
      meetingDate = `${year}-${monthStr}-${String(monthEndDays[monthNum] ?? 28).padStart(2, '0')}`;
    }

    const isAnnualForum = (meetingType ?? '').toLowerCase() === 'annual forum';

    // Read explicit attendance from the Notes dropdown. Monthly Cohort rows must
    // say "attended" or "did not attend" (the new convention lists every
    // hospital). Annual Forum still lists only attendees, so a blank/neutral
    // note there means attended.
    let attendance = parseAttendanceNote(notes ?? '');
    if (attendance === null) {
      if (isAnnualForum) {
        attendance = 'attended';
      } else {
        ctx.errors.push({
          sheet: SHEET,
          rowNumber,
          reason: `Notes must be "attended" or "did not attend" (got "${(notes ?? '').trim()}")`,
        });
        continue;
      }
    }
    const attended = attendance === 'attended';

    const hospitalId = ctx.lookups.hospitalsByName.get((hospital ?? '').toLowerCase());
    if (!hospitalId) {
      ctx.errors.push({
        sheet: SHEET,
        rowNumber,
        reason: `Hospital "${hospital}" not in database`,
      });
      continue;
    }

    // For Annual Forum: credit every active enrollment the hospital has.
    // For Monthly Cohort: credit just the matching (initiative, track) enrollment.
    const targetEnrollments: Array<typeof schema.enrollments.$inferSelect> = [];
    if (isAnnualForum) {
      const allEnrollments = await db
        .select()
        .from(schema.enrollments)
        .where(eq(schema.enrollments.hospitalId, hospitalId));
      for (const e of allEnrollments) {
        if (e.status === 'withdrawn') continue;
        targetEnrollments.push(e);
      }
      if (targetEnrollments.length === 0) {
        ctx.errors.push({
          sheet: SHEET,
          rowNumber,
          reason: `Hospital has no active enrollments to credit annual forum to`,
        });
        continue;
      }
    } else {
      const basics = validateBasics(ctx, SHEET, rowNumber, initiative ?? '', track ?? '', hospital ?? '');
      if (!basics) continue;
      const enrollment = await findActiveEnrollment(basics.hospitalId, basics.initiativeId, basics.track, year);
      if (!enrollment) {
        ctx.errors.push({
          sheet: SHEET,
          rowNumber,
          reason: `No enrollment for hospital × ${initiative}/${track} × year ${year}`,
        });
        continue;
      }
      targetEnrollments.push(enrollment);
    }

    for (const enrollment of targetEnrollments) {
      // Active cohorts use monthly templates; sustainability still uses quarterly.
      const cohortForTrack = await db.query.cohorts.findFirst({
        where: eq(schema.cohorts.id, enrollment.cohortId),
      });
      const period = cohortForTrack?.track === 'sustainability' ? quarterlyPeriod : monthlyPeriod;

      const ti = await findTaskInstance(enrollment.id, 'meeting_attendance', period);
      if (!ti) {
        ctx.errors.push({
          sheet: SHEET,
          rowNumber,
          reason: `No meeting_attendance TaskInstance for ${enrollment.id} period ${period}`,
        });
        continue;
      }

      // Monthly active model: one task per month — outcome reflects the row's
      // explicit attendance ('attended' counts; 'missed' is recorded but doesn't).
      // Sustainability keeps the "attendances array" structure since several
      // monthly rows can land in one quarter; that quarter counts as attended if
      // ANY of its meetings were attended (attended wins, never downgraded).
      const isMonthly = cohortForTrack?.track !== 'sustainability';
      const entry = {
        meetingDate,
        type: meetingType || 'Monthly Cohort',
        attended,
        source: 'pm-backfill',
      };
      let newPayload: Record<string, unknown>;
      let outcome: 'attended' | 'missed';
      if (isMonthly) {
        newPayload = entry;
        outcome = attended ? 'attended' : 'missed';
      } else {
        const existingPayload = (ti.payload as Record<string, unknown> | null) ?? {};
        const previousAttendances = Array.isArray(existingPayload['attendances'])
          ? (existingPayload['attendances'] as Array<Record<string, unknown>>)
          : [];
        // Dedupe by meetingDate so re-importing the same file doesn't pile up rows.
        const attendances = [
          ...previousAttendances.filter((a) => a['meetingDate'] !== meetingDate),
          entry,
        ];
        newPayload = { ...existingPayload, attendances };
        outcome = attendances.some((a) => a['attended'] === true) ? 'attended' : 'missed';
      }

      if (ctx.dryRun) {
        ctx.counts.applied += 1;
        continue;
      }
      await updateTaskInstance(
        ti,
        {
          status: 'complete',
          // Always set the outcome explicitly so a re-import reconciles stale
          // values (e.g. a hospital that previously attended but is now marked
          // "did not attend", or vice versa).
          outcome,
          completedOn: meetingDate,
          payload: newPayload,
        },
        `Backfilled from PM workbook (Meeting Attendance row ${rowNumber}${isAnnualForum ? ', annual forum cross-credit' : ''})`,
      );
      ctx.touchedEnrollments.add(enrollment.id);
      ctx.counts.applied += 1;
    }
  }
}

async function processQiAdvising(ctx: ProcessContext, sheet: ExcelJS.Worksheet) {
  const SHEET = 'QI Advising';
  for (const { rowNumber, cells } of readRows(sheet)) {
    const [hospital, initiative, track, sessionDateRaw, quarterRaw, advisor, attendeesRaw, notes] = cells;
    if (isExampleRow(notes ?? '')) continue;
    const sessionDate = normalizeDate(sessionDateRaw ?? '');
    if (!sessionDate) {
      ctx.errors.push({ sheet: SHEET, rowNumber, reason: `Invalid session date "${sessionDateRaw}"` });
      continue;
    }
    const basics = validateBasics(ctx, SHEET, rowNumber, initiative ?? '', track ?? '', hospital ?? '');
    if (!basics) continue;
    // A filled-in Quarter (e.g. 2026-Q4) decides the year, so a make-up Q4 1:1
    // held in January still counts toward the year it belongs to.
    const period =
      quarterRaw && /^\d{4}-Q[1-4]$/.test(quarterRaw) ? quarterRaw : quarterOfDate(sessionDate);
    const year = Number(period.slice(0, 4));
    const enrollment = await findActiveEnrollment(basics.hospitalId, basics.initiativeId, basics.track, year);
    if (!enrollment) {
      ctx.errors.push({
        sheet: SHEET,
        rowNumber,
        reason: `No enrollment for ${hospital} × ${initiative}/${track}`,
      });
      continue;
    }
    const ti = await findTaskInstance(enrollment.id, 'qi_advising', period);
    if (!ti) {
      ctx.errors.push({
        sheet: SHEET,
        rowNumber,
        reason: `No qi_advising TaskInstance for period ${period}`,
      });
      continue;
    }
    const attendees = (attendeesRaw ?? '')
      .split(/[;\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const payload: Record<string, unknown> = { sessionDate, advisorName: advisor };
    if (attendees.length) payload['attendees'] = attendees;
    if (notes) payload['notes'] = notes;

    if (ctx.dryRun) {
      ctx.counts.applied += 1;
      continue;
    }
    await updateTaskInstance(
      ti,
      { status: 'complete', outcome: 'attended', completedOn: sessionDate, payload },
      `Backfilled from PM workbook (QI Advising row ${rowNumber})`,
    );
    ctx.touchedEnrollments.add(enrollment.id);
    ctx.counts.applied += 1;
  }
}

// ---------- Stage sync ----------

/**
 * After the bulk import, sync every touched enrollment's `current_stage_id`
 * to whatever the calendar says it should be (gated by enrollment-form
 * completion). Uses the shared stage-resolver — see
 * src/modules/stages/stage-resolver.ts. Date-driven: a hospital with a
 * completed Enrollment Form in May 2026 lands at Implementation Q2,
 * regardless of how much Q1 work was backfilled.
 */
async function syncStagesFor(
  enrollmentIds: Iterable<string>,
  dryRun: boolean,
): Promise<{ changed: number }> {
  let changed = 0;
  const now = new Date();
  for (const enrollmentId of enrollmentIds) {
    const enrollment = await db.query.enrollments.findFirst({
      where: eq(schema.enrollments.id, enrollmentId),
    });
    if (!enrollment) continue;

    const resolved = await computeCurrentStageForEnrollment(enrollmentId, now);
    if (!resolved || resolved.stageId === enrollment.currentStageId) continue;
    changed += 1;
    if (dryRun) continue;

    await db
      .update(schema.enrollments)
      .set({ currentStageId: resolved.stageId, updatedAt: new Date() })
      .where(eq(schema.enrollments.id, enrollmentId));
    await db.insert(schema.auditLog).values({
      id: uuid(),
      actorUserId: null,
      actorRole: 'system_import',
      action: 'enrollment.stage_changed',
      entityType: 'enrollment',
      entityId: enrollmentId,
      diff: { to: { currentStageId: resolved.stageId } },
      note: `Synced after import (date-driven): → "${resolved.stageName}", EF complete: ${resolved.enrollmentFormComplete}`,
    });
  }
  return { changed };
}

// ---------- Public entry point ----------

/**
 * Import a PM spreadsheet's Meeting Attendance and QI Advising sheets and
 * return a structured result. Pure data in / data out — no console I/O, no process.exit, no DB
 * connection management (the caller owns the pool's lifetime).
 *
 * Throws only if loadLookups fails or there are zero initiative rows (which
 * means seed never ran). Per-row failures are collected into result.errors.
 */
export async function importPmWorkbook(
  workbook: ExcelJS.Workbook,
  opts: { dryRun: boolean },
): Promise<PmImportResult> {
  const lookups = await loadLookups();
  if (lookups.initiativesByCode.size === 0) {
    throw new Error('No initiatives in database. Run `npm run db:seed` first.');
  }

  const ctx: ProcessContext = {
    lookups,
    errors: [],
    counts: { applied: 0, skipped: 0 },
    dryRun: opts.dryRun,
    touchedEnrollments: new Set<string>(),
  };

  const missingSheets: string[] = [];
  for (const [sheetName, handler] of IMPORTED_SHEETS) {
    const ws = workbook.getWorksheet(sheetName);
    if (!ws) {
      missingSheets.push(sheetName);
      continue;
    }
    await handler(ctx, ws);
  }
  // Named so the preview can say they were not applied: a PM who edits them
  // should not think the tracker took the change.
  const ignoredSheets = NO_LONGER_IMPORTED_SHEETS.filter((name) => workbook.getWorksheet(name));

  // Post-pass: sync each touched enrollment's stage to the calendar.
  // Date-driven, gated only by Enrollment Form completion. See
  // src/modules/stages/stage-resolver.ts.
  let stagesChanged = 0;
  if (ctx.touchedEnrollments.size > 0) {
    const result = await syncStagesFor(ctx.touchedEnrollments, opts.dryRun);
    stagesChanged = result.changed;
  }

  return {
    dryRun: opts.dryRun,
    counts: ctx.counts,
    errors: ctx.errors,
    stagesChanged,
    touchedEnrollmentIds: Array.from(ctx.touchedEnrollments),
    missingSheets,
    ignoredSheets,
  };
}
