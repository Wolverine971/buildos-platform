-- supabase/migrations/20261203100000_scheduled_jobs_once_and_chat.sql
--
-- Scheduled jobs (DJ, 2026-12-03): a saved agent can now run once at a set time
-- ("check back Friday"), not only daily or weekly, and can remember the chat it
-- was set up in so every run reports back there.
--
-- * schedule_frequency gains 'once'. A one-time schedule keeps its local time in
--   schedule_time_of_day like the others; next_run_at holds the exact moment and
--   the worker turns the schedule off after it queues that one run.
-- * source_session_id: the chat that created the job. The worker copies it to
--   agent_runs.parent_session_id, which already posts each finished run back into
--   that chat. Deleting the chat only stops the report-back.

ALTER TABLE public.agent_operatives
	ADD COLUMN IF NOT EXISTS source_session_id UUID NULL
		REFERENCES public.chat_sessions(id) ON DELETE SET NULL;

ALTER TABLE public.agent_operatives
	DROP CONSTRAINT IF EXISTS agent_operatives_schedule_frequency;
ALTER TABLE public.agent_operatives
	ADD CONSTRAINT agent_operatives_schedule_frequency CHECK (
		schedule_frequency IS NULL OR schedule_frequency IN ('once', 'daily', 'weekly')
	);

ALTER TABLE public.agent_operatives
	DROP CONSTRAINT IF EXISTS agent_operatives_enabled_schedule_shape;
ALTER TABLE public.agent_operatives
	ADD CONSTRAINT agent_operatives_enabled_schedule_shape CHECK (
		schedule_enabled = FALSE
		OR (
			schedule_frequency IS NOT NULL
			AND schedule_time_of_day IS NOT NULL
			AND (
				schedule_frequency IN ('once', 'daily')
				OR schedule_day_of_week IS NOT NULL
			)
			AND (schedule_frequency <> 'once' OR next_run_at IS NOT NULL)
		)
	);

CREATE INDEX IF NOT EXISTS idx_agent_operatives_source_session
	ON public.agent_operatives(source_session_id)
	WHERE source_session_id IS NOT NULL;
