-- supabase/migrations/20261203030000_project_presence.sql
-- "Who is in this project right now", for the live marks on the Projects page and
-- the project header.
--
-- While a member has a project open, their browser checks in every ~25 seconds and
-- the server stamps last_seen_at. A member counts as here while that stamp is under
-- about a minute old; closing or hiding the tab clears it. viewing_type/viewing_id
-- name the item they have open, when there is one.
--
-- Same table as the visit times (onto_project_member_visits): one row per member
-- per project, service_role only, written by the server after its own membership
-- check. No new grants and no new policies.

BEGIN;

ALTER TABLE public.onto_project_member_visits
	ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
	ADD COLUMN IF NOT EXISTS viewing_type text,
	ADD COLUMN IF NOT EXISTS viewing_id uuid;

-- "Who is here now across my projects" reads by recency, and almost every row is NULL.
CREATE INDEX IF NOT EXISTS onto_project_member_visits_seen
	ON public.onto_project_member_visits (last_seen_at)
	WHERE last_seen_at IS NOT NULL;

COMMIT;
