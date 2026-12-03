-- supabase/tests/20261203190000_link_filer.check.sql
-- Rehearsal assertions for the link filer:
--   pnpm db:rehearse supabase/migrations/20261203190000_link_filer.sql \
--     --check supabase/tests/20261203190000_link_filer.check.sql --role-probe
--
-- A owns two projects (flag on); B owns one (flag off) and is not a member of A's.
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
GRANT EXECUTE ON FUNCTION pg_temp.assert_true(boolean, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION pg_temp.act_as(uuid, text) TO anon, authenticated;

INSERT INTO auth.users (id, email) VALUES
	('e6000000-0000-4000-8000-000000000001', 'lf.a@example.com'),
	('e6000000-0000-4000-8000-000000000002', 'lf.b@example.com');
INSERT INTO public.users (id, email, name, username) VALUES
	('e6000000-0000-4000-8000-000000000001', 'lf.a@example.com', 'Filer A', NULL),
	('e6000000-0000-4000-8000-000000000002', 'lf.b@example.com', 'Filer B', NULL)
	ON CONFLICT (id) DO NOTHING;
INSERT INTO public.onto_actors (id, kind, name, email, user_id) VALUES
	('e6000000-0000-4000-8000-000000000011', 'human', 'Filer A', 'lf.a@example.com', 'e6000000-0000-4000-8000-000000000001'),
	('e6000000-0000-4000-8000-000000000012', 'human', 'Filer B', 'lf.b@example.com', 'e6000000-0000-4000-8000-000000000002')
	ON CONFLICT DO NOTHING;
INSERT INTO public.onto_projects (id, name, type_key, created_by, state_key) VALUES
	('e6000000-0000-4000-8000-000000000021', 'A project one', 'project.default', 'e6000000-0000-4000-8000-000000000011', 'active'),
	('e6000000-0000-4000-8000-000000000022', 'A project two', 'project.default', 'e6000000-0000-4000-8000-000000000011', 'active'),
	('e6000000-0000-4000-8000-000000000023', 'B project', 'project.default', 'e6000000-0000-4000-8000-000000000012', 'active');
INSERT INTO public.feature_flags (user_id, feature_name, enabled) VALUES
	('e6000000-0000-4000-8000-000000000001', 'link_filer', true),
	('e6000000-0000-4000-8000-000000000002', 'link_filer', false);

SELECT pg_temp.act_as(NULL, 'service_role');

-- 1. A burst of new items in one project queues exactly one delayed run.
INSERT INTO public.onto_tasks (project_id, title, created_by, state_key) VALUES
	('e6000000-0000-4000-8000-000000000021', 'Write the email', 'e6000000-0000-4000-8000-000000000011', 'todo'),
	('e6000000-0000-4000-8000-000000000021', 'Send the email', 'e6000000-0000-4000-8000-000000000011', 'todo');
INSERT INTO public.onto_plans (project_id, name, created_by, state_key, type_key)
	VALUES ('e6000000-0000-4000-8000-000000000021', 'Launch plan', 'e6000000-0000-4000-8000-000000000011', 'draft', 'plan.default');
INSERT INTO public.onto_milestones (project_id, title, created_by, state_key, type_key)
	VALUES ('e6000000-0000-4000-8000-000000000021', 'Soft launch', 'e6000000-0000-4000-8000-000000000011', 'pending', 'milestone.default');

SELECT pg_temp.assert_true(
	(SELECT count(*) = 1 FROM public.queue_jobs
		WHERE dedup_key = 'link_filer:e6000000-0000-4000-8000-000000000021'
			AND job_type = 'link_filer' AND status = 'pending'
			AND scheduled_for > now() + interval '1 minute'
			AND user_id = 'e6000000-0000-4000-8000-000000000001'
			AND metadata->>'projectId' = 'e6000000-0000-4000-8000-000000000021'),
	'new items queue exactly one delayed run for the project'
);

-- 2. Another project of the same owner gets its own run.
INSERT INTO public.onto_tasks (project_id, title, created_by, state_key)
	VALUES ('e6000000-0000-4000-8000-000000000022', 'Other task', 'e6000000-0000-4000-8000-000000000011', 'todo');
SELECT pg_temp.assert_true(
	(SELECT count(*) = 2 FROM public.queue_jobs WHERE job_type = 'link_filer'
		AND user_id = 'e6000000-0000-4000-8000-000000000001'),
	'each project gets its own run'
);

-- 3. Owner without the flag (flag row off): nothing queued.
INSERT INTO public.onto_tasks (project_id, title, created_by, state_key)
	VALUES ('e6000000-0000-4000-8000-000000000023', 'B task', 'e6000000-0000-4000-8000-000000000012', 'todo');
SELECT pg_temp.assert_true(
	(SELECT count(*) = 0 FROM public.queue_jobs WHERE job_type = 'link_filer'
		AND user_id = 'e6000000-0000-4000-8000-000000000002'),
	'owners without the flag queue nothing'
);

-- 4. The Workspace never queues the filer.
CREATE TEMP TABLE ws AS
	SELECT public.ensure_workspace_project_for_user('e6000000-0000-4000-8000-000000000001') AS id;
INSERT INTO public.onto_tasks (project_id, title, created_by, state_key)
	SELECT id, 'Renew passport', 'e6000000-0000-4000-8000-000000000011', 'todo' FROM ws;
SELECT pg_temp.assert_true(
	(SELECT count(*) = 0 FROM public.queue_jobs q, ws WHERE q.job_type = 'link_filer'
		AND q.metadata->>'projectId' = ws.id::text),
	'the Workspace never queues the filer'
);

-- 5. Shape rules: a filing names its home; one row per item.
DO $$
BEGIN
	INSERT INTO public.link_filing_decisions (project_id, user_id, item_kind, item_id, outcome, policy_version, run_id)
	VALUES ('e6000000-0000-4000-8000-000000000021', 'e6000000-0000-4000-8000-000000000001', 'task',
		gen_random_uuid(), 'filed', 'link-filer-v2', gen_random_uuid());
	RAISE EXCEPTION 'assertion_failed: a filing without a home was stored';
EXCEPTION WHEN check_violation THEN NULL;
END $$;

INSERT INTO public.link_filing_decisions (project_id, user_id, item_kind, item_id, outcome, target_kind, target_id, policy_version, run_id)
VALUES ('e6000000-0000-4000-8000-000000000021', 'e6000000-0000-4000-8000-000000000001', 'task',
	'e6000000-0000-4000-8000-0000000000a1', 'filed', 'plan', gen_random_uuid(), 'link-filer-v2', gen_random_uuid());

DO $$
BEGIN
	INSERT INTO public.link_filing_decisions (project_id, user_id, item_kind, item_id, outcome, policy_version, run_id)
	VALUES ('e6000000-0000-4000-8000-000000000021', 'e6000000-0000-4000-8000-000000000001', 'task',
		'e6000000-0000-4000-8000-0000000000a1', 'left', 'link-filer-v2', gen_random_uuid());
	RAISE EXCEPTION 'assertion_failed: a second decision row for one item was stored';
EXCEPTION WHEN unique_violation THEN NULL;
END $$;

-- 6. Members read their project's decisions; others read none; nobody writes.
SELECT pg_temp.act_as('e6000000-0000-4000-8000-000000000001', 'authenticated');
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert_true(
	(SELECT count(*) = 1 FROM public.link_filing_decisions),
	'the owner reads their project''s decisions'
);
DO $$
BEGIN
	UPDATE public.link_filing_decisions SET outcome = 'undone';
	RAISE EXCEPTION 'assertion_failed: a person could change a decision directly';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
RESET ROLE;

SELECT pg_temp.act_as('e6000000-0000-4000-8000-000000000002', 'authenticated');
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert_true(
	(SELECT count(*) = 0 FROM public.link_filing_decisions),
	'a non-member reads no decisions'
);
RESET ROLE;

ROLLBACK;
