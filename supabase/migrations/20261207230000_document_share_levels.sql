-- supabase/migrations/20261207230000_document_share_levels.sql
--
-- Share one document, second round (DJ 12-07). Builds on 20261207180000_document_shares.sql.
--
--   * Levels. An invited person can view, comment, or edit. "Anyone with the link" can be
--     off, view, or comment (commenting always needs a signed-in account).
--   * include_children: the share also covers the pages nested under the document (read
--     only). On by default for new shares. The web server reads the project's document tree
--     to decide which pages those are.
--   * onto_document_share_requests: someone signed in opened the link without being invited
--     and asked the owner to let them in. One row per person per document, so a person can't
--     ask twice. No email is stored here: the address is read from the auth record when the
--     owner approves.
--   * current_user_document_share_access(document): the signed-in caller's level on a document
--     through its invite list ('none' | 'view' | 'comment' | 'edit'). It reads the auth
--     record, so an address only counts once it is confirmed: the one place that rule lives.
--   * current_user_document_shares(): the live invitations for the caller's confirmed address
--     ("Shared with me").
--   * document_share_owner_leaving(project): the existing "project owner is deleting their
--     account" rule (private.project_owner_is_deleting), for the server: nothing a person
--     shares stays up once they ask for deletion, unless the project has another owner.
--
-- The three tables still have no client access. Guests comment and edit through the web
-- server, which checks their level first.

BEGIN;
SET LOCAL lock_timeout = '3s';

-- ---------------------------------------------------------------------------
-- 1. Levels and nested pages
-- ---------------------------------------------------------------------------
ALTER TABLE public.onto_document_shares
	DROP CONSTRAINT IF EXISTS chk_document_share_link_access;
ALTER TABLE public.onto_document_shares
	ADD CONSTRAINT chk_document_share_link_access
		CHECK (link_access IN ('off', 'view', 'comment'));

ALTER TABLE public.onto_document_share_people
	DROP CONSTRAINT IF EXISTS chk_document_share_person_access;
ALTER TABLE public.onto_document_share_people
	ADD CONSTRAINT chk_document_share_person_access
		CHECK (access IN ('view', 'comment', 'edit'));

ALTER TABLE public.onto_document_shares
	ADD COLUMN IF NOT EXISTS include_children boolean NOT NULL DEFAULT true;

-- ---------------------------------------------------------------------------
-- 2. Asking for access
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.onto_document_share_requests (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	share_id uuid NOT NULL REFERENCES public.onto_document_shares(id) ON DELETE CASCADE,
	user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
	status text NOT NULL DEFAULT 'pending',
	decided_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
	decided_at timestamptz NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	CONSTRAINT onto_document_share_requests_share_user_key UNIQUE (share_id, user_id),
	CONSTRAINT chk_document_share_request_status
		CHECK (status IN ('pending', 'approved', 'declined')),
	CONSTRAINT chk_document_share_request_decided CHECK (
		(status = 'pending' AND decided_at IS NULL) OR (status <> 'pending' AND decided_at IS NOT NULL)
	)
);

CREATE INDEX IF NOT EXISTS idx_onto_document_share_requests_user
	ON public.onto_document_share_requests (user_id);
CREATE INDEX IF NOT EXISTS idx_onto_document_share_requests_decided_by
	ON public.onto_document_share_requests (decided_by)
	WHERE decided_by IS NOT NULL;

DROP TRIGGER IF EXISTS trg_onto_document_share_requests_updated_at ON public.onto_document_share_requests;
CREATE TRIGGER trg_onto_document_share_requests_updated_at
	BEFORE UPDATE ON public.onto_document_share_requests
	FOR EACH ROW
	EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.onto_document_share_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.onto_document_share_requests FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.onto_document_share_requests TO service_role;

COMMENT ON TABLE public.onto_document_share_requests IS
	'A signed-in person asked the owner for access to a shared document. No client access: the web server writes it and the project owner decides in the Share window.';

-- ---------------------------------------------------------------------------
-- 3. Who may do what, in one place
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_user_document_share_access(p_document_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
	SELECT coalesce(
		(
			SELECT person.access
			FROM public.onto_document_shares AS share
			JOIN public.onto_document_share_people AS person ON person.share_id = share.id
			JOIN auth.users AS account ON account.id = (SELECT auth.uid())
			WHERE share.document_id = p_document_id
				AND person.removed_at IS NULL
				-- An invite is only as private as the proof that the visitor owns the address.
				AND account.email_confirmed_at IS NOT NULL
				AND person.email = lower(btrim(account.email))
			LIMIT 1
		),
		'none'
	);
$$;

CREATE OR REPLACE FUNCTION public.current_user_document_shares()
RETURNS TABLE (person_id uuid, share_id uuid, access text, invited_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
	SELECT person.id, person.share_id, person.access, person.created_at
	FROM public.onto_document_share_people AS person
	JOIN auth.users AS account ON account.id = (SELECT auth.uid())
	WHERE person.removed_at IS NULL
		AND account.email_confirmed_at IS NOT NULL
		AND person.email = lower(btrim(account.email))
	ORDER BY person.created_at DESC
	LIMIT 50;
$$;

CREATE OR REPLACE FUNCTION public.document_share_owner_leaving(p_project_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
	SELECT private.project_owner_is_deleting(p_project_id);
$$;

REVOKE ALL ON FUNCTION public.current_user_document_share_access(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_user_document_shares() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_share_owner_leaving(uuid) FROM PUBLIC, anon, authenticated;
-- The caller's own access: called from signed-in sessions.
GRANT EXECUTE ON FUNCTION public.current_user_document_share_access(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_user_document_shares() TO authenticated;
GRANT EXECUTE ON FUNCTION public.document_share_owner_leaving(uuid) TO service_role;

COMMENT ON FUNCTION public.current_user_document_share_access(uuid) IS
	'The signed-in caller''s level on a document through its invite list: none, view, comment or edit. Counts only a confirmed auth email.';
COMMENT ON FUNCTION public.current_user_document_shares() IS
	'Live document invitations for the signed-in caller''s confirmed auth email (Shared with me), newest first, at most 50.';
COMMENT ON FUNCTION public.document_share_owner_leaving(uuid) IS
	'Server only: private.project_owner_is_deleting, so shared documents go dark once their owner asks for account deletion.';

COMMIT;
