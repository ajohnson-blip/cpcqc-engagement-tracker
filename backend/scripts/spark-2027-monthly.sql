-- SPARK: monthly data from 2027, like every other initiative.
--
-- CPCQC confirmed on 2026-12-15 that SPARK moves from quarterly to monthly data
-- in 2027, in line with Turning the Tide, SOAR and NEST. The CPCQC Initiatives
-- Calendar 2027 already shows one data deadline a month for every initiative.
-- SPARK 2026 stays quarterly: its tasks, templates and requirement are untouched.
--
--   1. Templates: SPARK's four quarterly data templates end with 2026
--      (last_year = 2026). Twelve monthly ones start in 2027 (first_year = 2027),
--      each in the stage of its quarter, as NEST's are. Needs migration 0038
--      (task_templates.first_year / last_year), which deploys with the code.
--   2. Tasks: each SPARK 2027 program year's four quarterly data tasks are
--      deleted and twelve monthly ones created, due the 3rd Friday of the month
--      after (January data Feb 19 ... December data Jan 21, 2028). Refuses to
--      run if any quarterly 2027 task was started, has a note or data, or is
--      linked to a notification.
--   3. Requirement: SPARK 2027 program years, and the SPARK active config new
--      enrollments copy, go from 3 of 4 quarters to 9 of 12 months, the rule
--      for the other active initiatives. Each program year gets an audit_log
--      'program_year.data_cadence' entry.
--
-- The monthly templates are not in task_templates_starter.xlsx. Re-importing
-- that file doesn't touch them (it never deletes) or the year limits.
--
-- One-off data update. Re-runnable: a second run finds nothing to do. Previews
-- by default (everything runs, then rolls back). To apply:
--   psql "$DATABASE_URL" -v apply=1 -f scripts/spark-2027-monthly.sql

\set ON_ERROR_STOP on
BEGIN;

CREATE TEMP TABLE spark_q ON COMMIT DROP AS
SELECT tt.id, tt.initiative_id, tt.track, tt.stage_id, tt.period_label, tt.counts_toward_requirement,
       tt.knowledge_center_url
FROM task_templates tt
JOIN initiatives i ON i.id = tt.initiative_id
WHERE i.code = 'SPARK' AND tt.track = 'active' AND tt.task_type = 'data_submission'
  AND tt.period = 'quarterly';

DO $$
BEGIN
  IF (SELECT count(*) FROM spark_q) <> 4 THEN
    RAISE EXCEPTION 'Expected 4 SPARK quarterly data templates, found %', (SELECT count(*) FROM spark_q);
  END IF;
END $$;

CREATE TEMP TABLE spark_years ON COMMIT DROP AS
SELECT py.id AS program_year_id, py.enrollment_id, py.year, h.name AS hospital,
       py.required_data_periods, py.data_submissions_min
FROM program_years py
JOIN enrollments e ON e.id = py.enrollment_id
JOIN cohorts c ON c.id = e.cohort_id
JOIN initiatives i ON i.id = c.initiative_id
JOIN hospitals h ON h.id = e.hospital_id
WHERE i.code = 'SPARK' AND c.track = 'active' AND py.year >= 2027;

CREATE TEMP TABLE old_tasks ON COMMIT DROP AS
SELECT ti.id, ti.program_year_id, ti.period,
       (ti.status <> 'not_started' OR ti.staff_note IS NOT NULL OR ti.completed_on IS NOT NULL
        OR coalesce(ti.payload, '{}'::jsonb) <> '{}'::jsonb
        OR EXISTS (SELECT 1 FROM notifications n WHERE n.related_task_id = ti.id)) AS touched
FROM task_instances ti
JOIN spark_years y ON y.program_year_id = ti.program_year_id
WHERE ti.task_template_id IN (SELECT id FROM spark_q);

\echo '== Before: SPARK 2027+ program years, quarterly data tasks to replace (touched must be 0)'
SELECT (SELECT count(*) FROM spark_years) AS program_years,
       (SELECT count(*) FROM old_tasks) AS quarterly_tasks,
       (SELECT count(*) FROM old_tasks WHERE touched) AS touched;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM old_tasks WHERE touched) THEN
    RAISE EXCEPTION 'A SPARK 2027 quarterly data task has been worked on; nothing changed. Check it by hand.';
  END IF;
END $$;

-- 1. Templates
UPDATE task_templates SET last_year = 2026, updated_at = now()
WHERE id IN (SELECT id FROM spark_q) AND last_year IS DISTINCT FROM 2026;

INSERT INTO task_templates (id, initiative_id, track, stage_id, name, task_type, period, period_label,
                            due_date_rule, counts_toward_requirement, first_year, knowledge_center_url,
                            notes, created_at, updated_at)
SELECT gen_random_uuid()::text, q.initiative_id, q.track, q.stage_id,
       'Submit ' || m.name || ' SPARK data', 'data_submission', 'monthly', m.name,
       '3rd Friday of the month following ' || m.name, q.counts_toward_requirement, 2027,
       q.knowledge_center_url, 'Monthly data submission.', now(), now()
FROM (VALUES (1, 'January', 'Q1'), (2, 'February', 'Q1'), (3, 'March', 'Q1'),
             (4, 'April', 'Q2'), (5, 'May', 'Q2'), (6, 'June', 'Q2'),
             (7, 'July', 'Q3'), (8, 'August', 'Q3'), (9, 'September', 'Q3'),
             (10, 'October', 'Q4'), (11, 'November', 'Q4'), (12, 'December', 'Q4')) AS m(n, name, quarter)
JOIN spark_q q ON q.period_label = m.quarter
WHERE NOT EXISTS (
  SELECT 1 FROM task_templates t
  WHERE t.initiative_id = q.initiative_id AND t.track = q.track AND t.task_type = 'data_submission'
    AND t.period = 'monthly' AND t.period_label = m.name
);

CREATE TEMP TABLE spark_m ON COMMIT DROP AS
SELECT tt.id, tt.period_label,
       (SELECT n FROM (VALUES (1, 'January'), (2, 'February'), (3, 'March'), (4, 'April'), (5, 'May'),
                              (6, 'June'), (7, 'July'), (8, 'August'), (9, 'September'),
                              (10, 'October'), (11, 'November'), (12, 'December')) AS mm(n, name)
        WHERE mm.name = tt.period_label) AS month
FROM task_templates tt
JOIN initiatives i ON i.id = tt.initiative_id
WHERE i.code = 'SPARK' AND tt.track = 'active' AND tt.task_type = 'data_submission'
  AND tt.period = 'monthly' AND tt.first_year = 2027;

\echo '== SPARK data templates'
SELECT tt.period, tt.first_year, tt.last_year, count(*)
FROM task_templates tt JOIN initiatives i ON i.id = tt.initiative_id
WHERE i.code = 'SPARK' AND tt.task_type = 'data_submission'
GROUP BY 1, 2, 3 ORDER BY 1;

-- 2. Tasks
DELETE FROM task_instances WHERE id IN (SELECT id FROM old_tasks);

INSERT INTO task_instances (id, enrollment_id, program_year_id, task_template_id, period, due_on, status,
                            updated_by, created_at, updated_at)
SELECT gen_random_uuid()::text, y.enrollment_id, y.program_year_id, m.id,
       y.year || '-' || lpad(m.month::text, 2, '0'),
       -- 3rd Friday of the following month
       (nm + ((5 - extract(dow FROM nm)::int + 7) % 7) + 14)::date,
       'not_started', 'spark-monthly-2027', now(), now()
FROM spark_years y
CROSS JOIN spark_m m
CROSS JOIN LATERAL (SELECT (make_date(y.year, m.month, 1) + interval '1 month')::date AS nm) d
WHERE NOT EXISTS (
  SELECT 1 FROM task_instances ti
  WHERE ti.program_year_id = y.program_year_id AND ti.task_template_id = m.id
);

-- 3. Requirement
INSERT INTO audit_log (id, actor_user_id, actor_role, action, entity_type, entity_id, diff, note, created_at, updated_at)
SELECT gen_random_uuid()::text, NULL, 'system', 'program_year.data_cadence', 'program_year', y.program_year_id,
       jsonb_build_object(
         'from', jsonb_build_object('cadence', 'quarterly', 'requiredDataPeriods', y.required_data_periods,
                                    'dataSubmissionsMin', y.data_submissions_min),
         'to', jsonb_build_object('cadence', 'monthly', 'requiredDataPeriods', 12, 'dataSubmissionsMin', 9)),
       'SPARK reports data monthly from 2027, like the other initiatives (' || y.hospital || ')', now(), now()
FROM spark_years y
WHERE (y.required_data_periods, y.data_submissions_min) IS DISTINCT FROM (12, 9);

UPDATE program_years SET required_data_periods = 12, data_submissions_min = 9, updated_at = now()
WHERE id IN (SELECT program_year_id FROM spark_years)
  AND (required_data_periods, data_submissions_min) IS DISTINCT FROM (12, 9);

UPDATE initiative_track_config c SET required_data_periods = 12, data_submissions_min = 9, updated_at = now()
FROM initiatives i
WHERE i.id = c.initiative_id AND i.code = 'SPARK' AND c.track = 'active'
  AND (c.required_data_periods, c.data_submissions_min) IS DISTINCT FROM (12, 9);

\echo '== After: SPARK data tasks by year, period and due date'
SELECT py.year, ti.period, ti.due_on, to_char(ti.due_on, 'Dy') AS day, count(*)
FROM task_instances ti
JOIN task_templates tt ON tt.id = ti.task_template_id
JOIN program_years py ON py.id = ti.program_year_id
JOIN enrollments e ON e.id = py.enrollment_id
JOIN cohorts c ON c.id = e.cohort_id
JOIN initiatives i ON i.id = c.initiative_id
WHERE i.code = 'SPARK' AND c.track = 'active' AND tt.task_type = 'data_submission' AND py.year >= 2026
GROUP BY 1, 2, 3, 4 ORDER BY 1, 2;

\echo '== After: SPARK requirement by year (required periods, minimum)'
SELECT py.year, py.required_data_periods, py.data_submissions_min, count(*)
FROM program_years py
JOIN enrollments e ON e.id = py.enrollment_id
JOIN cohorts c ON c.id = e.cohort_id
JOIN initiatives i ON i.id = c.initiative_id
WHERE i.code = 'SPARK' AND c.track = 'active'
GROUP BY 1, 2, 3 ORDER BY 1;
SELECT 'config' AS what, c.required_data_periods, c.data_submissions_min
FROM initiative_track_config c JOIN initiatives i ON i.id = c.initiative_id
WHERE i.code = 'SPARK' AND c.track = 'active';

\if :{?apply}
  COMMIT;
  \echo 'Applied.'
\else
  ROLLBACK;
  \echo 'Preview only: rolled back. Run with -v apply=1 to apply.'
\endif
