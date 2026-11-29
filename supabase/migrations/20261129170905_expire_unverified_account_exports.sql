-- supabase/migrations/20261129170905_expire_unverified_account_exports.sql
-- Return the allowance for withdrawn archives. Ordinary expired requests still count.
CREATE OR REPLACE FUNCTION public.request_user_data_export()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
	v_user uuid := auth.uid();
	v_active public.user_data_exports%ROWTYPE;
	v_recent integer;
	v_oldest_recent timestamptz;
	v_export_id uuid;
BEGIN
	IF v_user IS NULL THEN
		RAISE EXCEPTION 'user_data_export_auth_required' USING ERRCODE = '42501';
	END IF;

	PERFORM pg_catalog.pg_advisory_xact_lock(
		pg_catalog.hashtextextended('user_data_export:' || v_user::text, 0)
	);

	-- An account being deleted gets no new copy of its data.
	IF EXISTS (
		SELECT 1 FROM public.users users
		WHERE users.id = v_user
			AND users.deletion_status IS NOT NULL
			AND users.deletion_status <> 'none'
	) THEN
		RETURN jsonb_build_object('outcome', 'account_deletion_pending', 'export_id', NULL);
	END IF;

	UPDATE public.user_data_exports exports
	SET status = 'failed', error_code = 'stale', completed_at = now()
	WHERE exports.user_id = v_user
		AND exports.status IN ('queued', 'running')
		AND exports.requested_at <= now() - interval '2 hours';

	SELECT * INTO v_active
	FROM public.user_data_exports exports
	WHERE exports.user_id = v_user
		AND exports.status IN ('queued', 'running')
	ORDER BY exports.requested_at DESC
	LIMIT 1;

	IF FOUND THEN
		RETURN jsonb_build_object('outcome', 'active', 'export_id', v_active.id);
	END IF;

	SELECT count(*), min(exports.requested_at)
	INTO v_recent, v_oldest_recent
	FROM public.user_data_exports exports
	WHERE exports.user_id = v_user
		AND exports.requested_at > now() - interval '24 hours'
		AND exports.status <> 'failed'
		AND exports.error_code IS DISTINCT FROM 'privacy_rebuild_required';

	IF v_recent >= 3 THEN
		RETURN jsonb_build_object(
			'outcome', 'rate_limited',
			'export_id', NULL,
			'next_allowed_at', v_oldest_recent + interval '24 hours'
		);
	END IF;

	INSERT INTO public.user_data_exports (user_id, status)
	VALUES (v_user, 'queued')
	RETURNING id INTO v_export_id;

	PERFORM public.add_queue_job(
		p_user_id := v_user,
		p_job_type := 'user_data_export',
		p_metadata := jsonb_build_object('exportId', v_export_id, 'userId', v_user),
		p_priority := 10,
		p_scheduled_for := now(),
		p_dedup_key := 'user-data-export:' || v_export_id::text
	);

	RETURN jsonb_build_object('outcome', 'created', 'export_id', v_export_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.request_user_data_export() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_user_data_export() TO authenticated;

-- The constraint marks a completed cutover. Lock before checking it so replay
-- or concurrent application cannot revoke newly generated replacement archives.
DO $cutover$
BEGIN
	LOCK TABLE public.user_data_exports IN ACCESS EXCLUSIVE MODE;
	IF NOT EXISTS (
		SELECT FROM pg_catalog.pg_constraint
		WHERE conrelid = 'public.user_data_exports'::regclass
			AND conname = 'user_data_exports_ready_has_attempt'
	) THEN
		UPDATE public.user_data_exports
		SET status = 'expired', storage_path = NULL, error_code = 'privacy_rebuild_required',
			expires_at = LEAST(expires_at, statement_timestamp()),
			completed_at = COALESCE(completed_at, statement_timestamp())
		WHERE status IN ('queued', 'running', 'ready');

		-- Older workers always publish <user>/<export>.zip. Only builds that
		-- claim an attempt-specific set of objects can publish after this point.
		ALTER TABLE public.user_data_exports ADD CONSTRAINT user_data_exports_ready_has_attempt
			CHECK (status <> 'ready' OR storage_path ~ ('^' || user_id::text || '/' || id::text
				|| '[.][0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}[.]zip$'));
	END IF;
END;
$cutover$;
