-- supabase/migrations/20261129024335_schedule_calendar_sms_once.sql
-- Call once per calendar occurrence. The preference lock also serializes the
-- quota decision across different jobs and events for this recipient.
CREATE FUNCTION public.schedule_calendar_sms_once(
    p_user_id uuid, p_event_id uuid, p_reminder jsonb, p_skip_daily_limit boolean
) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
    prefs public.user_sms_preferences;
    ev public.task_calendar_events;
    reminder public.scheduled_sms_messages;
    sms public.sms_messages;
    job_id uuid;
    used integer;
    tz text;
BEGIN
    SELECT timezone INTO tz FROM public.users
    WHERE id = p_user_id AND deletion_status IS NULL;
    IF NOT FOUND THEN RETURN false; END IF;
    SELECT * INTO prefs FROM public.user_sms_preferences WHERE user_id = p_user_id FOR UPDATE;
    IF NOT FOUND OR prefs.opted_out IS TRUE OR prefs.phone_verified IS NOT TRUE
       OR prefs.event_reminders_enabled IS NOT TRUE OR NULLIF(prefs.phone_number,'') IS NULL THEN
        RETURN false;
    END IF;
    SELECT * INTO ev FROM public.task_calendar_events
    WHERE id = p_event_id AND user_id = p_user_id AND sync_status = 'synced'
      AND event_start = (p_reminder->>'event_start')::timestamptz;
    IF NOT FOUND OR (p_reminder->>'scheduled_for')::timestamptz <= now() THEN RETURN false; END IF;

    SELECT * INTO reminder FROM public.scheduled_sms_messages
    WHERE user_id = p_user_id AND message_type = 'event_reminder'
      AND calendar_event_id = ev.calendar_event_id AND event_start = ev.event_start
      AND (calendar_source_id IS NULL OR calendar_source_id = ev.calendar_source_id)
      AND (event_details->>'calendar_id' IS NULL OR event_details->>'calendar_id' = ev.calendar_id)
    ORDER BY created_at, id LIMIT 1;
    IF FOUND THEN
        IF reminder.status <> 'scheduled' OR reminder.twilio_sid IS NOT NULL THEN RETURN false; END IF;
        -- Older workers wrote these three rows separately. Recover an unlinked
        -- transport and recognize a completed handoff even after the send job ran.
        SELECT * INTO sms FROM public.sms_messages
        WHERE user_id = p_user_id AND (id = reminder.sms_message_id
           OR metadata->>'scheduled_sms_id' = reminder.id::text)
        ORDER BY created_at, id LIMIT 1;
        IF sms.queue_job_id IS NOT NULL OR sms.twilio_sid IS NOT NULL OR sms.status <> 'scheduled'
           OR EXISTS (SELECT 1 FROM public.queue_jobs WHERE user_id = p_user_id
                      AND dedup_key = 'send-scheduled-sms-' || reminder.id::text) THEN RETURN false; END IF;
    END IF;

    used := CASE WHEN (prefs.daily_count_reset_at AT TIME ZONE tz)::date = (now() AT TIME ZONE tz)::date
                 THEN COALESCE(prefs.daily_sms_count, 0) ELSE 0 END;
    IF NOT p_skip_daily_limit AND used >= COALESCE(prefs.daily_sms_limit, 10) THEN RETURN false; END IF;
    IF reminder.id IS NULL THEN
        INSERT INTO public.scheduled_sms_messages
            (user_id, calendar_source_id, calendar_event_id, event_title, event_start, event_end,
             event_details, scheduled_for, timezone, message_content, generated_via, llm_model, generation_cost_usd)
        VALUES (p_user_id, ev.calendar_source_id, ev.calendar_event_id, ev.event_title, ev.event_start, ev.event_end,
                jsonb_build_object('calendar_id', ev.calendar_id), (p_reminder->>'scheduled_for')::timestamptz,
                tz, p_reminder->>'message_content', p_reminder->>'generated_via', p_reminder->>'llm_model',
                (p_reminder->>'generation_cost_usd')::numeric)
        RETURNING * INTO reminder;
    END IF;
    IF sms.id IS NULL THEN
        INSERT INTO public.sms_messages (user_id, phone_number, message_content, status, scheduled_for, metadata)
        VALUES (p_user_id, prefs.phone_number, reminder.message_content, 'scheduled', reminder.scheduled_for,
                jsonb_build_object('scheduled_sms_id', reminder.id, 'calendar_event_id', ev.calendar_event_id,
                                   'event_title', ev.event_title))
        RETURNING * INTO sms;
    END IF;
    job_id := public.add_queue_job(p_user_id, 'send_sms',
        jsonb_build_object('message_id', sms.id, 'scheduled_sms_id', reminder.id, 'user_id', p_user_id,
                           'phone_number', sms.phone_number, 'message', sms.message_content),
        5, reminder.scheduled_for, 'send-scheduled-sms-' || reminder.id::text);
    UPDATE public.sms_messages SET queue_job_id = job_id WHERE id = sms.id;
    UPDATE public.scheduled_sms_messages SET sms_message_id = sms.id, status = 'queued' WHERE id = reminder.id;
    UPDATE public.user_sms_preferences SET daily_sms_count = used + 1, daily_count_reset_at = now()
    WHERE user_id = p_user_id;
    RETURN true;
END
$$;

REVOKE ALL ON FUNCTION public.schedule_calendar_sms_once(uuid,uuid,jsonb,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.schedule_calendar_sms_once(uuid,uuid,jsonb,boolean) TO service_role;
