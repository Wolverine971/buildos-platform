-- supabase/tests/20261209160000_nested_project_join_requests.check.sql
-- Rehearsal assertions for tasker 177 (pnpm db:rehearse <migration> --check <this file>).
-- O = owner of The Hub and its nested projects, M = member of The Hub only, X = outsider.
-- DISPOSABLE DATABASE ONLY. Every fixture is invented; everything rolls back.

\set ON_ERROR_STOP on

BEGIN;

SET LOCAL client_min_messages = warning;
SET LOCAL search_path = public, extensions;

CREATE FUNCTION pg_temp.assert_true(p_condition boolean, p_message text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
	IF NOT coalesce(p_condition, false) THEN
		RAISE EXCEPTION 'assertion_failed: %', p_message;
	END IF;
END;
$$;

CREATE FUNCTION pg_temp.act_as(p_user uuid, p_role text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
	PERFORM set_config(
		'request.jwt.claims',
		jsonb_build_object('role', p_role, 'sub', p_user)::text,
		true
	);
	PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::text, ''), true);
	PERFORM set_config('request.jwt.claim.role', p_role, true);
END;
$$;
GRANT EXECUTE ON FUNCTION pg_temp.assert_true(boolean, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION pg_temp.act_as(uuid, text) TO authenticated, service_role;

-- Grants: the web-only reads are not for agents (service_role) or anon.
SELECT pg_temp.assert_true(
	has_function_privilege('authenticated', 'public.onto_project_family_v2(uuid)', 'execute')
	AND NOT has_function_privilege('service_role', 'public.onto_project_family_v2(uuid)', 'execute')
	AND NOT has_function_privilege('anon', 'public.onto_project_family_v2(uuid)', 'execute'),
	'family v2 is for signed-in sessions only'
);
SELECT pg_temp.assert_true(
	NOT has_function_privilege('authenticated', 'private.nested_project_join_state(uuid,uuid)', 'execute')
	AND NOT has_function_privilege('anon', 'public.request_nested_project_join(uuid,text,uuid,uuid,uuid,text)', 'execute')
	AND NOT has_function_privilege('anon', 'public.get_nested_project_join_state(uuid,uuid)', 'execute')
	AND NOT has_function_privilege('anon', 'public.cancel_nested_project_join(uuid)', 'execute')
	AND NOT has_function_privilege('anon', 'public.set_nested_project_hidden(uuid,boolean)', 'execute'),
	'helpers stay server-only and nothing is open to anon'
);
SELECT pg_temp.assert_true(
	NOT has_table_privilege('authenticated', 'public.project_nest_settings', 'select')
	AND NOT has_table_privilege('authenticated', 'public.project_nest_settings', 'insert'),
	'nest settings are written only through the owner function'
);

INSERT INTO auth.users (id, email) VALUES
	('f1770000-0000-4000-8000-000000000001', 'owner.177@example.com'),
	('f1770000-0000-4000-8000-000000000002', 'member.177@example.com'),
	('f1770000-0000-4000-8000-000000000003', 'outsider.177@example.com');
INSERT INTO public.users (id, email, name, username) VALUES
	('f1770000-0000-4000-8000-000000000001', 'owner.177@example.com', 'Owner Test', 'owner177'),
	('f1770000-0000-4000-8000-000000000002', 'member.177@example.com', 'Member Test', NULL),
	('f1770000-0000-4000-8000-000000000003', 'outsider.177@example.com', 'Outsider Test', NULL)
	ON CONFLICT (id) DO NOTHING;
INSERT INTO public.onto_actors (id, kind, name, email, user_id) VALUES
	('f1770000-0000-4000-8000-000000000011', 'human', 'Owner Test', 'owner.177@example.com', 'f1770000-0000-4000-8000-000000000001'),
	('f1770000-0000-4000-8000-000000000012', 'human', 'Member Test', 'member.177@example.com', 'f1770000-0000-4000-8000-000000000002'),
	('f1770000-0000-4000-8000-000000000013', 'human', 'Outsider Test', 'outsider.177@example.com', 'f1770000-0000-4000-8000-000000000003')
	ON CONFLICT DO NOTHING;
-- 21 = The Hub; 22 Content Ops, 23 Hiring, 24 Design are nested in it. (Nesting is one level deep.)
INSERT INTO public.onto_projects (id, name, type_key, created_by, state_key) VALUES
	('f1770000-0000-4000-8000-000000000021', 'The Hub', 'project.default', 'f1770000-0000-4000-8000-000000000011', 'active'),
	('f1770000-0000-4000-8000-000000000022', 'Content Ops', 'project.default', 'f1770000-0000-4000-8000-000000000011', 'active'),
	('f1770000-0000-4000-8000-000000000023', 'Hiring', 'project.default', 'f1770000-0000-4000-8000-000000000011', 'active'),
	('f1770000-0000-4000-8000-000000000024', 'Design', 'project.default', 'f1770000-0000-4000-8000-000000000011', 'active');
SELECT set_config('buildos.project_hierarchy_write', 'on', true);
UPDATE public.onto_projects SET parent_project_id = 'f1770000-0000-4000-8000-000000000021'
WHERE id IN ('f1770000-0000-4000-8000-000000000022', 'f1770000-0000-4000-8000-000000000023',
	'f1770000-0000-4000-8000-000000000024');
INSERT INTO public.onto_project_members (project_id, actor_id, role_key, access, agent_access) VALUES
	('f1770000-0000-4000-8000-000000000021', 'f1770000-0000-4000-8000-000000000011', 'owner', 'admin', 'write'),
	('f1770000-0000-4000-8000-000000000022', 'f1770000-0000-4000-8000-000000000011', 'owner', 'admin', 'write'),
	('f1770000-0000-4000-8000-000000000023', 'f1770000-0000-4000-8000-000000000011', 'owner', 'admin', 'write'),
	('f1770000-0000-4000-8000-000000000024', 'f1770000-0000-4000-8000-000000000011', 'owner', 'admin', 'write'),
	('f1770000-0000-4000-8000-000000000021', 'f1770000-0000-4000-8000-000000000012', 'editor', 'write', 'read')
	ON CONFLICT DO NOTHING;
-- The member already has a different request waiting with the owner (it must not block asking).
INSERT INTO public.people_requests (from_user_id, to_user_id, kind, project_id, requested_items)
VALUES ('f1770000-0000-4000-8000-000000000002', 'f1770000-0000-4000-8000-000000000001', 'upgrade',
	'f1770000-0000-4000-8000-000000000021',
	'[{"project_id":"f1770000-0000-4000-8000-000000000021","need":"agents_write"}]'::jsonb);

-- 1. The member sees both nested projects as locked rows: name only.
SELECT pg_temp.act_as('f1770000-0000-4000-8000-000000000002', 'authenticated');
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert_true(
	jsonb_array_length(public.onto_project_family_v2('f1770000-0000-4000-8000-000000000021')->'locked_children') = 3
	AND jsonb_array_length(public.onto_project_family_v2('f1770000-0000-4000-8000-000000000021')->'children') = 0,
	'member sees three locked nested projects and none open'
);
SELECT pg_temp.assert_true(
	(SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(
		public.onto_project_family_v2('f1770000-0000-4000-8000-000000000021')#>'{locked_children,0}') AS k)
		= ARRAY['id', 'name', 'owner_name', 'request'],
	'a locked row carries id, name, owner and request state only'
);
SELECT pg_temp.assert_true(
	public.get_nested_project_join_state('f1770000-0000-4000-8000-000000000022')->>'status' = 'locked'
	AND public.get_nested_project_join_state('f1770000-0000-4000-8000-000000000022')->>'parent_name' = 'The Hub',
	'a direct link explains it is nested in The Hub'
);
SELECT pg_temp.assert_true(
	public.get_nested_project_join_state('f1770000-0000-4000-8000-000000000021')->>'status' = 'none',
	'a top-level project is not a locked nested one'
);

-- 2. Ask to join, while another request to the same owner waits.
SELECT pg_temp.assert_true(
	public.request_nested_project_join('f1770000-0000-4000-8000-000000000022', 'I''d like to help with YouTube')->>'status' = 'sent',
	'ask to join is sent'
);
SELECT pg_temp.assert_true(
	public.request_nested_project_join('f1770000-0000-4000-8000-000000000022')->>'status' = 'already_pending',
	'asking twice does not send twice'
);
SELECT pg_temp.assert_true(
	public.request_nested_project_join('f1770000-0000-4000-8000-000000000023')->>'status' = 'sent',
	'a second nested project of the same owner can be asked about too'
);
SELECT pg_temp.assert_true(
	(SELECT r->>'request' FROM jsonb_array_elements(
		public.onto_project_family_v2('f1770000-0000-4000-8000-000000000021')->'locked_children') AS r
	 WHERE r->>'id' = 'f1770000-0000-4000-8000-000000000022') = 'pending',
	'the locked row reads Requested'
);
SELECT pg_temp.assert_true(
	public.request_nested_project_join('f1770000-0000-4000-8000-000000000021')->>'status' = 'not_found',
	'not for a top-level project'
);
-- Not as someone else.
DO $$
BEGIN
	PERFORM public.request_nested_project_join('f1770000-0000-4000-8000-000000000022', NULL,
		'f1770000-0000-4000-8000-000000000003');
	RAISE EXCEPTION 'assertion_failed: acting as someone else must fail';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;

-- 3. The outsider learns nothing.
RESET ROLE;
SELECT pg_temp.act_as('f1770000-0000-4000-8000-000000000003', 'authenticated');
SET LOCAL ROLE authenticated;
DO $$
BEGIN
	PERFORM public.onto_project_family_v2('f1770000-0000-4000-8000-000000000021');
	RAISE EXCEPTION 'assertion_failed: outsider must not read the family';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
SELECT pg_temp.assert_true(
	public.get_nested_project_join_state('f1770000-0000-4000-8000-000000000022') = '{"status":"none"}'::jsonb
	AND public.request_nested_project_join('f1770000-0000-4000-8000-000000000022')->>'status' = 'not_found',
	'outsider sees nothing and cannot ask'
);
SELECT pg_temp.assert_true(
	NOT EXISTS (SELECT 1 FROM public.people_requests WHERE kind = 'join_child'),
	'outsider cannot read anyone''s requests'
);

-- 4. The owner sees the requests with the parent and the member's role there.
RESET ROLE;
SELECT pg_temp.act_as('f1770000-0000-4000-8000-000000000001', 'authenticated');
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert_true(
	(SELECT count(*) FROM jsonb_array_elements(public.list_people_requests()->'incoming') AS r
	 WHERE r->>'kind' = 'join_child'
		AND r#>>'{parent,name}' = 'The Hub'
		AND r#>>'{parent,role}' = 'editor'
		AND r->>'role_requested' = 'editor'
		AND r->>'agent_access_requested' = 'read') = 2,
	'owner sees both join requests with parent and role'
);
SELECT pg_temp.assert_true(
	(SELECT count(*) FROM public.user_notifications
	 WHERE user_id = 'f1770000-0000-4000-8000-000000000001' AND data->>'kind' = 'join_child') = 2,
	'owner got a bell notification per request'
);

-- Approve Content Ops as a viewer (owner may change the default).
SELECT pg_temp.assert_true(
	public.decide_people_request(
		(SELECT id FROM public.people_requests WHERE kind = 'join_child'
			AND project_id = 'f1770000-0000-4000-8000-000000000022' AND status = 'pending'),
		'approve',
		'[{"project_id":"f1770000-0000-4000-8000-000000000022","role":"viewer","agent_access":"read"}]'::jsonb
	)->>'status' = 'approved',
	'owner lets them in'
);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.assert_true(
	(SELECT status FROM public.people_requests WHERE kind = 'join_child'
		AND project_id = 'f1770000-0000-4000-8000-000000000022') = 'approved'
	AND (SELECT settled_elsewhere FROM public.people_requests WHERE kind = 'join_child'
		AND project_id = 'f1770000-0000-4000-8000-000000000022') = false,
	'the approved request keeps its own status after the commit-time check'
);
-- Decline Hiring.
SELECT pg_temp.assert_true(
	public.decide_people_request(
		(SELECT id FROM public.people_requests WHERE kind = 'join_child'
			AND project_id = 'f1770000-0000-4000-8000-000000000023' AND status = 'pending'),
		'decline'
	)->>'status' = 'declined',
	'owner says not now'
);

-- 5. The member: Content Ops unlocked (now an open child), Hiring says not now.
RESET ROLE;
SELECT pg_temp.act_as('f1770000-0000-4000-8000-000000000002', 'authenticated');
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert_true(
	jsonb_array_length(public.onto_project_family_v2('f1770000-0000-4000-8000-000000000021')->'children') = 1
	AND (SELECT r->>'request' FROM jsonb_array_elements(
		public.onto_project_family_v2('f1770000-0000-4000-8000-000000000021')->'locked_children') AS r
	 WHERE r->>'id' = 'f1770000-0000-4000-8000-000000000023') = 'declined',
	'approved one unlocks, declined one says not now'
);
SELECT pg_temp.assert_true(
	public.request_nested_project_join('f1770000-0000-4000-8000-000000000023')->>'status' = 'declined_recently',
	'no re-ask for a week'
);
-- Content Ops itself shows no locked rows (it holds nothing).
SELECT pg_temp.assert_true(
	jsonb_array_length(public.onto_project_family_v2('f1770000-0000-4000-8000-000000000022')->'locked_children') = 0,
	'a nested project has no locked rows of its own'
);

-- 6. Cancel path.
SELECT pg_temp.assert_true(
	public.request_nested_project_join('f1770000-0000-4000-8000-000000000024')->>'status' = 'sent',
	'ask for Design'
);
SELECT pg_temp.assert_true(
	public.cancel_nested_project_join('f1770000-0000-4000-8000-000000000024')->>'status' = 'canceled',
	'cancel'
);
SELECT pg_temp.assert_true(
	public.get_nested_project_join_state('f1770000-0000-4000-8000-000000000024')->'request' = 'null'::jsonb,
	'cancel clears the request'
);
-- The member cannot hide the owner's project.
DO $$
BEGIN
	PERFORM public.set_nested_project_hidden('f1770000-0000-4000-8000-000000000024', true);
	RAISE EXCEPTION 'assertion_failed: only the owner hides';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;

-- 7. Hidden: the owner hides Hiring, the member no longer sees it.
RESET ROLE;
SELECT pg_temp.act_as('f1770000-0000-4000-8000-000000000001', 'authenticated');
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert_true(
	(public.set_nested_project_hidden('f1770000-0000-4000-8000-000000000023', true)->>'hidden')::boolean,
	'owner hides Hiring'
);
SELECT pg_temp.assert_true(
	(SELECT array_agg(r->>'id' ORDER BY r->>'id') FROM jsonb_array_elements(
		public.onto_project_family_v2('f1770000-0000-4000-8000-000000000021')->'owned_children') AS r
	 WHERE (r->>'hidden')::boolean) = ARRAY['f1770000-0000-4000-8000-000000000023']
	AND jsonb_array_length(public.onto_project_family_v2('f1770000-0000-4000-8000-000000000021')->'owned_children') = 3,
	'owner hides Hiring and sees it marked hidden'
);
RESET ROLE;
SELECT pg_temp.act_as('f1770000-0000-4000-8000-000000000002', 'authenticated');
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert_true(
	NOT EXISTS (SELECT 1 FROM jsonb_array_elements(
		public.onto_project_family_v2('f1770000-0000-4000-8000-000000000021')->'locked_children') AS r
		WHERE r->>'id' = 'f1770000-0000-4000-8000-000000000023')
	AND jsonb_array_length(public.onto_project_family_v2('f1770000-0000-4000-8000-000000000021')->'locked_children') = 1
	AND public.get_nested_project_join_state('f1770000-0000-4000-8000-000000000023')->>'status' = 'none',
	'hidden nested projects stay invisible'
);

-- 8. Got in another way: a waiting join request closes itself at commit.
RESET ROLE;
SELECT pg_temp.act_as('f1770000-0000-4000-8000-000000000002', 'authenticated');
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert_true(
	public.request_nested_project_join('f1770000-0000-4000-8000-000000000024')->>'status' = 'sent',
	'ask again for Design'
);
RESET ROLE;
INSERT INTO public.onto_project_members (project_id, actor_id, role_key, access, agent_access)
VALUES ('f1770000-0000-4000-8000-000000000024', 'f1770000-0000-4000-8000-000000000012', 'viewer', 'read', 'read');
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.assert_true(
	EXISTS (SELECT 1 FROM public.people_requests
	 WHERE kind = 'join_child' AND project_id = 'f1770000-0000-4000-8000-000000000024'
		AND status = 'canceled' AND settled_elsewhere)
	AND NOT EXISTS (SELECT 1 FROM public.people_requests
	 WHERE kind = 'join_child' AND project_id = 'f1770000-0000-4000-8000-000000000024'
		AND status = 'pending'),
	'an invite settles the waiting join request'
);

-- 9. An agent asks with the person's yes (service_role, p_user_id).
SELECT pg_temp.act_as(NULL, 'service_role');
SET LOCAL ROLE service_role;
SELECT pg_temp.assert_true(
	public.request_nested_project_join('f1770000-0000-4000-8000-000000000023', NULL,
		'f1770000-0000-4000-8000-000000000002')->>'status' = 'not_found',
	'hidden stays hidden for agents too'
);
SELECT pg_temp.assert_true(
	public.get_nested_project_join_state('f1770000-0000-4000-8000-000000000023',
		'f1770000-0000-4000-8000-000000000002')->>'status' = 'none'
	AND public.get_nested_project_join_state('f1770000-0000-4000-8000-000000000022',
		'f1770000-0000-4000-8000-000000000003')->>'status' = 'none',
	'the server read answers none for hidden projects and outsiders'
);
-- Content Ops: show it again, take the member out, then their agent sees it locked and asks.
RESET ROLE;
DELETE FROM public.onto_project_members
WHERE project_id = 'f1770000-0000-4000-8000-000000000022'
	AND actor_id = 'f1770000-0000-4000-8000-000000000012';
SET LOCAL ROLE service_role;
SELECT pg_temp.assert_true(
	public.get_nested_project_join_state('f1770000-0000-4000-8000-000000000022',
		'f1770000-0000-4000-8000-000000000002')->>'status' = 'locked',
	'the server read sees the member''s locked nested project'
);
SELECT pg_temp.assert_true(
	public.request_nested_project_join('f1770000-0000-4000-8000-000000000022', 'From my agent',
		'f1770000-0000-4000-8000-000000000002', NULL, NULL, 'Claude')->>'status' = 'sent',
	'an agent asks for its person'
);
RESET ROLE;
SELECT pg_temp.act_as('f1770000-0000-4000-8000-000000000002', 'authenticated');
SET LOCAL ROLE authenticated;
DO $$
BEGIN
	PERFORM public.get_nested_project_join_state('f1770000-0000-4000-8000-000000000022',
		'f1770000-0000-4000-8000-000000000003');
	RAISE EXCEPTION 'assertion_failed: a session reads only its own state';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;

RESET ROLE;
ROLLBACK;
