-- Verify the direct RPC used by both /invites/[token] and signup.
\set ON_ERROR_STOP on
BEGIN;
SELECT gen_random_uuid() AS inviter, gen_random_uuid() AS recipient,
       gen_random_uuid() AS project, gen_random_uuid() AS other_viewer \gset
INSERT INTO auth.users(id, email) VALUES
    (:'inviter', 'sender@example.invalid'), (:'recipient', 'recipient@example.invalid'),
    (:'other_viewer', 'other@example.invalid');
INSERT INTO public.users(id, email, name, username) VALUES
    (:'inviter', 'sender@example.invalid', 'Sender Name', 'sender-handle'),
    (:'recipient', 'recipient@example.invalid', 'Recipient', NULL),
    (:'other_viewer', 'other@example.invalid', 'Other viewer', NULL);
SELECT public.ensure_actor_for_user(:'inviter') AS actor \gset
INSERT INTO public.onto_projects(id, name, type_key, created_by, state_key)
VALUES (:'project', 'Preview project', 'project.default', :'actor', 'active');
INSERT INTO public.onto_project_invites(project_id, invitee_email, invitee_user_id, role_key, access,
    agent_access, token_hash, invited_by_actor_id, status, expires_at)
VALUES (:'project', 'recipient@example.invalid', :'recipient', 'viewer', 'read', 'off',
    repeat('c', 64), :'actor', 'pending', now() + interval '7 days');

-- SECURITY INVOKER so each call exercises the caller's actual role and JWT.
CREATE FUNCTION pg_temp.check_preview(want_name text, want_sender text, want_recipient text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    preview record;
BEGIN
    SELECT * INTO STRICT preview FROM public.get_project_invite_preview(repeat('c', 64));
    IF preview.invited_by_name IS DISTINCT FROM want_name
        OR preview.invited_by_email IS DISTINCT FROM want_sender
        OR preview.invitee_email IS DISTINCT FROM want_recipient
        OR preview.project_name IS DISTINCT FROM 'Preview project'
        OR preview.role_key IS DISTINCT FROM 'viewer'
        OR preview.agent_access IS DISTINCT FROM 'off'
        OR preview.can_accept IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Unexpected invite preview for role %, expected name %', current_user, want_name;
    END IF;
    IF want_sender IS NULL AND to_jsonb(preview)::text ILIKE '%sender@example.invalid%' THEN
        RAISE EXCEPTION 'Inviter address appears in the signed-out response';
    END IF;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.check_preview(text, text, text) TO anon, authenticated;

SET LOCAL ROLE anon;
SELECT pg_temp.check_preview('Sender Name', NULL, NULL);
RESET ROLE;
-- Legacy account names can be an address, or a label containing the address.
UPDATE public.users SET name = 'Contact <SENDER@EXAMPLE.INVALID>' WHERE id = :'inviter';
UPDATE public.onto_actors SET name = 'Actor Name' WHERE id = :'actor';
SET LOCAL ROLE anon;
SELECT pg_temp.check_preview('Actor Name', NULL, NULL);
RESET ROLE;
UPDATE public.onto_actors SET name = 'sender@example.invalid' WHERE id = :'actor';
SET LOCAL ROLE anon;
SELECT pg_temp.check_preview('@sender-handle', NULL, NULL);
RESET ROLE;
UPDATE public.users SET username = NULL, name = NULL WHERE id = :'inviter';
SET LOCAL ROLE anon;
SELECT pg_temp.check_preview(NULL, NULL, NULL);
RESET ROLE;

-- Retain the previous signed-in contract and the invitee's recipient-only address.
SELECT set_config('request.jwt.claims', jsonb_build_object('role','authenticated','sub',:'recipient')::text, true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_preview('sender@example.invalid', 'sender@example.invalid', 'recipient@example.invalid');
RESET ROLE;
SELECT set_config('request.jwt.claims', jsonb_build_object('role','authenticated','sub',:'other_viewer')::text, true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_preview('sender@example.invalid', 'sender@example.invalid', NULL);
RESET ROLE;
ROLLBACK;
