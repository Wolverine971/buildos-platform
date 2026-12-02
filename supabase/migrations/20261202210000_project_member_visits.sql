-- supabase/migrations/20261202210000_project_member_visits.sql
-- When each member last opened a project, for the overview's Team section.
--
-- last_opened_at moves on every open (at most every 2 minutes). prior_opened_at is
-- the open before the current visit (a visit ends after 30 quiet minutes), so
-- "since you last looked" stays put while someone clicks around the project.
--
-- Its own table, not columns on onto_project_members: any UPDATE there fires
-- invalidate_agent_permissions and the client-write guards.
--
-- Also adds the 'project.update.posted' notification event: a member posting an
-- update to the team from the overview tells the other members.

BEGIN;

CREATE TABLE IF NOT EXISTS public.onto_project_member_visits (
	project_id uuid NOT NULL REFERENCES public.onto_projects (id) ON DELETE CASCADE,
	actor_id uuid NOT NULL REFERENCES public.onto_actors (id) ON DELETE CASCADE,
	last_opened_at timestamptz NOT NULL DEFAULT now(),
	prior_opened_at timestamptz,
	PRIMARY KEY (project_id, actor_id)
);

CREATE INDEX IF NOT EXISTS onto_project_member_visits_actor
	ON public.onto_project_member_visits (actor_id);

-- No policies: the server reads it after its own membership check, and only
-- record_project_open writes it.
ALTER TABLE public.onto_project_member_visits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.onto_project_member_visits FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.onto_project_member_visits TO service_role;

-- Records that the signed-in person opened the project, when they are a member.
-- Returns the open before this visit (NULL on a first visit or for non-members).
CREATE OR REPLACE FUNCTION public.record_project_open(p_project_id uuid)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
	v_user uuid := auth.uid();
	v_actor uuid;
	v_now timestamptz := pg_catalog.now();
	v_prior timestamptz;
BEGIN
	IF v_user IS NULL OR p_project_id IS NULL THEN
		RETURN NULL;
	END IF;

	SELECT actors.id INTO v_actor
	FROM public.onto_actors actors
	WHERE actors.user_id = v_user
	ORDER BY actors.created_at
	LIMIT 1;

	IF v_actor IS NULL OR NOT EXISTS (
		SELECT 1
		FROM public.onto_project_members members
		WHERE members.project_id = p_project_id
			AND members.actor_id = v_actor
			AND members.removed_at IS NULL
	) THEN
		RETURN NULL;
	END IF;

	INSERT INTO public.onto_project_member_visits AS visits
		(project_id, actor_id, last_opened_at, prior_opened_at)
	VALUES (p_project_id, v_actor, v_now, NULL)
	ON CONFLICT (project_id, actor_id) DO UPDATE
	SET
		prior_opened_at = CASE
			WHEN visits.last_opened_at < v_now - interval '30 minutes' THEN visits.last_opened_at
			ELSE visits.prior_opened_at
		END,
		last_opened_at = v_now
	WHERE visits.last_opened_at < v_now - interval '2 minutes'
	RETURNING visits.prior_opened_at INTO v_prior;

	IF NOT FOUND THEN
		SELECT visits.prior_opened_at INTO v_prior
		FROM public.onto_project_member_visits visits
		WHERE visits.project_id = p_project_id
			AND visits.actor_id = v_actor;
	END IF;

	RETURN v_prior;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_project_open(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_project_open(uuid) TO authenticated, service_role;

-- Folding a project into another: visit times describe the archived source; the
-- destination gets its own on the next open.
DO $fold$
BEGIN
	IF to_regclass('private.project_fold_table_policy') IS NOT NULL THEN
		INSERT INTO private.project_fold_table_policy (table_schema, table_name, column_name, action, reason)
		VALUES
			('public', 'onto_project_member_visits', 'project_id', 'leave_behind',
				'Visit times belong to the archived source; the destination records its own on the next open.')
		ON CONFLICT DO NOTHING;
	END IF;
END
$fold$;

DO $$
DECLARE expression text;
BEGIN
	SELECT pg_get_expr(conbin, conrelid) INTO expression
	FROM pg_constraint
	WHERE conrelid = 'public.notification_events'::regclass
		AND conname = 'notification_events_event_type_check';
	IF expression IS NOT NULL AND position('project.update.posted' IN expression) = 0 THEN
		ALTER TABLE public.notification_events DROP CONSTRAINT notification_events_event_type_check;
		EXECUTE 'ALTER TABLE public.notification_events ADD CONSTRAINT notification_events_event_type_check CHECK (('
			|| expression
			|| ') OR event_type IN (''project.update.posted'')) NOT VALID';
	END IF;
END $$;
ALTER TABLE public.notification_events VALIDATE CONSTRAINT notification_events_event_type_check;

COMMIT;
