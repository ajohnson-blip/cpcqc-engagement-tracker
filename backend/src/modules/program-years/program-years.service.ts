/**
 * Which program years are open or closed out, and closing them.
 *
 * The rules themselves are in utils/program-year.ts. Closed years change a few
 * times a year, but compliance asks for them on every evaluation, so they're
 * cached briefly and the cache is cleared whenever this process changes them.
 */
import { v4 as uuid } from 'uuid';
import { and, eq, ne, sql } from 'drizzle-orm';
import { db, schema } from '@/db/index.js';
import { HttpError } from '@/middleware/errors.js';
import { calendarYear, coveredYears, defaultProgramYear } from '@/utils/program-year.js';

const CACHE_MS = 30_000;
let cached: { at: number; closed: Set<number> } | null = null;

/** Program years an admin has closed out. */
export async function getClosedYears(): Promise<Set<number>> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.closed;
  const rows = await db
    .select({ year: schema.programYearCloseouts.programYear })
    .from(schema.programYearCloseouts);
  cached = { at: Date.now(), closed: new Set(rows.map((r) => r.year)) };
  return cached.closed;
}

export interface ProgramYearState {
  /** Today's year in Colorado. */
  calendarYear: number;
  /** The year staff screens open on: the oldest started year not yet closed. */
  current: number;
  /** Every year a cohort covers, oldest first. */
  years: number[];
  /** Years closed out, oldest first. */
  closed: number[];
  /** Years that have ended but aren't closed out: still taking their last work. */
  closingOut: number[];
}

export async function getProgramYearState(asOf: Date = new Date()): Promise<ProgramYearState> {
  const cohorts = await db
    .select({ startDate: schema.cohorts.startDate, endDate: schema.cohorts.endDate })
    .from(schema.cohorts);
  const years = coveredYears(cohorts);
  const closed = await getClosedYears();
  const now = calendarYear(asOf);
  return {
    calendarYear: now,
    current: defaultProgramYear(years, closed, asOf),
    years,
    closed: Array.from(closed).sort((a, b) => a - b),
    closingOut: years.filter((y) => y < now && !closed.has(y)),
  };
}

export interface CloseoutSummary {
  programYear: number;
  /** Whether the year has ended, so it can be closed out. */
  ended: boolean;
  closed: { closedAt: string; closedBy: string | null; openTasksAtClose: number } | null;
  /** Tasks not marked complete, by initiative; withdrawn enrollments left out. */
  openTasks: Array<{ initiativeCode: string; open: number; pastDue: number }>;
  totalOpen: number;
}

async function countOpenTasks(programYear: number) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
  const rows = await db
    .select({
      initiativeCode: schema.initiatives.code,
      open: sql<number>`count(*)::int`,
      pastDue: sql<number>`(count(*) filter (where ${schema.taskInstances.dueOn} < ${today}))::int`,
    })
    .from(schema.taskInstances)
    .innerJoin(schema.programYears, eq(schema.programYears.id, schema.taskInstances.programYearId))
    .innerJoin(schema.enrollments, eq(schema.enrollments.id, schema.programYears.enrollmentId))
    .innerJoin(schema.cohorts, eq(schema.cohorts.id, schema.enrollments.cohortId))
    .innerJoin(schema.initiatives, eq(schema.initiatives.id, schema.cohorts.initiativeId))
    .where(
      and(
        eq(schema.programYears.year, programYear),
        ne(schema.taskInstances.status, 'complete'),
        ne(schema.enrollments.status, 'withdrawn'),
      ),
    )
    .groupBy(schema.initiatives.code)
    .orderBy(schema.initiatives.code);
  return rows.map((r) => ({ initiativeCode: r.initiativeCode, open: r.open, pastDue: r.pastDue }));
}

export async function getCloseoutSummary(programYear: number): Promise<CloseoutSummary> {
  const [row] = await db
    .select({
      closedAt: schema.programYearCloseouts.closedAt,
      openTasksAtClose: schema.programYearCloseouts.openTasksAtClose,
      closedBy: sql<string | null>`nullif(trim(coalesce(${schema.users.firstName}, '') || ' ' || coalesce(${schema.users.lastName}, '')), '')`,
      closedByEmail: schema.users.email,
    })
    .from(schema.programYearCloseouts)
    .leftJoin(schema.users, eq(schema.users.id, schema.programYearCloseouts.closedByUserId))
    .where(eq(schema.programYearCloseouts.programYear, programYear));
  const openTasks = await countOpenTasks(programYear);
  return {
    programYear,
    ended: programYear < calendarYear(),
    closed: row
      ? {
          closedAt: row.closedAt.toISOString(),
          closedBy: row.closedBy ?? row.closedByEmail ?? null,
          openTasksAtClose: row.openTasksAtClose,
        }
      : null,
    openTasks,
    totalOpen: openTasks.reduce((n, r) => n + r.open, 0),
  };
}

/** Close out an ended program year: its results become final. */
export async function closeProgramYear(programYear: number, actor: { userId: string; role: string }) {
  if (programYear >= calendarYear()) {
    throw new HttpError(409, `${programYear} hasn't ended yet, so it can't be closed out.`);
  }
  const openTasks = await countOpenTasks(programYear);
  const totalOpen = openTasks.reduce((n, r) => n + r.open, 0);
  await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(schema.programYearCloseouts)
      .values({ programYear, closedByUserId: actor.userId, openTasksAtClose: totalOpen })
      .onConflictDoNothing()
      .returning({ year: schema.programYearCloseouts.programYear });
    if (inserted.length === 0) return; // already closed
    await tx.insert(schema.auditLog).values({
      id: uuid(),
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'program_year.closed',
      entityType: 'program_year_closeout',
      entityId: String(programYear),
      diff: { openTasks },
    });
  });
  cached = null;
}

/** Reopen a closed year, e.g. to correct a task; its statuses go back to provisional. */
export async function reopenProgramYear(programYear: number, actor: { userId: string; role: string }) {
  await db.transaction(async (tx) => {
    const deleted = await tx
      .delete(schema.programYearCloseouts)
      .where(eq(schema.programYearCloseouts.programYear, programYear))
      .returning({ year: schema.programYearCloseouts.programYear });
    if (deleted.length === 0) return;
    await tx.insert(schema.auditLog).values({
      id: uuid(),
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'program_year.reopened',
      entityType: 'program_year_closeout',
      entityId: String(programYear),
    });
  });
  cached = null;
}
