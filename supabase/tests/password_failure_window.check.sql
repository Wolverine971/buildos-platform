-- supabase/tests/password_failure_window.check.sql
\set ON_ERROR_STOP on
BEGIN;
DO $$
DECLARE
    account_id uuid := gen_random_uuid();
    other_id uuid := gen_random_uuid();
BEGIN
    INSERT INTO auth.users(id, instance_id, aud, email, encrypted_password) VALUES
        (account_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'Flag-Fixture@example.test', 'fixture'),
        (other_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'other-flag-fixture@example.test', 'fixture');
    IF has_function_privilege('anon', 'public.record_password_failure(text)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.record_password_failure(text)', 'EXECUTE')
       OR NOT has_function_privilege('service_role', 'public.record_password_failure(text)', 'EXECUTE') THEN
        RAISE EXCEPTION 'invalid account flag privileges';
    END IF;
    PERFORM public.record_password_failure('missing-account@example.test');
    PERFORM public.record_password_failure('other-flag-fixture@example.test');
    FOR i IN 1..9 LOOP
        PERFORM public.record_password_failure(' FLAG-FIXTURE@EXAMPLE.TEST ');
    END LOOP;
    IF EXISTS (SELECT FROM public.security_events WHERE event_type = 'auth.password.repeated_failures') THEN
        RAISE EXCEPTION 'flagged below the per-account threshold';
    END IF;
    UPDATE private.password_failure_windows SET failed_at[1] = clock_timestamp() - interval '16 minutes'
    WHERE user_id = account_id;
    PERFORM public.record_password_failure('flag-fixture@example.test');
    IF EXISTS (SELECT FROM public.security_events WHERE event_type = 'auth.password.repeated_failures') THEN
        RAISE EXCEPTION 'counted an expired attempt';
    END IF;
    FOR i IN 1..20 LOOP
        PERFORM public.record_password_failure('flag-fixture@example.test');
    END LOOP;
    IF (SELECT count(*) FROM public.security_events WHERE event_type = 'auth.password.repeated_failures'
        AND severity = 'high' AND target_id = account_id::text) <> 1 THEN
        RAISE EXCEPTION 'expected a single high-severity account flag';
    END IF;
    IF (SELECT cardinality(failed_at) FROM private.password_failure_windows WHERE user_id = account_id) <> 10 THEN
        RAISE EXCEPTION 'unbounded failure history';
    END IF;
    UPDATE private.password_failure_windows SET failed_at = '{}' WHERE user_id = account_id;
    FOR i IN 1..10 LOOP
        PERFORM public.record_password_failure('flag-fixture@example.test');
    END LOOP;
    IF (SELECT count(*) FROM public.security_events WHERE event_type = 'auth.password.repeated_failures'
        AND target_id = account_id::text) <> 2 THEN RAISE EXCEPTION 'new burst did not re-arm'; END IF;
    IF has_function_privilege('authenticated', 'public.hook_password_failure_flag(jsonb)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.hook_password_failure_flag(jsonb)', 'EXECUTE')
       OR NOT has_function_privilege('supabase_auth_admin', 'public.hook_password_failure_flag(jsonb)', 'EXECUTE') THEN
        RAISE EXCEPTION 'invalid provider hook privileges';
    END IF;
    UPDATE private.password_failure_source SET use_auth_hook = true;
    FOR i IN 1..8 LOOP
        PERFORM public.record_password_failure('other-flag-fixture@example.test');
        PERFORM public.hook_password_failure_flag(jsonb_build_object('user_id', other_id, 'valid', false));
    END LOOP;
    PERFORM public.hook_password_failure_flag(jsonb_build_object('user_id', other_id, 'valid', true));
    IF EXISTS (SELECT FROM public.security_events WHERE event_type = 'auth.password.repeated_failures'
        AND target_id = other_id::text) THEN RAISE EXCEPTION 'double counted hook or counted a success'; END IF;
    PERFORM public.hook_password_failure_flag(jsonb_build_object('user_id', other_id, 'valid', false));
    IF NOT EXISTS (SELECT FROM public.security_events WHERE event_type = 'auth.password.repeated_failures'
        AND target_id = other_id::text) THEN RAISE EXCEPTION 'provider-wide flag missing'; END IF;
END $$;
ROLLBACK;
