-- supabase/migrations/20261204201000_onto_edges_cleanup_on_hard_delete.sql
--
-- When an item row is really deleted, its links go with it.
--
-- Soft delete and archive keep links on purpose (20261203150000, 20261203170000): a restore
-- brings them back, readers skip the dead end, and the 30-day purge deletes the links before
-- the rows. But some paths delete the row itself with no edge cleanup, the permanent delete of
-- an archived doc (onto_document_delete_atomic) among them, leaving links that point at
-- nothing (11 found by the 12-03 cleanup). onto_edges ends have no foreign keys (an end can be
-- any kind), so this trigger is that foreign key's ON DELETE CASCADE.
--
-- After a purge has already removed the links it finds none (the (kind, id) indexes keep that
-- cheap). SECURITY DEFINER because the row delete already passed its own checks; a caller who
-- may delete the item but not, under RLS, its edges must not be blocked or leave orphans.

CREATE OR REPLACE FUNCTION private.onto_edges_drop_for_deleted_row()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
	v_kind text := TG_ARGV[0];
BEGIN
	DELETE FROM public.onto_edges
	WHERE (src_kind = v_kind AND src_id = OLD.id)
		OR (dst_kind = v_kind AND dst_id = OLD.id);
	RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.onto_edges_drop_for_deleted_row() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
	v_pair text[];
BEGIN
	FOREACH v_pair SLICE 1 IN ARRAY ARRAY[
		['onto_tasks', 'task'],
		['onto_documents', 'document'],
		['onto_goals', 'goal'],
		['onto_plans', 'plan'],
		['onto_milestones', 'milestone'],
		['onto_risks', 'risk'],
		['onto_events', 'event'],
		['onto_requirements', 'requirement'],
		['onto_metrics', 'metric'],
		['onto_sources', 'source']
	]
	LOOP
		EXECUTE format(
			'DROP TRIGGER IF EXISTS trg_%1$s_drop_edges ON public.%1$I',
			v_pair[1]
		);
		EXECUTE format(
			'CREATE TRIGGER trg_%1$s_drop_edges AFTER DELETE ON public.%1$I '
			'FOR EACH ROW EXECUTE FUNCTION private.onto_edges_drop_for_deleted_row(%2$L)',
			v_pair[1],
			v_pair[2]
		);
	END LOOP;
END;
$$;

-- Links already orphaned by a past hard delete.
DELETE FROM public.onto_edges e
WHERE (e.src_kind = 'task' AND NOT EXISTS (SELECT 1 FROM public.onto_tasks x WHERE x.id = e.src_id))
	OR (e.dst_kind = 'task' AND NOT EXISTS (SELECT 1 FROM public.onto_tasks x WHERE x.id = e.dst_id))
	OR (e.src_kind = 'document' AND NOT EXISTS (SELECT 1 FROM public.onto_documents x WHERE x.id = e.src_id))
	OR (e.dst_kind = 'document' AND NOT EXISTS (SELECT 1 FROM public.onto_documents x WHERE x.id = e.dst_id))
	OR (e.src_kind = 'goal' AND NOT EXISTS (SELECT 1 FROM public.onto_goals x WHERE x.id = e.src_id))
	OR (e.dst_kind = 'goal' AND NOT EXISTS (SELECT 1 FROM public.onto_goals x WHERE x.id = e.dst_id))
	OR (e.src_kind = 'plan' AND NOT EXISTS (SELECT 1 FROM public.onto_plans x WHERE x.id = e.src_id))
	OR (e.dst_kind = 'plan' AND NOT EXISTS (SELECT 1 FROM public.onto_plans x WHERE x.id = e.dst_id))
	OR (e.src_kind = 'milestone' AND NOT EXISTS (SELECT 1 FROM public.onto_milestones x WHERE x.id = e.src_id))
	OR (e.dst_kind = 'milestone' AND NOT EXISTS (SELECT 1 FROM public.onto_milestones x WHERE x.id = e.dst_id))
	OR (e.src_kind = 'risk' AND NOT EXISTS (SELECT 1 FROM public.onto_risks x WHERE x.id = e.src_id))
	OR (e.dst_kind = 'risk' AND NOT EXISTS (SELECT 1 FROM public.onto_risks x WHERE x.id = e.dst_id));
