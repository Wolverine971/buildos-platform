-- Disposable database only. Exercise the installed triggers on their real tables.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL track_functions = 'pl';
SELECT gen_random_uuid() AS owner_id, gen_random_uuid() AS member_id,
       gen_random_uuid() AS project_id, gen_random_uuid() AS legacy_id,
       gen_random_uuid() AS doc_id, gen_random_uuid() AS page_id,
       gen_random_uuid() AS log_id, gen_random_uuid() AS run_id \gset
CREATE FUNCTION pg_temp.verify(ok boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'Trigger check failed: %', label; END IF;
END $$;

-- The fixture excludes hosted Realtime. Record the actual trigger's outgoing message.
CREATE SCHEMA IF NOT EXISTS realtime;
CREATE TEMP TABLE broadcasts(topic text, event text, operation text, relation text, schema_name text, row_id uuid);
CREATE FUNCTION realtime.broadcast_changes(text, text, text, text, text, record, record)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO pg_temp.broadcasts VALUES ($1, $2, $3, $4, $5, $6.id);
END $$;

INSERT INTO auth.users(id, email) VALUES
    (:'owner_id', 'trigger-owner@example.invalid'), (:'member_id', 'trigger-member@example.invalid');
INSERT INTO public.users(id, email, name) VALUES (:'owner_id', 'trigger-owner@example.invalid', 'Owner');
INSERT INTO public.notification_subscriptions(user_id, event_type, is_active)
VALUES (:'owner_id', 'user.signup', true);
INSERT INTO public.users(id, email, name, subscription_status)
VALUES (:'member_id', 'trigger-member@example.invalid', 'Member', 'free');
SELECT pg_temp.verify((SELECT subscription_status = 'trialing' AND trial_ends_at > now()
    FROM public.users WHERE id = :'member_id'), 'trial initialized');
SELECT pg_temp.verify((SELECT NOT email_enabled AND NOT in_app_enabled
    FROM public.user_notification_preferences WHERE user_id = :'member_id'), 'default notification preferences');
SELECT pg_temp.verify(EXISTS (SELECT FROM public.notification_events
    WHERE event_type = 'user.signup' AND actor_user_id = :'member_id'), 'signup event emitted');

-- An ordinary signed-in profile edit still passes through the privilege guard.
SELECT set_config('request.jwt.claims', jsonb_build_object('role','authenticated','sub',:'member_id')::text, true);
SET LOCAL ROLE authenticated;
UPDATE public.users SET name = 'Updated member' WHERE id = :'member_id';
RESET ROLE;
SELECT set_config('request.jwt.claims', '{}', true);
SELECT pg_temp.verify((SELECT name = 'Updated member' FROM public.users WHERE id = :'member_id'), 'profile update');

INSERT INTO public.billing_accounts(user_id) VALUES (:'member_id') ON CONFLICT (user_id) DO NOTHING;
SELECT pg_temp.verify(EXISTS (SELECT FROM public.billing_state_transitions
    WHERE user_id = :'member_id' AND from_billing_state IS NULL AND to_billing_state = 'explorer_active'),
    'initial billing transition logged');
SELECT public.ensure_actor_for_user(:'owner_id') AS owner_actor,
       public.ensure_actor_for_user(:'member_id') AS member_actor \gset
INSERT INTO public.onto_projects(id, name, type_key, created_by, state_key)
VALUES (:'project_id', 'Trigger check', 'project.default', :'owner_actor', 'active');
SELECT pg_temp.verify(EXISTS (SELECT FROM public.onto_project_members WHERE project_id = :'project_id'
    AND actor_id = :'owner_actor' AND role_key = 'owner' AND access = 'admin'), 'owner membership');
INSERT INTO public.onto_project_members(project_id, actor_id, role_key, access)
VALUES (:'project_id', :'member_actor', 'viewer', 'read');
INSERT INTO public.onto_project_logs(id, project_id, entity_id, entity_type, action, changed_by)
VALUES (:'log_id', :'project_id', :'project_id', 'project', 'updated', :'owner_id');
SELECT pg_temp.verify((SELECT changed_by_actor_id = :'owner_actor' FROM public.onto_project_logs
    WHERE id = :'log_id'), 'project log actor attributed');
SELECT pg_temp.verify(EXISTS (SELECT FROM public.project_notification_batches WHERE project_id = :'project_id'
    AND recipient_user_id = :'member_id' AND action_counts @> '{"project.updated":1}'), 'activity batched for member');

INSERT INTO public.projects(id, user_id, name, slug)
VALUES (:'legacy_id', :'owner_id', 'Legacy history', 'legacy-history');
SELECT pg_temp.verify(EXISTS (SELECT FROM public.projects_history WHERE project_id = :'legacy_id'
    AND is_first_version AND project_data->>'name' = 'Legacy history'), 'project history snapshot');
INSERT INTO public.onto_documents(id, project_id, title, type_key, created_by)
VALUES (:'doc_id', :'project_id', 'Document', 'document.default', :'owner_actor');
INSERT INTO public.onto_public_pages(id, project_id, document_id, slug, title, created_by, updated_by)
VALUES (:'page_id', :'project_id', :'doc_id', 'first-slug', 'Page', :'owner_actor', :'owner_actor');
UPDATE public.onto_public_pages SET slug = 'second-slug' WHERE id = :'page_id';
SELECT pg_temp.verify(EXISTS (SELECT FROM public.onto_public_page_slug_history WHERE public_page_id = :'page_id'
    AND old_slug = 'first-slug' AND new_slug = 'second-slug'), 'public slug history');

INSERT INTO public.agent_runs(id, user_id, trigger, label, goal, context_type, status)
VALUES (:'run_id', :'owner_id', 'manual', 'Trigger check', 'Test broadcast', 'global', 'paused');
INSERT INTO public.agent_run_events(run_id, event_type) VALUES (:'run_id', 'run.started') RETURNING id AS event_id \gset
SELECT pg_temp.verify(EXISTS (SELECT FROM broadcasts WHERE topic = 'agent-run:' || :'run_id'
    AND event = 'agent-run-event' AND operation = 'INSERT' AND relation = 'agent_run_events'
    AND schema_name = 'public' AND row_id = :'event_id'), 'agent event handed to Realtime');

-- Per-transaction counters distinguish actual invocation from a merely enabled trigger.
DO $$
DECLARE
    target regprocedure;
BEGIN
    FOREACH target IN ARRAY ARRAY[
        'public.add_project_owner_membership()', 'public.agent_run_broadcast_event()',
        'public.ensure_user_notification_preferences()', 'public.log_billing_account_transition()',
        'public.notify_user_signup()', 'public.prevent_privilege_escalation()', 'public.save_project_version()',
        'public.set_project_log_actor()', 'public.set_user_trial_period()',
        'public.track_onto_public_page_slug_history()', 'public.trg_queue_project_activity_batch()'
    ]::regprocedure[] LOOP
        PERFORM pg_temp.verify(NOT has_function_privilege('anon', target, 'EXECUTE'), 'anon grant: ' || target);
        PERFORM pg_temp.verify(has_function_privilege('authenticated', target, 'EXECUTE')
            AND has_function_privilege('service_role', target, 'EXECUTE'), 'retained grants: ' || target);
        PERFORM pg_temp.verify(EXISTS (SELECT FROM pg_stat_xact_user_functions
            WHERE funcid = target AND calls > 0), 'never fired: ' || target);
    END LOOP;
END $$;

-- Also exercise a writer that actually lacks EXECUTE, without granting anon writes to an app table.
CREATE TEMP TABLE trial_probe(subscription_status text, trial_ends_at timestamptz);
CREATE TRIGGER set_trial BEFORE INSERT ON trial_probe
FOR EACH ROW EXECUTE FUNCTION public.set_user_trial_period();
GRANT INSERT ON trial_probe TO anon;
SET LOCAL ROLE anon;
INSERT INTO trial_probe(subscription_status) VALUES ('free');
RESET ROLE;
SELECT pg_temp.verify((SELECT subscription_status = 'trialing' AND trial_ends_at > now() FROM trial_probe),
    'trigger fired for an anonymous writer without function EXECUTE');
ROLLBACK;
