-- supabase/migrations/20261207180000_document_shares.sql
--
-- Share one document (DJ 12-07, lean round). Until now a document could only be seen by
-- the people in its project, or by everyone as a published public page. This adds the two
-- levels in between:
--
--   * "Anyone with the link can view": one switch per document (link_access).
--   * Invite a person by email to just this document, view only. They sign in with that
--     address to open it and see nothing else in the project.
--
-- Shape:
--   * onto_document_shares: at most one row per document. It holds the link switch and the
--     hash of the document's share link. No raw token is stored: the web server derives the
--     token from the row id with a server secret (like project invite links), so the owner
--     can copy the link again any time.
--   * onto_document_share_people: the invited email addresses. Removing someone sets
--     removed_at (the row stays so the daily email limit can't be reset by remove + re-add).
--
-- Neither table has client access. The web server reads and writes them with the service
-- role after its own checks: only the project owner changes sharing
-- (current_actor_has_project_member_access(project, 'admin'), the same rule as project
-- invites), and the reader page decides who may read. A share follows its document, so there
-- is no project_id here: moving a document to another project keeps its share, and the
-- owner check always uses the document's current project.
--
-- Account deletion: the owner's documents are purged with their projects and the shares
-- cascade. A deleted guest's rows go with the user_id sweep, and a trigger removes
-- invitations that only ever held their email address.

BEGIN;
SET LOCAL lock_timeout = '3s';

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.onto_document_shares (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	document_id uuid NOT NULL REFERENCES public.onto_documents(id) ON DELETE CASCADE,
	token_hash text NOT NULL,
	-- 'off': only invited people (and the project) can open it. 'view': anyone with the link.
	link_access text NOT NULL DEFAULT 'off',
	created_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	CONSTRAINT onto_document_shares_document_key UNIQUE (document_id),
	CONSTRAINT onto_document_shares_token_hash_key UNIQUE (token_hash),
	CONSTRAINT chk_document_share_token_hash CHECK (token_hash ~ '^[0-9a-f]{64}$'),
	CONSTRAINT chk_document_share_link_access CHECK (link_access IN ('off', 'view'))
);

CREATE INDEX IF NOT EXISTS idx_onto_document_shares_created_by
	ON public.onto_document_shares (created_by)
	WHERE created_by IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.onto_document_share_people (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	share_id uuid NOT NULL REFERENCES public.onto_document_shares(id) ON DELETE CASCADE,
	-- Always trimmed and lower case; matched against the signed-in person's confirmed email.
	email text NOT NULL,
	access text NOT NULL DEFAULT 'view',
	-- Filled the first time they open the document signed in.
	user_id uuid NULL REFERENCES public.users(id) ON DELETE CASCADE,
	invited_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
	last_emailed_at timestamptz NULL,
	first_opened_at timestamptz NULL,
	last_opened_at timestamptz NULL,
	removed_at timestamptz NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	CONSTRAINT chk_document_share_person_email CHECK (
		email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 320 AND position('@' IN email) > 1
	),
	CONSTRAINT chk_document_share_person_access CHECK (access IN ('view'))
);

-- One row per address per document; a removed person keeps the row and can be added back.
CREATE UNIQUE INDEX IF NOT EXISTS uq_onto_document_share_people_email
	ON public.onto_document_share_people (share_id, email);
-- "Shared with me": the documents open to one address.
CREATE INDEX IF NOT EXISTS idx_onto_document_share_people_email_live
	ON public.onto_document_share_people (email)
	WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_onto_document_share_people_user
	ON public.onto_document_share_people (user_id)
	WHERE user_id IS NOT NULL;
-- The daily invite-email limit counts one inviter's recent sends.
CREATE INDEX IF NOT EXISTS idx_onto_document_share_people_invited_by
	ON public.onto_document_share_people (invited_by, last_emailed_at DESC)
	WHERE invited_by IS NOT NULL;

DROP TRIGGER IF EXISTS trg_onto_document_shares_updated_at ON public.onto_document_shares;
CREATE TRIGGER trg_onto_document_shares_updated_at
	BEFORE UPDATE ON public.onto_document_shares
	FOR EACH ROW
	EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_onto_document_share_people_updated_at ON public.onto_document_share_people;
CREATE TRIGGER trg_onto_document_share_people_updated_at
	BEFORE UPDATE ON public.onto_document_share_people
	FOR EACH ROW
	EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Access: server only
-- ---------------------------------------------------------------------------
ALTER TABLE public.onto_document_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.onto_document_share_people ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.onto_document_shares FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.onto_document_share_people FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.onto_document_shares TO service_role;
GRANT ALL ON TABLE public.onto_document_share_people TO service_role;

COMMENT ON TABLE public.onto_document_shares IS
	'Sharing for one document: the anyone-with-the-link switch and the link''s token hash (sha256; the raw token is never stored). No client access: the web server checks the project owner, then uses the service role.';
COMMENT ON TABLE public.onto_document_share_people IS
	'Email addresses invited to one document (view only). No client access. Emails are private to the document''s project owner.';

-- ---------------------------------------------------------------------------
-- 3. Account deletion: forget invitations that only held the person's email
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.users_forget_document_share_invites()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
	IF OLD.email IS NOT NULL THEN
		DELETE FROM public.onto_document_share_people AS person
		WHERE person.email = lower(btrim(OLD.email));
	END IF;
	RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.users_forget_document_share_invites() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zz_users_forget_document_share_invites ON public.users;
CREATE TRIGGER zz_users_forget_document_share_invites
	AFTER DELETE ON public.users
	FOR EACH ROW
	EXECUTE FUNCTION private.users_forget_document_share_invites();

COMMIT;
