-- supabase/migrations/20261130200000_knowledge_account_absences.sql
--
-- The accounts board (/knowledge/accounts): one row per person, one column per place the owner
-- knows them from (phone, LinkedIn, Instagram, Facebook). "Not on LinkedIn" is the owner's answer
-- for a cell, so the board stops suggesting LinkedIn people for that person and the column can
-- reach zero. One row per (person, place). When two people merge, the answers move to the kept
-- one (a trigger, so every merge path carries them).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE public.knowledge_account_absences (
	entity_id uuid NOT NULL REFERENCES public.knowledge_entities(id) ON DELETE CASCADE,
	platform text NOT NULL CHECK (platform IN ('phone', 'linkedin', 'instagram', 'facebook')),
	owner_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
	created_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (entity_id, platform)
);

CREATE INDEX knowledge_account_absences_owner
	ON public.knowledge_account_absences (owner_user_id);

COMMENT ON TABLE public.knowledge_account_absences IS
	'Accounts board answers: the owner says this person is not on this platform.';

ALTER TABLE public.knowledge_account_absences ENABLE ROW LEVEL SECURITY;

-- Owners read and answer for their own people only.
CREATE POLICY knowledge_account_absences_owner ON public.knowledge_account_absences
	FOR ALL TO authenticated
	USING (owner_user_id = (SELECT auth.uid()))
	WITH CHECK (
		owner_user_id = (SELECT auth.uid())
		AND EXISTS (
			SELECT 1 FROM public.knowledge_entities e
			WHERE e.id = entity_id AND e.owner_user_id = (SELECT auth.uid())
		)
	);

REVOKE ALL ON TABLE public.knowledge_account_absences FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.knowledge_account_absences TO authenticated;
GRANT ALL ON TABLE public.knowledge_account_absences TO service_role;

-- A merge moves the merged person's answers to the kept person. Runs as the caller: the rows
-- belong to the same owner as the people being merged.
CREATE FUNCTION public.knowledge_account_absences_follow_merge()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
	INSERT INTO public.knowledge_account_absences (entity_id, platform, owner_user_id, created_at)
	SELECT NEW.merged_into_id, a.platform, a.owner_user_id, a.created_at
	FROM public.knowledge_account_absences a
	WHERE a.entity_id = NEW.id
	ON CONFLICT (entity_id, platform) DO NOTHING;
	DELETE FROM public.knowledge_account_absences WHERE entity_id = NEW.id;
	RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.knowledge_account_absences_follow_merge() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER knowledge_account_absences_follow_merge
	AFTER UPDATE OF merged_into_id ON public.knowledge_entities
	FOR EACH ROW
	WHEN (NEW.merged_into_id IS NOT NULL AND NEW.merged_into_id IS DISTINCT FROM OLD.merged_into_id)
	EXECUTE FUNCTION public.knowledge_account_absences_follow_merge();

COMMIT;
