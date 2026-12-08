-- The browser may receive an authorization code only after the whole consent is saved.
-- Concurrent approvals for the same client reuse its caller and active grant.
BEGIN;
CREATE FUNCTION public.approve_agent_oauth_consent(
    p_user_id uuid, p_provider text, p_caller_key text, p_caller_hash text,
    p_metadata jsonb, p_policy jsonb, p_resource text, p_scope text, p_code jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
    caller public.external_agent_callers%ROWTYPE;
    approved public.agent_oauth_grants%ROWTYPE;
    client text := p_metadata->>'client_id';
    projects jsonb := nullif(p_policy->'allowed_project_ids','null'::jsonb);
BEGIN
    PERFORM 1 FROM public.agent_oauth_clients WHERE client_id = client AND status = 'active' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'inactive_oauth_client'; END IF;

    INSERT INTO public.external_agent_callers AS c
        (user_id, provider, caller_key, token_prefix, token_hash, status, project_scope_mode, policy, metadata)
    VALUES (p_user_id, p_provider, p_caller_key, 'oauth', p_caller_hash, 'trusted', p_policy->>'project_scope_mode', p_policy, p_metadata)
    ON CONFLICT (user_id, provider, caller_key) DO UPDATE
        SET status = 'trusted', project_scope_mode = EXCLUDED.project_scope_mode, policy = EXCLUDED.policy,
            metadata = coalesce(c.metadata, '{}'::jsonb) || EXCLUDED.metadata
        WHERE c.token_prefix = 'oauth'
    RETURNING * INTO caller;
    IF NOT FOUND THEN RAISE EXCEPTION 'oauth_caller_conflict'; END IF;

    INSERT INTO public.agent_oauth_grants
        (user_id, client_id, external_agent_caller_id, client_profile_id, resource, scope, scope_mode, allowed_ops, allowed_project_ids, project_scope_mode)
    VALUES (p_user_id, client, caller.id, p_metadata->>'client_profile_id', p_resource, p_scope,
        p_policy->>'scope_mode', p_policy->'allowed_ops', projects, p_policy->>'project_scope_mode')
    ON CONFLICT (user_id, client_id, resource) WHERE status = 'active' DO UPDATE
        SET external_agent_caller_id = EXCLUDED.external_agent_caller_id, client_profile_id = EXCLUDED.client_profile_id,
            scope = EXCLUDED.scope, scope_mode = EXCLUDED.scope_mode, allowed_ops = EXCLUDED.allowed_ops,
            allowed_project_ids = EXCLUDED.allowed_project_ids, project_scope_mode = EXCLUDED.project_scope_mode
    RETURNING * INTO approved;

    UPDATE public.external_agent_project_permissions SET revoked_at = now()
    WHERE external_agent_caller_id = caller.id AND agent_oauth_grant_id = approved.id AND revoked_at IS NULL;
    IF approved.project_scope_mode = 'selected' THEN
        INSERT INTO public.external_agent_project_permissions
            (user_id, external_agent_caller_id, agent_oauth_grant_id, project_id, access_mode, source, granted_by)
        SELECT p_user_id, caller.id, approved.id, pid::uuid, approved.scope_mode, 'selected', p_user_id
        FROM jsonb_array_elements_text(projects) AS ids(pid);
    END IF;
    INSERT INTO public.agent_oauth_authorization_codes
        (code_hash, client_id, user_id, grant_id, external_agent_caller_id, redirect_uri, resource,
         scope, policy_snapshot, code_challenge, code_challenge_method, expires_at)
    VALUES (p_code->>'code_hash', client, p_user_id, approved.id, caller.id, p_code->>'redirect_uri', p_resource,
        approved.scope, jsonb_build_object('scope_mode', approved.scope_mode, 'allowed_ops', approved.allowed_ops,
        'allowed_project_ids', approved.allowed_project_ids, 'project_scope_mode', approved.project_scope_mode),
        p_code->>'code_challenge', 'S256', (p_code->>'expires_at')::timestamptz);
    RETURN jsonb_build_object('caller', to_jsonb(caller) - 'token_hash', 'grant', to_jsonb(approved));
END;
$$;
REVOKE ALL ON FUNCTION public.approve_agent_oauth_consent(uuid,text,text,text,jsonb,jsonb,text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_agent_oauth_consent(uuid,text,text,text,jsonb,jsonb,text,text,jsonb) TO service_role;
COMMIT;
