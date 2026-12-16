-- supabase/tests/20261216120000_onto_artifacts.check.sql
-- Rehearsal check for 20261216120000_onto_artifacts.sql.
-- Run: pnpm db:rehearse supabase/migrations/20261216120000_onto_artifacts.sql \
--        --check supabase/tests/20261216120000_onto_artifacts.check.sql --role-probe
-- DISPOSABLE DATABASE ONLY. All fixtures are invented; everything rolls back.
--
-- Three people: A owns the project, B may only read it, C is not in it.
-- What it proves: a save is repeatable, versions count up, undo and restore do what the card
-- says, only the four functions can write, and B and C cannot write or (C) read.

\set ON_ERROR_STOP on

BEGIN;

GRANT USAGE ON SCHEMA auth TO authenticated;

CREATE TEMP TABLE results (key text PRIMARY KEY, value jsonb) ON COMMIT DROP;
GRANT ALL ON results TO authenticated, service_role;

CREATE OR REPLACE FUNCTION pg_temp.assert_true(p_condition boolean, p_message text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
	IF NOT coalesce(p_condition, false) THEN
		RAISE EXCEPTION 'assertion_failed: %', p_message;
	END IF;
END;
$$;

CREATE OR REPLACE FUNCTION pg_temp.assert_raises(p_sql text, p_expected text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
	BEGIN
		EXECUTE p_sql;
	EXCEPTION WHEN OTHERS THEN
		IF position(p_expected IN SQLERRM) > 0 THEN
			RETURN;
		END IF;
		RAISE EXCEPTION 'assertion_failed: expected "%" from [%], got "%"', p_expected, p_sql, SQLERRM;
	END;
	RAISE EXCEPTION 'assertion_failed: expected "%" from [%], but it succeeded', p_expected, p_sql;
END;
$$;

CREATE OR REPLACE FUNCTION pg_temp.as_user(p_user uuid)
RETURNS void LANGUAGE sql AS $$
	SELECT set_config(
		'request.jwt.claims',
		jsonb_build_object('sub', p_user, 'role', 'authenticated')::text,
		true
	);
$$;

CREATE OR REPLACE FUNCTION pg_temp.r(p_key text)
RETURNS jsonb LANGUAGE sql AS $$ SELECT value FROM results WHERE key = p_key $$;

-- One save call with the boring arguments filled in.
CREATE OR REPLACE FUNCTION pg_temp.save(p_card uuid, p_project uuid, p_artifact uuid, p_base integer, p_title text, p_body text)
RETURNS jsonb LANGUAGE sql AS $$
	SELECT public.onto_artifact_save_version(
		p_card, p_project, p_artifact, p_base, p_title, p_body,
		encode(sha256(convert_to(p_body, 'UTF8')), 'hex'),
		'{"zeta":1,"alpha":{"n":2}}'::json, 'project', 'A status page', 1
	)
$$;

GRANT EXECUTE ON FUNCTION pg_temp.assert_true(boolean, text), pg_temp.assert_raises(text, text),
	pg_temp.as_user(uuid), pg_temp.r(text), pg_temp.save(uuid, uuid, uuid, integer, text, text)
	TO authenticated, service_role, anon;

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) VALUES
	('a1000000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'artifact-a@example.test', '', now(), now(), now()),
	('a1000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'artifact-b@example.test', '', now(), now(), now()),
	('a1000000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'artifact-c@example.test', '', now(), now(), now())
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.users (id, email) VALUES
	('a1000000-0000-4000-8000-000000000001', 'artifact-a@example.test'),
	('a1000000-0000-4000-8000-000000000002', 'artifact-b@example.test'),
	('a1000000-0000-4000-8000-000000000003', 'artifact-c@example.test')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.onto_actors (id, user_id, kind, name)
SELECT v.id, v.user_id, 'human', v.name
FROM (VALUES
	('b1000000-0000-4000-8000-000000000001'::uuid, 'a1000000-0000-4000-8000-000000000001'::uuid, 'A'),
	('b1000000-0000-4000-8000-000000000002'::uuid, 'a1000000-0000-4000-8000-000000000002'::uuid, 'B'),
	('b1000000-0000-4000-8000-000000000003'::uuid, 'a1000000-0000-4000-8000-000000000003'::uuid, 'C')
) AS v(id, user_id, name)
WHERE NOT EXISTS (SELECT 1 FROM public.onto_actors AS a WHERE a.user_id = v.user_id);
INSERT INTO public.onto_projects (id, name, type_key, created_by) VALUES
	('c1000000-0000-4000-8000-000000000001', 'Cafe relaunch', 'project.base', 'b1000000-0000-4000-8000-000000000001'),
	('c1000000-0000-4000-8000-000000000002', 'Other project', 'project.base', 'b1000000-0000-4000-8000-000000000001');
INSERT INTO public.onto_project_members (project_id, actor_id, role_key, access) VALUES
	('c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000002', 'viewer', 'read');

-- 1. A saves a new page: version 1. Saving the same card again changes nothing.
SELECT pg_temp.as_user('a1000000-0000-4000-8000-000000000001');
SET LOCAL ROLE authenticated;
INSERT INTO results VALUES ('first', pg_temp.save(
	'd1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', NULL, NULL,
	'Status', '<section id="a"></section><script>Page.ready()</script>'));
INSERT INTO results VALUES ('again', pg_temp.save(
	'd1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', NULL, NULL,
	'Status', '<section id="a"></section><script>Page.ready()</script>'));
SELECT pg_temp.assert_true(pg_temp.r('first')->>'status' = 'saved' AND (pg_temp.r('first')->>'version')::int = 1, 'first save is version 1');
SELECT pg_temp.assert_true(pg_temp.r('again')->>'status' = 'already_saved'
	AND pg_temp.r('again')->>'artifact_id' = pg_temp.r('first')->>'artifact_id', 'the same card saves once');
SELECT pg_temp.assert_true((SELECT count(*) = 1 FROM public.onto_artifacts), 'one artifact, as its owner sees it');
SELECT pg_temp.assert_true(
	(SELECT data::text = '{"zeta":1,"alpha":{"n":2}}' FROM public.onto_artifact_versions),
	'the data keeps the key order it was saved with');
SELECT pg_temp.assert_true(
	(SELECT created_by = 'b1000000-0000-4000-8000-000000000001' FROM public.onto_artifacts),
	'the saver is recorded');

-- The same card id does not open another project's artifact.
INSERT INTO results VALUES ('other_project', pg_temp.save(
	'd1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000002', NULL, NULL,
	'Status', '<section></section>'));
SELECT pg_temp.assert_true(pg_temp.r('other_project')->>'status' = 'artifact_gone', 'a card id counts only in its own project');

-- 2. A saves a change: version 2, and the artifact takes the new title.
INSERT INTO results VALUES ('second', pg_temp.save(
	'd1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000001',
	(pg_temp.r('first')->>'artifact_id')::uuid, 1, 'Status v2', '<section id="b"></section><script>Page.ready()</script>'));
SELECT pg_temp.assert_true(pg_temp.r('second')->>'status' = 'saved' AND (pg_temp.r('second')->>'version')::int = 2, 'a change is version 2');
SELECT pg_temp.assert_true((SELECT head_version = 2 AND title = 'Status v2' FROM public.onto_artifacts), 'the artifact points at version 2');

-- A change aimed at an artifact of another project is refused.
INSERT INTO results VALUES ('wrong_project', pg_temp.save(
	'd1000000-0000-4000-8000-000000000009', 'c1000000-0000-4000-8000-000000000002',
	(pg_temp.r('first')->>'artifact_id')::uuid, 2, 'X', '<section></section>'));
SELECT pg_temp.assert_true(pg_temp.r('wrong_project')->>'status' = 'artifact_gone', 'an artifact cannot be reached through another project');

-- 3. Undo of the older save is refused; undo of the newest puts version 1 back.
INSERT INTO results VALUES ('undo_old', public.onto_artifact_undo_save('d1000000-0000-4000-8000-000000000001'));
SELECT pg_temp.assert_true(pg_temp.r('undo_old')->>'status' = 'not_newest', 'an older save cannot be undone under a newer one');
INSERT INTO results VALUES ('undo_new', public.onto_artifact_undo_save('d1000000-0000-4000-8000-000000000002'));
SELECT pg_temp.assert_true(pg_temp.r('undo_new')->>'status' = 'undone' AND pg_temp.r('undo_new')->>'removed' = 'version', 'undo removes only the newest version');
SELECT pg_temp.assert_true((SELECT head_version = 1 AND title = 'Status' FROM public.onto_artifacts), 'version 1 and its title are current again');
INSERT INTO results VALUES ('undo_twice', public.onto_artifact_undo_save('d1000000-0000-4000-8000-000000000002'));
SELECT pg_temp.assert_true(pg_temp.r('undo_twice')->>'status' = 'not_found', 'a second undo finds nothing');

-- 4. Restore copies an older version forward.
INSERT INTO results VALUES ('third', pg_temp.save(
	'd1000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000001',
	(pg_temp.r('first')->>'artifact_id')::uuid, 1, 'Status v2 again', '<section id="c"></section><script>Page.ready()</script>'));
INSERT INTO results VALUES ('restore', public.onto_artifact_restore_version((pg_temp.r('first')->>'artifact_id')::uuid, 1));
SELECT pg_temp.assert_true(pg_temp.r('restore')->>'status' = 'restored' AND (pg_temp.r('restore')->>'version')::int = 3, 'restore makes version 3');
SELECT pg_temp.assert_true(
	(SELECT v3.body = v1.body AND v3.restore_of_version = 1 AND v3.change_source = 'restore'
		FROM public.onto_artifact_versions AS v3, public.onto_artifact_versions AS v1
		WHERE v3.number = 3 AND v1.number = 1),
	'version 3 is a copy of version 1');
INSERT INTO results VALUES ('restore_same', public.onto_artifact_restore_version((pg_temp.r('first')->>'artifact_id')::uuid, 3));
SELECT pg_temp.assert_true(pg_temp.r('restore_same')->>'status' = 'already_current', 'restoring the current version does nothing');

-- 5. Nobody writes the tables directly, not even the owner.
SELECT pg_temp.assert_raises(
	$sql$UPDATE public.onto_artifact_versions SET body = '<script>fetch("x")</script>'$sql$, 'permission denied');
SELECT pg_temp.assert_raises(
	$sql$INSERT INTO public.onto_artifacts (project_id, title) VALUES ('c1000000-0000-4000-8000-000000000001', 'x')$sql$, 'permission denied');
SELECT pg_temp.assert_raises($sql$DELETE FROM public.onto_artifacts$sql$, 'permission denied');
RESET ROLE;

-- 6. B (read only) can read and cannot save, undo, restore or remove.
SELECT pg_temp.as_user('a1000000-0000-4000-8000-000000000002');
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert_true((SELECT count(*) = 1 FROM public.onto_artifacts), 'a reader sees the artifact');
SELECT pg_temp.assert_true((SELECT count(*) = 3 FROM public.onto_artifact_versions), 'a reader sees its versions');
INSERT INTO results VALUES ('b_save', pg_temp.save(
	'd1000000-0000-4000-8000-00000000000b', 'c1000000-0000-4000-8000-000000000001', NULL, NULL, 'B page', '<section></section>'));
INSERT INTO results VALUES ('b_undo', public.onto_artifact_undo_save('d1000000-0000-4000-8000-000000000003'));
INSERT INTO results VALUES ('b_restore', public.onto_artifact_restore_version((pg_temp.r('first')->>'artifact_id')::uuid, 1));
INSERT INTO results VALUES ('b_delete', public.onto_artifact_set_deleted((pg_temp.r('first')->>'artifact_id')::uuid, true));
SELECT pg_temp.assert_true(pg_temp.r('b_save')->>'status' = 'project_unavailable', 'a reader cannot save');
SELECT pg_temp.assert_true(pg_temp.r('b_undo')->>'status' = 'project_unavailable', 'a reader cannot undo');
SELECT pg_temp.assert_true(pg_temp.r('b_restore')->>'status' = 'project_unavailable', 'a reader cannot restore');
SELECT pg_temp.assert_true(pg_temp.r('b_delete')->>'status' = 'project_unavailable', 'a reader cannot remove');
RESET ROLE;

-- 7. C (not in the project) sees nothing and can do nothing.
SELECT pg_temp.as_user('a1000000-0000-4000-8000-000000000003');
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert_true((SELECT count(*) = 0 FROM public.onto_artifacts), 'an outsider sees no artifact');
SELECT pg_temp.assert_true((SELECT count(*) = 0 FROM public.onto_artifact_versions), 'an outsider sees no version');
INSERT INTO results VALUES ('c_save', pg_temp.save(
	'd1000000-0000-4000-8000-00000000000c', 'c1000000-0000-4000-8000-000000000001', NULL, NULL, 'C page', '<section></section>'));
INSERT INTO results VALUES ('c_delete', public.onto_artifact_set_deleted((pg_temp.r('first')->>'artifact_id')::uuid, true));
SELECT pg_temp.assert_true(pg_temp.r('c_save')->>'status' = 'project_unavailable', 'an outsider cannot save');
SELECT pg_temp.assert_true(pg_temp.r('c_delete')->>'status' = 'project_unavailable', 'an outsider cannot remove');
RESET ROLE;
SELECT pg_temp.assert_true((SELECT count(*) = 1 FROM public.onto_artifacts WHERE deleted_at IS NULL), 'nothing the others tried took effect');

-- 8. A removes it: gone for everyone, versions kept, and it can be put back.
SELECT pg_temp.as_user('a1000000-0000-4000-8000-000000000001');
SET LOCAL ROLE authenticated;
INSERT INTO results VALUES ('a_delete', public.onto_artifact_set_deleted((pg_temp.r('first')->>'artifact_id')::uuid, true));
SELECT pg_temp.assert_true(pg_temp.r('a_delete')->>'status' = 'deleted', 'the owner can remove it');
SELECT pg_temp.assert_true((SELECT count(*) = 0 FROM public.onto_artifacts), 'a removed artifact is not readable');
SELECT pg_temp.assert_true((SELECT count(*) = 0 FROM public.onto_artifact_versions), 'nor are its versions');
INSERT INTO results VALUES ('late_change', pg_temp.save(
	'd1000000-0000-4000-8000-000000000004', 'c1000000-0000-4000-8000-000000000001',
	(pg_temp.r('first')->>'artifact_id')::uuid, 3, 'Late', '<section></section>'));
SELECT pg_temp.assert_true(pg_temp.r('late_change')->>'status' = 'artifact_gone', 'a change to a removed artifact is refused');
INSERT INTO results VALUES ('a_restore', public.onto_artifact_set_deleted((pg_temp.r('first')->>'artifact_id')::uuid, false));
SELECT pg_temp.assert_true((SELECT count(*) = 3 FROM public.onto_artifact_versions), 'put back with every version');

-- 9. Undo of a first save removes the whole artifact.
INSERT INTO results VALUES ('solo', pg_temp.save(
	'd1000000-0000-4000-8000-000000000005', 'c1000000-0000-4000-8000-000000000002', NULL, NULL, 'Solo', '<section></section>'));
INSERT INTO results VALUES ('solo_undo', public.onto_artifact_undo_save('d1000000-0000-4000-8000-000000000005'));
SELECT pg_temp.assert_true(pg_temp.r('solo_undo')->>'removed' = 'artifact', 'undoing a first save removes the artifact');
SELECT pg_temp.assert_true((SELECT count(*) = 1 FROM public.onto_artifacts), 'only the first artifact is left');
RESET ROLE;

-- 10. Signed out: refused outright.
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
SELECT pg_temp.assert_raises($sql$SELECT public.onto_artifact_undo_save('d1000000-0000-4000-8000-000000000001')$sql$, 'permission denied');
SELECT pg_temp.assert_raises($sql$SELECT count(*) FROM public.onto_artifacts$sql$, 'permission denied');
RESET ROLE;

-- 11. Deleting the project deletes its artifacts.
DELETE FROM public.onto_projects WHERE id = 'c1000000-0000-4000-8000-000000000001';
SELECT pg_temp.assert_true((SELECT count(*) = 0 FROM public.onto_artifact_versions), 'a deleted project takes its artifacts with it');

ROLLBACK;
