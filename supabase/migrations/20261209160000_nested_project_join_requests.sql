-- supabase/migrations/20261209160000_nested_project_join_requests.sql
--
-- See a nested project you're not in, and ask to get in (tasker/177).
--
-- * A member of a parent project sees its nested projects they aren't in as locked
--   rows: id and name only (onto_project_family_v2.locked_children). Nothing else about
--   the nested project shows. People who reached the parent through a public page or a
--   document share aren't members, so they see nothing, as before.
-- * The owner of a nested project can hide it from people who aren't in it
--   (project_nest_settings.hidden_from_parent_members). Hidden ones stay invisible.
-- * "Ask to join" is a people_requests row with kind = 'join_child' and the nested
--   project's id, sent to the nested project's owner. It lands in the owner's existing
--   Requests list and is answered with decide_people_request (the access/rejoin branch
--   already adds one person to one owned project with a role and agent setting).
--   role_requested / agent_access_requested start as the person's standing in the parent,
--   so the owner's default matches it. project_hint holds the nested project's name for
--   readers that only show the hint.
-- * Join requests don't take the one-pending-request-per-pair slot: someone can ask to
--   join two nested projects of the same owner, or ask while another request waits.
--   There is one waiting join request per (person, project).
-- * "Not now" holds for 7 days for that project. A block stays silent (reads as waiting).
-- * When the person gets into the project another way (invite, link), a waiting join
--   request for it closes itself (settled_elsewhere), checked at commit so an approval in
--   the same transaction keeps its own status.
-- * Agents: v1 (used by chat and connector tools) is unchanged, so an agent never sees a
--   locked row. v2 is for the signed-in web session only. An agent working for a member
--   can still ask with the person's yes (request_nested_project_join with p_user_id from
--   service_role).
-- * Grandchildren: each level is its own lock. Approval adds the person to that project only.

BEGIN;
SET LOCAL lock_timeout = '3s';

-- ---------------------------------------------------------------------------
-- 1. Owner-only switch: hide a nested project from people who aren't in it
-- ---------------------------------------------------------------------------
-- Its own table because editors can update onto_projects rows directly.
CREATE TABLE IF NOT EXISTS public.project_nest_settings (
	project_id uuid PRIMARY KEY REFERENCES public.onto_projects(id) ON DELETE CASCADE,
	hidden_from_parent_members boolean NOT NULL DEFAULT false,
	updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.project_nest_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.project_nest_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.project_nest_settings TO service_role;

COMMENT ON TABLE public.project_nest_settings IS
	'Owner-only settings for a nested project. hidden_from_parent_members: members of the parent who are not in this project do not see it as a locked row. Written only through set_nested_project_hidden.';

DO $fold$
BEGIN
	IF to_regclass('private.project_fold_table_policy') IS NOT NULL THEN
		INSERT INTO private.project_fold_table_policy (table_schema, table_name, column_name, action, reason)
		VALUES
			('public', 'project_nest_settings', 'project_id', 'leave_behind',
				'A nesting visibility setting belongs to the archived source; the destination keeps its own.')
		ON CONFLICT DO NOTHING;
	END IF;
END
$fold$;

-- ---------------------------------------------------------------------------
-- 2. Request kind and the pending slots
-- ---------------------------------------------------------------------------
ALTER TABLE public.people_requests DROP CONSTRAINT IF EXISTS people_requests_kind_check;
ALTER TABLE public.people_requests
	ADD CONSTRAINT people_requests_kind_check CHECK (
		(kind = 'access' AND project_id IS NULL AND requested_items IS NULL)
		OR (kind = 'rejoin' AND project_id IS NOT NULL AND requested_items IS NULL)
		OR (kind = 'join_child' AND project_id IS NOT NULL AND requested_items IS NULL)
		OR (
			kind = 'upgrade'
			AND project_id IS NOT NULL
			AND requested_items IS NOT NULL
			AND COALESCE(jsonb_typeof(requested_items) = 'array', false)
			AND COALESCE(jsonb_array_length(requested_items) BETWEEN 1 AND 10, false)
		)
	);

COMMENT ON COLUMN public.people_requests.kind IS
	'access = asked to see the owner''s projects; rejoin = a former member opened the project''s invite link; upgrade = a member asked for more in projects they are already in; join_child = a member of a parent project asked to join one of its nested projects.';

-- Join requests have their own slot per project instead of the per-pair one.
DROP INDEX IF EXISTS public.uq_people_requests_pending_pair;
CREATE UNIQUE INDEX uq_people_requests_pending_pair
	ON public.people_requests (from_user_id, to_user_id)
	WHERE status = 'pending' AND kind <> 'join_child';
CREATE UNIQUE INDEX IF NOT EXISTS uq_people_requests_pending_join_child
	ON public.people_requests (from_user_id, project_id)
	WHERE status = 'pending' AND kind = 'join_child';
CREATE INDEX IF NOT EXISTS idx_people_requests_join_child
	ON public.people_requests (from_user_id, project_id, decided_at DESC)
	WHERE kind = 'join_child';

-- ---------------------------------------------------------------------------
-- 3. Helper (server-only): where one person stands on one nested project
-- ---------------------------------------------------------------------------
-- NULL when the person may not even know it exists: not a nested project, deleted or
-- archived, the person isn't a member of its parent, the owner hid it, or the person
-- is already in it. Otherwise:
--   { project_id, project_name, parent_id, parent_name, owner_user_id, owner_name,
--     parent_role, parent_agent_access, request: null | 'pending' | 'declined',
--     request_id }
CREATE OR REPLACE FUNCTION private.nested_project_join_state(p_user_id uuid, p_project_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
	v_actor uuid;
	v_child record;
	v_parent record;
	v_owner_user uuid;
	v_parent_member public.onto_project_members%ROWTYPE;
	v_parent_role text;
	v_parent_agents text;
	v_request text;
	v_request_id uuid;
BEGIN
	IF p_user_id IS NULL OR p_project_id IS NULL THEN
		RETURN NULL;
	END IF;
	SELECT a.id INTO v_actor FROM public.onto_actors AS a WHERE a.user_id = p_user_id LIMIT 1;
	IF v_actor IS NULL THEN
		RETURN NULL;
	END IF;

	SELECT c.id, c.name, c.parent_project_id, c.created_by INTO v_child
	FROM public.onto_projects AS c
	WHERE c.id = p_project_id
		AND c.deleted_at IS NULL
		AND c.archived_at IS NULL
		AND c.parent_project_id IS NOT NULL;
	IF NOT FOUND THEN
		RETURN NULL;
	END IF;

	SELECT p.id, p.name, p.created_by INTO v_parent
	FROM public.onto_projects AS p
	WHERE p.id = v_child.parent_project_id
		AND p.deleted_at IS NULL
		AND p.archived_at IS NULL;
	IF NOT FOUND THEN
		RETURN NULL;
	END IF;

	-- Members of the parent only (owner or an active member row).
	IF NOT public.actor_has_project_member_access(v_actor, v_parent.id, 'read') THEN
		RETURN NULL;
	END IF;
	-- Already in it: nothing to ask.
	IF public.actor_has_project_member_access(v_actor, v_child.id, 'read') THEN
		RETURN NULL;
	END IF;
	IF EXISTS (
		SELECT 1 FROM public.project_nest_settings AS s
		WHERE s.project_id = v_child.id AND s.hidden_from_parent_members
	) THEN
		RETURN NULL;
	END IF;

	SELECT a.user_id INTO v_owner_user FROM public.onto_actors AS a WHERE a.id = v_child.created_by;
	IF v_owner_user IS NULL OR v_owner_user = p_user_id THEN
		RETURN NULL;
	END IF;

	IF v_parent.created_by = v_actor THEN
		v_parent_role := 'editor';
		v_parent_agents := 'read';
	ELSE
		SELECT * INTO v_parent_member
		FROM public.onto_project_members AS m
		WHERE m.project_id = v_parent.id AND m.actor_id = v_actor AND m.removed_at IS NULL
		LIMIT 1;
		v_parent_role := CASE WHEN v_parent_member.access IN ('write', 'admin') THEN 'editor' ELSE 'viewer' END;
		v_parent_agents := CASE
			WHEN v_parent_member.agent_access = 'off' THEN 'off'
			WHEN v_parent_member.agent_access = 'write' AND v_parent_role = 'editor' THEN 'write'
			ELSE 'read'
		END;
	END IF;

	-- A block reads as waiting, so the person is never told.
	SELECT r.id INTO v_request_id
	FROM public.people_requests AS r
	WHERE r.from_user_id = p_user_id
		AND r.kind = 'join_child'
		AND r.project_id = v_child.id
		AND r.status = 'pending'
		AND r.expires_at > now()
	LIMIT 1;
	IF v_request_id IS NOT NULL THEN
		v_request := 'pending';
	ELSIF EXISTS (
		SELECT 1 FROM public.people_requests AS r
		WHERE r.from_user_id = p_user_id AND r.to_user_id = v_owner_user AND r.status = 'blocked'
	) THEN
		v_request := 'pending';
	ELSIF EXISTS (
		SELECT 1 FROM public.people_requests AS r
		WHERE r.from_user_id = p_user_id
			AND r.kind = 'join_child'
			AND r.project_id = v_child.id
			AND r.status = 'declined'
			AND r.decided_at > now() - interval '7 days'
	) THEN
		v_request := 'declined';
	END IF;

	RETURN jsonb_build_object(
		'project_id', v_child.id,
		'project_name', v_child.name,
		'parent_id', v_parent.id,
		'parent_name', v_parent.name,
		'owner_user_id', v_owner_user,
		'owner_name', public.people_layer_display_name(v_owner_user),
		'parent_role', v_parent_role,
		'parent_agent_access', v_parent_agents,
		'request', v_request,
		'request_id', v_request_id
	);
END;
$$;

REVOKE ALL ON FUNCTION private.nested_project_join_state(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.nested_project_join_state(uuid, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Family with locked rows (signed-in web session only)
-- ---------------------------------------------------------------------------
-- Everything v1 returns, plus:
--   locked_children: [{ id, name, owner_name, request: null|'pending'|'declined' }]
--   owned_children: [{ id, hidden }] nested projects the viewer owns, and whether they
--     are hidden from parent members who aren't in them (the owner's switch)
CREATE OR REPLACE FUNCTION public.onto_project_family_v2(p_project_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
	v_uid uuid := auth.uid();
	v_actor uuid;
	v_family jsonb;
	v_locked jsonb := '[]'::jsonb;
	v_owned jsonb := '[]'::jsonb;
BEGIN
	IF public.people_layer_jwt_role() IS DISTINCT FROM 'authenticated' OR v_uid IS NULL THEN
		RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'project_family_access_denied';
	END IF;

	-- v1 checks membership in this project and raises the same errors.
	v_family := public.onto_project_family_v1(p_project_id, NULL);

	SELECT a.id INTO v_actor FROM public.onto_actors AS a WHERE a.user_id = v_uid LIMIT 1;

	SELECT COALESCE(jsonb_agg(jsonb_build_object(
		'id', state->>'project_id',
		'name', state->>'project_name',
		'owner_name', state->>'owner_name',
		'request', state->'request'
	) ORDER BY lower(state->>'project_name'), state->>'project_id'), '[]'::jsonb)
	INTO v_locked
	FROM (
		SELECT private.nested_project_join_state(v_uid, c.id) AS state
		FROM public.onto_projects AS c
		WHERE c.parent_project_id = p_project_id
			AND c.deleted_at IS NULL
			AND c.archived_at IS NULL
	) AS states
	WHERE state IS NOT NULL;

	SELECT COALESCE(jsonb_agg(jsonb_build_object(
		'id', c.id,
		'hidden', COALESCE(s.hidden_from_parent_members, false)
	) ORDER BY c.id), '[]'::jsonb)
	INTO v_owned
	FROM public.onto_projects AS c
	LEFT JOIN public.project_nest_settings AS s ON s.project_id = c.id
	WHERE c.parent_project_id = p_project_id
		AND c.deleted_at IS NULL
		AND c.archived_at IS NULL
		AND c.created_by = v_actor;

	RETURN v_family || jsonb_build_object(
		'locked_children', v_locked,
		'owned_children', v_owned
	);
END;
$$;

REVOKE ALL ON FUNCTION public.onto_project_family_v2(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.onto_project_family_v2(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. One nested project: for a direct link the person can't open
-- ---------------------------------------------------------------------------
-- { status: 'locked', project_id, project_name, parent_id, parent_name, owner_name,
--   request } or { status: 'none' } (never says whether the project exists).
-- The server passes p_user_id for an agent's refusal (service_role); a signed-in
-- session reads only its own.
CREATE OR REPLACE FUNCTION public.get_nested_project_join_state(
	p_project_id uuid,
	p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
	v_role text := public.people_layer_jwt_role();
	v_uid uuid;
	v_state jsonb;
BEGIN
	IF v_role = 'service_role' THEN
		v_uid := p_user_id;
	ELSIF v_role = 'authenticated' THEN
		v_uid := auth.uid();
		IF p_user_id IS NOT NULL AND p_user_id IS DISTINCT FROM v_uid THEN
			RAISE EXCEPTION 'You can only act as yourself' USING ERRCODE = '42501';
		END IF;
	END IF;
	IF v_uid IS NULL THEN
		RETURN jsonb_build_object('status', 'none');
	END IF;
	v_state := private.nested_project_join_state(v_uid, p_project_id);
	IF v_state IS NULL THEN
		RETURN jsonb_build_object('status', 'none');
	END IF;
	RETURN jsonb_build_object(
		'status', 'locked',
		'project_id', v_state->'project_id',
		'project_name', v_state->'project_name',
		'parent_id', v_state->'parent_id',
		'parent_name', v_state->'parent_name',
		'owner_name', v_state->'owner_name',
		'request', v_state->'request'
	);
END;
$$;

REVOKE ALL ON FUNCTION public.get_nested_project_join_state(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_nested_project_join_state(uuid, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Ask to join (web session, or service_role for an agent with the person's yes)
-- ---------------------------------------------------------------------------
-- Statuses:
--   sent               request_id, owner_name, project_name, expires_at
--   already_pending    a join request for this project is waiting (or a silent block)
--   declined_recently  the owner said not now in the last 7 days
--   rate_limited       10 requests are already waiting
--   not_found          not a nested project this person may ask about (never says why)
CREATE OR REPLACE FUNCTION public.request_nested_project_join(
	p_project_id uuid,
	p_note text DEFAULT NULL,
	p_user_id uuid DEFAULT NULL,
	p_caller_id uuid DEFAULT NULL,
	p_oauth_grant_id uuid DEFAULT NULL,
	p_agent_label text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
	v_viewer uuid := public.people_layer_viewer(p_user_id);
	v_via text := CASE WHEN p_caller_id IS NULL THEN 'web' ELSE 'agent' END;
	v_note text := NULLIF(left(btrim(COALESCE(p_note, '')), 500), '');
	v_label text := NULLIF(left(btrim(COALESCE(p_agent_label, '')), 80), '');
	v_state jsonb;
	v_owner_user uuid;
	v_request public.people_requests%ROWTYPE;
	v_requester_name text;
	v_payload jsonb;
	v_event_id uuid;
	v_delivery_id uuid;
BEGIN
	IF p_project_id IS NULL THEN
		RETURN jsonb_build_object('status', 'not_found');
	END IF;
	IF v_via = 'agent' AND public.people_layer_jwt_role() IS DISTINCT FROM 'service_role' THEN
		RAISE EXCEPTION 'Only the server can send a request for an agent' USING ERRCODE = '42501';
	END IF;

	-- Serialize with joins and approvals for this person.
	PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('project-join:' || v_viewer::text, 0));

	-- Expired waiting requests for this project still hold its slot; free it.
	UPDATE public.people_requests AS r
	SET status = 'canceled', decided_at = now()
	WHERE r.from_user_id = v_viewer
		AND r.kind = 'join_child'
		AND r.project_id = p_project_id
		AND r.status = 'pending'
		AND r.expires_at <= now();

	v_state := private.nested_project_join_state(v_viewer, p_project_id);
	IF v_state IS NULL THEN
		RETURN jsonb_build_object('status', 'not_found');
	END IF;
	v_owner_user := (v_state->>'owner_user_id')::uuid;

	IF v_state->>'request' = 'pending' THEN
		RETURN jsonb_build_object(
			'status', 'already_pending',
			'owner_name', v_state->'owner_name',
			'project_name', v_state->'project_name'
		);
	END IF;
	IF v_state->>'request' = 'declined' THEN
		RETURN jsonb_build_object(
			'status', 'declined_recently',
			'owner_name', v_state->'owner_name',
			'project_name', v_state->'project_name'
		);
	END IF;
	IF (
		SELECT count(*) FROM public.people_requests AS r
		WHERE r.from_user_id = v_viewer AND r.status = 'pending' AND r.expires_at > now()
	) >= 10 THEN
		RETURN jsonb_build_object('status', 'rate_limited', 'reason', 'too_many_pending');
	END IF;
	IF v_via = 'agent' AND (
		SELECT count(*) FROM public.people_requests AS r
		WHERE r.via_caller_id = p_caller_id AND r.created_at > now() - interval '24 hours'
	) >= 5 THEN
		RETURN jsonb_build_object('status', 'rate_limited', 'reason', 'agent_daily_limit');
	END IF;

	INSERT INTO public.people_requests (
		from_user_id, to_user_id, kind, project_id, project_hint,
		role_requested, agent_access_requested, note,
		via, via_caller_id, via_oauth_grant_id, via_agent_label
	)
	VALUES (
		v_viewer, v_owner_user, 'join_child', p_project_id, left(v_state->>'project_name', 120),
		v_state->>'parent_role', v_state->>'parent_agent_access', v_note,
		v_via, p_caller_id, p_oauth_grant_id, CASE WHEN v_via = 'agent' THEN v_label END
	)
	RETURNING * INTO v_request;

	v_requester_name := public.people_layer_display_name(v_viewer);
	v_payload := jsonb_build_object(
		'title', v_requester_name || ' asked to join ' || (v_state->>'project_name'),
		'body', 'They''re ' || CASE WHEN v_state->>'parent_role' = 'editor' THEN 'an editor' ELSE 'a viewer' END
			|| ' in ' || (v_state->>'parent_name') || '. Let them in or say not now in BuildOS.',
		'action_url', '/profile?tab=people#requests',
		'event_type', 'people.request.received',
		'request_id', v_request.id,
		'project_id', p_project_id
	);
	INSERT INTO public.notification_events (event_type, event_source, target_user_id, payload, metadata)
	VALUES ('people.request.received', 'api_action', v_owner_user, v_payload,
		jsonb_build_object('request_id', v_request.id, 'kind', 'join_child'))
	RETURNING id INTO v_event_id;
	INSERT INTO public.notification_deliveries (
		event_id, recipient_user_id, channel, payload, status, attempts, max_attempts, sent_at, delivered_at
	)
	VALUES (v_event_id, v_owner_user, 'in_app', v_payload, 'delivered', 1, 1, now(), now())
	RETURNING id INTO v_delivery_id;
	INSERT INTO public.user_notifications (
		event_id, delivery_id, user_id, type, title, message, priority, action_url, event_type, data, expires_at
	)
	VALUES (
		v_event_id, v_delivery_id, v_owner_user, 'info', v_payload->>'title', v_payload->>'body',
		'normal', '/profile?tab=people#requests', 'people.request.received',
		jsonb_build_object('request_id', v_request.id, 'kind', 'join_child'), v_request.expires_at
	);

	RETURN jsonb_build_object(
		'status', 'sent',
		'request_id', v_request.id,
		'expires_at', v_request.expires_at,
		'owner_name', v_state->'owner_name',
		'project_name', v_state->'project_name'
	);
END;
$$;

REVOKE ALL ON FUNCTION public.request_nested_project_join(uuid, text, uuid, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_nested_project_join(uuid, text, uuid, uuid, uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. Cancel a waiting join request (the person who asked)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_nested_project_join(p_project_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
	v_uid uuid := auth.uid();
	v_count integer;
BEGIN
	IF public.people_layer_jwt_role() IS DISTINCT FROM 'authenticated' OR v_uid IS NULL THEN
		RAISE EXCEPTION 'Sign in required' USING ERRCODE = '42501';
	END IF;
	PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('project-join:' || v_uid::text, 0));

	UPDATE public.people_requests AS r
	SET status = 'canceled', decided_at = now()
	WHERE r.from_user_id = v_uid
		AND r.kind = 'join_child'
		AND r.project_id = p_project_id
		AND r.status = 'pending';
	GET DIAGNOSTICS v_count = ROW_COUNT;

	-- The owner's bell no longer points at a request that is gone.
	IF v_count > 0 THEN
		DELETE FROM public.user_notifications AS n
		WHERE n.event_type = 'people.request.received'
			AND n.data->>'kind' = 'join_child'
			AND (n.data->>'request_id')::uuid IN (
				SELECT r.id FROM public.people_requests AS r
				WHERE r.from_user_id = v_uid
					AND r.kind = 'join_child'
					AND r.project_id = p_project_id
					AND r.status = 'canceled'
			);
	END IF;

	RETURN jsonb_build_object('status', CASE WHEN v_count > 0 THEN 'canceled' ELSE 'not_pending' END);
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_nested_project_join(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_nested_project_join(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 8. Owner: hide or show a nested project to people who aren't in it
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_nested_project_hidden(p_project_id uuid, p_hidden boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
	v_uid uuid := auth.uid();
	v_actor uuid;
BEGIN
	IF public.people_layer_jwt_role() IS DISTINCT FROM 'authenticated' OR v_uid IS NULL THEN
		RAISE EXCEPTION 'Sign in required' USING ERRCODE = '42501';
	END IF;
	IF p_hidden IS NULL THEN
		RAISE EXCEPTION 'Choose hidden or shown' USING ERRCODE = '22023';
	END IF;
	SELECT a.id INTO v_actor FROM public.onto_actors AS a WHERE a.user_id = v_uid LIMIT 1;
	IF v_actor IS NULL OR NOT EXISTS (
		SELECT 1 FROM public.onto_projects AS p
		WHERE p.id = p_project_id AND p.created_by = v_actor AND p.deleted_at IS NULL
	) THEN
		RAISE EXCEPTION 'Only the project''s owner can change this' USING ERRCODE = '42501';
	END IF;

	INSERT INTO public.project_nest_settings (project_id, hidden_from_parent_members, updated_at)
	VALUES (p_project_id, p_hidden, now())
	ON CONFLICT (project_id) DO UPDATE
	SET hidden_from_parent_members = EXCLUDED.hidden_from_parent_members, updated_at = now();

	RETURN jsonb_build_object('project_id', p_project_id, 'hidden', p_hidden);
END;
$$;

REVOKE ALL ON FUNCTION public.set_nested_project_hidden(uuid, boolean) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.set_nested_project_hidden(uuid, boolean) TO authenticated;

-- ---------------------------------------------------------------------------
-- 9. Got in another way: a waiting join request for that project closes itself
-- ---------------------------------------------------------------------------
-- Deferred to commit: decide_people_request adds the member and then marks its own
-- request approved in the same transaction, so by commit only other waiting ones match.
CREATE OR REPLACE FUNCTION private.settle_join_child_requests_on_membership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
	v_user uuid;
BEGIN
	IF NEW.removed_at IS NOT NULL THEN
		RETURN NULL;
	END IF;
	SELECT a.user_id INTO v_user FROM public.onto_actors AS a WHERE a.id = NEW.actor_id;
	IF v_user IS NULL THEN
		RETURN NULL;
	END IF;
	UPDATE public.people_requests AS r
	SET status = 'canceled',
		settled_elsewhere = true,
		decision = jsonb_build_array(jsonb_build_object(
			'project_id', NEW.project_id,
			'role', NEW.role_key,
			'agent_access', NEW.agent_access,
			'status', 'joined_elsewhere'
		)),
		decided_at = now()
	WHERE r.from_user_id = v_user
		AND r.kind = 'join_child'
		AND r.project_id = NEW.project_id
		AND r.status = 'pending';
	RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.settle_join_child_requests_on_membership() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_onto_project_members_settle_join_child ON public.onto_project_members;
CREATE CONSTRAINT TRIGGER trg_onto_project_members_settle_join_child
	AFTER INSERT OR UPDATE OF removed_at ON public.onto_project_members
	DEFERRABLE INITIALLY DEFERRED
	FOR EACH ROW
	EXECUTE FUNCTION private.settle_join_child_requests_on_membership();

-- ---------------------------------------------------------------------------
-- 10. Requests list: join requests carry the parent and the person's role there
-- ---------------------------------------------------------------------------
-- Same as 20261024023325 plus, for kind = 'join_child':
--   incoming.parent = { id, name, role } (their role in the parent today)
--   outgoing.project = { id, name } (the nested project they asked to join)
CREATE OR REPLACE FUNCTION public.list_people_requests(p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
	v_viewer uuid := public.people_layer_viewer(p_user_id);
	v_incoming jsonb;
	v_outgoing jsonb;
BEGIN
	SELECT COALESCE(jsonb_agg(row_data ORDER BY created_at DESC), '[]'::jsonb)
	INTO v_incoming
	FROM (
		SELECT r.created_at, jsonb_build_object(
			'id', r.id,
			'created_at', r.created_at,
			'expires_at', r.expires_at,
			'kind', r.kind,
			'role_requested', r.role_requested,
			'agent_access_requested', r.agent_access_requested,
			'project_hint', r.project_hint,
			'project', CASE WHEN r.project_id IS NOT NULL THEN jsonb_build_object(
				'id', r.project_id,
				'name', p.name
			) END,
			-- Join: the parent they're in, and their role there now.
			'parent', CASE WHEN r.kind = 'join_child' AND pp.id IS NOT NULL THEN jsonb_build_object(
				'id', pp.id,
				'name', pp.name,
				'role', (
					SELECT CASE
						WHEN pp.created_by = ra.id THEN 'owner'
						WHEN pm.access IN ('write', 'admin') THEN 'editor'
						WHEN pm.access = 'read' THEN 'viewer'
					END
					FROM public.onto_actors AS ra
					LEFT JOIN public.onto_project_members AS pm
						ON pm.project_id = pp.id AND pm.actor_id = ra.id AND pm.removed_at IS NULL
					WHERE ra.user_id = r.from_user_id
					LIMIT 1
				)
			) END,
			-- Upgrade: each project with what was asked and where the person stands now.
			'items', CASE WHEN r.kind = 'upgrade' THEN (
				SELECT COALESCE(jsonb_agg(jsonb_build_object(
					'project_id', ip.id,
					'project_name', ip.name,
					'need', item->>'need',
					'role', im.role_key,
					'agent_access', im.agent_access,
					'editor_agents_write', COALESCE(s.editor_agents_write, false)
				) ORDER BY ord), '[]'::jsonb)
				FROM jsonb_array_elements(r.requested_items) WITH ORDINALITY AS t(item, ord)
				JOIN public.onto_projects AS ip ON ip.id = (item->>'project_id')::uuid
				LEFT JOIN public.onto_actors AS ia ON ia.user_id = r.from_user_id
				LEFT JOIN public.onto_project_members AS im
					ON im.project_id = ip.id AND im.actor_id = ia.id AND im.removed_at IS NULL
				LEFT JOIN public.project_agent_settings AS s ON s.project_id = ip.id
			) END,
			'note', r.note,
			'via', r.via,
			'via_agent_label', r.via_agent_label,
			'from', jsonb_build_object(
				'name', u.name,
				'handle', u.username,
				-- Without a handle, the email is the only way to know who is asking.
				'email', CASE WHEN u.username IS NULL THEN u.email END
			)
		) AS row_data
		FROM public.people_requests AS r
		JOIN public.users AS u ON u.id = r.from_user_id
		LEFT JOIN public.onto_projects AS p ON p.id = r.project_id
		LEFT JOIN public.onto_projects AS pp
			ON r.kind = 'join_child' AND pp.id = p.parent_project_id AND pp.deleted_at IS NULL
		WHERE r.to_user_id = v_viewer
			AND r.status = 'pending'
			AND r.expires_at > now()
		ORDER BY r.created_at DESC
		LIMIT 50
	) AS incoming;

	SELECT COALESCE(jsonb_agg(row_data ORDER BY created_at DESC), '[]'::jsonb)
	INTO v_outgoing
	FROM (
		SELECT r.created_at, jsonb_build_object(
			'id', r.id,
			'created_at', r.created_at,
			'decided_at', r.decided_at,
			'settled_elsewhere', r.settled_elsewhere,
			'projects', (
				SELECT COALESCE(jsonb_agg(jsonb_build_object(
					'project_id', dp.id, 'project_name', dp.name, 'role', dm.role_key,
					'agent_access', dm.agent_access, 'status', d->>'status') ORDER BY ord), '[]'::jsonb)
				FROM jsonb_array_elements(COALESCE(r.decision, '[]'::jsonb)) WITH ORDINALITY t(d, ord)
				JOIN public.onto_projects dp ON dp.id = (d->>'project_id')::uuid
				JOIN public.onto_actors da ON da.user_id = v_viewer
				JOIN public.onto_project_members dm ON dm.project_id = dp.id AND dm.actor_id = da.id
				WHERE dm.removed_at IS NULL AND dp.deleted_at IS NULL AND dp.archived_at IS NULL
			),
			'kind', r.kind,
			-- A block reads as pending to the person who was blocked.
			'status', CASE
				WHEN r.status = 'blocked' THEN 'pending'
				WHEN r.status = 'pending' AND r.expires_at <= now() THEN 'expired'
				ELSE r.status
			END,
			'role_requested', r.role_requested,
			'project_hint', r.project_hint,
			'project', CASE WHEN r.kind = 'join_child' THEN jsonb_build_object(
				'id', r.project_id,
				'name', COALESCE(op.name, r.project_hint)
			) END,
			'items', CASE WHEN r.kind = 'upgrade' THEN (
				SELECT COALESCE(jsonb_agg(jsonb_build_object(
					'project_id', item->>'project_id',
					'need', item->>'need'
				) ORDER BY ord), '[]'::jsonb)
				FROM jsonb_array_elements(r.requested_items) WITH ORDINALITY AS t(item, ord)
			) END,
			'via', r.via,
			'to', jsonb_build_object('name', u.name, 'handle', u.username)
		) AS row_data
		FROM public.people_requests AS r
		JOIN public.users AS u ON u.id = r.to_user_id
		LEFT JOIN public.onto_projects AS op
			ON r.kind = 'join_child' AND op.id = r.project_id AND op.deleted_at IS NULL
		WHERE r.from_user_id = v_viewer
		ORDER BY r.created_at DESC
		LIMIT 50
	) AS outgoing;

	RETURN jsonb_build_object('incoming', v_incoming, 'outgoing', v_outgoing);
END;
$$;

REVOKE ALL ON FUNCTION public.list_people_requests(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_people_requests(uuid) TO authenticated, service_role;

COMMIT;
