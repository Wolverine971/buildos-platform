-- supabase/tests/connector_table_create_permission.check.sql
\set ON_ERROR_STOP on
BEGIN;
-- Match the hosted server credential in the disposable rehearsal; rolled back below.
ALTER ROLE service_role BYPASSRLS;
DO $$
DECLARE
	owner_id uuid := gen_random_uuid();
	conn uuid := gen_random_uuid();
	grant_id uuid := gen_random_uuid();
	proj uuid := gen_random_uuid();
	other_ops jsonb := '["onto.edge.link"]';
	key_policy jsonb := jsonb_build_object('scope_mode','read_write','allowed_ops',other_ops,'allowed_project_ids',jsonb_build_array(proj));
	snapshot jsonb;
	outcome text;
BEGIN
	IF has_function_privilege('anon','public.set_connector_table_create_permission(uuid,uuid,boolean,jsonb)','execute')
		OR has_function_privilege('authenticated','public.set_connector_table_create_permission(uuid,uuid,boolean,jsonb)','execute')
		OR NOT has_function_privilege('service_role','public.set_connector_table_create_permission(uuid,uuid,boolean,jsonb)','execute') THEN
		RAISE EXCEPTION 'Only the owner-authenticated server endpoint may perform this permission change';
	END IF;
	INSERT INTO auth.users(id,email) VALUES(owner_id,'table-grant@example.test');
	INSERT INTO public.users(id,email) VALUES(owner_id,'table-grant@example.test') ON CONFLICT DO NOTHING;
	INSERT INTO public.external_agent_callers(id,user_id,provider,caller_key,token_hash,token_prefix,policy)
	VALUES(conn,owner_id,'test','test:table','table-grant-test-hash','fixture',key_policy);

	IF public.set_connector_table_create_permission(gen_random_uuid(),conn,true,'[]') <> 'not_found' THEN
		RAISE EXCEPTION 'Owner binding failed';
	END IF;
	IF public.set_connector_table_create_permission(owner_id,conn,true,'[]') <> 'saved' THEN
		RAISE EXCEPTION 'Existing key could not opt in';
	END IF;
	SELECT policy INTO snapshot FROM public.external_agent_callers WHERE id=conn;
	IF snapshot IS DISTINCT FROM jsonb_set(key_policy,'{allowed_ops}',other_ops || '["onto.table.create"]'::jsonb) THEN
		RAISE EXCEPTION 'Existing key gained unrelated permissions';
	END IF;
	PERFORM public.set_connector_table_create_permission(owner_id,conn,false,'[]');
	IF NOT EXISTS (SELECT 1 FROM public.external_agent_callers WHERE id=conn AND policy=key_policy AND token_hash='table-grant-test-hash') THEN
		RAISE EXCEPTION 'Removing table creation changed the key or policy';
	END IF;

	UPDATE public.external_agent_callers SET metadata='{"auth_scheme":"oauth"}' WHERE id=conn;
	INSERT INTO public.agent_oauth_clients(client_id,client_name,redirect_uris)
	VALUES('table-grant-client','Fixture','["https://example.test/callback"]');
	INSERT INTO public.agent_oauth_grants(id,user_id,client_id,external_agent_caller_id,resource,scope,scope_mode,allowed_ops,allowed_project_ids)
	VALUES(grant_id,owner_id,'table-grant-client',conn,'https://build.example.test/mcp','buildos.read buildos.write','read_write',other_ops,jsonb_build_array(proj));
	SELECT to_jsonb(g) - 'updated_at' INTO snapshot FROM public.agent_oauth_grants g WHERE id=grant_id;
	SET LOCAL ROLE service_role;
	PERFORM public.set_connector_table_create_permission(owner_id,conn,true,'[]');
	PERFORM public.set_connector_table_create_permission(owner_id,conn,true,'[]');
	RESET ROLE;
	IF (SELECT to_jsonb(g) - 'updated_at' FROM public.agent_oauth_grants g WHERE id=grant_id)
		IS DISTINCT FROM jsonb_set(snapshot,'{allowed_ops}',other_ops || '["onto.table.create"]'::jsonb) THEN
		RAISE EXCEPTION 'Grant changed outside the single requested permission';
	END IF;
	PERFORM public.set_connector_table_create_permission(owner_id,conn,false,'[]');
	IF (SELECT to_jsonb(g) - 'updated_at' FROM public.agent_oauth_grants g WHERE id=grant_id) IS DISTINCT FROM snapshot THEN
		RAISE EXCEPTION 'Revocation did not restore original OAuth grant';
	END IF;
	UPDATE public.agent_oauth_grants SET scope='buildos.read', scope_mode='read_only' WHERE id=grant_id;
	outcome := public.set_connector_table_create_permission(owner_id,conn,true,'[]');
	IF outcome <> 'reconnect' OR EXISTS (SELECT 1 FROM public.agent_oauth_grants WHERE id=grant_id AND allowed_ops <> other_ops) THEN
		RAISE EXCEPTION 'Read-only OAuth grant must require reauthorization';
	END IF;
END;
$$;
ROLLBACK;
