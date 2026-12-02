-- supabase/tests/asset_image_ocr_dispatch.check.sql
-- Failure: two image reads are billed or a stale retry overwrites an explicit re-read.
-- Trigger: competing jobs, credit rejection, token rotation and a new user request.
-- Expected: one receipt per job, a visible failure after interruption, and only the new request may proceed.
BEGIN;
\ir fixtures/asset_image_ocr_dispatch.sql
ALTER ROLE service_role BYPASSRLS;
SET LOCAL ROLE service_role;
DO $$
DECLARE
    asset uuid := '17140000-0000-4000-8000-000000000002';
    project uuid := '17140000-0000-4000-8000-000000000007';
    q1 uuid := '17140000-0000-4000-8000-000000000003';
    q2 uuid := '17140000-0000-4000-8000-000000000004';
    t1 uuid := '17140000-0000-4000-8000-000000000005';
    t2 uuid := '17140000-0000-4000-8000-000000000006';
    rejected timestamptz;
    paid timestamptz;
    fresh timestamptz;
BEGIN
    ASSERT public.claim_asset_image_ocr(q1,t2,asset,project,1) IS NULL, 'stale token';
    ASSERT public.claim_asset_image_ocr(q1,t1,asset,gen_random_uuid(),1) IS NULL, 'wrong project';
    ASSERT public.claim_asset_image_ocr(q1,t1,asset,project,2) IS NULL, 'wrong revision';
    rejected := public.claim_asset_image_ocr(q1,t1,asset,project,1);
    ASSERT rejected IS NOT NULL;
    ASSERT public.claim_asset_image_ocr(q2,t2,asset,project,1) IS NULL, 'duplicate asset dispatch';
    PERFORM public.release_rejected_asset_image_ocr(q1,t1,rejected,true,429);
    ASSERT (SELECT ocr_status='pending' AND ocr_started_at IS NULL FROM public.onto_assets WHERE id=asset);
    paid := public.claim_asset_image_ocr(q1,t1,asset,project,1);
    ASSERT paid IS NOT NULL AND paid<>rejected;
    PERFORM public.release_rejected_asset_image_ocr(q1,t1,rejected,true,429);
    UPDATE public.queue_jobs SET status='pending',processing_token=NULL WHERE id=q1;
    ASSERT (SELECT ocr_status='failed' AND ocr_started_at=paid AND ocr_error IS NOT NULL FROM public.onto_assets WHERE id=asset);
    UPDATE public.queue_jobs SET status='processing',processing_token=t2 WHERE id=q1;
    ASSERT public.claim_asset_image_ocr(q1,t2,asset,project,1) IS NULL, 'reclaimed job after crash';
    -- A delayed legacy producer merely resets status. A new re-read also advances the version.
    UPDATE public.onto_assets SET ocr_status='pending',ocr_started_at=NULL WHERE id=asset;
    ASSERT public.claim_asset_image_ocr(q1,t2,asset,project,1) IS NULL, 'old job consumed new request';
    ASSERT public.claim_asset_image_ocr(q2,t2,asset,project,1) IS NULL, 'status reset duplicated paid revision';
    UPDATE public.onto_assets SET ocr_version=2 WHERE id=asset;
    ASSERT public.claim_asset_image_ocr(q1,t2,asset,project,2) IS NULL, 'old job consumed new revision';
    fresh := public.claim_asset_image_ocr(q2,t2,asset,project,2);
    ASSERT fresh IS NOT NULL;
    UPDATE public.queue_jobs SET status='failed' WHERE id=q1;
    ASSERT (SELECT ocr_status='processing' AND ocr_started_at=fresh FROM public.onto_assets WHERE id=asset);
    PERFORM public.release_rejected_asset_image_ocr(q2,t2,fresh,false,402);
    ASSERT (SELECT ocr_status='failed' AND ocr_error LIKE '%402%' FROM public.onto_assets WHERE id=asset);
    ASSERT NOT has_function_privilege('authenticated','public.claim_asset_image_ocr(uuid,uuid,uuid,uuid,integer)','execute');
    ASSERT NOT has_function_privilege('anon','public.release_rejected_asset_image_ocr(uuid,uuid,timestamptz,boolean,integer)','execute');
    ASSERT NOT has_table_privilege('authenticated','private.asset_image_ocr_dispatches','DELETE');
    DELETE FROM public.onto_assets WHERE id=asset;
    ASSERT NOT EXISTS (SELECT FROM private.asset_image_ocr_dispatches WHERE asset_id=asset);
END $$;
ROLLBACK;

-- Failure: retrying the upload-complete request pays again or clears an active attempt.
-- Trigger: repeat upload completion in each state, then repeat an explicit re-read.
-- Expected: upload completion never reopens work; a new read has one queue row and its own version.
BEGIN;
\ir fixtures/asset_image_ocr_dispatch.sql
ALTER ROLE service_role BYPASSRLS;
SET LOCAL ROLE service_role;
DO $$
DECLARE
    asset uuid := '17140000-0000-4000-8000-000000000002';
    project uuid := '17140000-0000-4000-8000-000000000007';
    owner_id uuid := '17140000-0000-4000-8000-000000000001';
    job text;
    job_row uuid;
    token uuid:=gen_random_uuid();
    dispatched timestamptz;
BEGIN
    job:=public.enqueue_asset_ocr_read(asset,project,owner_id,false,false,1);
    ASSERT job IS NOT NULL;
    ASSERT public.enqueue_asset_ocr_read(asset,project,owner_id,false,false,1)=job;
    UPDATE public.queue_jobs SET status='processing',processing_token=token WHERE queue_job_id=job RETURNING id INTO job_row;
    dispatched:=public.claim_asset_image_ocr(job_row,token,asset,project,1);
    ASSERT dispatched IS NOT NULL;
    ASSERT public.enqueue_asset_ocr_read(asset,project,owner_id,false,false,1)=job;
    UPDATE public.queue_jobs SET status='failed' WHERE id=job_row;
    ASSERT public.enqueue_asset_ocr_read(asset,project,owner_id,false,false,1) IS NULL, 'upload replayed held OCR';
    UPDATE public.onto_assets SET ocr_status='complete',ocr_version=2 WHERE id=asset;
    ASSERT public.enqueue_asset_ocr_read(asset,project,owner_id,false,false,2) IS NULL, 'upload replayed completed OCR';
    job:=public.enqueue_asset_ocr_read(asset,project,owner_id,true,true,2);
    ASSERT job IS NOT NULL;
    ASSERT public.enqueue_asset_ocr_read(asset,project,owner_id,true,true,2)=job, 'duplicate re-read';
    ASSERT (SELECT ocr_status='pending' AND ocr_version=3 AND ocr_started_at IS NULL FROM public.onto_assets WHERE id=asset);
    ASSERT (SELECT metadata->'ocrVersion'='3'::jsonb AND metadata->'forceOverwrite'='true'::jsonb FROM public.queue_jobs WHERE queue_job_id=job);
    ASSERT public.claim_asset_image_ocr('17140000-0000-4000-8000-000000000004','17140000-0000-4000-8000-000000000006',asset,project,3) IS NULL, 'legacy job consumed versioned request';
    BEGIN
        PERFORM public.enqueue_asset_ocr_read(asset,project,gen_random_uuid(),true,true,3);
        RAISE EXCEPTION 'unauthorized enqueue succeeded';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END $$;
ROLLBACK;
