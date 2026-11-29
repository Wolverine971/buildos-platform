-- supabase/tests/fixtures/calendar_sms_occurrences.sql
INSERT INTO auth.users (id,email) VALUES ('17100000-0000-4000-8000-000000000001','calendar@example.test');
INSERT INTO public.users (id,email) VALUES ('17100000-0000-4000-8000-000000000001','calendar@example.test') ON CONFLICT DO NOTHING;
INSERT INTO public.user_sms_preferences (user_id,phone_number,phone_verified,event_reminders_enabled,daily_sms_limit)
VALUES ('17100000-0000-4000-8000-000000000001','+12025550111',true,true,1)
ON CONFLICT (user_id) DO UPDATE SET phone_number=excluded.phone_number,phone_verified=true,event_reminders_enabled=true,daily_sms_limit=1;
-- The calendar fixture needs no task/project graph. Restore triggers before exercising the boundary.
SET session_replication_role = replica;
INSERT INTO public.task_calendar_events (id,user_id,task_id,calendar_event_id,calendar_id,event_start,sync_status)
SELECT ('17100000-0000-4000-8000-00000000000'||n)::uuid,'17100000-0000-4000-8000-000000000001',
       gen_random_uuid(),n::text,'calendar',date_trunc('day',now())+interval '2 days','synced' FROM generate_series(2,3) n;
SET session_replication_role = origin;
