-- supabase/migrations/20261204200000_task_completed_at_always.sql
--
-- A done task always knows when it was done.
--
-- Until now only PATCH /api/onto/tasks/[id] stamped completed_at, so tasks marked done any other
-- way (created already done, chat tools, imports) had none: 215 of 447 live done tasks on
-- 2026-12-04. The reader shows "Done <date>" next to "Was due <date>", so the stamp moves into
-- the database, where every writer goes through it.
--
-- 1. Trigger: entering done stamps now() unless the writer gave a time; leaving done clears it.
-- 2. Backfill, best evidence first:
--    a. the last time the activity log saw the task move into done;
--    b. otherwise created_at when the task was created already done and barely touched since
--       (updated within 2 minutes of creation: 214 of the 215);
--    c. otherwise updated_at (the last change, an upper bound).

CREATE OR REPLACE FUNCTION public.onto_tasks_stamp_completed_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
BEGIN
	IF NEW.state_key = 'done' THEN
		IF TG_OP = 'INSERT' OR OLD.state_key IS DISTINCT FROM 'done' THEN
			NEW.completed_at := COALESCE(NEW.completed_at, now());
		END IF;
	ELSIF TG_OP = 'UPDATE' AND OLD.state_key = 'done' THEN
		NEW.completed_at := NULL;
	END IF;
	RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.onto_tasks_stamp_completed_at() FROM PUBLIC;

DROP TRIGGER IF EXISTS onto_tasks_stamp_completed_at ON public.onto_tasks;
CREATE TRIGGER onto_tasks_stamp_completed_at
	BEFORE INSERT OR UPDATE OF state_key ON public.onto_tasks
	FOR EACH ROW
	EXECUTE FUNCTION public.onto_tasks_stamp_completed_at();

-- Backfill. Archived tasks too, so a restored one keeps its history.
WITH missing AS (
	SELECT t.id, t.created_at, t.updated_at
	FROM public.onto_tasks t
	WHERE t.state_key = 'done'
		AND t.completed_at IS NULL
),
logged AS (
	SELECT l.entity_id AS id, max(l.created_at) AS done_at
	FROM public.onto_project_logs l
	JOIN missing m ON m.id = l.entity_id
	WHERE l.entity_type = 'task'
		AND l.after_data ->> 'state_key' = 'done'
		AND (l.before_data IS NULL OR l.before_data ->> 'state_key' IS DISTINCT FROM 'done')
	GROUP BY l.entity_id
)
UPDATE public.onto_tasks t
SET completed_at = COALESCE(
	lg.done_at,
	CASE
		WHEN m.updated_at - m.created_at < interval '2 minutes' THEN m.created_at
		ELSE m.updated_at
	END
)
FROM missing m
LEFT JOIN logged lg ON lg.id = m.id
WHERE t.id = m.id;
