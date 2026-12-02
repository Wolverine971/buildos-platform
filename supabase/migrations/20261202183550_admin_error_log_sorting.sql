-- Sort error logs by the values shown to admins before fetching a page.
BEGIN;

CREATE VIEW public.admin_error_log_list WITH (security_invoker = true) AS
SELECT
    e.*,
    CASE e.severity
        WHEN 'info' THEN 1
        WHEN 'warning' THEN 2
        WHEN 'error' THEN 3
        WHEN 'critical' THEN 4
    END AS severity_rank,
    lower(coalesce(nullif(u.email, ''), e.user_id::text)) AS user_sort,
    lower(coalesce(nullif(p.name, ''), e.project_id::text)) AS project_sort,
    coalesce(e.resolved, false) AS is_resolved,
    CASE WHEN u.id IS NOT NULL THEN
        jsonb_build_object('id', u.id, 'email', u.email, 'name', u.name)
    END AS "user",
    CASE WHEN p.id IS NOT NULL THEN
        jsonb_build_object('id', p.id, 'name', p.name)
    END AS project
FROM public.error_logs e
LEFT JOIN public.users u ON u.id = e.user_id
LEFT JOIN public.onto_projects p ON p.id = e.project_id;

REVOKE ALL ON public.admin_error_log_list FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.admin_error_log_list TO service_role;

COMMIT;
