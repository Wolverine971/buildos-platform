-- supabase/migrations/20261205120000_scheduled_job_web_addresses.sql
-- Scheduled jobs made in the Automations editor may read the web pages the person types
-- into the editor's "Websites it may read" field.
--
-- * web_addresses: up to 5 http(s) addresses, typed by the person in the editor. The
--   web app writes it only from the person's own editor save (the job owner's session);
--   chat never sets it. The agent-run worker lets a run of this job open exactly these
--   addresses (apps/worker/src/workers/agent-run/webAddressApproval.ts), each once, with
--   the same page check as addresses typed in chat.
-- * The check keeps it short and web-only even if a caller skips the app's validation.
--
-- Rehearse with: pnpm db:rehearse supabase/migrations/20261205120000_scheduled_job_web_addresses.sql

ALTER TABLE public.agent_operatives
	ADD COLUMN IF NOT EXISTS web_addresses TEXT[] NOT NULL DEFAULT '{}'::text[];

ALTER TABLE public.agent_operatives
	DROP CONSTRAINT IF EXISTS agent_operatives_web_addresses_check;

ALTER TABLE public.agent_operatives
	ADD CONSTRAINT agent_operatives_web_addresses_check CHECK (
		cardinality(web_addresses) <= 5
		AND array_position(web_addresses, NULL) IS NULL
		AND (
			cardinality(web_addresses) = 0
			OR (
				length(array_to_string(web_addresses, E'\n')) <= 10000
				AND array_to_string(web_addresses, E'\n') ~* E'^https?://\\S+(\nhttps?://\\S+)*$'
			)
		)
	);

COMMENT ON COLUMN public.agent_operatives.web_addresses IS
	'Web addresses the person typed in the job editor; runs of this job may open only these (plus addresses typed in its chat). Set only from the owner''s editor save.';
