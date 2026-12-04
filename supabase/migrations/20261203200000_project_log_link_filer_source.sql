-- supabase/migrations/20261203200000_project_log_link_filer_source.sql
-- Let the link filer's filings appear in project activity as their own source ("BuildOS"),
-- instead of being mislabelled as the person or an outside agent.
-- Rollback: re-add the constraint without 'link_filer' (after deleting or relabelling those rows).

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.onto_project_logs
	DROP CONSTRAINT IF EXISTS check_change_source_values;

ALTER TABLE public.onto_project_logs
	ADD CONSTRAINT check_change_source_values CHECK (
		change_source IS NULL
		OR change_source IN ('chat', 'form', 'brain_dump', 'api', 'agent_call', 'link_filer')
	) NOT VALID;

ALTER TABLE public.onto_project_logs VALIDATE CONSTRAINT check_change_source_values;

COMMIT;
