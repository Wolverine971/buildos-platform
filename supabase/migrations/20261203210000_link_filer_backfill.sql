-- supabase/migrations/20261203210000_link_filer_backfill.sql
--
-- Link filer backfill: the first time the filer runs in a project it also looks at every older
-- open item that has no home (not only the last 14 days), in batches, until the backlog is done.
-- This table remembers which projects are done, so the backlog pass runs once per project.
-- Written by the worker (service role) only; members may read their project's row.
--
-- Rollback: DROP TABLE IF EXISTS public.link_filer_projects;

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.link_filer_projects (
	project_id uuid PRIMARY KEY REFERENCES public.onto_projects(id) ON DELETE CASCADE,
	backfilled_at timestamptz,
	-- Items the backlog pass asked about, across all its batches.
	backfill_asked integer NOT NULL DEFAULT 0 CHECK (backfill_asked >= 0),
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.link_filer_projects IS
	'Per-project state of the link filer: when its one-time pass over older loose items finished.';

ALTER TABLE public.link_filer_projects ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.link_filer_projects FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.link_filer_projects TO authenticated;
GRANT ALL ON public.link_filer_projects TO service_role;

DROP POLICY IF EXISTS link_filer_projects_select_members ON public.link_filer_projects;
CREATE POLICY link_filer_projects_select_members ON public.link_filer_projects
	FOR SELECT TO authenticated
	USING (public.current_actor_has_project_member_access(project_id, 'read'));

DO $fold$
BEGIN
	IF to_regclass('private.project_fold_table_policy') IS NOT NULL THEN
		INSERT INTO private.project_fold_table_policy (table_schema, table_name, column_name, action, reason)
		VALUES
			('public', 'link_filer_projects', 'project_id', 'leave_behind',
				'Filer bookkeeping for the project it ran in; a folded-in project''s items are already filed or not.')
		ON CONFLICT DO NOTHING;
	END IF;
END $fold$;

COMMIT;
