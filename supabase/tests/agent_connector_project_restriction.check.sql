-- supabase/tests/agent_connector_project_restriction.check.sql
\set ON_ERROR_STOP on
BEGIN;
ALTER ROLE service_role BYPASSRLS;
DO $$
DECLARE
    owner_id uuid := gen_random_uuid(); actor uuid; project uuid := gen_random_uuid(); sibling uuid := gen_random_uuid();
    key_id uuid := gen_random_uuid(); oauth_id uuid := gen_random_uuid();
    actions uuid := gen_random_uuid(); lookup_grant uuid := gen_random_uuid();
    caller uuid; boundary uuid;
BEGIN
    INSERT INTO auth.users(id,email) VALUES(owner_id,'restriction-owner@example.test');
    INSERT INTO public.users(id,email) VALUES(owner_id,'restriction-owner@example.test') ON CONFLICT DO NOTHING;
    actor := public.ensure_actor_for_user(owner_id);
    INSERT INTO public.onto_projects(id,name,type_key,state_key,created_by) VALUES
        (project,'Switch then restrict','project.default','active',actor), (sibling,'Keep access','project.default','active',actor);
    INSERT INTO public.external_agent_callers(id,user_id,provider,caller_key,token_prefix,token_hash,status,project_scope_mode,policy) VALUES
        (key_id,owner_id,'test','key','fixture','fixture-key','trusted','selected','{"scope_mode":"read_write"}'),
        (oauth_id,owner_id,'test','oauth:fixture','oauth','fixture-oauth','trusted','selected','{"scope_mode":"read_write"}');
    INSERT INTO public.agent_oauth_clients(client_id,client_name) VALUES('restriction-fixture','Fixture');
    INSERT INTO public.agent_oauth_grants(id,user_id,client_id,external_agent_caller_id,resource,scope,scope_mode,project_scope_mode)
    VALUES (actions,owner_id,'restriction-fixture',oauth_id,'https://example.test/actions','buildos.read buildos.write','read_write','selected');
    INSERT INTO public.external_agent_project_permissions(user_id,external_agent_caller_id,agent_oauth_grant_id,project_id,access_mode)
    VALUES (owner_id,key_id,NULL,project,'read_only'),(owner_id,oauth_id,actions,project,'read_only');
    PERFORM public.update_agent_connector_permissions(owner_id,key_id,NULL);
    PERFORM public.update_agent_connector_permissions(owner_id,oauth_id,NULL);
    IF (SELECT count(*) FROM public.external_agent_project_permissions WHERE project_id=project AND revoked_at IS NULL AND access_mode='read_only') <> 2 THEN
        RAISE EXCEPTION 'Switching to all standard removed a read-only ceiling';
    END IF;

    -- A separate selected-project authorization on the same legacy caller stays explicit.
    INSERT INTO public.agent_oauth_grants(id,user_id,client_id,external_agent_caller_id,resource,scope,scope_mode,project_scope_mode,allowed_project_ids)
    VALUES (lookup_grant,owner_id,'restriction-fixture',oauth_id,'https://example.test/search','buildos.read','read_only','selected',jsonb_build_array(project));
    INSERT INTO public.external_agent_project_permissions(user_id,external_agent_caller_id,agent_oauth_grant_id,project_id,access_mode)
    VALUES (owner_id,oauth_id,lookup_grant,project,'read_only');
    INSERT INTO public.agent_permission_grants(user_id,caller_id,grant_id,project_id,capability,epoch)
    VALUES (owner_id,key_id,NULL,sibling,'task.edit.v1',1),(owner_id,oauth_id,actions,sibling,'task.edit.v1',1),
           (owner_id,oauth_id,actions,project,'task.edit.v1',1);

    PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated')::text,true);
    SET LOCAL ROLE authenticated;
    UPDATE public.onto_projects SET external_agent_access='restricted' WHERE id=project;
    IF NOT FOUND THEN RAISE EXCEPTION 'The signed-in owner could not restrict the project'; END IF;
    RESET ROLE;
    IF EXISTS (SELECT FROM public.external_agent_project_permissions WHERE project_id=project AND revoked_at IS NULL
               AND agent_oauth_grant_id IS DISTINCT FROM lookup_grant)
       OR (SELECT policy->'allowed_project_ids' FROM public.external_agent_callers WHERE id=key_id) <> '[]'::jsonb
       OR (SELECT allowed_project_ids FROM public.agent_oauth_grants WHERE id=actions) <> '[]'::jsonb
       OR NOT EXISTS (SELECT FROM public.external_agent_project_permissions WHERE agent_oauth_grant_id=lookup_grant AND revoked_at IS NULL)
       OR NOT ((SELECT policy->'allowed_project_ids' FROM public.external_agent_callers WHERE id=oauth_id) ? project::text) THEN
        RAISE EXCEPTION 'Restriction did not remove exactly the all-standard authorizations and update their mirrors';
    END IF;
    IF (SELECT count(*) FROM public.agent_permission_grants WHERE project_id=sibling AND revoked_at IS NULL) <> 2 OR
       EXISTS (SELECT FROM public.agent_permission_grants WHERE project_id=project AND revoked_at IS NULL) THEN
        RAISE EXCEPTION 'Restricting one project canceled unrelated scoped permissions or left its own active';
    END IF;

    INSERT INTO public.agent_permission_feature(id,enabled) VALUES(true,true)
    ON CONFLICT(id) DO UPDATE SET enabled=true;
    FOR caller,boundary IN VALUES (key_id,NULL::uuid),(oauth_id,actions) LOOP
        BEGIN
            PERFORM public.lock_agent_permission_authority(caller,boundary,project);
            RAISE EXCEPTION 'The old authorization still sees the restricted project';
        EXCEPTION WHEN raise_exception THEN
            IF SQLERRM <> 'Project is outside connector access' THEN RAISE; END IF;
        END;
        INSERT INTO public.external_agent_project_permissions(user_id,external_agent_caller_id,agent_oauth_grant_id,project_id,access_mode)
        VALUES(owner_id,caller,boundary,project,'read_only');
        PERFORM public.lock_agent_permission_authority(caller,boundary,project);
    END LOOP;
    UPDATE public.onto_projects SET external_agent_access='restricted' WHERE id=project;
    PERFORM public.lock_agent_permission_authority(oauth_id,actions,project);
END;
$$;
ROLLBACK;
