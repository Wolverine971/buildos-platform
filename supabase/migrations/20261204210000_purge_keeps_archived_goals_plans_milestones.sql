-- supabase/migrations/20261204210000_purge_keeps_archived_goals_plans_milestones.sql
--
-- Archived goals, plans and milestones are kept, like archived tasks.
--
-- The reader now archives goals, plans and milestones (deleted_at and archived_at both set, as
-- tasks do since 20260924190350) and restores them from the project's Archived list. The 30-day
-- privacy purge skipped archived rows for tasks only, so an archived goal would have been erased
-- a month later. Both purge functions below are copied unchanged from
-- 20260924190400_purge_soft_deleted_items.sql except that the archived_at skip now covers
-- task, goal, plan and milestone.
--
-- Rows soft-deleted before May 2026 carry archived_at = deleted_at from the 20260502000005 and
-- 20260511000001 backfills; like the tasks migration, this treats them as archived (kept, and
-- now restorable) rather than erasing them.

CREATE OR REPLACE FUNCTION public.purge_privacy_onto_items(p_kind text, p_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
	v_table text := CASE p_kind
		WHEN 'task' THEN 'onto_tasks'
		WHEN 'document' THEN 'onto_documents'
		WHEN 'goal' THEN 'onto_goals'
		WHEN 'plan' THEN 'onto_plans'
		WHEN 'milestone' THEN 'onto_milestones'
		WHEN 'risk' THEN 'onto_risks'
		WHEN 'requirement' THEN 'onto_requirements'
		WHEN 'event' THEN 'onto_events'
		WHEN 'asset' THEN 'onto_assets'
	END;
	v_ids uuid[];
	v_deleted integer;
BEGIN
	IF v_table IS NULL THEN
		RAISE EXCEPTION 'privacy_purge_unknown_kind';
	END IF;

	EXECUTE format(
		'SELECT COALESCE(array_agg(item.id), ''{}''::uuid[])
		FROM public.%I item
		WHERE item.id = ANY ($1)
			AND item.deleted_at <= clock_timestamp() - interval ''30 days''
			%s',
		v_table,
		CASE WHEN p_kind IN ('task', 'goal', 'plan', 'milestone') THEN 'AND item.archived_at IS NULL' ELSE '' END
	)
	INTO v_ids
	USING p_ids;

	IF cardinality(v_ids) = 0 THEN
		RETURN 0;
	END IF;

	DELETE FROM public.onto_embeddings
	WHERE entity_type = CASE WHEN p_kind = 'asset' THEN 'image' ELSE p_kind END
		AND entity_id = ANY (v_ids);

	IF p_kind <> 'asset' THEN
		WITH edges AS (
			DELETE FROM public.onto_edges
			WHERE src_id = ANY (v_ids) OR dst_id = ANY (v_ids)
			RETURNING id
		)
		DELETE FROM public.onto_project_logs logs
		USING edges
		WHERE logs.entity_type = 'edge' AND logs.entity_id = edges.id;

		DELETE FROM public.onto_project_logs WHERE entity_type = p_kind AND entity_id = ANY (v_ids);
		DELETE FROM public.onto_comments WHERE entity_type = p_kind AND entity_id = ANY (v_ids);
		DELETE FROM public.onto_asset_links WHERE entity_kind = p_kind AND entity_id = ANY (v_ids);
		DELETE FROM public.onto_assignments WHERE object_kind = p_kind AND object_id = ANY (v_ids);
		DELETE FROM public.onto_permissions WHERE object_kind = p_kind AND object_id = ANY (v_ids);
		DELETE FROM public.legacy_entity_mappings WHERE onto_table = v_table AND onto_id = ANY (v_ids);
	END IF;

	IF p_kind = 'document' THEN
		DELETE FROM public.onto_document_versions WHERE document_id = ANY (v_ids);
		DELETE FROM public.onto_document_proposals WHERE document_id = ANY (v_ids);
		DELETE FROM public.onto_public_pages WHERE document_id = ANY (v_ids);
		-- Tree snapshots cache each node's title; drop every snapshot that lists one.
		DELETE FROM public.onto_project_structure_history history
		WHERE history.project_id IN (
				SELECT documents.project_id FROM public.onto_documents documents
				WHERE documents.id = ANY (v_ids)
			)
			AND jsonb_path_exists(
				history.doc_structure,
				'$.**.id ? (@ == $ids[*])',
				jsonb_build_object('ids', to_jsonb(v_ids::text[]))
			);
	ELSIF p_kind = 'event' THEN
		DELETE FROM public.onto_event_sync WHERE event_id = ANY (v_ids);
	END IF;

	EXECUTE format('DELETE FROM public.%I WHERE id = ANY ($1)', v_table) USING v_ids;
	GET DIAGNOSTICS v_deleted = ROW_COUNT;

	DELETE FROM public.privacy_purge_failures
	WHERE source_table = v_table AND row_id = ANY (v_ids);

	RETURN v_deleted;
END;
$function$;

-- One bounded batch per kind, children before parents. A batch that fails is
-- retried row by row so one bad row is recorded and skipped, not a blocker.
CREATE OR REPLACE FUNCTION public.cleanup_privacy_deleted_project_items(
	p_batch_size integer DEFAULT 500
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
	v_batch integer := LEAST(GREATEST(COALESCE(p_batch_size, 500), 1), 500);
	v_cutoff timestamptz := clock_timestamp() - interval '30 days';
	v_kind text;
	v_table text;
	v_ids uuid[];
	v_id uuid;
	v_deleted integer;
	v_failed integer := 0;
	v_comments integer := 0;
	v_scrubbed integer := 0;
	v_result jsonb := '{}'::jsonb;
BEGIN
	-- Comments: leaves go; a deleted comment that still has replies keeps its
	-- row (FKs cascade down the thread) and loses its text. Later batches peel
	-- the thread upward as its deleted replies go.
	WITH candidates AS (
		SELECT comments.id
		FROM public.onto_comments comments
		JOIN public.onto_projects projects ON projects.id = comments.project_id
		WHERE comments.deleted_at <= v_cutoff
			AND projects.deleted_at IS NULL
			AND NOT EXISTS (
				SELECT 1
				FROM public.onto_comments replies
				WHERE replies.id <> comments.id
					AND (replies.parent_id = comments.id OR replies.root_id = comments.id)
			)
		LIMIT v_batch
		FOR UPDATE OF comments SKIP LOCKED
	)
	DELETE FROM public.onto_comments comments
	USING candidates
	WHERE comments.id = candidates.id;
	GET DIAGNOSTICS v_comments = ROW_COUNT;

	WITH candidates AS (
		SELECT comments.id
		FROM public.onto_comments comments
		JOIN public.onto_projects projects ON projects.id = comments.project_id
		WHERE comments.deleted_at <= v_cutoff
			AND projects.deleted_at IS NULL
			AND (comments.body <> '[deleted]' OR comments.metadata <> '{}'::jsonb)
		LIMIT v_batch
		FOR UPDATE OF comments SKIP LOCKED
	)
	UPDATE public.onto_comments comments
	SET body = '[deleted]',
		metadata = '{}'::jsonb
	FROM candidates
	WHERE comments.id = candidates.id;
	GET DIAGNOSTICS v_scrubbed = ROW_COUNT;

	FOREACH v_kind IN ARRAY ARRAY[
		'event', 'asset', 'task', 'document', 'milestone', 'risk', 'requirement', 'plan', 'goal'
	]
	LOOP
		v_table := 'onto_' || v_kind || 's';

		-- Events may have no project; archived tasks stay; assets wait until
		-- their object is gone.
		EXECUTE format(
			'SELECT COALESCE(array_agg(candidate.id), ''{}''::uuid[])
			FROM (
				SELECT item.id
				FROM public.%1$I item
				LEFT JOIN public.onto_projects projects ON projects.id = item.project_id
				WHERE item.deleted_at <= $1
					AND projects.deleted_at IS NULL
					AND NOT EXISTS (
						SELECT 1
						FROM public.privacy_purge_failures failures
						WHERE failures.source_table = %2$L
							AND failures.row_id = item.id
							AND failures.last_failed_at > now() - interval ''20 hours''
					)
					%3$s
				ORDER BY item.deleted_at, item.id
				LIMIT $2
				FOR UPDATE OF item SKIP LOCKED
			) candidate',
			v_table,
			v_table,
			CASE WHEN v_kind IN ('task', 'goal', 'plan', 'milestone') THEN 'AND item.archived_at IS NULL'
			WHEN v_kind = 'asset' THEN
				'AND NOT EXISTS (
					SELECT 1
					FROM storage.objects objects
					WHERE objects.bucket_id = item.storage_bucket
						AND (
							objects.name = item.storage_path
							OR (
								split_part(objects.name, ''/'', 2) = item.project_id::text
								AND split_part(objects.name, ''/'', 4) = item.id::text
							)
						)
				)'
			ELSE '' END
		)
		INTO v_ids
		USING v_cutoff, v_batch;

		v_deleted := 0;
		IF cardinality(v_ids) > 0 THEN
			BEGIN
				v_deleted := public.purge_privacy_onto_items(v_kind, v_ids);
			EXCEPTION WHEN OTHERS THEN
				v_deleted := 0;
				FOREACH v_id IN ARRAY v_ids LOOP
					BEGIN
						v_deleted := v_deleted + public.purge_privacy_onto_items(v_kind, ARRAY[v_id]);
					EXCEPTION WHEN OTHERS THEN
						PERFORM public.record_privacy_purge_failure(v_table, v_id, SQLSTATE);
						v_failed := v_failed + 1;
					END;
				END LOOP;
			END;
		END IF;
		v_result := v_result || jsonb_build_object(v_table || '_deleted', v_deleted);
	END LOOP;

	RETURN v_result || jsonb_build_object(
		'onto_comments_deleted', v_comments,
		'onto_comments_blanked', v_scrubbed,
		'item_purge_failures', v_failed
	);
END;
$function$;
