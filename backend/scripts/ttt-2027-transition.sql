-- Turning the Tide: line the 2027 program year up with the 2027 enrollment forms.
--
-- Turning the Tide is one cohort across 2026-2027, so every hospital in it got a
-- 2027 program year (and its tasks) when it enrolled. The 2027 enrollment forms
-- (enrollment_forms, program_year 2027, initiative TTT) are now the record of
-- who continues:
--
--   1. Hospitals that submitted a 2027 Turning the Tide form: their 2027
--      "enrollment form" task is marked complete, as staff did by hand for
--      four hospitals on 2026-12-10 (status complete, completed today in
--      Colorado, an audit_log 'task.manage' entry).
--   2. Hospitals with a 2027 Turning the Tide year but no 2027 form are leaving
--      after 2026: their 2027 program year is deleted (its tasks go with it).
--      Their 2026 year and the enrollment itself are kept. This refuses to run
--      if any of those 2027 tasks was started, has a note or has data.
--
-- One-off data update for the 2026 -> 2027 change of year. Re-runnable: a second
-- run finds nothing to do. The deploy-time backfill only adds tasks to program
-- years that exist, so it won't bring a deleted 2027 year back.
--
-- Previews by default (everything runs, then rolls back). To apply:
--   psql "$DATABASE_URL" -v apply=1 -f scripts/ttt-2027-transition.sql

\set ON_ERROR_STOP on
BEGIN;

CREATE TEMP TABLE ttt_2027 ON COMMIT DROP AS
SELECT e.id AS enrollment_id, h.name AS hospital, py.id AS program_year_id,
       EXISTS (
         SELECT 1 FROM enrollment_forms f
         WHERE f.hospital_id = e.hospital_id AND f.program_year = 2027
           AND f.initiative_code::text = 'TTT'
       ) AS has_2027_form
FROM enrollments e
JOIN cohorts c ON c.id = e.cohort_id
JOIN initiatives i ON i.id = c.initiative_id
JOIN hospitals h ON h.id = e.hospital_id
JOIN program_years py ON py.enrollment_id = e.id AND py.year = 2027
WHERE i.code = 'TTT';

\echo '== 2027 Turning the Tide years: confirmed on a 2027 form vs leaving'
SELECT has_2027_form, count(*) FROM ttt_2027 GROUP BY 1 ORDER BY 1;

\echo '== Leaving after 2026 (2027 year to delete)'
SELECT t.hospital,
       count(ti.id) AS tasks,
       count(ti.id) FILTER (WHERE ti.status <> 'not_started' OR ti.staff_note IS NOT NULL
                              OR coalesce(ti.payload, '{}'::jsonb) <> '{}'::jsonb) AS touched
FROM ttt_2027 t LEFT JOIN task_instances ti ON ti.program_year_id = t.program_year_id
WHERE NOT t.has_2027_form GROUP BY 1 ORDER BY 1;

-- Stop if any task in a year about to be deleted has been worked on.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM ttt_2027 t JOIN task_instances ti ON ti.program_year_id = t.program_year_id
    WHERE NOT t.has_2027_form
      AND (ti.status <> 'not_started' OR ti.staff_note IS NOT NULL
           OR coalesce(ti.payload, '{}'::jsonb) <> '{}'::jsonb)
  ) THEN
    RAISE EXCEPTION 'A 2027 Turning the Tide task of a leaving hospital has been worked on; nothing changed.';
  END IF;
END $$;

-- 1. Mark the 2027 enrollment-form task complete for confirmed hospitals.
CREATE TEMP TABLE ef_done ON COMMIT DROP AS
SELECT ti.id, t.hospital
FROM ttt_2027 t
JOIN task_instances ti ON ti.program_year_id = t.program_year_id
JOIN task_templates tt ON tt.id = ti.task_template_id
WHERE t.has_2027_form AND tt.task_type = 'enrollment_form' AND ti.status <> 'complete';

\echo '== 2027 enrollment-form tasks to mark complete'
SELECT hospital FROM ef_done ORDER BY 1;

UPDATE task_instances ti
SET status = 'complete',
    completed_on = (now() AT TIME ZONE 'America/Denver')::date,
    updated_at = now()
FROM ef_done d WHERE ti.id = d.id;

INSERT INTO audit_log (id, actor_user_id, actor_role, action, entity_type, entity_id, diff, note)
SELECT gen_random_uuid()::text, NULL, 'system', 'task.manage', 'task_instance', d.id,
       '{"from":{"status":"not_started"},"to":{"status":"complete"}}'::jsonb,
       'Confirmed on the 2027 Turning the Tide enrollment form (cohort transition)'
FROM ef_done d;

-- 2. Delete the 2027 year of hospitals leaving Turning the Tide after 2026.
INSERT INTO audit_log (id, actor_user_id, actor_role, action, entity_type, entity_id, diff, note)
SELECT gen_random_uuid()::text, NULL, 'system', 'program_year.removed', 'program_year', t.program_year_id,
       jsonb_build_object('enrollmentId', t.enrollment_id, 'year', 2027,
                          'tasks', (SELECT count(*) FROM task_instances ti WHERE ti.program_year_id = t.program_year_id)),
       'No 2027 Turning the Tide enrollment form: leaving after 2026 (cohort transition)'
FROM ttt_2027 t WHERE NOT t.has_2027_form;

DELETE FROM program_years py USING ttt_2027 t
WHERE py.id = t.program_year_id AND NOT t.has_2027_form;

\echo '== After'
SELECT tt.task_type::text, ti.status::text, count(*)
FROM task_instances ti
JOIN task_templates tt ON tt.id = ti.task_template_id
JOIN program_years py ON py.id = ti.program_year_id
JOIN enrollments e ON e.id = py.enrollment_id
JOIN cohorts c ON c.id = e.cohort_id
JOIN initiatives i ON i.id = c.initiative_id
WHERE i.code = 'TTT' AND py.year = 2027 AND tt.task_type = 'enrollment_form'
GROUP BY 1, 2 ORDER BY 1, 2;
SELECT count(*) AS ttt_2027_years FROM program_years py
JOIN enrollments e ON e.id = py.enrollment_id JOIN cohorts c ON c.id = e.cohort_id
JOIN initiatives i ON i.id = c.initiative_id WHERE i.code = 'TTT' AND py.year = 2027;

\if :{?apply}
  COMMIT;
  \echo 'Applied.'
\else
  ROLLBACK;
  \echo 'Preview only: rolled back. Run with -v apply=1 to apply.'
\endif
