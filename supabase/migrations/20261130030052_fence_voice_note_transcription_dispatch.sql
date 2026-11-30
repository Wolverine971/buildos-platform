-- supabase/migrations/20261130030052_fence_voice_note_transcription_dispatch.sql
-- One potentially billable background transcription per note, across queue rows,
-- token rotation and queue retention. Never store the audio or transcript here.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE private.voice_note_transcription_dispatches (
    voice_note_id uuid PRIMARY KEY REFERENCES public.voice_notes(id) ON DELETE CASCADE,
    dispatch_id uuid NOT NULL DEFAULT gen_random_uuid(),
    queue_row_id uuid NOT NULL,
    processing_token uuid NOT NULL
);
CREATE INDEX ON private.voice_note_transcription_dispatches (queue_row_id);
ALTER TABLE private.voice_note_transcription_dispatches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.voice_note_transcription_dispatches FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON private.voice_note_transcription_dispatches TO service_role;

CREATE FUNCTION public.claim_voice_note_transcription(
    p_voice_note_id uuid, p_queue_row_id uuid, p_processing_token uuid, p_note_updated_at timestamptz
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
    owner_id uuid;
    note record;
    receipt uuid;
BEGIN
    SELECT q.user_id INTO owner_id FROM public.queue_jobs q
    WHERE q.id = p_queue_row_id AND q.processing_token = p_processing_token
        AND q.status = 'processing' AND q.job_type = 'transcribe_voice_note'
        AND q.metadata->>'voiceNoteId' = p_voice_note_id::text
        AND q.metadata->>'userId' = q.user_id::text
    FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;

    SELECT deleted_at, transcription_status, updated_at INTO note FROM public.voice_notes
    WHERE id = p_voice_note_id AND user_id = owner_id FOR UPDATE;
    IF NOT FOUND OR note.deleted_at IS NOT NULL OR note.transcription_status IN ('complete','skipped') THEN
        RETURN NULL;
    END IF;
    IF note.updated_at IS DISTINCT FROM p_note_updated_at THEN
        RAISE EXCEPTION 'Voice note changed before dispatch' USING ERRCODE = '40001';
    END IF;

    INSERT INTO private.voice_note_transcription_dispatches (voice_note_id, queue_row_id, processing_token)
    VALUES (p_voice_note_id, p_queue_row_id, p_processing_token)
    ON CONFLICT (voice_note_id) DO NOTHING RETURNING dispatch_id INTO receipt;
    RETURN receipt;
END $$;

-- Only the caller that actually received a credit/rate rejection can release
-- its dispatch. A delayed second release cannot erase a newer reservation.
CREATE FUNCTION public.release_rejected_voice_note_transcription(p_voice_note_id uuid, p_dispatch_id uuid)
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
    DELETE FROM private.voice_note_transcription_dispatches
    WHERE voice_note_id = p_voice_note_id AND dispatch_id = p_dispatch_id;
$$;

-- Stalled recovery may exhaust the job without invoking the handler again.
-- Keep the receipt. A late original result can still complete the note via CAS.
CREATE FUNCTION private.finish_interrupted_voice_note_transcription()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    UPDATE public.voice_notes n
    SET transcription_status = 'failed',
        transcription_error = 'The transcription attempt ended before a transcript was saved. Automatic resubmission is disabled to prevent a second charge.'
    FROM private.voice_note_transcription_dispatches d
    WHERE d.queue_row_id = OLD.id AND d.processing_token = OLD.processing_token
        AND n.id = d.voice_note_id AND n.user_id = OLD.user_id
        AND n.deleted_at IS NULL AND n.transcription_status = 'pending';
    RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION private.finish_interrupted_voice_note_transcription() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER finish_interrupted_voice_note_transcription AFTER UPDATE OF status, processing_token ON public.queue_jobs
FOR EACH ROW WHEN (OLD.job_type = 'transcribe_voice_note' AND OLD.status = 'processing'
    AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.processing_token IS DISTINCT FROM OLD.processing_token))
EXECUTE FUNCTION private.finish_interrupted_voice_note_transcription();

REVOKE ALL ON FUNCTION public.claim_voice_note_transcription(uuid, uuid, uuid, timestamptz),
    public.release_rejected_voice_note_transcription(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_voice_note_transcription(uuid, uuid, uuid, timestamptz),
    public.release_rejected_voice_note_transcription(uuid, uuid) TO service_role;
COMMIT;
