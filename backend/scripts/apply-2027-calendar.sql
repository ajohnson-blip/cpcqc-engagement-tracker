-- Puts the CPCQC Initiatives Calendar 2027 into the tracker's due dates.
--
--   1. 2027 data: due the 3rd Friday of the month after the month (or SPARK
--      quarter) it covers. January 2027 data Feb 19 ... November Dec 17;
--      December 2027 data Jan 21, 2028.
--   2. 2027 Hospital Readiness Assessments: time 1 (Q1) Feb 15, time 2 (Q4)
--      Dec 1, every initiative.
--   3. December 2026 data (the calendar's footnote): SPARK Q4 Jan 7, NEST
--      Jan 8, SOAR Jan 15, Turning the Tide Jan 22, 2027.
--
-- New tasks already get the 2027 dates when they're created
-- (dataSubmissionDueDate in src/utils/period.ts, hraDueDate in
-- src/modules/compliance/hra.ts). This fixes tasks made before the rules, e.g.
-- Turning the Tide's 2027 year. Only tasks whose date differs are touched;
-- re-runnable.
--
-- Previews by default (runs, then rolls back). To apply:
--   psql "$DATABASE_URL" -v apply=1 -f scripts/apply-2027-calendar.sql

\set ON_ERROR_STOP on
BEGIN;

CREATE TEMP TABLE redate ON COMMIT DROP AS
WITH t AS (
  SELECT ti.id, ti.period, ti.due_on, i.code, tt.task_type, py.year
  FROM task_instances ti
  JOIN task_templates tt ON tt.id = ti.task_template_id
  JOIN program_years py ON py.id = ti.program_year_id
  JOIN enrollments e ON e.id = py.enrollment_id
  JOIN cohorts c ON c.id = e.cohort_id
  JOIN initiatives i ON i.id = c.initiative_id
  WHERE (tt.task_type = 'data_submission' AND py.year >= 2026)
     OR (tt.task_type = 'readiness_assessment' AND py.year = 2027)
), next_month AS (
  SELECT t.*,
         CASE
           WHEN task_type <> 'data_submission' OR year < 2027 THEN NULL
           WHEN period ~ '^\d{4}-\d{2}$' THEN (period || '-01')::date + interval '1 month'
           WHEN period ~ '^\d{4}-Q[1-4]$'
             THEN make_date(substr(period, 1, 4)::int, substr(period, 7, 1)::int * 3, 1) + interval '1 month'
         END::date AS d
  FROM t
)
SELECT id, code, task_type, period, due_on AS old_due,
       CASE
         WHEN d IS NOT NULL THEN d + ((5 - extract(dow FROM d)::int + 7) % 7) + 14
         WHEN task_type = 'readiness_assessment' AND period = '2027-Q1' THEN DATE '2027-02-15'
         WHEN task_type = 'readiness_assessment' AND period = '2027-Q4' THEN DATE '2027-12-01'
         WHEN code = 'SPARK' AND period = '2026-Q4' THEN DATE '2027-01-07'
         WHEN code = 'NEST' AND period = '2026-12' THEN DATE '2027-01-08'
         WHEN code = 'SOAR' AND period = '2026-12' THEN DATE '2027-01-15'
         WHEN code = 'TTT' AND period = '2026-12' THEN DATE '2027-01-22'
       END AS new_due
FROM next_month;

\echo '== Due dates to change, by initiative, task and period'
SELECT code, task_type, period, old_due, new_due, count(*)
FROM redate WHERE new_due IS NOT NULL AND old_due IS DISTINCT FROM new_due
GROUP BY 1, 2, 3, 4, 5 ORDER BY 2, 1, 3;

UPDATE task_instances ti SET due_on = r.new_due, updated_at = now()
FROM redate r
WHERE ti.id = r.id AND r.new_due IS NOT NULL AND ti.due_on IS DISTINCT FROM r.new_due;

\if :{?apply}
  COMMIT;
  \echo 'Applied.'
\else
  ROLLBACK;
  \echo 'Preview only: rolled back. Run with -v apply=1 to apply.'
\endif
