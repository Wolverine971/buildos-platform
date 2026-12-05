-- supabase/migrations/20261204230000_project_log_change_channel.sql
-- Store who a project change came through, when the change is written
-- (review 2026-12-04, tasker 175 fix 6).
--
-- Until now chat, connector, background-run and BuildOS's own changes all carried
-- change_source 'agent_call', and readers guessed the difference from which id was set.
-- A background run's change and BuildOS's own cleanup set no id at all, so screens said
-- "an unnamed agent". Six readers also guessed in six slightly different ways.
--
--   change_channel  person | chat | connector | agent_run | buildos. NULL on rows
--                   written before this, and by writers that do not set it yet; readers
--                   then fall back to the old guess.
--   agent_run_id    the background run a change came from (commit-mode runs and Inbox
--                   approvals). NULL otherwise.
--
-- Additive only: two nullable columns, no backfill, no change to any policy or function.
-- change_source stays as it is.
--
-- Rollback:
--   DROP INDEX IF EXISTS public.idx_onto_project_logs_agent_run;
--   ALTER TABLE public.onto_project_logs
--     DROP CONSTRAINT IF EXISTS onto_project_logs_agent_run_id_fkey,
--     DROP CONSTRAINT IF EXISTS check_change_channel_values,
--     DROP COLUMN IF EXISTS agent_run_id,
--     DROP COLUMN IF EXISTS change_channel;

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.onto_project_logs
	ADD COLUMN IF NOT EXISTS change_channel text,
	ADD COLUMN IF NOT EXISTS agent_run_id uuid;

ALTER TABLE public.onto_project_logs
	DROP CONSTRAINT IF EXISTS check_change_channel_values;

ALTER TABLE public.onto_project_logs
	ADD CONSTRAINT check_change_channel_values CHECK (
		change_channel IS NULL
		OR change_channel IN ('person', 'chat', 'connector', 'agent_run', 'buildos')
	) NOT VALID;

ALTER TABLE public.onto_project_logs VALIDATE CONSTRAINT check_change_channel_values;

ALTER TABLE public.onto_project_logs
	DROP CONSTRAINT IF EXISTS onto_project_logs_agent_run_id_fkey;

-- A deleted run (account deletion, pruning) leaves the change in the log without its run.
ALTER TABLE public.onto_project_logs
	ADD CONSTRAINT onto_project_logs_agent_run_id_fkey
	FOREIGN KEY (agent_run_id) REFERENCES public.agent_runs(id) ON DELETE SET NULL
	NOT VALID;

ALTER TABLE public.onto_project_logs VALIDATE CONSTRAINT onto_project_logs_agent_run_id_fkey;

-- "What did this run change?" Only rows that came from a run are indexed.
CREATE INDEX IF NOT EXISTS idx_onto_project_logs_agent_run
	ON public.onto_project_logs (agent_run_id)
	WHERE agent_run_id IS NOT NULL;

COMMENT ON COLUMN public.onto_project_logs.change_channel IS
	'Who the change came through: person, chat (in-app chat), connector (the person''s connected agent), agent_run (a background run or its Inbox approval), buildos (BuildOS''s own workers). NULL = not recorded; readers fall back to change_source and the id columns.';
COMMENT ON COLUMN public.onto_project_logs.agent_run_id IS
	'The background agent run this change came from, when change_channel is agent_run.';

COMMIT;
