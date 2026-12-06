BEGIN;
SET LOCAL lock_timeout = '3s';

-- Version saves use the signed-in user's existing document privileges. The
-- invoker function and its project lock both run under the caller's RLS policies.
GRANT EXECUTE ON FUNCTION public.onto_document_refresh_outline(uuid, text, jsonb)
	TO authenticated;
COMMIT;
