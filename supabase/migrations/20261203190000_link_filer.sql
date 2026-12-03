-- supabase/migrations/20261203190000_link_filer.sql
--
-- Link filer: new tasks, plans and milestones that land in a project without a home (no plan,
-- milestone or goal above them) are filed by the decision model a couple of minutes later.
-- Items someone already placed are never touched; nothing filed is ever moved again.
--
-- 1. queue_type 'link_filer'.
-- 2. public.link_filing_decisions: one row per item the filer looked at (filed, suggested, left
--    loose, or undone), with the exact links it wrote, so a filing can be undone and an undone item
--    is never filed again.
-- 3. private.enqueue_link_filer(): AFTER INSERT on onto_tasks / onto_plans / onto_milestones queues
--    one debounced run per project (dedup key link_filer:<project>, 2 minutes out), for owners with
--    feature flag 'link_filer'. Best-effort: the insert always wins.
--
-- Plan: ~/.claude/plans/shimmering-squishing-cerf-of-d05b75e1-1a2c-4d91-9f0c-597b8dd25fe8.md
-- Eval: docs/research/jev-link-filer-2026-12/README.md
--
-- Rollback:
--   DROP TRIGGER IF EXISTS trg_onto_tasks_link_filer ON public.onto_tasks;
--   DROP TRIGGER IF EXISTS trg_onto_plans_link_filer ON public.onto_plans;
--   DROP TRIGGER IF EXISTS trg_onto_milestones_link_filer ON public.onto_milestones;
--   DROP FUNCTION IF EXISTS private.enqueue_link_filer();
--   DROP TABLE IF EXISTS public.link_filing_decisions;
--   (the queue_type value stays.)

DO $$ BEGIN
	ALTER TYPE queue_type ADD VALUE IF NOT EXISTS 'link_filer';
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Decisions
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.link_filing_decisions (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	project_id uuid NOT NULL REFERENCES public.onto_projects(id) ON DELETE CASCADE,
	-- The project owner whose flag turned the filer on.
	user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
	item_kind text NOT NULL CHECK (item_kind IN ('task', 'plan', 'milestone')),
	item_id uuid NOT NULL,
	outcome text NOT NULL CHECK (outcome IN ('filed', 'suggested', 'left', 'undone')),
	target_kind text CHECK (target_kind IS NULL OR target_kind IN ('plan', 'milestone', 'goal')),
	target_id uuid,
	confidence real CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
	-- { optionKey: probability } and { optionKey: { kind, id } | null } as the model saw them.
	probabilities jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(probabilities) = 'object'),
	options jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(options) = 'object'),
	-- Suggested homes (outcome 'suggested'): [{ kind, id, p }].
	suggestions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(suggestions) = 'array'),
	-- The onto_edges rows this filing created: [{ id, src_kind, src_id, rel, dst_kind, dst_id }].
	edges_written jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(edges_written) = 'array'),
	policy_version text NOT NULL,
	chat_session_id uuid,
	run_id uuid NOT NULL,
	-- How many times the item was asked (an item left loose is asked again when a new home appears).
	attempts integer NOT NULL DEFAULT 1 CHECK (attempts >= 1),
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	CONSTRAINT link_filing_decisions_target_shape CHECK (
		(outcome = 'filed' AND target_kind IS NOT NULL AND target_id IS NOT NULL)
		OR outcome <> 'filed'
	)
);

COMMENT ON TABLE public.link_filing_decisions IS
	'Where the link filer put new tasks, plans and milestones that had no home (or why it left them loose), with the links it wrote so a filing can be undone. An undone item is never filed again.';

CREATE UNIQUE INDEX IF NOT EXISTS link_filing_decisions_item_idx
	ON public.link_filing_decisions (item_kind, item_id);
CREATE INDEX IF NOT EXISTS link_filing_decisions_project_idx
	ON public.link_filing_decisions (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS link_filing_decisions_chat_idx
	ON public.link_filing_decisions (chat_session_id)
	WHERE chat_session_id IS NOT NULL;

ALTER TABLE public.link_filing_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.link_filing_decisions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.link_filing_decisions TO authenticated;
GRANT ALL ON public.link_filing_decisions TO service_role;

DROP POLICY IF EXISTS link_filing_decisions_select_members ON public.link_filing_decisions;
CREATE POLICY link_filing_decisions_select_members ON public.link_filing_decisions
	FOR SELECT TO authenticated
	USING (public.current_actor_has_project_member_access(project_id, 'read'));

-- Project fold classifies every column that points at a project.
DO $fold$
BEGIN
	IF to_regclass('private.project_fold_table_policy') IS NOT NULL THEN
		INSERT INTO private.project_fold_table_policy (table_schema, table_name, column_name, action, reason)
		VALUES
			('public', 'link_filing_decisions', 'project_id', 'leave_behind',
				'Filing decisions are history of the project they were made in; a folded item is not filed again.')
		ON CONFLICT DO NOTHING;
	END IF;
END $fold$;

-- ---------------------------------------------------------------------------
-- 2. Queue one debounced run per project when a task, plan or milestone lands
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.enqueue_link_filer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
	v_user_id uuid;
BEGIN
	IF NEW.deleted_at IS NOT NULL THEN
		RETURN NULL;
	END IF;

	SELECT a.user_id INTO v_user_id
	FROM public.onto_projects AS p
	JOIN public.onto_actors AS a ON a.id = p.created_by
	WHERE p.id = NEW.project_id
		AND p.deleted_at IS NULL
		AND coalesce(p.kind, '') <> 'workspace';
	IF v_user_id IS NULL THEN
		RETURN NULL;
	END IF;

	IF NOT EXISTS (
		SELECT 1 FROM public.feature_flags AS f
		WHERE f.user_id = v_user_id AND f.feature_name = 'link_filer' AND f.enabled
	) THEN
		RETURN NULL;
	END IF;

	-- One pending run per project: items made in a burst share it (the dedup key holds while the
	-- job is pending), and the run reads whatever is unplaced when it starts.
	PERFORM public.add_queue_job(
		v_user_id,
		'link_filer',
		jsonb_build_object('userId', v_user_id, 'projectId', NEW.project_id),
		20,
		now() + interval '2 minutes',
		'link_filer:' || NEW.project_id
	);
	RETURN NULL;
EXCEPTION WHEN OTHERS THEN
	-- Filing is optional; the insert must always win.
	RAISE WARNING 'enqueue_link_filer failed for %: %', NEW.project_id, SQLERRM;
	RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.enqueue_link_filer() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_onto_tasks_link_filer ON public.onto_tasks;
CREATE TRIGGER trg_onto_tasks_link_filer
	AFTER INSERT ON public.onto_tasks
	FOR EACH ROW EXECUTE FUNCTION private.enqueue_link_filer();

DROP TRIGGER IF EXISTS trg_onto_plans_link_filer ON public.onto_plans;
CREATE TRIGGER trg_onto_plans_link_filer
	AFTER INSERT ON public.onto_plans
	FOR EACH ROW EXECUTE FUNCTION private.enqueue_link_filer();

DROP TRIGGER IF EXISTS trg_onto_milestones_link_filer ON public.onto_milestones;
CREATE TRIGGER trg_onto_milestones_link_filer
	AFTER INSERT ON public.onto_milestones
	FOR EACH ROW EXECUTE FUNCTION private.enqueue_link_filer();

COMMIT;
