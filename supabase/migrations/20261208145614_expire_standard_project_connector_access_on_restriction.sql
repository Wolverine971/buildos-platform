BEGIN;
SET LOCAL lock_timeout = '3s';

-- Project and permission-row triggers already invalidate requests and scoped rules for
-- this project. Removing its id from a compatibility mirror inside that trigger must
-- not cancel the connection's rules for unrelated projects. Direct edits still take
-- the existing invalidation path, as do nested changes to any other setting.
CREATE OR REPLACE TRIGGER invalidate_agent_permissions AFTER UPDATE ON public.external_agent_callers
FOR EACH ROW WHEN (
    pg_trigger_depth() = 0 OR
    (to_jsonb(OLD) - 'updated_at' #- '{policy,allowed_project_ids}') IS DISTINCT FROM
    (to_jsonb(NEW) - 'updated_at' #- '{policy,allowed_project_ids}') OR
    ((NEW.policy->'allowed_project_ids') <@ (OLD.policy->'allowed_project_ids')) IS NOT TRUE
) EXECUTE FUNCTION public.invalidate_agent_permissions();

CREATE OR REPLACE TRIGGER invalidate_agent_permissions AFTER UPDATE ON public.agent_oauth_grants
FOR EACH ROW WHEN (
    pg_trigger_depth() = 0 OR
    (to_jsonb(OLD) - 'updated_at' - 'allowed_project_ids') IS DISTINCT FROM
    (to_jsonb(NEW) - 'updated_at' - 'allowed_project_ids') OR
    (NEW.allowed_project_ids <@ OLD.allowed_project_ids) IS NOT TRUE
) EXECUTE FUNCTION public.invalidate_agent_permissions();

CREATE FUNCTION private.expire_standard_project_connector_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    connection public.external_agent_callers%ROWTYPE;
    removed_grants uuid[];
BEGIN
    -- A project owner can restrict the project through its normal, RLS-protected
    -- settings. The browser cannot write connector permission rows or call this function.
    FOR connection IN
        SELECT c.* FROM public.external_agent_callers c
        JOIN public.onto_actors owner ON owner.user_id = c.user_id AND owner.id = NEW.created_by
        WHERE EXISTS (SELECT FROM public.external_agent_project_permissions p
            WHERE p.external_agent_caller_id = c.id AND p.project_id = NEW.id AND p.revoked_at IS NULL)
        ORDER BY c.id FOR UPDATE OF c
    LOOP
        WITH expired AS (
            UPDATE public.external_agent_project_permissions p SET revoked_at = now()
            WHERE p.external_agent_caller_id = connection.id AND p.project_id = NEW.id AND p.revoked_at IS NULL
              AND ((p.agent_oauth_grant_id IS NULL AND connection.project_scope_mode = 'all_unrestricted') OR
                   EXISTS (SELECT FROM public.agent_oauth_grants g WHERE g.id = p.agent_oauth_grant_id
                           AND g.external_agent_caller_id = connection.id AND g.project_scope_mode = 'all_unrestricted'))
            RETURNING p.agent_oauth_grant_id
        ) SELECT array_agg(agent_oauth_grant_id) INTO removed_grants FROM expired;
        IF removed_grants IS NULL THEN CONTINUE; END IF;

        UPDATE public.agent_oauth_grants SET allowed_project_ids = allowed_project_ids - NEW.id::text
        WHERE id = ANY(removed_grants) AND allowed_project_ids ? NEW.id::text;

        -- A legacy caller can have several authorizations. Its combined mirror
        -- retains the project when a selected-mode authorization still has it.
        IF NOT EXISTS (
            SELECT FROM public.external_agent_project_permissions p
            LEFT JOIN public.agent_oauth_grants g ON g.id = p.agent_oauth_grant_id
            WHERE p.external_agent_caller_id = connection.id AND p.project_id = NEW.id AND p.revoked_at IS NULL
              AND (p.agent_oauth_grant_id IS NULL OR g.status = 'active')
        ) THEN
            UPDATE public.external_agent_callers
            SET policy = jsonb_set(policy, '{allowed_project_ids}', (policy->'allowed_project_ids') - NEW.id::text)
            WHERE id = connection.id AND (policy->'allowed_project_ids') ? NEW.id::text;
        END IF;
    END LOOP;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.expire_standard_project_connector_access() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.expire_standard_project_connector_access() TO service_role;
CREATE TRIGGER expire_standard_project_connector_access AFTER UPDATE OF external_agent_access ON public.onto_projects
FOR EACH ROW WHEN (OLD.external_agent_access = 'standard' AND NEW.external_agent_access = 'restricted')
EXECUTE FUNCTION private.expire_standard_project_connector_access();
COMMIT;
