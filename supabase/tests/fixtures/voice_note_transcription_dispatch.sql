-- supabase/tests/fixtures/voice_note_transcription_dispatch.sql
INSERT INTO auth.users(id,email) VALUES ('17130000-0000-4000-8000-000000000001','voice@example.test');
INSERT INTO public.users(id,email) VALUES ('17130000-0000-4000-8000-000000000001','voice@example.test') ON CONFLICT DO NOTHING;
INSERT INTO public.voice_notes(id,user_id,storage_path,file_size_bytes,mime_type)
VALUES ('17130000-0000-4000-8000-000000000002','17130000-0000-4000-8000-000000000001','17130000-0000-4000-8000-000000000001/fixture.webm',8,'audio/webm');
INSERT INTO public.queue_jobs(id,queue_job_id,user_id,metadata,status,job_type,processing_token,scheduled_for)
SELECT q::uuid, q, '17130000-0000-4000-8000-000000000001', jsonb_build_object('voiceNoteId','17130000-0000-4000-8000-000000000002','userId','17130000-0000-4000-8000-000000000001'),
    'processing','transcribe_voice_note',t::uuid,now()
FROM (VALUES ('17130000-0000-4000-8000-000000000003','17130000-0000-4000-8000-000000000005'),('17130000-0000-4000-8000-000000000004','17130000-0000-4000-8000-000000000006')) AS jobs(q,t);
