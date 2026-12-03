-- supabase/tests/oauth_revocation.check.sql
\set ON_ERROR_STOP on
BEGIN;
-- The disposable cluster creates role names without the hosted role attributes.
-- Reproduce the service role used by PostgREST for this rolled-back fixture.
ALTER ROLE service_role BYPASSRLS;
CREATE FUNCTION pg_temp.reject_refresh_revocation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF current_setting('test.reject_revoke', true) = 'yes' THEN
        RAISE EXCEPTION 'simulated write failure';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER reject_refresh_revocation BEFORE UPDATE ON public.agent_oauth_refresh_tokens
FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_refresh_revocation();
DO $$
DECLARE
    person uuid := gen_random_uuid();
    caller uuid := gen_random_uuid();
    grant_id_to_check uuid := gen_random_uuid();
    next_grant uuid := gen_random_uuid();
BEGIN
    INSERT INTO auth.users(id,email) VALUES (person,'revoke-fixture@example.test');
    INSERT INTO public.users(id,email) VALUES (person,'revoke-fixture@example.test') ON CONFLICT DO NOTHING;
    INSERT INTO public.external_agent_callers(id,user_id,provider,caller_key,token_prefix,token_hash,status)
    VALUES(caller,person,'test','revoke-test','test','fixture-hash','trusted');
    INSERT INTO public.agent_oauth_clients(client_id,client_name,redirect_uris,client_type,client_secret_hash)
    VALUES('revoke-client','Fixture','["https://fixture.example.test"]','confidential','fixture-secret-hash');
    INSERT INTO public.agent_oauth_grants(id,user_id,client_id,external_agent_caller_id,resource,scope)
    VALUES(grant_id_to_check,person,'revoke-client',caller,'fixture','buildos.read');
    INSERT INTO public.agent_oauth_access_tokens(grant_id,client_id,user_id,external_agent_caller_id,token_hash,token_prefix,resource,scope,expires_at)
    VALUES(grant_id_to_check,'revoke-client',person,caller,'access-hash','fixture','fixture','buildos.read',now()+interval '1 hour');
    INSERT INTO public.agent_oauth_refresh_tokens(grant_id,client_id,user_id,external_agent_caller_id,token_hash,token_prefix,resource,scope,expires_at)
    VALUES(grant_id_to_check,'revoke-client',person,caller,'refresh-hash','fixture','fixture','buildos.read',now()+interval '1 day');
    SET LOCAL ROLE service_role;
    PERFORM public.revoke_agent_oauth_credential('access-hash');
    PERFORM public.revoke_agent_oauth_credential('refresh-hash','different-client');
    IF (SELECT status FROM public.agent_oauth_grants WHERE id = grant_id_to_check) IS DISTINCT FROM 'active' THEN
        RAISE EXCEPTION 'unauthenticated or unrelated client revoked a confidential grant';
    END IF;
    PERFORM set_config('test.reject_revoke', 'yes', true);
    BEGIN
        PERFORM public.revoke_agent_oauth_credential('refresh-hash','revoke-client');
        RAISE EXCEPTION 'expected write failure';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'simulated write failure' THEN RAISE; END IF;
    END;
    IF (SELECT status FROM public.agent_oauth_grants WHERE id = grant_id_to_check) IS DISTINCT FROM 'active'
       OR EXISTS (SELECT FROM public.agent_oauth_access_tokens WHERE grant_id = grant_id_to_check AND revoked_at IS NOT NULL) THEN
        RAISE EXCEPTION 'partially revoked after failure';
    END IF;
    PERFORM set_config('test.reject_revoke', 'no', true);
    PERFORM public.revoke_agent_oauth_credential('refresh-hash','revoke-client');
    IF (SELECT status FROM public.agent_oauth_grants WHERE id = grant_id_to_check) IS DISTINCT FROM 'revoked'
       OR EXISTS (SELECT FROM public.agent_oauth_access_tokens WHERE grant_id = grant_id_to_check AND revoked_at IS NULL)
       OR EXISTS (SELECT FROM public.agent_oauth_refresh_tokens WHERE grant_id = grant_id_to_check AND revoked_at IS NULL) THEN
        RAISE EXCEPTION 'revocation failed to invalidate the full grant';
    END IF;
    UPDATE public.external_agent_callers SET status = 'trusted' WHERE id = caller;
    INSERT INTO public.agent_oauth_grants(id,user_id, client_id, external_agent_caller_id, resource, scope)
    VALUES(next_grant,person,'revoke-client',caller,'fixture','buildos.read');
    PERFORM public.revoke_agent_oauth_credential('access-hash','revoke-client');
    IF (SELECT status FROM public.external_agent_callers WHERE id = caller) IS DISTINCT FROM 'trusted' THEN
        RAISE EXCEPTION 'old disconnect disabled a new authorization';
    END IF;
    UPDATE public.agent_oauth_clients SET client_type = 'public', client_secret_hash = NULL WHERE client_id = 'revoke-client';
    INSERT INTO public.agent_oauth_access_tokens(grant_id,client_id,user_id,external_agent_caller_id,token_hash,token_prefix,resource,scope,expires_at)
    VALUES(next_grant,'revoke-client',person,caller,'public-hash','fixture','fixture','buildos.read',now()+interval '1 hour');
    PERFORM public.revoke_agent_oauth_credential('public-hash');
    IF (SELECT status FROM public.agent_oauth_grants WHERE id = next_grant) IS DISTINCT FROM 'revoked' THEN
        RAISE EXCEPTION 'public client could not disconnect its own token';
    END IF;
END $$;
ROLLBACK;
