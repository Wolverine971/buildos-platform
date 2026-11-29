-- supabase/tests/project_activity_batch_replay.check.sql
-- Failure: a second flush emits a second set of activity notifications.
-- Trigger: the queue retries a successful flush before recording completion.
-- Expected: both calls reference one event, one flush attempt, and the same recipient.
BEGIN;
INSERT INTO auth.users (id,email) VALUES ('17110000-0000-4000-8000-000000000001','batch@example.test');
INSERT INTO public.users (id,email) VALUES ('17110000-0000-4000-8000-000000000001','batch@example.test') ON CONFLICT DO NOTHING;
INSERT INTO public.onto_projects(id,name,type_key,created_by,state_key)
VALUES ('17110000-0000-4000-8000-000000000003','Test project','project.default',
        public.ensure_actor_for_user('17110000-0000-4000-8000-000000000001'),'active');
INSERT INTO public.project_notification_batches(id,project_id,recipient_user_id,window_start,window_end,flush_after,event_count)
VALUES ('17110000-0000-4000-8000-000000000002','17110000-0000-4000-8000-000000000003','17110000-0000-4000-8000-000000000001',now()-interval '1 hour',now(),now(),2);
DO $$
DECLARE first_flush record; replay record; batch uuid := '17110000-0000-4000-8000-000000000002';
BEGIN
    SELECT * INTO first_flush FROM public.flush_project_activity_notification_batch(batch);
    ASSERT first_flush.status='flushed', first_flush.message;
    SELECT * INTO replay FROM public.flush_project_activity_notification_batch(batch);
    ASSERT replay.status='already_flushed' AND replay.event_id=first_flush.event_id;
    ASSERT (SELECT attempts=1 FROM public.project_notification_batches WHERE id=batch);
    ASSERT (SELECT count(*)=1 FROM public.notification_events WHERE target_user_id='17110000-0000-4000-8000-000000000001' AND event_type='project.activity.batched');
END $$;
ROLLBACK;
