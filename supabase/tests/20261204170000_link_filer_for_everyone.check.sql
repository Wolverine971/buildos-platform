-- supabase/tests/20261204170000_link_filer_for_everyone.check.sql
-- Rehearsal assertions: the filer is on for everyone except owners who switched it off, and never
-- for public example projects or the Workspace.
--   pnpm db:rehearse supabase/migrations/20261204170000_link_filer_for_everyone.sql \
--     --check supabase/tests/20261204170000_link_filer_for_everyone.check.sql --role-probe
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

INSERT INTO auth.users (id, email) VALUES
	('e7000000-0000-4000-8000-000000000001', 'lfe.a@example.com'),
	('e7000000-0000-4000-8000-000000000002', 'lfe.b@example.com');
INSERT INTO public.users (id, email, name, username) VALUES
	('e7000000-0000-4000-8000-000000000001', 'lfe.a@example.com', 'No flag', NULL),
	('e7000000-0000-4000-8000-000000000002', 'lfe.b@example.com', 'Switched off', NULL)
	ON CONFLICT (id) DO NOTHING;
INSERT INTO public.onto_actors (id, kind, name, email, user_id) VALUES
	('e7000000-0000-4000-8000-000000000011', 'human', 'No flag', 'lfe.a@example.com', 'e7000000-0000-4000-8000-000000000001'),
	('e7000000-0000-4000-8000-000000000012', 'human', 'Switched off', 'lfe.b@example.com', 'e7000000-0000-4000-8000-000000000002')
	ON CONFLICT DO NOTHING;
INSERT INTO public.onto_projects (id, name, type_key, created_by, state_key, is_public) VALUES
	('e7000000-0000-4000-8000-000000000021', 'A project', 'project.default', 'e7000000-0000-4000-8000-000000000011', 'active', false),
	('e7000000-0000-4000-8000-000000000022', 'A public example', 'project.default', 'e7000000-0000-4000-8000-000000000011', 'active', true),
	('e7000000-0000-4000-8000-000000000023', 'B project', 'project.default', 'e7000000-0000-4000-8000-000000000012', 'active', false);
INSERT INTO public.feature_flags (user_id, feature_name, enabled) VALUES
	('e7000000-0000-4000-8000-000000000002', 'link_filer', false);

-- Inserts here stand in for the server, which is who calls the queue in production.
SELECT set_config('request.jwt.claims', jsonb_build_object('role', 'service_role')::text, true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);

SELECT pg_temp.assert_true(public.link_filer_enabled_for('e7000000-0000-4000-8000-000000000001'), 'no flag row: on');
SELECT pg_temp.assert_true(NOT public.link_filer_enabled_for('e7000000-0000-4000-8000-000000000002'), 'flag row false: off');
SELECT pg_temp.assert_true(NOT public.link_filer_enabled_for(NULL), 'no user: off');

INSERT INTO public.onto_tasks (project_id, title, created_by, state_key) VALUES
	('e7000000-0000-4000-8000-000000000021', 'Task A', 'e7000000-0000-4000-8000-000000000011', 'todo'),
	('e7000000-0000-4000-8000-000000000022', 'Example task', 'e7000000-0000-4000-8000-000000000011', 'todo'),
	('e7000000-0000-4000-8000-000000000023', 'Task B', 'e7000000-0000-4000-8000-000000000012', 'todo');

SELECT pg_temp.assert_true(
	(SELECT count(*) = 1 FROM public.queue_jobs WHERE dedup_key = 'link_filer:e7000000-0000-4000-8000-000000000021'),
	'an owner with no flag row gets a run'
);
SELECT pg_temp.assert_true(
	(SELECT count(*) = 0 FROM public.queue_jobs WHERE dedup_key = 'link_filer:e7000000-0000-4000-8000-000000000022'),
	'public example projects never run'
);
SELECT pg_temp.assert_true(
	(SELECT count(*) = 0 FROM public.queue_jobs WHERE dedup_key = 'link_filer:e7000000-0000-4000-8000-000000000023'),
	'an owner who switched it off gets nothing'
);

-- Browsers cannot call the decision function.
SELECT pg_temp.assert_true(
	NOT has_function_privilege('authenticated', 'public.link_filer_enabled_for(uuid)', 'EXECUTE')
		AND NOT has_function_privilege('anon', 'public.link_filer_enabled_for(uuid)', 'EXECUTE'),
	'link_filer_enabled_for is server-only'
);

ROLLBACK;
