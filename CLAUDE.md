# CPCQC Engagement Tracker: working guide

Read by Claude Code at the start of every session in this repository, and
meant for people too. Setup steps are in `backend/README.md`,
`frontend/README.md` and `cha-service/README.md`.

**This repository is public.** Anything committed here can be read by anyone.

## What's here

- `backend/`: Express + TypeScript API, PostgreSQL 16 via Drizzle
  (`src/db/schema.ts`, migrations in `drizzle/migrations/`), one-off and
  maintenance scripts in `scripts/`.
- `frontend/`: Next.js app. Staff screens under `app/staff`, hospital portal
  under `app/portal`.
- `cha-service/`: the Python script CHA runs nightly against REDCap. It
  produces the file the tracker reads (`docs/cha-sync-contract.md`,
  `docs/partition-plan.md`).
- `task_templates_starter.xlsx`: the original task templates
  (`npm run db:import-templates`). Some templates were later added by SQL
  scripts (SPARK monthly data from 2027); re-importing never deletes them.

## Checks before any push

```bash
cd backend && npx tsc --noEmit -p . && npx vitest run
cd frontend && npx tsc --noEmit && npx next build
```

## Deploying

- Render builds production from GitHub on every push to the deploy branch.
  The backend build runs `npm run db:migrate` and then
  `npm run db:backfill-task-instances` (which adds any task a template calls
  for that doesn't exist yet) before the new version goes live. If the build
  fails, the old version keeps running.
- A push changes code and, through migrations, database structure. It never
  changes data on its own. Data changes go through scripts (below).
- Work on a branch and open a pull request into the deploy branch. Don't push
  straight to it while someone else is working.

## Migrations

- Hand-written SQL in `backend/drizzle/migrations/NNNN_name.sql` plus an entry
  in `meta/_journal.json`. Each `when` must be higher than the last one in the
  journal, or the migrator skips it.
- Additive and re-runnable (`IF NOT EXISTS`). The old version keeps serving
  for a minute after the migration runs, so it must still work against the new
  schema.
- If two branches each add a migration, renumber the second one before merging.

## Changing production data

- One script per change, in `backend/scripts/`, previewing by default:
  SQL scripts run in a transaction and roll back unless `-v apply=1`;
  TypeScript scripts write only with `--apply`. Re-running must be safe.
- Try it on a local copy first (`createdb -T <local db> <copy>`), then preview
  on production, then apply, then check with read-only queries.
- Never put the database address in the repo, a commit, a log or a chat. Keep
  it in a file outside the repo and read it into the command, for example
  `psql "$(cat ~/.my-db-url)"`.
- Look at production read-only:
  `PGOPTIONS='-c default_transaction_read_only=on' psql "$(cat ~/.my-db-url)"`.
- Backend scripts against production need
  `NODE_ENV=production DATABASE_URL="$(cat ~/.my-db-url)"` plus throwaway
  `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` values (`openssl rand -hex 32`).
  Running locally without a SendGrid key means no email can go out.
- Tell the other people working on the tracker before you change production
  data.

## House rules

- No secrets in the repo: keys, tokens, database addresses, passwords.
- The production tracker holds no REDCap tokens. It reads data submissions
  from CHA's nightly file (`SYNC_SOURCE=cha`). Don't call REDCap from a
  laptop.
- No patient-level data anywhere. Turning the Tide patient and Dyadic data
  is counts only.
- No REDCap-looking data in the repo: never commit script output or exports.
  Test data uses fictional hospitals (`EX-001`, `example.test`).
- Exports with hospital staff names or emails are for CPCQC staff only. Keep
  them out of the repo and delete local copies once used.
- Text hospitals see says "Turning the Tide", never "TtT" or "TTT". Staff
  screens may abbreviate.
- Don't send email to hospitals or staff from a local run, and don't use
  someone else's sign-in or single-use links.

## How the tracker models years

- Every enrollment has a program year per calendar year, each with its own
  tasks and requirement numbers (copied from `initiative_track_config` when the
  year is created).
- A year that has ended stays open, judged as of Dec 31, until a CPCQC admin
  closes it out (`program_year_closeouts`). The default year is the oldest
  started year not yet closed (`backend/src/utils/program-year.ts`).
- Hospitals see a year from its Jan 1 (Colorado time) and a cohort from its
  start date (`hospitalsSeeYear`, `hospitalsSeeCohort`). Staff see everything.
- From 2027, data is due the 3rd Friday of the month after the period
  (`dataSubmissionDueDate` in `backend/src/utils/period.ts`). Earlier years
  keep their own dates.
- Task templates can be limited to years (`first_year`, `last_year`). New
  enrollments and the deploy backfill both skip templates outside their years.
  SPARK data is quarterly through 2026 and monthly from 2027.
- Turning the Tide is one two-year cohort (2026–2027), judged a year at a time.
- A re-enrolled team's first QI 1:1 starts from the open aims of its latest
  1:1 in its earlier enrollment in the same initiative (`getCarriedOverAims`).
- Files on QI 1:1s (PDF, PNG, JPG, 10 MB) live in the `task_attachments` table;
  a file's type is checked from its bytes, never its name.
