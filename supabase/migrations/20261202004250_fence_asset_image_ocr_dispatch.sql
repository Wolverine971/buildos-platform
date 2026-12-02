-- supabase/migrations/20261202004250_fence_asset_image_ocr_dispatch.sql
BEGIN;
SET LOCAL lock_timeout = '3s';

-- Keep the payment boundary when the queue purges old jobs. Explicit re-reads
-- enqueue a new row and set the asset pending. No prompts, URLs or text are retained.
CREATE TABLE private.asset_image_ocr_dispatches (
    queue_row_id uuid PRIMARY KEY,
    asset_id uuid NOT NULL REFERENCES public.onto_assets(id) ON DELETE CASCADE,
    processing_token uuid NOT NULL,
    ocr_version integer NOT NULL,
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (asset_id, ocr_version),
    UNIQUE (asset_id, started_at)
);
ALTER TABLE private.asset_image_ocr_dispatches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.asset_image_ocr_dispatches FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON private.asset_image_ocr_dispatches TO service_role;

-- Upload completion is idempotent. A re-read can open a new numbered
-- request; resetting the asset and enqueuing that request commit together.
CREATE FUNCTION public.enqueue_asset_ocr_read(p_asset_id uuid, p_project_id uuid, p_user_id uuid,
    p_reprocess boolean, p_force_overwrite boolean, p_expected_version integer)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
    asset record;
    request_key text := 'asset-ocr-'||p_asset_id::text;
    current_job text;
    job_row uuid;
BEGIN
    SELECT a.ocr_status,a.ocr_version INTO asset FROM public.onto_assets a
    WHERE a.id=p_asset_id AND a.project_id=p_project_id AND a.deleted_at IS NULL
        AND public.actor_has_project_member_access((SELECT id FROM public.onto_actors WHERE user_id=p_user_id),p_project_id,'write')
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Asset unavailable' USING ERRCODE='42501'; END IF;

    IF asset.ocr_status IN ('pending','processing') THEN
        SELECT j.queue_job_id INTO current_job FROM public.queue_jobs j
        WHERE j.dedup_key = CASE WHEN asset.ocr_version=1 THEN request_key ELSE request_key||'-v'||asset.ocr_version END
          AND status IN ('pending','processing') AND metadata->>'projectId'=p_project_id::text
          AND (NOT p_reprocess OR j.user_id=p_user_id OR asset.ocr_status='processing' OR
               public.actor_has_project_member_access((SELECT id FROM public.onto_actors WHERE user_id=j.user_id),p_project_id,'write'))
          AND (asset.ocr_status='processing' OR NOT p_force_overwrite OR metadata->'forceOverwrite'='true'::jsonb);
        IF FOUND THEN RETURN current_job; END IF;
    END IF;
    IF asset.ocr_version IS DISTINCT FROM p_expected_version THEN RETURN NULL; END IF;
    IF p_reprocess THEN
        UPDATE public.onto_assets SET ocr_version=ocr_version+1, ocr_status='pending', ocr_error=NULL,
            ocr_started_at=NULL, ocr_completed_at=NULL WHERE id=p_asset_id RETURNING ocr_version INTO asset.ocr_version;
        request_key := request_key||'-v'||asset.ocr_version;
    ELSIF asset.ocr_status <> 'pending' OR asset.ocr_version <> 1 THEN
        RETURN NULL;
    END IF;

    job_row := public.add_queue_job(p_user_id,'extract_onto_asset_ocr',
        jsonb_build_object('assetId',p_asset_id,'projectId',p_project_id,'userId',p_user_id,
            'forceOverwrite',p_force_overwrite,'ocrVersion',asset.ocr_version),
        8, now(), request_key);
    SELECT queue_job_id INTO STRICT current_job FROM public.queue_jobs WHERE id=job_row;
    RETURN current_job;
END $$;

CREATE FUNCTION public.claim_asset_image_ocr(p_queue_row_id uuid, p_processing_token uuid,
    p_asset_id uuid, p_project_id uuid, p_ocr_version integer)
RETURNS timestamptz LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
    q record;
    dispatch_time timestamptz;
BEGIN
    SELECT id, user_id, metadata INTO q FROM public.queue_jobs
    WHERE id=p_queue_row_id AND status='processing' AND processing_token=p_processing_token
      AND job_type='extract_onto_asset_ocr' AND metadata->>'assetId'=p_asset_id::text
      AND metadata->>'projectId'=p_project_id::text AND metadata->>'userId'=user_id::text
      AND (metadata->'ocrVersion'=to_jsonb(p_ocr_version) OR (NOT metadata ? 'ocrVersion'
           AND NOT EXISTS (SELECT FROM public.queue_jobs newer
               WHERE newer.status IN ('pending','processing') AND newer.dedup_key='asset-ocr-'||p_asset_id::text||'-v'||p_ocr_version)))
    FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;

    PERFORM 1 FROM public.onto_assets a
    WHERE a.id=p_asset_id AND a.project_id=p_project_id AND a.deleted_at IS NULL
      AND a.ocr_version=p_ocr_version AND a.ocr_status='pending' AND a.content_type LIKE 'image/%'
      AND (a.extracted_text_source <> 'manual' OR coalesce(a.extracted_text,'')=''
           OR q.metadata->'forceOverwrite' = 'true'::jsonb)
      AND public.actor_has_project_member_access(
          (SELECT id FROM public.onto_actors WHERE user_id=q.user_id), p_project_id, 'write')
    FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    INSERT INTO private.asset_image_ocr_dispatches(queue_row_id,asset_id,processing_token,ocr_version)
    VALUES(q.id,p_asset_id,p_processing_token,p_ocr_version)
    ON CONFLICT DO NOTHING RETURNING started_at INTO dispatch_time;
    IF dispatch_time IS NOT NULL THEN
        UPDATE public.onto_assets SET ocr_status='processing', ocr_error=NULL, ocr_started_at=dispatch_time
        WHERE id=p_asset_id;
    END IF;
    RETURN dispatch_time;
END $$;

-- A confirmed 402/429 permits the queue's normal backoff. A repeated release
-- must not undo an explicit re-read or the next worker's dispatch.
CREATE FUNCTION public.release_rejected_asset_image_ocr(p_queue_row_id uuid, p_processing_token uuid, p_started_at timestamptz,
    p_retry boolean, p_http_status integer) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
    receipt private.asset_image_ocr_dispatches;
BEGIN
    IF p_http_status IS NULL OR p_http_status NOT IN (402,429) THEN RAISE EXCEPTION 'Expected a provider limit'; END IF;
    SELECT * INTO receipt FROM private.asset_image_ocr_dispatches
    WHERE queue_row_id=p_queue_row_id AND processing_token=p_processing_token AND started_at=p_started_at;
    IF NOT FOUND THEN RETURN; END IF;
    -- Acquire the asset lock before modifying the receipt, as in claim.
    UPDATE public.onto_assets a SET ocr_status=CASE WHEN p_retry THEN 'pending' ELSE 'failed' END,
        ocr_started_at=NULL, ocr_error=CASE WHEN NOT p_retry THEN 'OCR provider rejected the request (HTTP '||p_http_status||').' END,
        ocr_completed_at=CASE WHEN NOT p_retry THEN now() END
    WHERE a.id=receipt.asset_id AND a.ocr_version=receipt.ocr_version AND a.ocr_started_at=p_started_at
        AND a.ocr_status IN ('processing','failed') AND a.deleted_at IS NULL
        AND EXISTS (SELECT FROM public.queue_jobs q WHERE q.id=p_queue_row_id AND q.metadata->>'projectId'=a.project_id::text);
    DELETE FROM private.asset_image_ocr_dispatches WHERE queue_row_id=p_queue_row_id AND processing_token=p_processing_token AND started_at=p_started_at;
END $$;

-- Slot loss or terminal stalled recovery can happen without another invocation.
-- Keep the receipt so only a new, explicit re-read can start again.
CREATE FUNCTION private.finish_interrupted_asset_image_ocr()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    UPDATE public.onto_assets a SET ocr_status='failed', ocr_completed_at=now(),
        ocr_error='OCR ended before the result was saved. Choose re-read to start a new request.'
    FROM private.asset_image_ocr_dispatches d
    WHERE d.queue_row_id=OLD.id AND d.processing_token=OLD.processing_token AND a.id=d.asset_id
      AND a.project_id::text=OLD.metadata->>'projectId' AND a.ocr_version=d.ocr_version
      AND a.ocr_started_at=d.started_at AND a.ocr_status='processing' AND a.deleted_at IS NULL;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION private.finish_interrupted_asset_image_ocr() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER finish_interrupted_asset_image_ocr AFTER UPDATE OF status, processing_token ON public.queue_jobs
FOR EACH ROW WHEN (OLD.job_type='extract_onto_asset_ocr' AND OLD.status='processing'
    AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.processing_token IS DISTINCT FROM OLD.processing_token))
EXECUTE FUNCTION private.finish_interrupted_asset_image_ocr();

REVOKE ALL ON FUNCTION public.enqueue_asset_ocr_read(uuid,uuid,uuid,boolean,boolean,integer),
    public.claim_asset_image_ocr(uuid,uuid,uuid,uuid,integer),
    public.release_rejected_asset_image_ocr(uuid,uuid,timestamptz,boolean,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_asset_ocr_read(uuid,uuid,uuid,boolean,boolean,integer),
    public.claim_asset_image_ocr(uuid,uuid,uuid,uuid,integer),
    public.release_rejected_asset_image_ocr(uuid,uuid,timestamptz,boolean,integer) TO service_role;
COMMIT;
