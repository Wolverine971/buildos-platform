-- supabase/migrations/20261204170000_link_filer_for_everyone.sql
--
-- Link filer for everyone (DJ, 2026-12-04): new tasks, plans and milestones are filed for every
-- project owner unless their 'link_filer' feature flag row says enabled = false (opt-out).
-- Public example projects are skipped: they are curated showcases and never change on their own.
--
-- 1. public.link_filer_enabled_for(user): the one place that decides; the worker calls it too.
-- 2. private.enqueue_link_filer(): same trigger body (live definition), flag check swapped for it,
--    plus the public-project skip. The queue comment is corrected: the dedup key holds while a run
--    is pending OR processing (see docs/testing/AGENT_GOTCHAS.md).
--
-- Rollback (back to opt-in): re-run the body from 20261203190000_link_filer.sql and
--   DROP FUNCTION IF EXISTS public.link_filer_enabled_for(uuid);

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.link_filer_enabled_for(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
	SELECT p_user_id IS NOT NULL AND NOT EXISTS (
		SELECT 1 FROM public.feature_flags AS f
		WHERE f.user_id = p_user_id AND f.feature_name = 'link_filer' AND f.enabled = false
	);
$$;

COMMENT ON FUNCTION public.link_filer_enabled_for(uuid) IS
	'Link filer is on for everyone unless the person''s link_filer feature flag row is enabled = false.';

REVOKE ALL ON FUNCTION public.link_filer_enabled_for(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.link_filer_enabled_for(uuid) TO service_role;

CREATE OR REPLACE FUNCTION private.enqueue_link_filer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
	v_user_id uuid;
BEGIN
	IF NEW.deleted_at IS NOT NULL THEN
		RETURN NULL;
	END IF;

	SELECT a.user_id INTO v_user_id
	FROM public.onto_projects AS p
	JOIN public.onto_actors AS a ON a.id = p.created_by
	WHERE p.id = NEW.project_id
		AND p.deleted_at IS NULL
		AND coalesce(p.kind, '') <> 'workspace'
		AND NOT coalesce(p.is_public, false);
	IF v_user_id IS NULL THEN
		RETURN NULL;
	END IF;

	IF NOT public.link_filer_enabled_for(v_user_id) THEN
		RETURN NULL;
	END IF;

	-- One run per project: items made in a burst share it. The dedup key holds while the run is
	-- pending or processing; the worker queues its own follow-ups under a distinct key.
	PERFORM public.add_queue_job(
		v_user_id,
		'link_filer',
		jsonb_build_object('userId', v_user_id, 'projectId', NEW.project_id),
		20,
		now() + interval '2 minutes',
		'link_filer:' || NEW.project_id
	);
	RETURN NULL;
EXCEPTION WHEN OTHERS THEN
	-- Filing is optional; the insert must always win.
	RAISE WARNING 'enqueue_link_filer failed for %: %', NEW.project_id, SQLERRM;
	RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.enqueue_link_filer() FROM PUBLIC, anon, authenticated;

COMMIT;
