-- supabase/tests/admin_error_log_sorting.check.sql
-- A sorted page uses display labels and urgency, including missing legacy values.
BEGIN;
DO $$
DECLARE
    test_user uuid := gen_random_uuid();
    actor uuid;
    project_id uuid := gen_random_uuid();
    severities text[];
BEGIN
    IF has_table_privilege('anon', 'public.admin_error_log_list', 'SELECT')
       OR has_table_privilege('authenticated', 'public.admin_error_log_list', 'SELECT')
       OR NOT has_table_privilege('service_role', 'public.admin_error_log_list', 'SELECT') THEN
        RAISE EXCEPTION 'Admin error list must be readable only by the server';
    END IF;
    INSERT INTO auth.users (id, email) VALUES (test_user, 'Tester@example.com');
    INSERT INTO public.users (id, email) VALUES (test_user, 'Tester@example.com') ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.onto_actors (kind, name, user_id) VALUES ('human', 'Tester', test_user)
        ON CONFLICT DO NOTHING;
    SELECT id INTO STRICT actor FROM public.onto_actors WHERE user_id = test_user;
    INSERT INTO public.onto_projects (id, name, type_key, created_by, state_key)
        VALUES (project_id, 'Alpha', 'project.default', actor, 'active');
    INSERT INTO public.error_logs (error_type, error_message, severity, user_id, project_id, resolved)
        SELECT 'api_error', 'sorting fixture', level, test_user, project_id, NULL
        FROM unnest(ARRAY['warning', 'info', 'critical', 'error', NULL]) AS level;
    SELECT array_agg(severity ORDER BY severity_rank DESC NULLS LAST)
        INTO severities FROM public.admin_error_log_list
        WHERE user_sort = 'tester@example.com' AND project_sort = 'alpha' AND NOT is_resolved
            AND "user"->>'id' = test_user::text AND project->>'name' = 'Alpha';
    IF severities IS DISTINCT FROM ARRAY['critical', 'error', 'warning', 'info', NULL] THEN
        RAISE EXCEPTION 'Unexpected labels, status, or severity order: %', severities;
    END IF;
END $$;
ROLLBACK;
