-- supabase/tests/20261203040000_doc_tree_plan_apply_atomic.check.sql
-- Rehearsal assertions for onto_project_doc_tree_plan_apply_atomic.
-- Run with: pnpm db:rehearse supabase/migrations/20261203040000_doc_tree_plan_apply_atomic.sql \
--   --check supabase/tests/20261203040000_doc_tree_plan_apply_atomic.check.sql
-- DISPOSABLE DATABASE ONLY. Everything is rolled back at the end.

\set ON_ERROR_STOP on

BEGIN;

CREATE OR REPLACE FUNCTION pg_temp.assert_true(p_condition boolean, p_message text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
	IF NOT coalesce(p_condition, false) THEN
		RAISE EXCEPTION 'assertion_failed: %', p_message;
	END IF;
END;
$$;

SELECT pg_temp.assert_true(
	NOT has_function_privilege('anon',
		'public.onto_project_doc_tree_plan_apply_atomic(uuid,integer,jsonb,jsonb,jsonb,uuid[],uuid)', 'execute'),
	'anon must not execute the plan save'
);
SELECT pg_temp.assert_true(
	has_function_privilege('authenticated',
		'public.onto_project_doc_tree_plan_apply_atomic(uuid,integer,jsonb,jsonb,jsonb,uuid[],uuid)', 'execute'),
	'signed-in users must be able to execute the plan save (the card runs as the user)'
);

-- A project with two loose documents, tree at version 1.
INSERT INTO public.onto_actors (id, kind, name)
VALUES ('a0000000-0000-4000-8000-0000000000aa', 'agent', 'Rehearsal actor');
INSERT INTO public.onto_projects (id, name, type_key, created_by, doc_structure)
VALUES (
	'b0000000-0000-4000-8000-0000000000bb', 'Rehearsal project', 'project.base', 'a0000000-0000-4000-8000-0000000000aa',
	'{"version":1,"root":[{"id":"c0000000-0000-4000-8000-000000000001","order":0},{"id":"c0000000-0000-4000-8000-000000000002","order":1}]}'::jsonb
);
INSERT INTO public.onto_documents (id, project_id, created_by, title, type_key, state_key, content, props)
VALUES
	('c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-0000000000bb',
		'a0000000-0000-4000-8000-0000000000aa', 'Gear forms', 'document.default', 'ready', 'body', '{}'::jsonb),
	('c0000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-0000000000bb',
		'a0000000-0000-4000-8000-0000000000aa', 'Shoot guide', 'document.default', 'ready', 'body', '{}'::jsonb);

SELECT set_config('request.jwt.claim.role', 'service_role', true);

-- 1. A stale version saves nothing: no folder row is left behind.
DO $$
BEGIN
	PERFORM public.onto_project_doc_tree_plan_apply_atomic(
		'b0000000-0000-4000-8000-0000000000bb', 7,
		'{"version":8,"root":[]}'::jsonb, '[]'::jsonb,
		'[{"id":"f0000000-0000-4000-8000-000000000001","title":"How we do things"}]'::jsonb,
		'{}'::uuid[], 'a0000000-0000-4000-8000-0000000000aa');
	RAISE EXCEPTION 'assertion_failed: a stale version must be refused';
EXCEPTION WHEN OTHERS THEN
	IF SQLERRM NOT LIKE '%doc_structure_version_conflict%' THEN RAISE; END IF;
END;
$$;
SELECT pg_temp.assert_true(
	NOT EXISTS (SELECT 1 FROM public.onto_documents WHERE id = 'f0000000-0000-4000-8000-000000000001'),
	'a refused save must not leave the new folder behind'
);
SELECT pg_temp.assert_true(
	(SELECT doc_structure->>'version' = '1' FROM public.onto_projects WHERE id = 'b0000000-0000-4000-8000-0000000000bb'),
	'a refused save must not move the tree version'
);

-- 2. A good save: the folder row, the tree, one history row and the child cache land together.
SELECT public.onto_project_doc_tree_plan_apply_atomic(
	'b0000000-0000-4000-8000-0000000000bb', 1,
	'{"version":2,"root":[{"id":"f0000000-0000-4000-8000-000000000001","order":0,"title":"How we do things","children":[{"id":"c0000000-0000-4000-8000-000000000001","order":0},{"id":"c0000000-0000-4000-8000-000000000002","order":1}]}]}'::jsonb,
	'[{"document_id":"f0000000-0000-4000-8000-000000000001","children":[{"id":"c0000000-0000-4000-8000-000000000001","order":0},{"id":"c0000000-0000-4000-8000-000000000002","order":1}]}]'::jsonb,
	'[{"id":"f0000000-0000-4000-8000-000000000001","title":"  How we do things  ","description":""}]'::jsonb,
	'{}'::uuid[], 'a0000000-0000-4000-8000-0000000000aa');

SELECT pg_temp.assert_true(
	(SELECT title = 'How we do things' AND description IS NULL AND state_key::text = 'draft'
		AND type_key = 'document.default' AND props->>'origin' = 'doc_tree_plan'
		AND created_by = 'a0000000-0000-4000-8000-0000000000aa'::uuid AND deleted_at IS NULL
		AND children = '{"children":[{"id":"c0000000-0000-4000-8000-000000000001","order":0},{"id":"c0000000-0000-4000-8000-000000000002","order":1}]}'::jsonb
	 FROM public.onto_documents WHERE id = 'f0000000-0000-4000-8000-000000000001'),
	'the folder row was not created as an empty plan folder with its child cache'
);
SELECT pg_temp.assert_true(
	(SELECT doc_structure->>'version' = '2' FROM public.onto_projects WHERE id = 'b0000000-0000-4000-8000-0000000000bb'),
	'the tree was not saved'
);
SELECT pg_temp.assert_true(
	(SELECT count(*) = 1 AND max(version) = 2 AND bool_and(change_type = 'reorganize')
	 FROM public.onto_project_structure_history WHERE project_id = 'b0000000-0000-4000-8000-0000000000bb'),
	'exactly one history row for the rearrange was not written'
);

-- 3. A repeated request with the old version is refused and does not duplicate the folder.
DO $$
BEGIN
	PERFORM public.onto_project_doc_tree_plan_apply_atomic(
		'b0000000-0000-4000-8000-0000000000bb', 1, '{"version":2,"root":[]}'::jsonb, '[]'::jsonb,
		'[{"id":"f0000000-0000-4000-8000-000000000001","title":"How we do things"}]'::jsonb,
		'{}'::uuid[], 'a0000000-0000-4000-8000-0000000000aa');
	RAISE EXCEPTION 'assertion_failed: a replay on the old version must be refused';
EXCEPTION WHEN OTHERS THEN
	IF SQLERRM NOT LIKE '%doc_structure_version_conflict%' THEN RAISE; END IF;
END;
$$;
SELECT pg_temp.assert_true(
	(SELECT count(*) = 1 FROM public.onto_documents WHERE title = 'How we do things'
		AND project_id = 'b0000000-0000-4000-8000-0000000000bb'),
	'the folder must exist exactly once'
);

-- 4. Undo refuses to remove a folder someone has written into, and nothing else changes.
UPDATE public.onto_documents SET content = 'Phil typed here' WHERE id = 'f0000000-0000-4000-8000-000000000001';
DO $$
BEGIN
	PERFORM public.onto_project_doc_tree_plan_apply_atomic(
		'b0000000-0000-4000-8000-0000000000bb', 2,
		'{"version":3,"root":[{"id":"c0000000-0000-4000-8000-000000000001","order":0},{"id":"c0000000-0000-4000-8000-000000000002","order":1}]}'::jsonb,
		'[]'::jsonb, '[]'::jsonb,
		ARRAY['f0000000-0000-4000-8000-000000000001']::uuid[], 'a0000000-0000-4000-8000-0000000000aa');
	RAISE EXCEPTION 'assertion_failed: a folder with content must not be removed';
EXCEPTION WHEN OTHERS THEN
	IF SQLERRM NOT LIKE '%doc_tree_plan_folder_not_removable%' THEN RAISE; END IF;
END;
$$;
SELECT pg_temp.assert_true(
	(SELECT deleted_at IS NULL FROM public.onto_documents WHERE id = 'f0000000-0000-4000-8000-000000000001')
	AND (SELECT doc_structure->>'version' = '2' FROM public.onto_projects WHERE id = 'b0000000-0000-4000-8000-0000000000bb'),
	'a refused undo must leave the folder and the tree alone'
);

-- 5. It never removes a document this feature did not create.
DO $$
BEGIN
	PERFORM public.onto_project_doc_tree_plan_apply_atomic(
		'b0000000-0000-4000-8000-0000000000bb', 2,
		'{"version":3,"root":[{"id":"f0000000-0000-4000-8000-000000000001","order":0,"children":[{"id":"c0000000-0000-4000-8000-000000000002","order":0}]}]}'::jsonb,
		'[{"document_id":"f0000000-0000-4000-8000-000000000001","children":[{"id":"c0000000-0000-4000-8000-000000000002","order":0}]}]'::jsonb,
		'[]'::jsonb,
		ARRAY['c0000000-0000-4000-8000-000000000001']::uuid[], 'a0000000-0000-4000-8000-0000000000aa');
	RAISE EXCEPTION 'assertion_failed: an ordinary document must not be removable through undo';
EXCEPTION WHEN OTHERS THEN
	IF SQLERRM NOT LIKE '%doc_tree_plan_folder_not_removable%' THEN RAISE; END IF;
END;
$$;
SELECT pg_temp.assert_true(
	(SELECT deleted_at IS NULL FROM public.onto_documents WHERE id = 'c0000000-0000-4000-8000-000000000001'),
	'an ordinary document was removed'
);

-- 6. Undo of an untouched folder removes it together with the tree change.
UPDATE public.onto_documents SET content = '' WHERE id = 'f0000000-0000-4000-8000-000000000001';
SELECT public.onto_project_doc_tree_plan_apply_atomic(
	'b0000000-0000-4000-8000-0000000000bb', 2,
	'{"version":3,"root":[{"id":"c0000000-0000-4000-8000-000000000001","order":0},{"id":"c0000000-0000-4000-8000-000000000002","order":1}]}'::jsonb,
	'[]'::jsonb, '[]'::jsonb,
	ARRAY['f0000000-0000-4000-8000-000000000001']::uuid[], 'a0000000-0000-4000-8000-0000000000aa');
SELECT pg_temp.assert_true(
	(SELECT deleted_at IS NOT NULL FROM public.onto_documents WHERE id = 'f0000000-0000-4000-8000-000000000001')
	AND (SELECT doc_structure->>'version' = '3' FROM public.onto_projects WHERE id = 'b0000000-0000-4000-8000-0000000000bb'),
	'undo did not remove the empty folder with the tree change'
);

-- 7. A folder id that belongs to another project stops the save.
INSERT INTO public.onto_projects (id, name, type_key, created_by, doc_structure)
VALUES ('b0000000-0000-4000-8000-0000000000cc', 'Other project', 'project.base', 'a0000000-0000-4000-8000-0000000000aa', '{"version":1,"root":[]}'::jsonb);
INSERT INTO public.onto_documents (id, project_id, created_by, title, type_key, state_key, content, props)
VALUES ('f0000000-0000-4000-8000-000000000009', 'b0000000-0000-4000-8000-0000000000cc',
	'a0000000-0000-4000-8000-0000000000aa', 'Someone else', 'document.default', 'ready', '', '{}'::jsonb);
DO $$
BEGIN
	PERFORM public.onto_project_doc_tree_plan_apply_atomic(
		'b0000000-0000-4000-8000-0000000000bb', 3, '{"version":4,"root":[]}'::jsonb, '[]'::jsonb,
		'[{"id":"f0000000-0000-4000-8000-000000000009","title":"Collides"}]'::jsonb,
		'{}'::uuid[], 'a0000000-0000-4000-8000-0000000000aa');
	RAISE EXCEPTION 'assertion_failed: a folder id from another project must be refused';
EXCEPTION WHEN OTHERS THEN
	IF SQLERRM NOT LIKE '%doc_tree_plan_folder_conflict%' THEN RAISE; END IF;
END;
$$;

-- 8. Malformed folders are refused before anything is written.
DO $$
BEGIN
	PERFORM public.onto_project_doc_tree_plan_apply_atomic(
		'b0000000-0000-4000-8000-0000000000bb', 3, '{"version":4,"root":[]}'::jsonb, '[]'::jsonb,
		'[{"id":"not-a-uuid","title":"x"}]'::jsonb, '{}'::uuid[], 'a0000000-0000-4000-8000-0000000000aa');
	RAISE EXCEPTION 'assertion_failed: a malformed folder must be refused';
EXCEPTION WHEN OTHERS THEN
	IF SQLERRM NOT LIKE '%doc_tree_plan_invalid_folders%' THEN RAISE; END IF;
END;
$$;

-- 9. A signed-in caller who is not on the project is refused.
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claim.sub', '99999999-9999-4999-8999-999999999999', true);
DO $$
BEGIN
	PERFORM public.onto_project_doc_tree_plan_apply_atomic(
		'b0000000-0000-4000-8000-0000000000bb', 3, '{"version":4,"root":[]}'::jsonb);
	RAISE EXCEPTION 'assertion_failed: a non-member must be refused';
EXCEPTION WHEN OTHERS THEN
	IF SQLERRM NOT LIKE '%doc_structure_access_denied%' THEN RAISE; END IF;
END;
$$;

ROLLBACK;
