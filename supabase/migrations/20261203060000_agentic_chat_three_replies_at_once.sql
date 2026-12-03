-- supabase/migrations/20261203060000_agentic_chat_three_replies_at_once.sql
-- At most 3 chat replies in progress per person (DJ, 2026-12-02).
--
-- Nothing limited how many replies one account could have running or waiting at
-- once: the only ceilings were 20 new replies a minute and 100 waiting. Replies are
-- handed out oldest first with no fairness between people, so one account (many open
-- chats, a script, a client bug) could hold most of the chat worker's slots while
-- everyone else's replies waited behind it.
--
-- The fourth reply is refused with capacity_reason 'max_running'. The web route
-- already answers that with a 429 and Retry-After, and the browser keeps the draft,
-- so the message is not lost: the person sends it again when a reply finishes.
--
-- This reinstates a per-person cap that 20260825161846 removed, on purpose and
-- narrower than before. That migration removed "2 running" because worker pressure
-- must never lose a turn. This one counts only the person's own replies in progress,
-- never worker pressure, and a resend of a message that was already admitted still
-- returns as a duplicate above this check.
--
-- The function is patched in place (same technique as 20260825161846) so every other
-- line of the 34-argument admission function stays exactly as deployed.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $migration$
DECLARE
	v_definition text;
	v_patched text;
	v_needle text := E'\tIF v_queued_count >= 100 THEN\n';
	v_insert text := E'\t-- At most 3 replies in progress per person. See 20261203060000.\n\tIF v_running_count + v_queued_count >= 3 THEN\n\t\tRETURN jsonb_build_object(\n\t\t\t''outcome'', ''capacity_exceeded'',\n\t\t\t''execution_may_start'', false,\n\t\t\t''capacity_reason'', ''max_running'',\n\t\t\t''retry_after_seconds'', 5,\n\t\t\t''running_count'', v_running_count,\n\t\t\t''queued_count'', v_queued_count\n\t\t);\n\tEND IF;\n\n';
BEGIN
	SELECT pg_get_functiondef(procedures.oid)
	INTO STRICT v_definition
	FROM pg_catalog.pg_proc procedures
	JOIN pg_catalog.pg_namespace namespaces ON namespaces.oid = procedures.pronamespace
	WHERE namespaces.nspname = 'public'
		AND procedures.proname = 'create_agentic_chat_turn_with_job'
		AND procedures.pronargs = 34;

	-- Exactly one place to patch, and not patched already.
	IF (length(v_definition) - length(replace(v_definition, v_needle, ''))) <> length(v_needle)
		OR position('v_running_count + v_queued_count >= 3' IN v_definition) > 0 THEN
		RAISE EXCEPTION 'agentic_chat_three_replies_preflight_failed';
	END IF;
	v_patched := replace(v_definition, v_needle, v_insert || v_needle);
	IF v_patched = v_definition
		OR position('v_running_count + v_queued_count >= 3' IN v_patched) = 0 THEN
		RAISE EXCEPTION 'agentic_chat_three_replies_patch_failed';
	END IF;
	EXECUTE v_patched;
END;
$migration$;

COMMIT;
