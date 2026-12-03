-- One serialized, bounded window per real account, shared by every reporting client.
CREATE TABLE private.password_failure_windows (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    failed_at timestamptz[] NOT NULL DEFAULT '{}'
);
ALTER TABLE private.password_failure_windows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.password_failure_windows FROM PUBLIC, anon, authenticated;

-- Pro uses the BuildOS server as the event source. For a provider-wide hook
-- on an eligible plan, switch both entry points together after installing it.
CREATE TABLE private.password_failure_source (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    use_auth_hook boolean NOT NULL DEFAULT false
);
ALTER TABLE private.password_failure_source ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.password_failure_source FROM PUBLIC, anon, authenticated;
INSERT INTO private.password_failure_source DEFAULT VALUES;

CREATE FUNCTION private.record_password_failure(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
    attempts timestamptz[];
    observed_at timestamptz;
BEGIN
    INSERT INTO private.password_failure_windows(user_id) VALUES (p_user_id)
    ON CONFLICT (user_id) DO NOTHING;
    SELECT failed_at INTO STRICT attempts FROM private.password_failure_windows
    WHERE user_id = p_user_id FOR UPDATE;
    observed_at := clock_timestamp();
    SELECT ARRAY(SELECT t FROM unnest(attempts) AS t
                 WHERE t >= observed_at - interval '15 minutes' ORDER BY t DESC) INTO attempts;
    IF cardinality(attempts) = 9 THEN
        INSERT INTO public.security_events
            (created_at, event_type, category, outcome, severity, actor_type, target_type, target_id, reason)
        VALUES
            (observed_at, 'auth.password.repeated_failures', 'detection', 'info', 'high',
             'anonymous', 'user', p_user_id::text, '10 failed password attempts in 15 minutes');
    END IF;
    UPDATE private.password_failure_windows SET failed_at = array_prepend(observed_at, attempts[1:9])
    WHERE user_id = p_user_id;
END;
$$;
REVOKE ALL ON FUNCTION private.record_password_failure(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- A server that received invalid_credentials from Auth supplies the submitted email.
-- The RPC discloses neither whether the account exists nor its flag status.
CREATE FUNCTION public.record_password_failure(p_email text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    account_id uuid;
BEGIN
    IF (SELECT use_auth_hook FROM private.password_failure_source WHERE singleton) THEN RETURN; END IF;
    SELECT id INTO account_id FROM auth.users
    WHERE instance_id = '00000000-0000-0000-0000-000000000000' AND aud = 'authenticated'
      AND lower(email) = lower(btrim(p_email)) AND NOT is_sso_user AND encrypted_password <> ''
    FOR KEY SHARE;
    IF account_id IS NOT NULL THEN
        PERFORM private.record_password_failure(account_id);
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.record_password_failure(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_password_failure(text) TO service_role;

CREATE FUNCTION public.hook_password_failure_flag(event jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    IF event->'valid' = 'false'::jsonb AND
       (SELECT use_auth_hook FROM private.password_failure_source WHERE singleton) THEN
        PERFORM private.record_password_failure((event->>'user_id')::uuid);
    END IF;
    RETURN jsonb_build_object('decision', 'continue');
END;
$$;
REVOKE ALL ON FUNCTION public.hook_password_failure_flag(jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hook_password_failure_flag(jsonb) TO supabase_auth_admin;
