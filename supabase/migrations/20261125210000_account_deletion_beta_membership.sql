-- supabase/migrations/20261125210000_account_deletion_beta_membership.sql
-- Account deletion failed for anyone who had joined the beta programme. The purge deletes
-- their beta_signups row by address, but their beta_members row still points at it
-- (beta_members_signup_id_fkey has no ON DELETE action), so the whole purge rolled back.
-- The membership row also carries the person's name, address, job title and company, and
-- production's rows are tied to the person by address only (user_id is NULL on all of them),
-- so nothing else removed it. Found 2026-11-25 while deleting a 2025 test signup; 20 live
-- accounts had the same shape.
--
-- Delete the membership first. Its feedback, feature votes and call attendance cascade.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Patch only this statement in the deployed definition, preserving later purge fixes, its
-- SECURITY DEFINER/search_path settings, ownership and existing grants.
DO $purge_beta_membership$
DECLARE
	v_definition text;
	v_signup_statement constant text :=
		E'\t\tDELETE FROM public.beta_signups WHERE lower(email) = lower(v_user_email);\n';
	v_membership_statement constant text :=
		E'\t\tDELETE FROM public.beta_members\n'
		|| E'\t\tWHERE user_id = p_user_id\n'
		|| E'\t\t\tOR lower(email) = lower(v_user_email)\n'
		|| E'\t\t\tOR signup_id IN (\n'
		|| E'\t\t\t\tSELECT signup.id FROM public.beta_signups AS signup\n'
		|| E'\t\t\t\tWHERE lower(signup.email) = lower(v_user_email)\n'
		|| E'\t\t\t);\n';
BEGIN
	SELECT pg_get_functiondef('public.finalize_account_deletion_database(uuid)'::regprocedure)
	INTO v_definition;

	IF position('DELETE FROM public.beta_members' IN v_definition) > 0 THEN
		RETURN;
	END IF;
	IF cardinality(string_to_array(v_definition, v_signup_statement)) <> 2 THEN
		RAISE EXCEPTION 'Expected one beta_signups account-purge statement; review the deployed function';
	END IF;
	EXECUTE replace(v_definition, v_signup_statement, v_membership_statement || v_signup_statement);
END;
$purge_beta_membership$;

COMMIT;
