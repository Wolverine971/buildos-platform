-- supabase/migrations/20261129165434_fence_user_data_export_completion.sql
-- A running export records its attempt's first part. Publish only that set of
-- parts, once. Older workers that never claimed a path can publish the original
-- canonical name while the stored path is still null.
CREATE OR REPLACE FUNCTION public.complete_user_data_export(
	p_export_id uuid, p_storage_path text, p_byte_size bigint, p_part_count integer
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
	v_expires_at timestamptz;
BEGIN
	UPDATE public.user_data_exports AS exports
	SET status = 'ready',
		storage_path = p_storage_path,
		byte_size = p_byte_size,
		part_count = p_part_count,
		error_code = NULL,
		completed_at = statement_timestamp(),
		expires_at = statement_timestamp() + interval '7 days'
	WHERE exports.id = p_export_id
		AND exports.status IN ('queued', 'running')
		AND p_storage_path = COALESCE(exports.storage_path, exports.user_id::text || '/' || exports.id::text || '.zip')
		AND p_storage_path ~ ('^' || exports.user_id::text || '/' || exports.id::text
			|| '([.][0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})?[.]zip$')
	RETURNING exports.expires_at INTO v_expires_at;

	IF v_expires_at IS NULL THEN
		RAISE EXCEPTION 'user_data_export_not_completable';
	END IF;
	RETURN v_expires_at;
END;
$function$;

REVOKE ALL ON FUNCTION public.complete_user_data_export(uuid, text, bigint, integer)
	FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_user_data_export(uuid, text, bigint, integer)
	TO service_role;
