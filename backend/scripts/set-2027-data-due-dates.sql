-- 2027 data deadlines: every initiative's data is due the 3rd Friday of the
-- month after the month (or SPARK quarter) it covers. January 2027 data is due
-- Feb 19; Q1 2027 on Apr 16; December 2027 on Jan 21, 2028.
--
-- New 2027 tasks get these dates when they're created (dataSubmissionDueDate in
-- src/utils/period.ts). This re-dates the ones that already exist, made before
-- the rule with the old end-of-month placeholder (Turning the Tide's 2027 year).
-- Only data-submission tasks of 2027 and later whose date differs are touched.
-- Re-runnable.
--
-- Previews by default (runs, then rolls back). To apply:
--   psql "$DATABASE_URL" -v apply=1 -f scripts/set-2027-data-due-dates.sql

\set ON_ERROR_STOP on
BEGIN;

CREATE TEMP TABLE redate ON COMMIT DROP AS
WITH t AS (
  SELECT ti.id, ti.period, ti.due_on, i.code,
         CASE
           WHEN ti.period ~ '^\d{4}-\d{2}$' THEN (ti.period || '-01')::date + interval '1 month'
           WHEN ti.period ~ '^\d{4}-Q[1-4]$'
             THEN make_date(substr(ti.period, 1, 4)::int, substr(ti.period, 7, 1)::int * 3, 1) + interval '1 month'
         END::date AS next_month
  FROM task_instances ti
  JOIN task_templates tt ON tt.id = ti.task_template_id
  JOIN program_years py ON py.id = ti.program_year_id
  JOIN enrollments e ON e.id = py.enrollment_id
  JOIN cohorts c ON c.id = e.cohort_id
  JOIN initiatives i ON i.id = c.initiative_id
  WHERE tt.task_type = 'data_submission' AND py.year >= 2027
)
SELECT id, period, code, due_on AS old_due,
       next_month + ((5 - extract(dow FROM next_month)::int + 7) % 7) + 14 AS new_due
FROM t WHERE next_month IS NOT NULL;

\echo '== Data due dates to change, by initiative and period'
SELECT code, period, old_due, new_due, count(*)
FROM redate WHERE old_due IS DISTINCT FROM new_due
GROUP BY 1, 2, 3, 4 ORDER BY 1, 2;

UPDATE task_instances ti SET due_on = r.new_due, updated_at = now()
FROM redate r WHERE ti.id = r.id AND ti.due_on IS DISTINCT FROM r.new_due;

\if :{?apply}
  COMMIT;
  \echo 'Applied.'
\else
  ROLLBACK;
  \echo 'Preview only: rolled back. Run with -v apply=1 to apply.'
\endif
