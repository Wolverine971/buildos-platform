-- Keep the individual invite preview available before login. Callers share this
-- projection across the invite page, signup context and direct RPC.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.get_project_invite_preview(p_token_hash text)
RETURNS TABLE (
	invite_id uuid,
	project_id uuid,
	project_name text,
	role_key text,
	access text,
	agent_access text,
	status text,
	expires_at timestamptz,
	created_at timestamptz,
	declined_at timestamptz,
	recoverable_until timestamptz,
	can_accept boolean,
	invitee_email text,
	invited_by_actor_id uuid,
	invited_by_name text,
	invited_by_email text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
	v_invite public.onto_project_invites%ROWTYPE;
BEGIN
	IF p_token_hash IS NULL OR length(trim(p_token_hash)) = 0 THEN
		RAISE EXCEPTION 'Invite token missing';
	END IF;

	SELECT * INTO v_invite
	FROM public.onto_project_invites
	WHERE token_hash = p_token_hash;

	IF NOT FOUND THEN
		RAISE EXCEPTION 'Invite not found';
	END IF;

	IF v_invite.status IN ('pending', 'declined') AND v_invite.expires_at < now() THEN
		UPDATE public.onto_project_invites
		SET status = 'expired'
		WHERE id = v_invite.id;
		v_invite.status := 'expired';
	END IF;

	IF NOT EXISTS (
		SELECT 1
		FROM public.onto_projects p
		WHERE p.id = v_invite.project_id
			AND p.deleted_at IS NULL AND p.archived_at IS NULL
	) THEN
		IF v_invite.status IN ('pending', 'declined') THEN
			UPDATE public.onto_project_invites
			SET status = 'revoked'
			WHERE id = v_invite.id
				AND status IN ('pending', 'declined');
		END IF;
		RAISE EXCEPTION 'Invite is no longer valid';
	END IF;

	RETURN QUERY
	SELECT
		i.id,
		i.project_id,
		p.name,
		i.role_key,
		i.access,
		i.agent_access,
		i.status,
		i.expires_at,
		i.created_at,
		i.declined_at,
		CASE
			WHEN i.status = 'declined' AND i.declined_at IS NOT NULL
				THEN i.declined_at + interval '48 hours'
			ELSE NULL::timestamptz
		END AS recoverable_until,
		(
			i.status = 'pending'
			OR (
				i.status = 'declined'
				AND i.declined_at IS NOT NULL
				AND i.declined_at + interval '48 hours' >= now()
			)
		) AS can_accept,
		CASE
			-- A bearer of the link can preview the project, not another person's email.
			-- Enforce this here too: page-level masking cannot protect direct RPC calls.
			WHEN auth.uid() IS NOT NULL AND (
				i.invitee_user_id = auth.uid()
				OR (i.invitee_user_id IS NULL AND EXISTS (
					SELECT 1 FROM public.users recipient
					WHERE recipient.id = auth.uid()
						AND lower(btrim(recipient.email)) = lower(btrim(i.invitee_email))
				))
			) THEN i.invitee_email
			ELSE NULL::text
		END,
		i.invited_by_actor_id,
		CASE WHEN auth.uid() IS NOT NULL THEN COALESCE(u.name, a.name, u.email, a.email)
			ELSE COALESCE(
				-- Older actor and user names can contain an address as all or part of the label.
				CASE WHEN u.name !~ '[^[:space:]@]+@[^[:space:]@]+' THEN NULLIF(btrim(u.name), '') END,
				CASE WHEN a.name !~ '[^[:space:]@]+@[^[:space:]@]+' THEN NULLIF(btrim(a.name), '') END,
				'@' || NULLIF(btrim(u.username), '')
			)
		END AS invited_by_name,
		CASE WHEN auth.uid() IS NOT NULL THEN COALESCE(u.email, a.email) END AS invited_by_email
	FROM public.onto_project_invites i
	JOIN public.onto_projects p
		ON p.id = i.project_id
		AND p.deleted_at IS NULL AND p.archived_at IS NULL
	LEFT JOIN public.onto_actors a ON a.id = i.invited_by_actor_id
	LEFT JOIN public.users u ON u.id = a.user_id
	WHERE i.id = v_invite.id;
END;
$$;

COMMIT;
