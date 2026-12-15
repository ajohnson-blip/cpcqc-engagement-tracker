-- Task templates can be limited to a range of program years, so an
-- initiative's schedule can change from one year to the next without touching
-- earlier years' tasks (SPARK data: quarterly through 2026, monthly from 2027).
-- NULL means no limit. Task generation (new enrollments and the deploy-time
-- backfill) skips a template outside its years.
ALTER TABLE "task_templates" ADD COLUMN IF NOT EXISTS "first_year" integer;
--> statement-breakpoint
ALTER TABLE "task_templates" ADD COLUMN IF NOT EXISTS "last_year" integer;
