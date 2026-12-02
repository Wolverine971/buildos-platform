-- supabase/tests/chat_subproject_create_concurrency.check.sql
-- Run with pnpm db:rehearse <child-create migration> --check <this file>.
-- Two sessions need committed fixture rows. Run in a rehearsal cluster or a current-schema test clone.
\set ON_ERROR_STOP on
DO $$
BEGIN
	IF NOT (current_setting('listen_addresses') = '' AND
		current_setting('unix_socket_directories') LIKE '%/buildos-rehearsal-%/socket')
		AND current_database() !~ '^buildos_contract_[0-9a-f]{12}_[0-9]+$' THEN
		RAISE EXCEPTION 'This concurrency test requires a disposable BuildOS test database';
	END IF;
END $$;

CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
SET search_path = public, extensions;
SELECT rolbypassrls AS had_bypass FROM pg_roles WHERE rolname = 'service_role' \gset
ALTER ROLE service_role BYPASSRLS;
SELECT gen_random_uuid() AS hub, gen_random_uuid() AS new_hub, gen_random_uuid() AS child,
	gen_random_uuid() AS owner, gen_random_uuid() AS writer, gen_random_uuid() AS doc,
	gen_random_uuid() AS task \gset

BEGIN;
INSERT INTO onto_actors(id, kind, name) VALUES
	(:'owner', 'agent', 'Rehearsal owner'), (:'writer', 'agent', 'Rehearsal editor');
INSERT INTO onto_projects(id, name, type_key, created_by, state_key) VALUES
	(:'hub', 'Original parent', 'project.default', :'owner', 'active'),
	(:'new_hub', 'Second parent', 'project.default', :'owner', 'active'),
	(:'child', 'Nested project', 'project.default', :'owner', 'active');
SELECT set_config('buildos.project_hierarchy_write', 'on', true);
UPDATE onto_projects SET parent_project_id = :'hub' WHERE id = :'child';
INSERT INTO onto_project_members(project_id, actor_id, role_key, access) VALUES
	(:'hub', :'writer', 'viewer', 'read'), (:'new_hub', :'writer', 'viewer', 'read'),
	(:'child', :'writer', 'editor', 'write');
COMMIT;

SELECT dblink_connect('child_writer', format('host=%L port=%s dbname=%L user=%L',
	current_setting('unix_socket_directories'), current_setting('port'), current_database(), current_user));
SELECT pid AS writer_pid FROM dblink('child_writer','SELECT pg_backend_pid()') AS r(pid integer) \gset
SELECT dblink_exec('child_writer', 'SET ROLE service_role');
SELECT dblink_exec('child_writer', 'SET request.jwt.claims = ''{"role":"service_role"}''');
SELECT dblink_exec('child_writer', 'SET statement_timeout = ''10s''');

CREATE FUNCTION pg_temp.require(ok boolean, message text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
	IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION '%', message; END IF;
END $$;

-- Wait for the actual lock conflict. No elapsed delay counts as proof of ordering.
CREATE FUNCTION pg_temp.await_blocked_writer(pid integer) RETURNS void LANGUAGE plpgsql AS $$
DECLARE deadline timestamptz := clock_timestamp() + interval '5 seconds';
BEGIN
	WHILE NOT (pg_backend_pid() = ANY(pg_blocking_pids(pid))) LOOP
		IF clock_timestamp() >= deadline OR dblink_is_busy('child_writer') = 0 THEN
			RAISE EXCEPTION 'Child write did not wait for the competing transaction';
		END IF;
		PERFORM pg_sleep(0.01);
	END LOOP;
END $$;

CREATE FUNCTION pg_temp.expect_changed_access() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
	BEGIN
		PERFORM result FROM dblink_get_result('child_writer') AS r(result jsonb);
		RAISE EXCEPTION 'A write was accepted using a stale parent or permission';
	EXCEPTION WHEN insufficient_privilege THEN
		IF SQLERRM <> 'chat_subproject_access_changed' THEN RAISE; END IF;
	END;
	-- libpq supplies an empty final result before this connection can start another query.
	PERFORM result FROM dblink_get_result('child_writer') AS r(result jsonb);
END $$;

SELECT format('SELECT public.onto_chat_create_subproject_task(%L,%L,%L,false,NULL,NULL,%L,%L)',
	:'hub', jsonb_build_object('id', :'task'::text, 'project_id', :'child'::text, 'created_by', :'writer'::text,
		'title','Contact Rod','type_key','task.default'),
	jsonb_build_object('references','[]'::jsonb,'semantic','[]'::jsonb,'projectEdges','[]'::jsonb,
		'childContainment','[]'::jsonb,'entityContainment',jsonb_build_object('type','containment',
			'child',jsonb_build_object('kind','task','id',:'task'::text),
			'expectedEdges',NULL,'desiredEdges','[]'::jsonb)), 'manual', :'task') AS task_sql \gset

CREATE FUNCTION pg_temp.document_call(hub uuid, child uuid, actor uuid, doc uuid)
RETURNS text LANGUAGE sql AS $$
	SELECT format('SELECT public.onto_chat_create_subproject_document(%L,%L,NULL,1,%L,%L)',
		hub, jsonb_build_object('id',doc,'project_id',child,'created_by',actor,'title','Rod video',
			'type_key','document.default','state_key','draft','props','{}'::jsonb),
		jsonb_build_object('version',2,'root',jsonb_build_array(jsonb_build_object('id',doc,'order',0))), '[]');
$$;
SELECT pg_temp.document_call(:'hub', :'child', :'writer', :'doc') AS old_doc_sql,
	pg_temp.document_call(:'new_hub', :'child', :'writer', :'doc') AS new_doc_sql \gset

-- A normal authorized task call works with these exact inputs. Roll back the control.
BEGIN;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims = '{"role":"service_role"}';
:task_sql \gset control_
ROLLBACK;

-- The child stays in the same parent, but the editor becomes a viewer while the task is in flight.
BEGIN;
UPDATE onto_project_members SET access = 'read' WHERE project_id = :'child' AND actor_id = :'writer';
SELECT dblink_send_query('child_writer', :'task_sql');
SELECT pg_temp.await_blocked_writer(:writer_pid);
COMMIT;
SELECT pg_temp.expect_changed_access();
SELECT pg_temp.require(NOT EXISTS(SELECT 1 FROM onto_tasks WHERE id = :'task'), 'Revoked task was saved');
UPDATE onto_project_members SET access = 'write' WHERE project_id = :'child' AND actor_id = :'writer';

-- Actor retains access to all three projects. Only the child's parent changes.
BEGIN;
SELECT set_config('buildos.project_hierarchy_write', 'on', true);
UPDATE onto_projects SET parent_project_id = :'new_hub' WHERE id = :'child';
SELECT dblink_send_query('child_writer', :'old_doc_sql');
SELECT pg_temp.await_blocked_writer(:writer_pid);
COMMIT;
SELECT pg_temp.expect_changed_access();
SELECT pg_temp.require(NOT EXISTS(SELECT 1 FROM onto_documents WHERE id = :'doc'), 'Former parent saved the document');

-- Two deliveries of the same create overlap in the new parent. Exactly one changes the tree.
BEGIN;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims = '{"role":"service_role"}';
:new_doc_sql \gset first_
RESET ROLE; -- keep the write transaction open while the test observer uses dblink
SELECT dblink_send_query('child_writer', :'new_doc_sql');
SELECT pg_temp.await_blocked_writer(:writer_pid);
COMMIT;
SELECT result AS replay FROM dblink_get_result('child_writer') AS r(result jsonb) \gset
SELECT pg_temp.require(
	(:'first_onto_chat_create_subproject_document'::jsonb->>'replayed')::boolean IS FALSE
	AND (:'replay'::jsonb->>'replayed')::boolean IS TRUE
	AND :'replay'::jsonb#>>'{document,id}' = :'doc'
	AND :'replay'::jsonb#>>'{document,project_id}' = :'child', 'Expected a fresh create and a replay of the same child document');
SELECT pg_temp.require((SELECT doc_structure->>'version' = '2' AND jsonb_array_length(doc_structure->'root') = 1
	AND doc_structure#>>'{root,0,id}' = :'doc' FROM onto_projects WHERE id = :'child'), 'Duplicate or misplaced tree entry');
SELECT pg_temp.require((SELECT count(*) = 1 FROM onto_project_structure_history WHERE project_id = :'child'), 'Duplicate document tree history');
SELECT pg_temp.require((SELECT count(*) = 1 FROM onto_documents WHERE project_id IN (:'hub', :'new_hub', :'child'))
	AND (SELECT project_id = :'child' FROM onto_documents WHERE id = :'doc'), 'Unexpected project placement');
SELECT dblink_disconnect('child_writer');
BEGIN;
DELETE FROM onto_projects WHERE id = :'child';
DELETE FROM onto_projects WHERE id IN (:'hub', :'new_hub');
DELETE FROM onto_actors WHERE id IN (:'writer', :'owner');
COMMIT;
\if :had_bypass
\else
ALTER ROLE service_role NOBYPASSRLS;
\endif
