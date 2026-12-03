-- Change one operation on an existing writable connection without reissuing its
-- credential or replacing its project grants. Only the signed-in owner's server route calls this.
BEGIN;

CREATE FUNCTION public.set_connector_table_create_permission(
	p_user_id uuid, p_caller_id uuid, p_enabled boolean, p_default_key_ops jsonb
) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public
AS $$
DECLARE
	c public.external_agent_callers%ROWTYPE;
	g public.agent_oauth_grants%ROWTYPE;
	op constant text := 'onto.table.create';
	is_oauth boolean;
	has_grant boolean := false;
	ops jsonb;
BEGIN
	SELECT * INTO c FROM public.external_agent_callers
	WHERE id = p_caller_id AND user_id = p_user_id FOR UPDATE;
	IF NOT FOUND THEN RETURN 'not_found'; END IF;
	IF c.status <> 'trusted' THEN RETURN 'inactive'; END IF;
	IF p_enabled IS NULL THEN RAISE EXCEPTION 'Missing permission choice'; END IF;

	is_oauth := coalesce(c.metadata->>'auth_scheme' = 'oauth', false) OR c.caller_key LIKE 'oauth:%';
	IF is_oauth THEN
		-- Validate every active authorization before changing any of them.
		FOR g IN SELECT * FROM public.agent_oauth_grants
			WHERE external_agent_caller_id = c.id AND user_id = p_user_id AND status = 'active'
			ORDER BY id FOR UPDATE
		LOOP
			has_grant := true;
			IF g.scope_mode <> 'read_write' OR NOT ('buildos.write' = ANY(string_to_array(g.scope, ' '))) THEN
				RETURN 'reconnect';
			END IF;
			IF jsonb_typeof(g.allowed_ops) <> 'array' THEN RETURN 'invalid_policy'; END IF;
		END LOOP;
		IF NOT has_grant THEN RETURN 'reconnect'; END IF;
	ELSIF (c.policy->>'scope_mode') IS DISTINCT FROM 'read_write' THEN
		RETURN 'write_required';
	END IF;

	-- Older static keys may use the server's implicit write bundle. Materialize
	-- that same list when editing one permission, preserving all other operations.
	ops := coalesce(nullif(c.policy->'allowed_ops', 'null'::jsonb),
		CASE WHEN is_oauth THEN '[]'::jsonb ELSE p_default_key_ops END);
	IF jsonb_typeof(ops) IS DISTINCT FROM 'array' THEN RETURN 'invalid_policy'; END IF;
	IF (ops ? op) <> p_enabled THEN
		UPDATE public.external_agent_callers
		SET policy = jsonb_set(policy, '{allowed_ops}', CASE WHEN p_enabled THEN ops || jsonb_build_array(op) ELSE ops - op END)
		WHERE id = c.id;
	END IF;
	IF is_oauth THEN
		UPDATE public.agent_oauth_grants
		SET allowed_ops = CASE WHEN p_enabled THEN allowed_ops || jsonb_build_array(op) ELSE allowed_ops - op END
		WHERE external_agent_caller_id = c.id AND user_id = p_user_id AND status = 'active'
			AND (allowed_ops ? op) <> p_enabled;
	END IF;
	RETURN 'saved';
END;
$$;

REVOKE ALL ON FUNCTION public.set_connector_table_create_permission(uuid, uuid, boolean, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_connector_table_create_permission(uuid, uuid, boolean, jsonb) TO service_role;
COMMIT;
