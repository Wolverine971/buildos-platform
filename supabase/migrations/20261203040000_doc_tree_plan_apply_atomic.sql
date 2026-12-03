-- supabase/migrations/20261203040000_doc_tree_plan_apply_atomic.sql
--
-- Rearranging a project's document tree in one step (doc-tree-plan.ts in shared-agent-ops).
--
-- A plan can create folders and move documents. The application computes the new tree from
-- the tree it just read and saves it conditionally on that tree's version. This function is
-- the save: the new folder rows, the tree write (through the existing version-checked
-- onto_project_doc_structure_update_atomic), and the removal of folders an undo no longer
-- needs all happen in one transaction. If the version moved, the tree command raises
-- doc_structure_version_conflict and everything here rolls back with it: no orphan folders.
--
-- SECURITY INVOKER: it runs as the signed-in person who clicked Apply or Undo on a rearrange
-- card. It takes the project write lock first (onto_lock_project_for_write, which also decides
-- write access from auth.uid()), and the folder rows are written under the caller's own
-- row-level security.

BEGIN;

CREATE FUNCTION public.onto_project_doc_tree_plan_apply_atomic(
	p_project_id uuid,
	p_expected_version integer,
	p_next_structure jsonb,
	p_children_updates jsonb DEFAULT '[]'::jsonb,
	p_create_folders jsonb DEFAULT '[]'::jsonb,
	p_remove_folder_ids uuid[] DEFAULT '{}'::uuid[],
	p_changed_by uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
	v_actor uuid;
	v_folders jsonb := coalesce(p_create_folders, '[]'::jsonb);
	v_remove uuid[] := coalesce(p_remove_folder_ids, '{}'::uuid[]);
	v_wanted integer;
	v_present integer;
	v_removed integer;
	v_structure jsonb;
BEGIN
	IF p_project_id IS NULL OR p_expected_version IS NULL OR p_next_structure IS NULL THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'doc_tree_plan_invalid_arguments';
	END IF;

	IF jsonb_typeof(v_folders) <> 'array'
		OR jsonb_array_length(v_folders) > 40
		OR coalesce(array_length(v_remove, 1), 0) > 40
		OR EXISTS (
			SELECT 1
			FROM jsonb_array_elements(v_folders) AS folder(value)
			WHERE jsonb_typeof(folder.value) <> 'object'
				OR coalesce(folder.value->>'id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
				OR btrim(coalesce(folder.value->>'title', '')) = ''
				OR char_length(folder.value->>'title') > 200
		) THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'doc_tree_plan_invalid_folders';
	END IF;

	-- Lock first, write second (project_write_lock_first). The helper returns false for a
	-- caller without write access and for a missing project alike, so neither is revealed.
	IF NOT public.onto_lock_project_for_write(p_project_id) THEN
		RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'doc_structure_access_denied';
	END IF;

	v_actor := CASE
		WHEN coalesce(auth.role(), '') = 'service_role' THEN p_changed_by
		ELSE public.current_actor_id()
	END;
	IF v_actor IS NULL AND jsonb_array_length(v_folders) > 0 THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'doc_tree_plan_actor_required';
	END IF;

	-- New folders. Ids are deterministic per plan, so a repeated request finds its own rows.
	INSERT INTO public.onto_documents (
		id, project_id, created_by, title, description, type_key, state_key, content, props
	)
	SELECT
		(folder.value->>'id')::uuid,
		p_project_id,
		v_actor,
		btrim(folder.value->>'title'),
		nullif(btrim(coalesce(folder.value->>'description', '')), ''),
		'document.default',
		'draft',
		'',
		jsonb_build_object('origin', 'doc_tree_plan')
	FROM jsonb_array_elements(v_folders) AS folder(value)
	ON CONFLICT (id) DO NOTHING;

	-- Every folder the plan names must now be a live document of THIS project. A collision
	-- with some other row (another project, a deleted row) stops the whole save.
	SELECT count(*) INTO v_wanted FROM jsonb_array_elements(v_folders);
	SELECT count(*) INTO v_present
	FROM public.onto_documents AS document
	WHERE document.project_id = p_project_id
		AND document.deleted_at IS NULL
		AND document.id IN (
			SELECT (folder.value->>'id')::uuid FROM jsonb_array_elements(v_folders) AS folder(value)
		);
	IF v_present <> v_wanted THEN
		RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'doc_tree_plan_folder_conflict';
	END IF;

	-- The tree write: checks the version, records history, updates the per-document child
	-- caches. A stale version raises here and undoes the inserts above.
	v_structure := public.onto_project_doc_structure_update_atomic(
		p_project_id,
		p_expected_version,
		p_next_structure,
		'reorganize',
		v_actor,
		coalesce(p_children_updates, '[]'::jsonb)
	);

	-- Undo: remove folders this feature created, only while they are still empty shells.
	-- Anything a person has written into, or a row from elsewhere, refuses the whole save.
	IF coalesce(array_length(v_remove, 1), 0) > 0 THEN
		UPDATE public.onto_documents AS document
		SET deleted_at = now()
		WHERE document.id = ANY (v_remove)
			AND document.project_id = p_project_id
			AND document.deleted_at IS NULL
			AND document.props->>'origin' = 'doc_tree_plan'
			AND btrim(coalesce(document.content, '')) = '';
		GET DIAGNOSTICS v_removed = ROW_COUNT;
		IF v_removed <> (SELECT count(DISTINCT id) FROM unnest(v_remove) AS id) THEN
			RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'doc_tree_plan_folder_not_removable';
		END IF;
	END IF;

	RETURN jsonb_build_object(
		'structure', v_structure,
		'created_folder_count', v_wanted,
		'removed_folder_count', coalesce(v_removed, 0)
	);
END;
$$;

COMMENT ON FUNCTION public.onto_project_doc_tree_plan_apply_atomic(uuid, integer, jsonb, jsonb, jsonb, uuid[], uuid) IS
	'One-transaction save for a document-tree plan: new folder rows + version-checked tree write + removal of empty plan-created folders (undo). Raises doc_structure_version_conflict when the tree moved.';

REVOKE ALL ON FUNCTION public.onto_project_doc_tree_plan_apply_atomic(uuid, integer, jsonb, jsonb, jsonb, uuid[], uuid)
	FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.onto_project_doc_tree_plan_apply_atomic(uuid, integer, jsonb, jsonb, jsonb, uuid[], uuid)
	TO authenticated, service_role;

COMMIT;
