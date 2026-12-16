-- supabase/migrations/20261215210000_label_chat_saved_text_queue_type.sql
-- Tasker 178 (a long paste stays readable for the whole chat), part 1 of 2: queue type only.
--
-- Isolated because PostgreSQL enum additions are irreversible without rebuilding
-- the enum, and the value must commit before any label_chat_saved_text job is
-- enqueued. Precedent: 20260922230000_chat_capture_checkpoint_queue_type.sql.

ALTER TYPE public.queue_type
	ADD VALUE IF NOT EXISTS 'label_chat_saved_text';
