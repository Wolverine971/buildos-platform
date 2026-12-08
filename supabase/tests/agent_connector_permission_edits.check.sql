-- supabase/tests/agent_connector_permission_edits.check.sql
-- Project-only changes, full edits and failed edits through the server's actual RPC.
\set ON_ERROR_STOP on
BEGIN;
ALTER ROLE service_role BYPASSRLS;
DO $$
DECLARE
    uid uuid := gen_random_uuid(); actor uuid; conn uuid := gen_random_uuid();
    standard uuid := gen_random_uuid(); restricted uuid := gen_random_uuid();
    teammate uuid := gen_random_uuid(); shared uuid := gen_random_uuid(); later uuid := gen_random_uuid();
    first_grant uuid := gen_random_uuid(); second_grant uuid := gen_random_uuid();
    result jsonb; policy jsonb; before_failure jsonb;
BEGIN
    IF has_function_privilege('authenticated','public.update_agent_connector_permissions(uuid,uuid,jsonb)','execute') OR
        has_function_privilege('anon','public.update_agent_connector_permissions(uuid,uuid,jsonb)','execute') THEN
        RAISE EXCEPTION 'A browser role can change connector permissions directly';
    END IF;
    INSERT INTO auth.users(id,email) VALUES(uid,'connector-edits@example.test'), (teammate,'connector-teammate@example.test');
    INSERT INTO public.users(id,email) VALUES(uid,'connector-edits@example.test'), (teammate,'connector-teammate@example.test') ON CONFLICT DO NOTHING;
    actor := public.ensure_actor_for_user(uid);
    INSERT INTO public.onto_projects(id, name, type_key, created_by, state_key, external_agent_access) VALUES
        (standard, 'Launch', 'project.default', actor, 'active', 'standard'),
        (restricted, 'Private', 'project.default', actor, 'active', 'restricted'),
        (shared, 'Team', 'project.default', public.ensure_actor_for_user(teammate), 'active', 'standard');
    INSERT INTO public.external_agent_callers(id,user_id,provider,caller_key,token_hash,token_prefix,status,project_scope_mode,policy)
    VALUES(conn,uid,'test','test:edits','fixture-hash','fixture','trusted','selected','{"scope_mode":"read_write","allowed_ops":["onto.task.create"]}');
    INSERT INTO public.external_agent_project_permissions(user_id,external_agent_caller_id,project_id,access_mode)
    VALUES(uid,conn,standard,'read_write'), (uid,conn,shared,'read_only');
    SET LOCAL ROLE service_role;
    IF public.update_agent_connector_permissions(teammate,conn,NULL)->>'status' <> 'not_found' THEN RAISE EXCEPTION 'Owner binding failed'; END IF;
    result := public.update_agent_connector_permissions(uid,conn,NULL);
    IF result->>'status' <> 'saved' OR (result->'caller') ? 'token_hash' OR
        result#>>'{caller,project_scope_mode}' <> 'all_unrestricted' OR
        result#>'{caller,policy,allowed_ops}' <> '["onto.task.create"]'::jsonb OR
        result#>'{caller,policy,allowed_project_ids}' <> jsonb_build_array(shared) OR
        EXISTS (SELECT FROM public.external_agent_project_permissions WHERE external_agent_caller_id=conn AND revoked_at IS NULL AND project_id <> shared) OR
        NOT EXISTS (SELECT FROM public.external_agent_project_permissions WHERE external_agent_caller_id=conn AND revoked_at IS NULL AND project_id=shared AND access_mode='read_only') THEN
        RAISE EXCEPTION 'The static project switch changed permissions beyond standard project selection';
    END IF;

    -- Two active legacy authorizations on one caller have different operation ceilings and exceptions.
    UPDATE public.external_agent_callers SET metadata='{"auth_scheme":"oauth"}' WHERE id=conn;
    INSERT INTO public.agent_oauth_clients(client_id,client_name,redirect_uris) VALUES('fixture-edits','Fixture','["https://example.test/callback"]');
    INSERT INTO public.agent_oauth_grants(id,user_id,client_id,external_agent_caller_id,resource,scope,scope_mode,allowed_ops,project_scope_mode)
    VALUES(first_grant,uid,'fixture-edits',conn,'https://example.test/mcp','buildos.read buildos.write','read_write','[]','selected'),
          (second_grant,uid,'fixture-edits',conn,'https://example.test/lookup','buildos.read offline_access','read_only','["onto.project.get"]','selected');
    INSERT INTO public.external_agent_project_permissions(user_id,external_agent_caller_id,agent_oauth_grant_id,project_id,access_mode)
    VALUES(uid,conn,first_grant,standard,'read_only'), (uid,conn,first_grant,restricted,'read_write'), (uid,conn,second_grant,shared,'read_only');
    result := public.update_agent_connector_permissions(uid,conn,NULL);
    IF result->>'status' <> 'saved' OR
        NOT EXISTS(SELECT FROM public.agent_oauth_grants WHERE id=first_grant AND scope='buildos.read buildos.write' AND allowed_ops='[]' AND project_scope_mode='all_unrestricted' AND allowed_project_ids @> jsonb_build_array(standard,restricted) AND jsonb_array_length(allowed_project_ids)=2) OR
        NOT EXISTS(SELECT FROM public.agent_oauth_grants WHERE id=second_grant AND scope='buildos.read offline_access' AND allowed_ops='["onto.project.get"]' AND allowed_project_ids=jsonb_build_array(shared)) OR
        NOT EXISTS(SELECT FROM public.external_agent_project_permissions WHERE project_id=standard AND agent_oauth_grant_id=first_grant AND access_mode='read_only' AND revoked_at IS NULL) THEN
        RAISE EXCEPTION 'Switching project selection widened an authorization';
    END IF;
    policy := jsonb_build_object('scope_mode','read_write','project_scope_mode','selected','allowed_project_ids',jsonb_build_array(restricted),'allowed_ops','["onto.project.get"]'::jsonb);
    IF public.update_agent_connector_permissions(uid,conn,policy)->>'status' <> 'write_consent_required' THEN RAISE EXCEPTION 'Write consent was lost'; END IF;
    policy := policy || '{"scope_mode":"read_only"}';
    result := public.update_agent_connector_permissions(uid,conn,policy);
    IF result->>'status' <> 'saved' OR
        NOT EXISTS(SELECT FROM public.agent_oauth_grants WHERE id=first_grant AND scope='buildos.read' AND scope_mode='read_only') OR
        NOT EXISTS(SELECT FROM public.agent_oauth_grants WHERE id=second_grant AND scope='buildos.read offline_access') OR
        (SELECT count(*) FROM public.external_agent_project_permissions WHERE agent_oauth_grant_id IN (first_grant,second_grant) AND revoked_at IS NULL AND project_id=restricted AND access_mode='read_only') <> 2 THEN
        RAISE EXCEPTION 'Saving settings did not preserve offline consent and project selection';
    END IF;
    UPDATE public.agent_oauth_grants SET scope='buildos.write', scope_mode='read_write' WHERE id=first_grant;
    IF public.update_agent_connector_permissions(uid,conn,policy)->>'status' <> 'read_consent_required' THEN RAISE EXCEPTION 'A write-only grant needs fresh consent to request read'; END IF;
    UPDATE public.agent_oauth_grants SET scope='buildos.read', scope_mode='read_only' WHERE id=first_grant;
    SELECT jsonb_agg(to_jsonb(p) ORDER BY id) INTO before_failure FROM public.external_agent_project_permissions p WHERE external_agent_caller_id=conn;
    BEGIN
        PERFORM public.update_agent_connector_permissions(uid,conn,policy || jsonb_build_object('allowed_project_ids',jsonb_build_array(later)));
        RAISE EXCEPTION 'Expected the missing project to reject the edit';
    EXCEPTION WHEN foreign_key_violation THEN NULL;
    END;
    IF (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM public.external_agent_project_permissions p WHERE external_agent_caller_id=conn) IS DISTINCT FROM before_failure OR
        (SELECT c.policy FROM public.external_agent_callers c WHERE c.id=conn) IS DISTINCT FROM policy THEN
        RAISE EXCEPTION 'A failed settings save damaged an existing project grant';
    END IF;
END;
$$;
ROLLBACK;
