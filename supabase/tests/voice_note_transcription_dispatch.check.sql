-- supabase/tests/voice_note_transcription_dispatch.check.sql
-- Failure: queue takeover, repeated delivery or a delayed release sends paid audio twice.
-- Trigger: two queue rows reference one note, an explicit rejection releases one claim,
-- then the accepted worker disappears and its queue row is reclaimed or purged.
-- Expected: only the winning receipt can release; the durable hold survives the queue,
-- the note shows the lost result and only deleting the note removes its hold.
BEGIN;
\ir fixtures/voice_note_transcription_dispatch.sql
-- The schema-only rehearsal recreates role names without hosted role attributes.
ALTER ROLE service_role BYPASSRLS;
SET LOCAL ROLE service_role;
DO $$
DECLARE
    note_id uuid := '17130000-0000-4000-8000-000000000002';
    q1 uuid := '17130000-0000-4000-8000-000000000003';
    q2 uuid := '17130000-0000-4000-8000-000000000004';
    t1 uuid := '17130000-0000-4000-8000-000000000005';
    t2 uuid := '17130000-0000-4000-8000-000000000006';
    first_receipt uuid;
    second_receipt uuid;
    revision timestamptz;
BEGIN
    SELECT updated_at INTO revision FROM public.voice_notes WHERE id=note_id;
    ASSERT public.claim_voice_note_transcription(note_id,q1,t2,revision) IS NULL, 'wrong queue token';
    ASSERT public.claim_voice_note_transcription(gen_random_uuid(),q1,t1,revision) IS NULL, 'wrong note';
    first_receipt := public.claim_voice_note_transcription(note_id,q1,t1,revision);
    ASSERT first_receipt IS NOT NULL;
    ASSERT public.claim_voice_note_transcription(note_id,q1,t1,revision) IS NULL, 'same delivery';
    ASSERT public.claim_voice_note_transcription(note_id,q2,t2,revision) IS NULL, 'separate job';
    PERFORM public.release_rejected_voice_note_transcription(note_id,first_receipt);
    second_receipt := public.claim_voice_note_transcription(note_id,q2,t2,revision);
    ASSERT second_receipt IS NOT NULL AND second_receipt <> first_receipt;
    PERFORM public.release_rejected_voice_note_transcription(note_id,first_receipt);
    UPDATE public.queue_jobs SET status='completed' WHERE id=q1;
    ASSERT (SELECT transcription_status='pending' FROM public.voice_notes WHERE id=note_id), 'other job changed winner';
    UPDATE public.queue_jobs SET status='failed',processing_token=NULL WHERE id=q2;
    ASSERT (SELECT transcription_status='failed' AND transcription_error IS NOT NULL FROM public.voice_notes WHERE id=note_id);
    UPDATE public.queue_jobs SET status='processing', processing_token=t1 WHERE id=q1;
    DELETE FROM public.queue_jobs WHERE id=q2;
    SELECT updated_at INTO revision FROM public.voice_notes WHERE id=note_id;
    ASSERT public.claim_voice_note_transcription(note_id,q1,t1,revision) IS NULL, 'lost receipt after restart';
    DELETE FROM public.voice_notes WHERE id=note_id;
    ASSERT NOT EXISTS (SELECT FROM private.voice_note_transcription_dispatches WHERE voice_note_id=note_id);
    ASSERT NOT has_table_privilege('authenticated','private.voice_note_transcription_dispatches','DELETE');
    ASSERT NOT has_function_privilege('anon','public.claim_voice_note_transcription(uuid,uuid,uuid,timestamptz)','execute');
    ASSERT NOT has_function_privilege('authenticated','public.release_rejected_voice_note_transcription(uuid,uuid)','execute');
END $$;
ROLLBACK;
