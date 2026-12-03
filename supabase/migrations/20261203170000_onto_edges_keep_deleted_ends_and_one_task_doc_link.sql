-- supabase/migrations/20261203170000_onto_edges_keep_deleted_ends_and_one_task_doc_link.sql
-- Two link rules (follow-up to 20261203150000_onto_edges_one_time_cleanup.sql):
--
-- 1. Replacing an item's "supports goal" / "aims at milestone" / other semantic links no
--    longer deletes links whose other end is soft-deleted. Pickers and the chat only see live
--    items, so a full-list replace used to wipe links to deleted goals and milestones, and
--    restoring the item did not bring its links back. Links to missing records still go.
--    Function bodies below are production's live definitions (pg_get_functiondef,
--    2026-12-03) with only the replace DELETE conditions changed. CREATE OR REPLACE keeps
--    their grants (authenticated + service_role for the two plan appliers, service_role only
--    for onto_edge_link_atomic).
--
-- 2. One link per task/doc pair. task_has_document (doc is in the task's workspace, with role
--    props) and references (loose linked doc) meant the same pair was saved twice (32 pairs
--    before the cleanup). A BEFORE INSERT rule covers every writer:
--      * inserting task_has_document removes a references link for the same pair;
--      * inserting references for a pair that already has task_has_document is skipped.
--    onto_edge_link_atomic answers a skipped insert with the existing workspace link.

begin;

set local lock_timeout = '5s';

-- True when the record exists and is soft-deleted.
create or replace function private.onto_edge_end_soft_deleted(p_kind text, p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
	select coalesce(case p_kind
		when 'goal' then (select x.deleted_at is not null from public.onto_goals x where x.id = p_id)
		when 'milestone' then (select x.deleted_at is not null from public.onto_milestones x where x.id = p_id)
		when 'plan' then (select x.deleted_at is not null from public.onto_plans x where x.id = p_id)
		when 'task' then (select x.deleted_at is not null from public.onto_tasks x where x.id = p_id)
		when 'document' then (select x.deleted_at is not null from public.onto_documents x where x.id = p_id)
		when 'risk' then (select x.deleted_at is not null from public.onto_risks x where x.id = p_id)
		when 'event' then (select x.deleted_at is not null from public.onto_events x where x.id = p_id)
	end, false);
$fn$;

revoke all on function private.onto_edge_end_soft_deleted(text, uuid) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.onto_apply_relationship_plan_atomic(p_project_id uuid, p_plan jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
	v_reference jsonb;
	v_mutation jsonb;
	v_edge jsonb;
	v_expected_edges jsonb;
	v_desired_edges jsonb;
	v_containment_mutations jsonb;
	v_kind text;
	v_entity_id uuid;
	v_direction text;
	v_mode text;
	v_rel text;
	v_conflict boolean;
	v_rows integer;
	v_deleted integer := 0;
	v_updated integer := 0;
	v_inserted integer := 0;
BEGIN
	IF p_project_id IS NULL OR p_plan IS NULL OR jsonb_typeof(p_plan) <> 'object' THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
	END IF;

	IF jsonb_typeof(coalesce(p_plan->'references', '[]'::jsonb)) <> 'array'
		OR jsonb_typeof(coalesce(p_plan->'semantic', '[]'::jsonb)) <> 'array'
		OR jsonb_typeof(coalesce(p_plan->'projectEdges', '[]'::jsonb)) <> 'array'
		OR jsonb_typeof(coalesce(p_plan->'childContainment', '[]'::jsonb)) <> 'array'
		OR (
			p_plan->'entityContainment' IS NOT NULL
			AND jsonb_typeof(p_plan->'entityContainment') NOT IN ('object', 'null')
		) THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
	END IF;

	IF coalesce(auth.role(), '') <> 'service_role'
		AND NOT public.current_actor_has_project_member_access(p_project_id, 'write') THEN
		RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'relationship_plan_access_denied';
	END IF;

	PERFORM 1
	FROM public.onto_projects project
	WHERE project.id = p_project_id AND project.deleted_at IS NULL
	FOR UPDATE;

	IF NOT FOUND THEN
		RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'relationship_plan_project_not_found';
	END IF;

	FOR v_reference IN
		SELECT value FROM jsonb_array_elements(coalesce(p_plan->'references', '[]'::jsonb))
	LOOP
		BEGIN
			v_kind := v_reference->>'kind';
			v_entity_id := (v_reference->>'id')::uuid;
		EXCEPTION WHEN OTHERS THEN
			RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
		END;

		IF NOT public.onto_relationship_entity_in_project(p_project_id, v_kind, v_entity_id) THEN
			RAISE EXCEPTION USING
				ERRCODE = 'P0002',
				MESSAGE = format('relationship_reference_not_found:%s', coalesce(v_kind, 'unknown'));
		END IF;
	END LOOP;

	v_containment_mutations := coalesce(p_plan->'childContainment', '[]'::jsonb);
	IF jsonb_typeof(p_plan->'entityContainment') = 'object' THEN
		v_containment_mutations := jsonb_build_array(p_plan->'entityContainment') || v_containment_mutations;
	END IF;

	FOR v_mutation IN SELECT value FROM jsonb_array_elements(v_containment_mutations)
	LOOP
		BEGIN
			v_kind := v_mutation->'child'->>'kind';
			v_entity_id := (v_mutation->'child'->>'id')::uuid;
		EXCEPTION WHEN OTHERS THEN
			RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
		END;

		IF NOT public.onto_relationship_entity_in_project(p_project_id, v_kind, v_entity_id) THEN
			RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'relationship_containment_child_not_found';
		END IF;

		v_expected_edges := v_mutation->'expectedEdges';
		v_desired_edges := coalesce(v_mutation->'desiredEdges', '[]'::jsonb);

		IF coalesce(v_mutation->>'type', '') <> 'containment'
			OR NOT (v_mutation ? 'expectedEdges')
			OR NOT (v_mutation ? 'desiredEdges')
			OR jsonb_typeof(v_desired_edges) <> 'array'
			OR (v_expected_edges IS NOT NULL AND jsonb_typeof(v_expected_edges) NOT IN ('array', 'null')) THEN
			RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
		END IF;

		FOR v_edge IN
			SELECT value FROM jsonb_array_elements(
				CASE WHEN jsonb_typeof(v_expected_edges) = 'array' THEN v_expected_edges ELSE '[]'::jsonb END
				|| v_desired_edges
			)
		LOOP
			BEGIN
				IF (v_edge->>'project_id')::uuid IS DISTINCT FROM p_project_id
					OR coalesce(v_edge->>'dst_kind', '') <> v_kind
					OR (v_edge->>'dst_id')::uuid IS DISTINCT FROM v_entity_id
					OR NOT public.onto_relationship_entity_in_project(
						p_project_id,
						v_edge->>'src_kind',
						(v_edge->>'src_id')::uuid
					)
					OR coalesce(v_edge->>'rel', '') NOT IN (
						'has_goal', 'has_milestone', 'has_plan', 'has_task', 'has_risk',
						'has_requirement', 'has_metric', 'has_part', 'has_event', 'contains'
					) THEN
					RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
				END IF;
			EXCEPTION WHEN invalid_text_representation THEN
				RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
			END;
		END LOOP;

		IF jsonb_typeof(v_expected_edges) = 'array' THEN
			SELECT
				(
					SELECT count(*) FROM public.onto_edges edge
					WHERE edge.project_id = p_project_id
						AND edge.dst_kind = v_kind
						AND edge.dst_id = v_entity_id
						AND edge.rel IN (
							'has_goal', 'has_milestone', 'has_plan', 'has_task', 'has_risk',
							'has_requirement', 'has_metric', 'has_part', 'has_event', 'contains'
						)
				) <> jsonb_array_length(v_expected_edges)
				OR EXISTS (
					SELECT 1 FROM public.onto_edges edge
					WHERE edge.project_id = p_project_id
						AND edge.dst_kind = v_kind
						AND edge.dst_id = v_entity_id
						AND edge.rel IN (
							'has_goal', 'has_milestone', 'has_plan', 'has_task', 'has_risk',
							'has_requirement', 'has_metric', 'has_part', 'has_event', 'contains'
						)
						AND NOT EXISTS (
							SELECT 1
							FROM jsonb_to_recordset(v_expected_edges) AS expected(
								project_id uuid, src_kind text, src_id uuid, dst_kind text,
								dst_id uuid, rel text, props jsonb
							)
							WHERE expected.project_id = edge.project_id
								AND expected.src_kind = edge.src_kind
								AND expected.src_id = edge.src_id
								AND expected.dst_kind = edge.dst_kind
								AND expected.dst_id = edge.dst_id
								AND expected.rel = edge.rel
								AND coalesce(expected.props, '{}'::jsonb) = edge.props
						)
				)
				OR EXISTS (
					SELECT 1
					FROM jsonb_to_recordset(v_expected_edges) AS expected(
						project_id uuid, src_kind text, src_id uuid, dst_kind text,
						dst_id uuid, rel text, props jsonb
					)
					WHERE NOT EXISTS (
						SELECT 1 FROM public.onto_edges edge
						WHERE edge.project_id = p_project_id
							AND edge.dst_kind = v_kind
							AND edge.dst_id = v_entity_id
							AND edge.src_kind = expected.src_kind
							AND edge.src_id = expected.src_id
							AND edge.rel = expected.rel
							AND edge.props = coalesce(expected.props, '{}'::jsonb)
					)
				)
			INTO v_conflict;

			IF v_conflict THEN
				RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'relationship_containment_conflict';
			END IF;
		END IF;

		DELETE FROM public.onto_edges edge
		WHERE edge.project_id = p_project_id
			AND edge.dst_kind = v_kind
			AND edge.dst_id = v_entity_id
			AND edge.rel IN (
				'has_goal', 'has_milestone', 'has_plan', 'has_task', 'has_risk',
				'has_requirement', 'has_metric', 'has_part', 'has_event', 'contains'
			)
			AND NOT EXISTS (
				SELECT 1
				FROM jsonb_to_recordset(v_desired_edges) AS desired(
					project_id uuid, src_kind text, src_id uuid, dst_kind text,
					dst_id uuid, rel text, props jsonb
				)
				WHERE desired.src_kind = edge.src_kind
					AND desired.src_id = edge.src_id
					AND desired.rel = edge.rel
					AND desired.dst_kind = edge.dst_kind
					AND desired.dst_id = edge.dst_id
			);
		GET DIAGNOSTICS v_rows = ROW_COUNT;
		v_deleted := v_deleted + v_rows;

		UPDATE public.onto_edges edge
		SET props = coalesce(desired.props, '{}'::jsonb)
		FROM jsonb_to_recordset(v_desired_edges) AS desired(
			project_id uuid, src_kind text, src_id uuid, dst_kind text,
			dst_id uuid, rel text, props jsonb
		)
		WHERE edge.project_id = p_project_id
			AND edge.src_kind = desired.src_kind
			AND edge.src_id = desired.src_id
			AND edge.rel = desired.rel
			AND edge.dst_kind = desired.dst_kind
			AND edge.dst_id = desired.dst_id
			AND edge.props IS DISTINCT FROM coalesce(desired.props, '{}'::jsonb);
		GET DIAGNOSTICS v_rows = ROW_COUNT;
		v_updated := v_updated + v_rows;

		INSERT INTO public.onto_edges (project_id, src_kind, src_id, rel, dst_kind, dst_id, props)
		SELECT p_project_id, desired.src_kind, desired.src_id, desired.rel,
			desired.dst_kind, desired.dst_id, coalesce(desired.props, '{}'::jsonb)
		FROM jsonb_to_recordset(v_desired_edges) AS desired(
			project_id uuid, src_kind text, src_id uuid, dst_kind text,
			dst_id uuid, rel text, props jsonb
		)
		WHERE NOT EXISTS (
			SELECT 1 FROM public.onto_edges edge
			WHERE edge.project_id = p_project_id
				AND edge.src_kind = desired.src_kind
				AND edge.src_id = desired.src_id
				AND edge.rel = desired.rel
				AND edge.dst_kind = desired.dst_kind
				AND edge.dst_id = desired.dst_id
		);
		GET DIAGNOSTICS v_rows = ROW_COUNT;
		v_inserted := v_inserted + v_rows;
	END LOOP;

	FOR v_mutation IN
		SELECT value FROM jsonb_array_elements(coalesce(p_plan->'projectEdges', '[]'::jsonb))
	LOOP
		BEGIN
			v_kind := v_mutation->'entity'->>'kind';
			v_entity_id := (v_mutation->'entity'->>'id')::uuid;
			v_rel := v_mutation->>'rel';
		EXCEPTION WHEN OTHERS THEN
			RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
		END;

		IF coalesce(v_mutation->>'type', '') <> 'project_edge'
			OR v_mutation->>'mode' <> 'remove'
			OR NOT (v_mutation ? 'entity')
			OR coalesce(v_rel, '') = ''
			OR NOT public.onto_relationship_entity_in_project(p_project_id, v_kind, v_entity_id) THEN
			RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
		END IF;

		DELETE FROM public.onto_edges edge
		WHERE edge.project_id = p_project_id
			AND edge.src_kind = 'project'
			AND edge.src_id = p_project_id
			AND edge.dst_kind = v_kind
			AND edge.dst_id = v_entity_id
			AND edge.rel = v_rel;
		GET DIAGNOSTICS v_rows = ROW_COUNT;
		v_deleted := v_deleted + v_rows;
	END LOOP;

	FOR v_mutation IN
		SELECT value FROM jsonb_array_elements(coalesce(p_plan->'semantic', '[]'::jsonb))
	LOOP
		BEGIN
			v_kind := v_mutation->'entity'->>'kind';
			v_entity_id := (v_mutation->'entity'->>'id')::uuid;
			v_rel := v_mutation->>'rel';
			v_direction := v_mutation->>'direction';
			v_mode := v_mutation->>'mode';
			v_desired_edges := coalesce(v_mutation->'desiredEdges', '[]'::jsonb);
		EXCEPTION WHEN OTHERS THEN
			RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
		END;

		IF coalesce(v_mutation->>'type', '') <> 'semantic'
			OR coalesce(v_direction, '') NOT IN ('outgoing', 'incoming')
			OR coalesce(v_mode, '') NOT IN ('replace', 'merge')
			OR NOT (v_mutation ? 'desiredEdges')
			OR coalesce(v_rel, '') NOT IN (
				'contains', 'has_plan', 'has_task', 'has_goal', 'has_document', 'has_risk',
				'has_milestone', 'has_metric', 'has_requirement', 'has_source',
				'has_context_document', 'has_part', 'has_event', 'supports_goal', 'achieved_by',
				'depends_on', 'requires', 'blocks', 'references', 'referenced_by', 'relates_to',
				'threatens', 'mitigates', 'mitigated_by', 'addressed_in', 'addresses',
				'documented_in'
			)
			OR jsonb_typeof(v_desired_edges) <> 'array'
			OR NOT public.onto_relationship_entity_in_project(p_project_id, v_kind, v_entity_id) THEN
			RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
		END IF;

		FOR v_edge IN SELECT value FROM jsonb_array_elements(v_desired_edges)
		LOOP
			BEGIN
				IF (v_edge->>'project_id')::uuid IS DISTINCT FROM p_project_id
					OR coalesce(v_edge->>'rel', '') <> v_rel
					OR NOT public.onto_relationship_entity_in_project(
						p_project_id,
						v_edge->>'src_kind',
						(v_edge->>'src_id')::uuid
					)
					OR NOT public.onto_relationship_entity_in_project(
						p_project_id,
						v_edge->>'dst_kind',
						(v_edge->>'dst_id')::uuid
					)
					OR (
						v_direction = 'outgoing'
						AND (
							coalesce(v_edge->>'src_kind', '') <> v_kind
							OR (v_edge->>'src_id')::uuid IS DISTINCT FROM v_entity_id
						)
					)
					OR (
						v_direction = 'incoming'
						AND (
							coalesce(v_edge->>'dst_kind', '') <> v_kind
							OR (v_edge->>'dst_id')::uuid IS DISTINCT FROM v_entity_id
						)
					) THEN
					RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
				END IF;
			EXCEPTION WHEN invalid_text_representation THEN
				RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
			END;
		END LOOP;

		IF v_mode = 'replace' THEN
			IF v_direction = 'outgoing' THEN
				DELETE FROM public.onto_edges edge
				WHERE edge.project_id = p_project_id
					AND edge.src_kind = v_kind
					AND edge.src_id = v_entity_id
					AND edge.rel = v_rel
					AND NOT private.onto_edge_end_soft_deleted(edge.dst_kind, edge.dst_id);
			ELSE
				DELETE FROM public.onto_edges edge
				WHERE edge.project_id = p_project_id
					AND edge.dst_kind = v_kind
					AND edge.dst_id = v_entity_id
					AND edge.rel = v_rel
					AND NOT private.onto_edge_end_soft_deleted(edge.src_kind, edge.src_id);
			END IF;
			GET DIAGNOSTICS v_rows = ROW_COUNT;
			v_deleted := v_deleted + v_rows;
		END IF;

		INSERT INTO public.onto_edges (project_id, src_kind, src_id, rel, dst_kind, dst_id, props)
		SELECT p_project_id, desired.src_kind, desired.src_id, desired.rel,
			desired.dst_kind, desired.dst_id, coalesce(desired.props, '{}'::jsonb)
		FROM jsonb_to_recordset(v_desired_edges) AS desired(
			project_id uuid, src_kind text, src_id uuid, dst_kind text,
			dst_id uuid, rel text, props jsonb
		)
		WHERE v_mode = 'replace'
			OR NOT EXISTS (
				SELECT 1 FROM public.onto_edges edge
				WHERE edge.project_id = p_project_id
					AND edge.src_kind = desired.src_kind
					AND edge.src_id = desired.src_id
					AND edge.rel = desired.rel
					AND edge.dst_kind = desired.dst_kind
					AND edge.dst_id = desired.dst_id
			);
		GET DIAGNOSTICS v_rows = ROW_COUNT;
		v_inserted := v_inserted + v_rows;
	END LOOP;

	RETURN jsonb_build_object('deleted', v_deleted, 'updated', v_updated, 'inserted', v_inserted);
END;
$function$;

CREATE OR REPLACE FUNCTION public.onto_apply_task_update_relationship_plan_atomic(p_project_id uuid, p_task_id uuid, p_plan jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
	v_base_plan jsonb;
	v_base_result jsonb;
	v_mutation jsonb;
	v_edge jsonb;
	v_desired_edges jsonb;
	v_rows integer;
	v_deleted integer := 0;
	v_inserted integer := 0;
BEGIN
	IF p_project_id IS NULL
		OR p_task_id IS NULL
		OR p_plan IS NULL
		OR jsonb_typeof(p_plan) <> 'object'
		OR jsonb_typeof(coalesce(p_plan->'semantic', '[]'::jsonb)) <> 'array' THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
	END IF;

	IF coalesce(auth.role(), '') <> 'service_role'
		AND NOT public.current_actor_has_project_member_access(p_project_id, 'write') THEN
		RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'relationship_plan_access_denied';
	END IF;

	-- The original generic atomic applier predates targets_milestone. Delegate
	-- every other relationship mutation to it, retaining the full references
	-- list so milestone targets receive the same project/deletion validation.
	v_base_plan := jsonb_set(
		p_plan,
		'{semantic}',
		coalesce(
			(
				SELECT jsonb_agg(value)
				FROM jsonb_array_elements(p_plan->'semantic')
				WHERE value->>'rel' IS DISTINCT FROM 'targets_milestone'
			),
			'[]'::jsonb
		),
		true
	);
	v_base_result := public.onto_apply_relationship_plan_atomic(p_project_id, v_base_plan);

	FOR v_mutation IN
		SELECT value
		FROM jsonb_array_elements(p_plan->'semantic')
		WHERE value->>'rel' = 'targets_milestone'
	LOOP
		v_desired_edges := coalesce(v_mutation->'desiredEdges', '[]'::jsonb);
		IF v_mutation->>'type' IS DISTINCT FROM 'semantic'
			OR v_mutation->'entity'->>'kind' IS DISTINCT FROM 'task'
			OR nullif(v_mutation->'entity'->>'id', '')::uuid IS DISTINCT FROM p_task_id
			OR v_mutation->>'direction' IS DISTINCT FROM 'outgoing'
			OR coalesce(v_mutation->>'mode', '') NOT IN ('replace', 'merge')
			OR NOT (v_mutation ? 'desiredEdges')
			OR jsonb_typeof(v_desired_edges) <> 'array'
			OR NOT public.onto_relationship_entity_in_project(p_project_id, 'task', p_task_id) THEN
			RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
		END IF;

		FOR v_edge IN SELECT value FROM jsonb_array_elements(v_desired_edges)
		LOOP
			BEGIN
				IF (v_edge->>'project_id')::uuid IS DISTINCT FROM p_project_id
					OR v_edge->>'src_kind' IS DISTINCT FROM 'task'
					OR (v_edge->>'src_id')::uuid IS DISTINCT FROM p_task_id
					OR v_edge->>'rel' IS DISTINCT FROM 'targets_milestone'
					OR v_edge->>'dst_kind' IS DISTINCT FROM 'milestone'
					OR NOT public.onto_relationship_entity_in_project(
						p_project_id,
						'milestone',
						(v_edge->>'dst_id')::uuid
					) THEN
					RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
				END IF;
			EXCEPTION WHEN invalid_text_representation THEN
				RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
			END;
		END LOOP;

		IF v_mutation->>'mode' = 'replace' THEN
			DELETE FROM public.onto_edges edge
			WHERE edge.project_id = p_project_id
				AND edge.src_kind = 'task'
				AND edge.src_id = p_task_id
				AND edge.rel = 'targets_milestone'
				AND NOT private.onto_edge_end_soft_deleted(edge.dst_kind, edge.dst_id);
			GET DIAGNOSTICS v_rows = ROW_COUNT;
			v_deleted := v_deleted + v_rows;
		END IF;

		INSERT INTO public.onto_edges (
			project_id, src_kind, src_id, rel, dst_kind, dst_id, props
		)
		SELECT
			p_project_id,
			desired.src_kind,
			desired.src_id,
			desired.rel,
			desired.dst_kind,
			desired.dst_id,
			coalesce(desired.props, '{}'::jsonb)
		FROM jsonb_to_recordset(v_desired_edges) AS desired(
			project_id uuid,
			src_kind text,
			src_id uuid,
			dst_kind text,
			dst_id uuid,
			rel text,
			props jsonb
		)
		WHERE v_mutation->>'mode' = 'replace'
			OR NOT EXISTS (
				SELECT 1
				FROM public.onto_edges edge
				WHERE edge.project_id = p_project_id
					AND edge.src_kind = desired.src_kind
					AND edge.src_id = desired.src_id
					AND edge.rel = desired.rel
					AND edge.dst_kind = desired.dst_kind
					AND edge.dst_id = desired.dst_id
			);
		GET DIAGNOSTICS v_rows = ROW_COUNT;
		v_inserted := v_inserted + v_rows;
	END LOOP;

	RETURN jsonb_build_object(
		'deleted', coalesce((v_base_result->>'deleted')::integer, 0) + v_deleted,
		'updated', coalesce((v_base_result->>'updated')::integer, 0),
		'inserted', coalesce((v_base_result->>'inserted')::integer, 0) + v_inserted
	);
EXCEPTION WHEN invalid_text_representation THEN
	RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'relationship_plan_invalid';
END;
$function$;

CREATE OR REPLACE FUNCTION public.onto_edge_link_atomic(p_project_id uuid, p_src_kind text, p_src_id uuid, p_rel text, p_dst_kind text, p_dst_id uuid, p_props jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
	v_edge public.onto_edges;
BEGIN
	IF p_project_id IS NULL
		OR nullif(p_src_kind, '') IS NULL
		OR p_src_id IS NULL
		OR nullif(p_rel, '') IS NULL
		OR nullif(p_dst_kind, '') IS NULL
		OR p_dst_id IS NULL
		OR jsonb_typeof(coalesce(p_props, '{}'::jsonb)) <> 'object' THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'edge_link_invalid_arguments';
	END IF;

	IF NOT public.onto_lock_project_for_write(p_project_id) THEN
		RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'edge_link_project_not_found';
	END IF;

	SELECT edge.* INTO v_edge
	FROM public.onto_edges AS edge
	WHERE edge.project_id = p_project_id
		AND edge.src_kind = p_src_kind
		AND edge.src_id = p_src_id
		AND edge.rel = p_rel
		AND edge.dst_kind = p_dst_kind
		AND edge.dst_id = p_dst_id
	ORDER BY edge.created_at, edge.id
	LIMIT 1;

	IF FOUND THEN
		RETURN jsonb_build_object('created', false, 'edge', to_jsonb(v_edge));
	END IF;

	INSERT INTO public.onto_edges (project_id, src_kind, src_id, rel, dst_kind, dst_id, props)
	VALUES (p_project_id, p_src_kind, p_src_id, p_rel, p_dst_kind, p_dst_id, coalesce(p_props, '{}'::jsonb))
	RETURNING * INTO v_edge;

	-- The one-task-doc-link trigger skips a task/doc "references" link when the doc is
	-- already in the task's workspace: answer with that existing link.
	IF v_edge.id IS NULL THEN
		SELECT edge.* INTO v_edge
		FROM public.onto_edges AS edge
		WHERE edge.project_id = p_project_id
			AND edge.rel = 'task_has_document'
			AND edge.src_kind = 'task'
			AND edge.dst_kind = 'document'
			AND edge.src_id = CASE WHEN p_src_kind = 'task' THEN p_src_id ELSE p_dst_id END
			AND edge.dst_id = CASE WHEN p_src_kind = 'task' THEN p_dst_id ELSE p_src_id END
		ORDER BY edge.created_at, edge.id
		LIMIT 1;
		RETURN jsonb_build_object('created', false, 'edge', to_jsonb(v_edge));
	END IF;

	RETURN jsonb_build_object('created', true, 'edge', to_jsonb(v_edge));
END;
$function$;

create or replace function private.onto_edges_one_task_doc_link()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
	if new.rel = 'task_has_document' and new.src_kind = 'task' and new.dst_kind = 'document' then
		delete from public.onto_edges e
		where e.rel = 'references'
			and (
				(e.src_kind = 'task' and e.src_id = new.src_id
					and e.dst_kind = 'document' and e.dst_id = new.dst_id)
				or (e.src_kind = 'document' and e.src_id = new.dst_id
					and e.dst_kind = 'task' and e.dst_id = new.src_id)
			);
		return new;
	end if;

	if new.rel = 'references'
		and (
			(new.src_kind = 'task' and new.dst_kind = 'document')
			or (new.src_kind = 'document' and new.dst_kind = 'task')
		)
		and exists (
			select 1 from public.onto_edges e
			where e.rel = 'task_has_document'
				and e.src_kind = 'task'
				and e.dst_kind = 'document'
				and e.src_id = case when new.src_kind = 'task' then new.src_id else new.dst_id end
				and e.dst_id = case when new.src_kind = 'task' then new.dst_id else new.src_id end
		) then
		return null;
	end if;

	return new;
end;
$fn$;

revoke all on function private.onto_edges_one_task_doc_link() from public, anon, authenticated;

drop trigger if exists onto_edges_one_task_doc_link on public.onto_edges;
create trigger onto_edges_one_task_doc_link
	before insert on public.onto_edges
	for each row execute function private.onto_edges_one_task_doc_link();

commit;
