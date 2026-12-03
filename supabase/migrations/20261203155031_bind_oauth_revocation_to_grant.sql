-- The web service authenticates identified clients. Token-only disconnects are
-- supported for public clients. The grant and its credentials change together.
CREATE FUNCTION public.revoke_agent_oauth_credential(p_token_hash text, p_client_id text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
    token_grant uuid;
    token_caller uuid;
    token_client text;
BEGIN
    SELECT grant_id, external_agent_caller_id, client_id INTO token_grant, token_caller, token_client
    FROM public.agent_oauth_access_tokens WHERE token_hash = p_token_hash;
    IF NOT FOUND THEN
        SELECT grant_id, external_agent_caller_id, client_id INTO token_grant, token_caller, token_client
        FROM public.agent_oauth_refresh_tokens WHERE token_hash = p_token_hash;
    END IF;
    IF token_grant IS NULL THEN RETURN; END IF;
    IF p_client_id IS NULL THEN
        IF NOT EXISTS (SELECT FROM public.agent_oauth_clients WHERE client_id = token_client
                       AND client_type = 'public' AND client_secret_hash IS NULL) THEN RETURN; END IF;
    ELSIF p_client_id <> token_client THEN
        RETURN;
    END IF;

    -- Match the credential exchange lock order. Replaying a disconnect for an
    -- old grant must leave a later authorization on the same caller usable.
    PERFORM 1 FROM public.external_agent_callers WHERE id = token_caller FOR UPDATE;
    UPDATE public.agent_oauth_grants SET status = 'revoked'
    WHERE id = token_grant AND client_id = token_client AND status = 'active'
      AND external_agent_caller_id = token_caller;
    IF NOT FOUND THEN RETURN; END IF;
    UPDATE public.agent_oauth_access_tokens SET revoked_at = now()
    WHERE grant_id = token_grant AND revoked_at IS NULL;
    UPDATE public.agent_oauth_refresh_tokens SET revoked_at = now()
    WHERE grant_id = token_grant AND revoked_at IS NULL;
    UPDATE public.external_agent_callers SET status = 'revoked' WHERE id = token_caller
      AND NOT EXISTS (SELECT FROM public.agent_oauth_grants
                      WHERE external_agent_caller_id = token_caller AND status = 'active');
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_agent_oauth_credential(text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_agent_oauth_credential(text,text) TO service_role;
