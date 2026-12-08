-- These functions are invoked by existing table triggers. Remove both sources
-- of anonymous EXECUTE while preserving the signed-in and service grants.
BEGIN;
SET LOCAL lock_timeout = '3s';

REVOKE EXECUTE ON FUNCTION
    public.add_project_owner_membership(),
    public.agent_run_broadcast_event(),
    public.ensure_user_notification_preferences(),
    public.log_billing_account_transition(),
    public.notify_user_signup(),
    public.prevent_privilege_escalation(),
    public.save_project_version(),
    public.set_project_log_actor(),
    public.set_user_trial_period(),
    public.track_onto_public_page_slug_history(),
    public.trg_queue_project_activity_batch()
FROM PUBLIC, anon;

COMMIT;
