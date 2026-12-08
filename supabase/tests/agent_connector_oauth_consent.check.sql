-- supabase/tests/agent_connector_oauth_consent.check.sql
\set ON_ERROR_STOP on
BEGIN;
ALTER ROLE service_role BYPASSRLS;
DO $$
DECLARE
    uid uuid := gen_random_uuid(); project uuid := gen_random_uuid();
    metadata jsonb := '{"client_id":"consent-fixture","auth_scheme":"oauth","client_profile_id":"claude-browser","installation_name":"Fixture"}';
    policy jsonb := '{"scope_mode":"read_write","allowed_ops":["onto.task.create"],"project_scope_mode":"selected"}';
    code jsonb := jsonb_build_object('code_hash','consent-fixture-one','redirect_uri','https://example.test/return','code_challenge','fixture','expires_at',now()+interval '5 minutes');
    resource text := 'https://build.example.test/mcp';
    actions jsonb; lookup jsonb; issued jsonb; grant_id uuid; caller_id uuid;
BEGIN
    IF has_function_privilege('authenticated','public.approve_agent_oauth_consent(uuid,text,text,text,jsonb,jsonb,text,text,jsonb)','execute')
        OR has_function_privilege('anon','public.approve_agent_oauth_consent(uuid,text,text,text,jsonb,jsonb,text,text,jsonb)','execute') THEN
        RAISE EXCEPTION 'A browser role can issue OAuth codes';
    END IF;
    INSERT INTO auth.users(id,email) VALUES(uid,'consent-fixture@example.test');
    INSERT INTO public.users(id,email) VALUES(uid,'consent-fixture@example.test') ON CONFLICT DO NOTHING;
    INSERT INTO public.onto_projects(id,name,type_key,created_by,state_key) VALUES(project,'Fixture','project.default',public.ensure_actor_for_user(uid),'active');
    INSERT INTO public.agent_oauth_clients(client_id,client_name,redirect_uris) VALUES('consent-fixture','Fixture','["https://example.test/return"]');
    SET LOCAL ROLE service_role;
    policy := policy || jsonb_build_object('allowed_project_ids',jsonb_build_array(project));
    actions := public.approve_agent_oauth_consent(uid,'test','oauth:fixture','fixture-hash',metadata,policy,resource,'buildos.read buildos.write',code);
    grant_id := (actions#>>'{grant,id}')::uuid; caller_id := (actions#>>'{caller,id}')::uuid;
    IF NOT EXISTS(SELECT FROM public.agent_oauth_authorization_codes ac WHERE ac.grant_id = (actions#>>'{grant,id}')::uuid
        AND ac.external_agent_caller_id=caller_id AND ac.code_hash='consent-fixture-one' AND ac.policy_snapshot=policy AND ac.code_challenge_method='S256') OR
        NOT EXISTS(SELECT FROM public.external_agent_project_permissions p WHERE p.agent_oauth_grant_id=grant_id AND p.project_id=project AND revoked_at IS NULL) THEN
        RAISE EXCEPTION 'Approval did not issue a bound code and project permission';
    END IF;

    -- Force an error at the final write. Every previous consent update must roll back.
    BEGIN
        PERFORM public.approve_agent_oauth_consent(uid,'test','oauth:fixture','unused-hash',metadata,
            policy || '{"scope_mode":"read_only","allowed_ops":[],"allowed_project_ids":[]}',resource,'buildos.read',code);
        RAISE EXCEPTION 'Duplicate code should fail';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    IF NOT EXISTS(SELECT FROM public.agent_oauth_grants WHERE id=grant_id AND scope_mode='read_write') OR
        NOT EXISTS(SELECT FROM public.external_agent_callers c WHERE c.id=caller_id AND c.policy=(actions#>'{caller,policy}') AND token_hash='fixture-hash') OR
        NOT EXISTS(SELECT FROM public.external_agent_project_permissions p WHERE p.agent_oauth_grant_id=grant_id AND p.project_id=project AND revoked_at IS NULL) THEN
        RAISE EXCEPTION 'A failed reconnect changed the working connection';
    END IF;
    actions := public.approve_agent_oauth_consent(uid,'test','oauth:fixture','unused-hash',metadata,policy,resource,'buildos.read buildos.write',code || '{"code_hash":"consent-fixture-two"}');
    IF (actions#>>'{grant,id}')::uuid <> grant_id OR (actions#>>'{caller,id}')::uuid <> caller_id THEN RAISE EXCEPTION 'Reconnect created duplicate credentials'; END IF;
    lookup := public.approve_agent_oauth_consent(uid,'test','oauth:search:fixture','fixture-lookup-hash',metadata,
        policy || '{"scope_mode":"read_only","allowed_ops":[],"allowed_project_ids":[]}',resource || '?profile=chatgpt_data_app','buildos.read',code || '{"code_hash":"consent-lookup"}');
    IF (lookup#>>'{grant,id}')::uuid = grant_id OR (lookup#>>'{caller,id}')::uuid = caller_id OR
        NOT EXISTS(SELECT FROM public.agent_oauth_grants WHERE id=grant_id AND scope_mode='read_write') THEN RAISE EXCEPTION 'Lookup profile replaced action consent'; END IF;
    issued := public.exchange_agent_oauth_credential('code',
        (SELECT id FROM public.agent_oauth_authorization_codes WHERE code_hash='consent-fixture-two'),
        'consent-fixture', resource, 'fixture', 'https://example.test/return', NULL,
        '{"hash":"issued-consent-access","prefix":"fixture"}', '{"hash":"unused-consent-refresh","prefix":"fixture"}');
    IF issued IS DISTINCT FROM '{"scope":"buildos.read buildos.write","refresh":false}'::jsonb OR
        NOT EXISTS(SELECT FROM public.agent_oauth_access_tokens token WHERE token.token_hash='issued-consent-access'
            AND token.grant_id=(actions#>>'{grant,id}')::uuid AND token.external_agent_caller_id=caller_id) THEN
        RAISE EXCEPTION 'The issued consent code did not produce the intended access token';
    END IF;
END;
$$;
ROLLBACK;
