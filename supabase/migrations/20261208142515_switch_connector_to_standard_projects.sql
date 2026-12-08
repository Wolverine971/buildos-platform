-- Change an existing connector's settings and project grants together. A null policy
-- is the one-click switch to all standard projects: it changes only project selection.
BEGIN;
CREATE FUNCTION public.update_agent_connector_permissions(
    p_user_id uuid, p_caller_id uuid, p_policy jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
    caller public.external_agent_callers%ROWTYPE;
    grant_row public.agent_oauth_grants%ROWTYPE;
    is_oauth boolean;
    active_grants uuid[];
    remaining_ids jsonb;
BEGIN
    SELECT * INTO caller FROM public.external_agent_callers
    WHERE id = p_caller_id AND user_id = p_user_id FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'not_found'); END IF;
    IF caller.status <> 'trusted' THEN RETURN jsonb_build_object('status', 'inactive'); END IF;
    is_oauth := coalesce(caller.metadata->>'auth_scheme' = 'oauth', false) OR caller.caller_key LIKE 'oauth:%';
    IF p_policy IS NOT NULL AND (
        (p_policy->>'scope_mode' IN ('read_only','read_write')) IS NOT TRUE OR
        (p_policy->>'project_scope_mode' IN ('selected','all_unrestricted')) IS NOT TRUE OR
        jsonb_typeof(p_policy->'allowed_project_ids') IS DISTINCT FROM 'array' OR
        jsonb_typeof(p_policy->'allowed_ops') IS DISTINCT FROM 'array'
    ) THEN RAISE EXCEPTION 'Invalid connector policy'; END IF;
    IF is_oauth THEN
        FOR grant_row IN SELECT * FROM public.agent_oauth_grants
            WHERE user_id = p_user_id AND external_agent_caller_id = caller.id AND status = 'active'
            ORDER BY id FOR UPDATE
        LOOP
            IF p_policy->>'scope_mode' = 'read_write' AND
                (grant_row.scope_mode <> 'read_write' OR NOT ('buildos.write' = ANY(string_to_array(grant_row.scope, ' '))))
            THEN RETURN jsonb_build_object('status', 'write_consent_required'); END IF;
            IF p_policy->>'scope_mode' = 'read_only' AND NOT ('buildos.read' = ANY(string_to_array(grant_row.scope, ' ')))
            THEN RETURN jsonb_build_object('status', 'read_consent_required'); END IF;
            active_grants := array_append(active_grants, grant_row.id);
        END LOOP;
        IF active_grants IS NULL THEN RETURN jsonb_build_object('status', 'no_active_grant'); END IF;
    END IF;

    IF p_policy IS NOT NULL THEN
        UPDATE public.external_agent_project_permissions SET revoked_at = now()
        WHERE external_agent_caller_id = caller.id AND revoked_at IS NULL
          AND (agent_oauth_grant_id = ANY(active_grants) OR (NOT is_oauth AND agent_oauth_grant_id IS NULL));
        INSERT INTO public.external_agent_project_permissions
            (user_id, external_agent_caller_id, agent_oauth_grant_id, project_id, access_mode, source, granted_by)
        SELECT p_user_id, caller.id, grant_id, project_id::uuid, p_policy->>'scope_mode', 'selected', p_user_id
        FROM jsonb_array_elements_text(p_policy->'allowed_project_ids') AS ids(project_id)
        CROSS JOIN unnest(coalesce(active_grants, ARRAY[NULL::uuid])) AS grants(grant_id);
        UPDATE public.agent_oauth_grants SET scope_mode = p_policy->>'scope_mode',
            scope = CASE WHEN p_policy->>'scope_mode' = 'read_only'
                THEN array_to_string(array_remove(string_to_array(scope, ' '), 'buildos.write'), ' ') ELSE scope END,
            allowed_ops = p_policy->'allowed_ops', allowed_project_ids = p_policy->'allowed_project_ids',
            project_scope_mode = p_policy->>'project_scope_mode'
        WHERE id = ANY(active_grants);
        UPDATE public.external_agent_callers SET policy = p_policy, project_scope_mode = p_policy->>'project_scope_mode'
        WHERE id = caller.id RETURNING * INTO caller;
    ELSE
        -- Drop only redundant owned standard grants. A read-only exception on a writable
        -- connection still limits inherited write access, so it must remain explicit.
        UPDATE public.external_agent_project_permissions perm SET revoked_at = now()
        FROM public.onto_projects project JOIN public.onto_actors owner ON owner.id = project.created_by
        WHERE perm.external_agent_caller_id = caller.id AND perm.revoked_at IS NULL
          AND perm.project_id = project.id AND project.external_agent_access = 'standard' AND owner.user_id = p_user_id
          AND (perm.agent_oauth_grant_id = ANY(active_grants) OR (NOT is_oauth AND perm.agent_oauth_grant_id IS NULL))
          AND (perm.access_mode = 'read_write' OR coalesce(
              (SELECT g.scope_mode FROM public.agent_oauth_grants g WHERE g.id = perm.agent_oauth_grant_id),
              caller.policy->>'scope_mode', 'read_only') = 'read_only');
        UPDATE public.agent_oauth_grants g SET project_scope_mode = 'all_unrestricted',
            allowed_project_ids = (SELECT coalesce(jsonb_agg(perm.project_id ORDER BY perm.project_id), '[]'::jsonb)
                FROM public.external_agent_project_permissions perm WHERE perm.agent_oauth_grant_id = g.id
                  AND perm.external_agent_caller_id = caller.id AND perm.revoked_at IS NULL)
        WHERE g.id = ANY(active_grants);
        SELECT coalesce(jsonb_agg(DISTINCT project_id ORDER BY project_id), '[]'::jsonb) INTO remaining_ids
        FROM public.external_agent_project_permissions WHERE external_agent_caller_id = caller.id AND revoked_at IS NULL
          AND (agent_oauth_grant_id = ANY(active_grants) OR (NOT is_oauth AND agent_oauth_grant_id IS NULL));
        UPDATE public.external_agent_callers SET project_scope_mode = 'all_unrestricted',
            policy = policy || jsonb_build_object('project_scope_mode', 'all_unrestricted', 'allowed_project_ids', remaining_ids)
        WHERE id = caller.id RETURNING * INTO caller;
    END IF;
    RETURN jsonb_build_object('status', 'saved', 'caller', to_jsonb(caller) - 'token_hash');
END;
$$;
REVOKE ALL ON FUNCTION public.update_agent_connector_permissions(uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_agent_connector_permissions(uuid,uuid,jsonb) TO service_role;
COMMIT;
