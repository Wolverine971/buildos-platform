-- Parent-chat task and document creation. Add child write access to the existing
-- viewer-filtered family response; its signature and grants are preserved.
BEGIN;

CREATE OR REPLACE FUNCTION public.onto_project_family_v1(
	p_project_id uuid,
	p_actor_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
	v_actor uuid;
	v_project record;
	v_parent record;
	v_parent_json jsonb;
	v_shelf jsonb := '[]'::jsonb;
	v_children jsonb := '[]'::jsonb;
	v_admin_here boolean;
BEGIN
	IF p_project_id IS NULL THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'project_family_invalid_arguments';
	END IF;

	IF coalesce(auth.role(), '') = 'service_role' THEN
		v_actor := p_actor_id;
	ELSIF auth.uid() IS NOT NULL THEN
		v_actor := public.current_actor_id();
	END IF;
	IF v_actor IS NULL
		OR NOT public.actor_has_project_member_access(v_actor, p_project_id, 'read') THEN
		RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'project_family_access_denied';
	END IF;

	SELECT project.id, project.parent_project_id, project.shared_folder_document_id
	INTO v_project
	FROM public.onto_projects AS project
	WHERE project.id = p_project_id AND project.deleted_at IS NULL;
	IF NOT FOUND THEN
		RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'project_not_found';
	END IF;

	v_admin_here := public.actor_has_project_member_access(v_actor, p_project_id, 'admin');

	IF v_project.parent_project_id IS NOT NULL THEN
		SELECT
			project.id,
			project.name,
			project.state_key,
			project.shared_folder_document_id,
			project.doc_structure
		INTO v_parent
		FROM public.onto_projects AS project
		WHERE project.id = v_project.parent_project_id
			AND project.deleted_at IS NULL
			AND project.archived_at IS NULL;

		IF FOUND AND public.actor_has_project_member_access(v_actor, v_parent.id, 'read') THEN
			v_parent_json := jsonb_build_object(
				'id', v_parent.id,
				'name', v_parent.name,
				'state_key', v_parent.state_key,
				'can_write', public.actor_has_project_member_access(v_actor, v_parent.id, 'write'),
				'can_detach', v_admin_here
					OR public.actor_has_project_member_access(v_actor, v_parent.id, 'admin'),
				'shared_folder_document_id', v_parent.shared_folder_document_id,
				-- All children count toward "shown in N projects"; only readable ones are named.
				'child_count', (
					SELECT count(*) FROM public.onto_projects AS c
					WHERE c.parent_project_id = v_parent.id AND c.deleted_at IS NULL
				)
			);

			IF v_parent.shared_folder_document_id IS NOT NULL THEN
				WITH RECURSIVE tree AS (
					SELECT
						node.value->>'id' AS id,
						NULL::text AS parent_id,
						node.value->'children' AS children,
						ARRAY[node.ordinality]::bigint[] AS path
					FROM jsonb_array_elements(
						CASE WHEN jsonb_typeof(v_parent.doc_structure->'root') = 'array'
							THEN v_parent.doc_structure->'root' ELSE '[]'::jsonb END
					) WITH ORDINALITY AS node(value, ordinality)
					UNION ALL
					SELECT
						child.value->>'id',
						tree.id,
						child.value->'children',
						tree.path || child.ordinality
					FROM tree
					CROSS JOIN LATERAL jsonb_array_elements(
						CASE WHEN jsonb_typeof(tree.children) = 'array'
							THEN tree.children ELSE '[]'::jsonb END
					) WITH ORDINALITY AS child(value, ordinality)
					WHERE array_length(tree.path, 1) < 24
				),
				folder AS (
					SELECT tree.path FROM tree
					WHERE tree.id = v_parent.shared_folder_document_id::text
					LIMIT 1
				)
				SELECT coalesce(jsonb_agg(jsonb_build_object(
					'id', doc.id,
					'title', doc.title,
					'description', doc.description,
					'type_key', doc.type_key,
					'state_key', doc.state_key,
					'updated_at', doc.updated_at,
					'tree_parent_id', CASE
						WHEN tree.parent_id = v_parent.shared_folder_document_id::text THEN NULL
						ELSE tree.parent_id
					END,
					'depth', array_length(tree.path, 1) - array_length(folder.path, 1) - 1
				) ORDER BY tree.path), '[]'::jsonb)
				INTO v_shelf
				FROM tree
				CROSS JOIN folder
				JOIN public.onto_documents AS doc
					ON doc.id::text = tree.id
					AND doc.project_id = v_parent.id
					AND doc.deleted_at IS NULL
					AND doc.archived_at IS NULL
					AND doc.state_key::text <> 'archived'
				WHERE array_length(tree.path, 1) > array_length(folder.path, 1)
					AND tree.path[1:array_length(folder.path, 1)] = folder.path;
			END IF;
		END IF;
	END IF;

	SELECT coalesce(jsonb_agg(jsonb_build_object(
		'id', c.id,
		'name', c.name,
		'state_key', c.state_key,
		'next_step_short', c.next_step_short,
		'updated_at', c.updated_at,
		'can_write', public.actor_has_project_member_access(v_actor, c.id, 'write'),
		'can_detach', v_admin_here
			OR public.actor_has_project_member_access(v_actor, c.id, 'admin')
	) ORDER BY c.updated_at DESC), '[]'::jsonb)
	INTO v_children
	FROM public.onto_projects AS c
	WHERE c.parent_project_id = p_project_id
		AND c.deleted_at IS NULL
		AND c.archived_at IS NULL
		AND public.actor_has_project_member_access(v_actor, c.id, 'read');

	RETURN jsonb_build_object(
		'project_id', p_project_id,
		'parent', v_parent_json,
		'shelf', v_shelf,
		'children', v_children,
		'own_shared_folder_document_id', v_project.shared_folder_document_id,
		'child_count', (
			SELECT count(*) FROM public.onto_projects AS c
			WHERE c.parent_project_id = p_project_id AND c.deleted_at IS NULL
		)
	);
END;
$$;

-- Same ordered project locks as attach/detach. Lock membership rows too: a
-- concurrent revocation either wins before this check or waits for the commit.
CREATE FUNCTION private.lock_chat_subproject_for_create(p_parent uuid, p_child uuid, p_actor uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
	PERFORM 1 FROM public.onto_projects WHERE id IN (p_parent, p_child) ORDER BY id FOR UPDATE;
	PERFORM 1 FROM public.onto_project_members
	WHERE actor_id = p_actor AND project_id IN (p_parent, p_child) AND removed_at IS NULL
	ORDER BY project_id FOR SHARE;

	IF NOT EXISTS (
		SELECT 1 FROM public.onto_projects c JOIN public.onto_projects p ON p.id = c.parent_project_id
		WHERE c.id = p_child AND p.id = p_parent
			AND c.deleted_at IS NULL AND c.archived_at IS NULL
			AND p.deleted_at IS NULL AND p.archived_at IS NULL
	) OR NOT public.actor_has_project_member_access(p_actor, p_parent, 'read')
	  OR NOT public.actor_has_project_member_access(p_actor, p_child, 'write') THEN
		RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'chat_subproject_access_changed';
	END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.lock_chat_subproject_for_create(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.lock_chat_subproject_for_create(uuid, uuid, uuid) TO service_role;

-- Delegate all task semantics, including idempotent replay and plan placement,
-- to the same command used by ordinary project writes.
CREATE FUNCTION public.onto_chat_create_subproject_task(
	p_parent_project_id uuid, p_task jsonb, p_relationship_plan jsonb,
	p_sync_assignees boolean, p_assignee_actor_ids uuid[], p_assigned_by_actor_id uuid,
	p_source text, p_idempotency_key text, p_table_row jsonb DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
	child uuid := (p_task->>'project_id')::uuid;
	actor uuid := (p_task->>'created_by')::uuid;
	saved jsonb;
	task_id uuid;
	table_id uuid := (p_table_row->>'documentId')::uuid;
	row_id uuid := (p_table_row->>'rowId')::uuid;
	anchor_number integer := (p_table_row->>'rowNumber')::integer;
	linked boolean;
BEGIN
	PERFORM private.lock_chat_subproject_for_create(p_parent_project_id, child, actor);
	IF p_table_row IS NOT NULL AND NOT EXISTS (
		SELECT 1 FROM public.onto_documents d JOIN public.onto_document_rows r ON r.document_id = d.id
		WHERE d.id = table_id AND d.project_id = child AND d.deleted_at IS NULL AND d.archived_at IS NULL
			AND (d.type_key = 'document.table' OR d.type_key LIKE 'document.table.%')
			AND r.id = row_id AND r.row_number = anchor_number AND r.deleted_at IS NULL
		FOR SHARE OF d, r
	) THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'chat_subproject_table_row_unavailable';
	END IF;
	saved := public.onto_task_create_with_relationships_atomic(p_task, p_relationship_plan,
		p_sync_assignees, p_assignee_actor_ids, p_assigned_by_actor_id, p_source, p_idempotency_key);
	IF p_table_row IS NOT NULL THEN
		task_id := (saved#>>'{task,id}')::uuid;
		IF (saved->>'idempotent_replay')::boolean IS TRUE THEN
			SELECT EXISTS (SELECT 1 FROM public.onto_edges e WHERE e.project_id = child
				AND e.src_kind = 'task' AND e.src_id = task_id AND e.rel = 'task_has_document'
				AND e.dst_kind = 'document' AND e.dst_id = table_id AND e.props->>'role' = 'table_row'
				AND e.props->>'row_id' = row_id::text) INTO linked;
		ELSE
			INSERT INTO public.onto_edges(project_id, src_kind, src_id, rel, dst_kind, dst_id, props)
			VALUES (child, 'task', task_id, 'task_has_document', 'document', table_id,
				jsonb_build_object('role','table_row','row_id',row_id,'row_number',anchor_number,
					'origin_task_id',task_id,'created_at',now(),'created_by',actor));
			linked := true;
		END IF;
		saved := saved || jsonb_build_object('table_row_linked', linked);
	END IF;
	RETURN saved;
END;
$$;
REVOKE ALL ON FUNCTION public.onto_chat_create_subproject_task(uuid,jsonb,jsonb,boolean,uuid[],uuid,text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.onto_chat_create_subproject_task(uuid,jsonb,jsonb,boolean,uuid[],uuid,text,text,jsonb) TO service_role;

-- The gateway prepares the ordinary document-tree edit. Commit the new row
-- with the existing version-checked tree command; a moved folder rolls both back.
CREATE FUNCTION public.onto_chat_create_subproject_document(
	p_parent_project_id uuid, p_document jsonb, p_folder_id uuid,
	p_expected_version integer, p_next_structure jsonb, p_children_updates jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
	d public.onto_documents := jsonb_populate_record(NULL::public.onto_documents, p_document);
	saved public.onto_documents;
	replayed boolean;
BEGIN
	PERFORM private.lock_chat_subproject_for_create(p_parent_project_id, d.project_id, d.created_by);
	SELECT * INTO saved FROM public.onto_documents
	WHERE id = d.id AND project_id = d.project_id AND created_by = d.created_by
		AND deleted_at IS NULL AND archived_at IS NULL;
	replayed := FOUND;
	IF NOT replayed THEN
		IF p_folder_id IS NOT NULL AND NOT EXISTS (
			SELECT 1 FROM public.onto_documents WHERE id = p_folder_id AND project_id = d.project_id
				AND deleted_at IS NULL AND archived_at IS NULL AND state_key::text <> 'archived'
			FOR SHARE
		) THEN
			RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'chat_subproject_folder_unavailable';
		END IF;
		INSERT INTO public.onto_documents (id, project_id, created_by, title, description, type_key, state_key, content, props)
		VALUES (d.id, d.project_id, d.created_by, d.title, d.description, d.type_key, d.state_key, d.content, d.props)
		RETURNING * INTO saved;
		PERFORM public.onto_project_doc_structure_update_atomic(d.project_id, p_expected_version,
			p_next_structure, 'create', d.created_by, p_children_updates);
	END IF;
	RETURN jsonb_build_object('replayed', replayed, 'document', jsonb_build_object(
		'id', saved.id, 'project_id', saved.project_id, 'title', saved.title, 'description', saved.description,
		'type_key', saved.type_key, 'state_key', saved.state_key, 'content', saved.content, 'props', saved.props,
		'children', saved.children, 'created_by', saved.created_by, 'created_at', saved.created_at,
		'updated_at', saved.updated_at, 'archived_at', saved.archived_at, 'deleted_at', saved.deleted_at));
END;
$$;
REVOKE ALL ON FUNCTION public.onto_chat_create_subproject_document(uuid,jsonb,uuid,integer,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.onto_chat_create_subproject_document(uuid,jsonb,uuid,integer,jsonb,jsonb) TO service_role;
COMMIT;
