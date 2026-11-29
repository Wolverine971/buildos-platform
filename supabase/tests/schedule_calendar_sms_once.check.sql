-- supabase/tests/schedule_calendar_sms_once.check.sql
-- Failure: a retry duplicates a calendar send or spends the last slot twice.
-- Trigger: the scheduler loses a successful response, or the queue insert fails.
-- Expected: all four writes commit together, once, and only for an eligible owner.
BEGIN;
\ir fixtures/calendar_sms_occurrences.sql
CREATE FUNCTION pg_temp.reject_send() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'queue unavailable'; END $$;
CREATE TRIGGER reject_send BEFORE INSERT ON public.queue_jobs FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_send();
DO $$
DECLARE
    owner_id uuid := '17100000-0000-4000-8000-000000000001';
    ev uuid := '17100000-0000-4000-8000-000000000002';
    body jsonb := jsonb_build_object('message_content','reminder','generated_via','template',
        'event_start',date_trunc('day',now())+interval '2 days','scheduled_for',now()+interval '1 hour');
BEGIN
    BEGIN
        PERFORM public.schedule_calendar_sms_once(owner_id, ev, body, false);
        RAISE EXCEPTION 'expected queue failure';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'queue unavailable' THEN RAISE; END IF;
    END;
    ASSERT NOT EXISTS(SELECT FROM public.scheduled_sms_messages WHERE user_id=owner_id);
    ASSERT NOT EXISTS(SELECT FROM public.sms_messages WHERE user_id=owner_id);
    ASSERT (SELECT daily_sms_count=0 FROM public.user_sms_preferences WHERE user_id=owner_id);
    DROP TRIGGER reject_send ON public.queue_jobs;
    ASSERT public.schedule_calendar_sms_once(owner_id, ev, body, false);
    UPDATE public.queue_jobs SET status='completed' WHERE user_id=owner_id AND job_type='send_sms';
    ASSERT NOT public.schedule_calendar_sms_once(owner_id, ev, body, true);
    ASSERT NOT public.schedule_calendar_sms_once(owner_id, '17100000-0000-4000-8000-000000000003', body, false);
    ASSERT (SELECT count(*)=1 FROM public.queue_jobs WHERE user_id=owner_id AND job_type='send_sms');
    ASSERT (SELECT count(*)=1 FROM public.scheduled_sms_messages r JOIN public.sms_messages m ON m.id=r.sms_message_id
            JOIN public.queue_jobs q ON q.id=m.queue_job_id AND q.metadata->>'message_id'=m.id::text
            AND q.metadata->>'scheduled_sms_id'=r.id::text WHERE r.user_id=owner_id);
    ASSERT (SELECT daily_sms_count=1 FROM public.user_sms_preferences WHERE user_id=owner_id);
    UPDATE public.user_sms_preferences SET opted_out=true WHERE user_id=owner_id;
    ASSERT NOT public.schedule_calendar_sms_once(owner_id,'17100000-0000-4000-8000-000000000003',body,true);
    UPDATE public.user_sms_preferences SET opted_out=false WHERE user_id=owner_id;
    -- Resume a pre-migration reminder whose transport was inserted before its link.
    INSERT INTO public.scheduled_sms_messages(id,user_id,calendar_event_id,event_start,scheduled_for,message_content)
    VALUES ('17100000-0000-4000-8000-000000000004',owner_id,'3',(body->>'event_start')::timestamptz,now()+interval '1 hour','legacy');
    INSERT INTO public.sms_messages(user_id,phone_number,status,message_content,metadata)
    VALUES (owner_id,'+12025550111','scheduled','legacy','{"scheduled_sms_id":"17100000-0000-4000-8000-000000000004"}');
    ASSERT public.schedule_calendar_sms_once(owner_id,'17100000-0000-4000-8000-000000000003',body,true);
    ASSERT (SELECT count(*)=2 FROM public.sms_messages WHERE user_id=owner_id);
    ASSERT (SELECT count(*)=2 FROM public.queue_jobs WHERE user_id=owner_id AND job_type='send_sms');
    ASSERT NOT has_function_privilege('authenticated','public.schedule_calendar_sms_once(uuid,uuid,jsonb,boolean)','execute');
    ASSERT NOT has_function_privilege('anon','public.schedule_calendar_sms_once(uuid,uuid,jsonb,boolean)','execute');
END $$;
ROLLBACK;
