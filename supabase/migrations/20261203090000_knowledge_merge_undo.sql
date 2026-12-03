-- supabase/migrations/20261203090000_knowledge_merge_undo.sql
-- Knowledge: merging two entries can be undone.
--
-- Until now a merge was one way: knowledge_merge_history keeps the losing entry only, so
-- nothing could put the kept entry back the way it was. This adds a real undo without
-- replacing the live merge function.
--
--   knowledge_tidy_batches             one row per "tidy up" the person approved on one screen
--   knowledge_merge_undo               what one merge changed, enough to put it back
--   knowledge_merge_entities_undoable  runs the existing merge and records what it changed
--   knowledge_undo_merge               puts one merge back
--   knowledge_merge_state              (helper) the rows a merge of two entries can touch
--   knowledge_merge_rows_diff          (helper) which rows were added, removed or changed
--
-- How it works. The undoable merge takes the merge's two locks, photographs every row the
-- merge can touch for both entries, calls public.knowledge_merge_entities unchanged,
-- photographs again, and stores the difference: the rows the merge added, removed, moved or
-- changed. The undo reverses exactly that difference and nothing else:
--   * a row the merge did not touch is never written, so a later edit to it survives;
--   * a column the merge changed is put back only while it still holds the value the merge
--     left, so a later edit to that same column survives too;
--   * a row the person removed after the merge stays removed.
--
-- Every function is SECURITY INVOKER, like knowledge_merge_entities: a signed-in caller is
-- limited by row security, and a service-role caller (who bypasses it) passes p_viewer, so
-- every statement also filters by the owner by hand. A person may insert their own
-- knowledge_merge_undo rows (the undoable merge runs as them). That gives them nothing new:
-- the undo only writes rows they own, on the two entries the row names.
--
-- knowledge_merge_history is a log and is left alone by the undo.
--
-- If a column is added to knowledge_facts, add it to the re-insert list in
-- knowledge_undo_merge (that table has a generated column, so the list is spelled out).
--
-- Rollback:
--   DROP FUNCTION public.knowledge_undo_merge(uuid, uuid);
--   DROP FUNCTION public.knowledge_merge_entities_undoable(uuid, uuid, uuid, uuid);
--   DROP FUNCTION public.knowledge_merge_state(uuid, uuid, uuid, uuid[]);
--   DROP FUNCTION public.knowledge_merge_rows_diff(jsonb, jsonb, text[], text[]);
--   DROP TABLE public.knowledge_merge_undo;
--   DROP TABLE public.knowledge_tidy_batches;
BEGIN;

SET LOCAL lock_timeout = '5s';

-- ============================================================================
-- 1. TABLES
-- ============================================================================

CREATE TABLE public.knowledge_tidy_batches (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	owner_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
	-- The entry the tidy-up started from. No foreign key: the entry may be merged or removed.
	entity_id uuid,
	-- What the person approved: merges, filings, renames and hides, as the app wrote them.
	actions jsonb NOT NULL DEFAULT '{}'::jsonb,
	created_at timestamptz NOT NULL DEFAULT now(),
	undone_at timestamptz
);

COMMENT ON TABLE public.knowledge_tidy_batches IS
	'One row per tidy-up the person applied on one screen (merges, filings, renames, hides).';

CREATE INDEX knowledge_tidy_batches_owner
	ON public.knowledge_tidy_batches (owner_user_id, created_at DESC);

ALTER TABLE public.knowledge_tidy_batches ENABLE ROW LEVEL SECURITY;

CREATE POLICY knowledge_tidy_batches_read ON public.knowledge_tidy_batches
	FOR SELECT TO authenticated
	USING (owner_user_id = (SELECT auth.uid()));
CREATE POLICY knowledge_tidy_batches_insert ON public.knowledge_tidy_batches
	FOR INSERT TO authenticated
	WITH CHECK (owner_user_id = (SELECT auth.uid()));
CREATE POLICY knowledge_tidy_batches_update ON public.knowledge_tidy_batches
	FOR UPDATE TO authenticated
	USING (owner_user_id = (SELECT auth.uid()))
	WITH CHECK (owner_user_id = (SELECT auth.uid()));

REVOKE ALL ON TABLE public.knowledge_tidy_batches FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.knowledge_tidy_batches TO authenticated;
GRANT ALL ON TABLE public.knowledge_tidy_batches TO service_role;

CREATE TABLE public.knowledge_merge_undo (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	owner_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
	kept_id uuid NOT NULL,
	merged_id uuid NOT NULL,
	batch_id uuid REFERENCES public.knowledge_tidy_batches(id) ON DELETE SET NULL,
	-- The knowledge_merge_history row this merge wrote.
	history_id uuid,
	-- Every row the merge could touch, as it was before the merge.
	before jsonb NOT NULL,
	-- What the merge added, removed and changed (see knowledge_merge_entities_undoable).
	created jsonb NOT NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	undone_at timestamptz
);

COMMENT ON TABLE public.knowledge_merge_undo IS
	'What one merge of two knowledge entries changed. Written by knowledge_merge_entities_undoable, read back by knowledge_undo_merge.';

CREATE INDEX knowledge_merge_undo_owner
	ON public.knowledge_merge_undo (owner_user_id, merged_id);
CREATE INDEX knowledge_merge_undo_batch
	ON public.knowledge_merge_undo (batch_id) WHERE batch_id IS NOT NULL;

ALTER TABLE public.knowledge_merge_undo ENABLE ROW LEVEL SECURITY;

CREATE POLICY knowledge_merge_undo_read ON public.knowledge_merge_undo
	FOR SELECT TO authenticated
	USING (owner_user_id = (SELECT auth.uid()));
-- The two functions below run as the signed-in person, so they need these. Only undone_at is
-- updatable (column grant below): a saved picture can never be rewritten afterwards.
CREATE POLICY knowledge_merge_undo_insert ON public.knowledge_merge_undo
	FOR INSERT TO authenticated
	WITH CHECK (owner_user_id = (SELECT auth.uid()));
CREATE POLICY knowledge_merge_undo_mark_undone ON public.knowledge_merge_undo
	FOR UPDATE TO authenticated
	USING (owner_user_id = (SELECT auth.uid()))
	WITH CHECK (owner_user_id = (SELECT auth.uid()));

REVOKE ALL ON TABLE public.knowledge_merge_undo FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.knowledge_merge_undo TO authenticated;
GRANT UPDATE (undone_at) ON TABLE public.knowledge_merge_undo TO authenticated;
GRANT ALL ON TABLE public.knowledge_merge_undo TO service_role;

-- ============================================================================
-- 2. HELPERS
-- ============================================================================

-- Two pictures of the same rows (jsonb arrays of to_jsonb rows), compared by key columns.
-- Returns {"created": [key], "deleted": [key], "changed": [key + {"after": {column: value}}]}
-- where "after" lists only the columns whose value differs, with the value in p_after.
-- Pure: it reads no table.
CREATE FUNCTION public.knowledge_merge_rows_diff(
	p_before jsonb,
	p_after jsonb,
	p_key text[],
	p_ignore text[] DEFAULT '{}'
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
	WITH b AS MATERIALIZED (
		SELECT r.value AS rec,
			(SELECT jsonb_object_agg(k, r.value->k) FROM unnest(p_key) AS k) AS pk
		FROM jsonb_array_elements(coalesce(p_before, '[]'::jsonb)) AS r
	),
	a AS MATERIALIZED (
		SELECT r.value AS rec,
			(SELECT jsonb_object_agg(k, r.value->k) FROM unnest(p_key) AS k) AS pk
		FROM jsonb_array_elements(coalesce(p_after, '[]'::jsonb)) AS r
	)
	SELECT jsonb_build_object(
		'created', coalesce((SELECT jsonb_agg(a.pk) FROM a
			WHERE NOT EXISTS (SELECT 1 FROM b WHERE b.pk = a.pk)), '[]'::jsonb),
		'deleted', coalesce((SELECT jsonb_agg(b.pk) FROM b
			WHERE NOT EXISTS (SELECT 1 FROM a WHERE a.pk = b.pk)), '[]'::jsonb),
		'changed', coalesce((
			SELECT jsonb_agg(a.pk || jsonb_build_object('after', d.cols))
			FROM a
			JOIN b ON b.pk = a.pk
			CROSS JOIN LATERAL (
				SELECT jsonb_object_agg(e.key, e.value) AS cols
				FROM jsonb_each(a.rec) AS e
				WHERE e.key <> ALL (p_ignore) AND (b.rec->e.key) IS DISTINCT FROM e.value
			) AS d
			WHERE d.cols IS NOT NULL), '[]'::jsonb)
	)
$$;

REVOKE ALL ON FUNCTION public.knowledge_merge_rows_diff(jsonb, jsonb, text[], text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.knowledge_merge_rows_diff(jsonb, jsonb, text[], text[]) TO authenticated, service_role;

-- Every row of the viewer's that a merge of p_merge into p_keep can touch, as full rows.
-- Read-only. p_key_scope fixes which entries' identity keys are included, so the picture
-- after a merge covers the same entries as the picture before it.
--
-- Beyond the tables knowledge_merge_entities writes itself, this covers what its triggers
-- move: knowledge_mentions and knowledge_account_absences follow a merged entry, and
-- knowledge_sync_fact_keys adds and removes fact-derived identity keys.
CREATE FUNCTION public.knowledge_merge_state(
	p_keep uuid,
	p_merge uuid,
	p_viewer uuid DEFAULT NULL,
	p_key_scope uuid[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
	v_uid uuid := public.knowledge_viewer(p_viewer);
	v_pair uuid[] := ARRAY[p_keep, p_merge];
	v_scope uuid[];
BEGIN
	-- Keys can change on the two entries and on the subject of any fact that carries
	-- identity keys (a duplicate incoming link folds its keys into the kept link).
	v_scope := coalesce(p_key_scope, ARRAY(
		SELECT unnest(v_pair)
		UNION
		SELECT f.entity_id FROM public.knowledge_facts f
		WHERE f.owner_user_id = v_uid AND f.identity_keys <> '[]'::jsonb
			AND (f.entity_id = ANY (v_pair) OR f.object_entity_id = ANY (v_pair))));

	RETURN jsonb_build_object(
		'entities', jsonb_build_object(
			'kept', (SELECT to_jsonb(e) FROM public.knowledge_entities e
				WHERE e.id = p_keep AND (e.scope = 'public' OR e.owner_user_id = v_uid)),
			'merged', (SELECT to_jsonb(e) FROM public.knowledge_entities e
				WHERE e.id = p_merge AND e.owner_user_id = v_uid)),
		'facts', coalesce((
			SELECT jsonb_agg(to_jsonb(f) || jsonb_build_object('citations', coalesce((
					SELECT jsonb_agg(to_jsonb(s) ORDER BY s.source_id)
					FROM public.knowledge_fact_sources s WHERE s.fact_id = f.id), '[]'::jsonb))
				ORDER BY f.id)
			FROM public.knowledge_facts f
			WHERE f.owner_user_id = v_uid
				AND (f.entity_id = ANY (v_pair) OR f.object_entity_id = ANY (v_pair))), '[]'::jsonb),
		'key_scope', to_jsonb(v_scope),
		'keys', coalesce((
			SELECT jsonb_agg(to_jsonb(k) ORDER BY k.id) FROM public.knowledge_entity_keys k
			WHERE k.owner_user_id = v_uid AND k.entity_id = ANY (v_scope)), '[]'::jsonb),
		'links', coalesce((
			SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM public.knowledge_record_links l
			WHERE l.owner_user_id = v_uid AND l.entity_id = ANY (v_pair)), '[]'::jsonb),
		'candidates', coalesce((
			SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM public.knowledge_merge_candidates m
			WHERE m.owner_user_id = v_uid
				AND (m.entity_a = ANY (v_pair) OR m.entity_b = ANY (v_pair))), '[]'::jsonb),
		'name_mentions', coalesce((
			SELECT jsonb_agg(to_jsonb(n) ORDER BY n.id) FROM public.knowledge_name_mentions n
			WHERE n.owner_user_id = v_uid
				AND (n.candidate_ids && v_pair OR n.resolved_entity_id = ANY (v_pair))), '[]'::jsonb),
		-- Only the ids (and the stamp the follow-merge trigger overwrites) of the merged
		-- entry's mentions: the trigger moves them and changes nothing else.
		'mentions', coalesce((
			SELECT jsonb_agg(jsonb_build_object('id', t.id, 'updated_at', t.updated_at) ORDER BY t.id)
			FROM public.knowledge_mentions t
			WHERE t.owner_user_id = v_uid AND t.entity_id = p_merge), '[]'::jsonb),
		'absences', coalesce((
			SELECT jsonb_agg(to_jsonb(x) ORDER BY x.entity_id, x.platform)
			FROM public.knowledge_account_absences x
			WHERE x.owner_user_id = v_uid AND x.entity_id = ANY (v_pair)), '[]'::jsonb),
		'history_ids', coalesce((
			SELECT jsonb_agg(h.id) FROM public.knowledge_merge_history h
			WHERE h.owner_user_id = v_uid AND h.kept_id = p_keep AND h.merged_id = p_merge), '[]'::jsonb)
	);
END;
$$;

REVOKE ALL ON FUNCTION public.knowledge_merge_state(uuid, uuid, uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.knowledge_merge_state(uuid, uuid, uuid, uuid[]) TO authenticated, service_role;

-- ============================================================================
-- 3. MERGE, REMEMBERING WHAT CHANGED
-- ============================================================================

-- Same arguments and same refusals as knowledge_merge_entities (it is called unchanged), plus
-- an optional tidy-up batch. Returns the merge's result with "undo_id" added.
--
-- knowledge_merge_undo.before holds:
--   entities {kept, merged}, facts [row + citations], key_scope, keys, links, candidates,
--   name_mentions, mentions [{id, updated_at}], absences, history_ids
-- knowledge_merge_undo.created holds:
--   history_id       the knowledge_merge_history row the merge wrote
--   merged_at        the merge's now()
--   facts            ids of facts the merge added (the "also known as")
--   fact_sources     [{fact_id, source_id}] citations it added to kept facts
--   candidates       ids of look-alike pairs it added for the kept entry
--   candidate_after  [{id, status, resolved_at}] those pairs as the merge left them
--   keys             ids of identity keys it added
--   absences         [{entity_id, platform}] "not on this platform" rows it added
--   changed          {facts, fact_sources, keys, links, candidates, name_mentions}: rows that
--                    existed before and differ after, each with "after" {column: value}
--   deleted          {facts, keys, links, absences}: rows it removed
--   wrote, leaned, placed   row lists knowledge_undo_merge compares between merges to tell
--                    whether a newer merge built on this one (explained where they are built)
CREATE FUNCTION public.knowledge_merge_entities_undoable(
	p_keep uuid,
	p_merge uuid,
	p_viewer uuid DEFAULT NULL,
	p_batch uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
	v_uid uuid := public.knowledge_viewer(p_viewer);
	v_before jsonb;
	v_after jsonb;
	v_result jsonb;
	v_facts jsonb;
	v_cites jsonb;
	v_keys jsonb;
	v_links jsonb;
	v_cands jsonb;
	v_names jsonb;
	v_absences jsonb;
	v_wrote jsonb;
	v_leaned jsonb;
	v_placed jsonb;
	v_created jsonb;
	v_history uuid;
	v_undo uuid;
BEGIN
	IF p_keep IS NULL OR p_merge IS NULL OR p_keep = p_merge THEN
		RAISE EXCEPTION 'Expected two different entities' USING ERRCODE = '22023';
	END IF;

	-- The merge's own two locks, taken first and in the same order.
	PERFORM pg_advisory_xact_lock(hashtextextended('knowledge-import:' || v_uid, 0));
	PERFORM pg_advisory_xact_lock(hashtextextended('knowledge-identity:' || v_uid, 0));

	IF p_batch IS NOT NULL AND NOT EXISTS (
		SELECT 1 FROM public.knowledge_tidy_batches t WHERE t.id = p_batch AND t.owner_user_id = v_uid
	) THEN
		RAISE EXCEPTION 'Tidy-up batch not found' USING ERRCODE = '22023';
	END IF;

	-- Hold the viewer's own two entries so nothing new can be attached to either between the
	-- two pictures: a row added in that gap would look like something the merge made.
	PERFORM 1 FROM public.knowledge_entities e
	WHERE e.id IN (p_keep, p_merge) AND e.owner_user_id = v_uid
	ORDER BY e.id
	FOR UPDATE;

	v_before := public.knowledge_merge_state(p_keep, p_merge, p_viewer);
	v_result := public.knowledge_merge_entities(p_keep, p_merge, p_viewer);
	v_after := public.knowledge_merge_state(p_keep, p_merge, p_viewer,
		ARRAY(SELECT jsonb_array_elements_text(v_before->'key_scope')::uuid));

	v_facts := public.knowledge_merge_rows_diff(v_before->'facts', v_after->'facts',
		ARRAY['id'], ARRAY['updated_at', 'citations', 'dedupe_key']);
	v_cites := public.knowledge_merge_rows_diff(
		(SELECT jsonb_agg(c) FROM jsonb_array_elements(v_before->'facts') f, jsonb_array_elements(f->'citations') c),
		(SELECT jsonb_agg(c) FROM jsonb_array_elements(v_after->'facts') f, jsonb_array_elements(f->'citations') c),
		ARRAY['fact_id', 'source_id']);
	v_keys := public.knowledge_merge_rows_diff(v_before->'keys', v_after->'keys', ARRAY['id']);
	v_links := public.knowledge_merge_rows_diff(v_before->'links', v_after->'links', ARRAY['id']);
	v_cands := public.knowledge_merge_rows_diff(v_before->'candidates', v_after->'candidates', ARRAY['id']);
	v_names := public.knowledge_merge_rows_diff(v_before->'name_mentions', v_after->'name_mentions', ARRAY['id']);
	v_absences := public.knowledge_merge_rows_diff(v_before->'absences', v_after->'absences',
		ARRAY['entity_id', 'platform']);

	SELECT (h.value #>> '{}')::uuid INTO v_history
	FROM jsonb_array_elements(v_after->'history_ids') h
	WHERE NOT (v_before->'history_ids') @> jsonb_build_array(h.value)
	LIMIT 1;

	-- Three lists that let knowledge_undo_merge tell whether a newer merge built on this one:
	--   wrote   every row this merge added, removed, moved or changed
	--   leaned  kept rows it relied on without writing them: the kept row a dropped duplicate
	--           folded into, and anything it skipped because the kept entry already had it
	--   placed  rows it put on the kept entry (added or moved there), which an undo takes away
	SELECT coalesce(jsonb_agg(DISTINCT s.t) FILTER (WHERE s.k = 'w'), '[]'::jsonb),
		coalesce(jsonb_agg(DISTINCT s.t) FILTER (WHERE s.k = 'l'), '[]'::jsonb),
		coalesce(jsonb_agg(DISTINCT s.t) FILTER (WHERE s.k = 'p'), '[]'::jsonb)
	INTO v_wrote, v_leaned, v_placed
	FROM (
		-- Facts and their citations.
		SELECT 'w' AS k, 'f:' || (x->>'id') AS t
		FROM jsonb_array_elements((v_facts->'created') || (v_facts->'deleted') || (v_facts->'changed')) x
		UNION ALL
		SELECT 'p', 'f:' || (x->>'id') FROM jsonb_array_elements(v_facts->'created') x
		UNION ALL
		SELECT 'p', 'f:' || (x->>'id') FROM jsonb_array_elements(v_facts->'changed') x
		WHERE x->'after' ? 'entity_id' OR x->'after' ? 'object_entity_id'
		UNION ALL
		SELECT 'w', 's:' || (x->>'fact_id') || ':' || (x->>'source_id')
		FROM jsonb_array_elements((v_cites->'created') || (v_cites->'changed')) x
		UNION ALL
		SELECT 'l', 'f:' || (x->>'fact_id')
		FROM jsonb_array_elements((v_cites->'created') || (v_cites->'changed')) x
		UNION ALL
		-- The kept fact each dropped fact was a duplicate of (same test as the merge).
		SELECT 'l', 'f:' || (a->>'id')
		FROM jsonb_array_elements(v_facts->'deleted') gone
		JOIN jsonb_array_elements(v_before->'facts') g ON g->>'id' = gone->>'id'
		JOIN jsonb_array_elements(v_after->'facts') a ON a->>'predicate' = g->>'predicate'
			AND a->>'entity_id' = CASE WHEN g->>'entity_id' = p_merge::text THEN p_keep::text ELSE g->>'entity_id' END
			AND (a->>'object_entity_id') IS NOT DISTINCT FROM
				CASE WHEN g->>'object_entity_id' = p_merge::text THEN p_keep::text ELSE g->>'object_entity_id' END
			AND ((g->>'object_entity_id') IS NOT NULL
				OR lower(btrim(a->>'value_text')) = lower(btrim(g->>'value_text')))
		UNION ALL
		-- The "also known as" that carries the merged name, new or already there.
		SELECT 'l', 'f:' || (a->>'id')
		FROM jsonb_array_elements(v_after->'facts') a
		WHERE a->>'entity_id' = p_keep::text AND a->>'predicate' = 'alias'
			AND lower(btrim(a->>'value_text')) = lower(btrim(v_before->'entities'->'merged'->>'name'))
		UNION ALL
		-- Identity keys.
		SELECT 'w', 'k:' || (x->>'id')
		FROM jsonb_array_elements((v_keys->'created') || (v_keys->'deleted') || (v_keys->'changed')) x
		UNION ALL
		SELECT 'p', 'k:' || (x->>'id') FROM jsonb_array_elements(v_keys->'created') x
		UNION ALL
		SELECT 'p', 'k:' || (x->>'id') FROM jsonb_array_elements(v_keys->'changed') x
		WHERE x->'after' ? 'entity_id'
		UNION ALL
		-- A key that now stands for a dropped key or for a dropped fact's identity.
		SELECT 'l', 'k:' || (a->>'id')
		FROM jsonb_array_elements(v_after->'keys') a
		WHERE EXISTS (
				SELECT 1 FROM jsonb_array_elements(v_keys->'deleted') gone
				JOIN jsonb_array_elements(v_before->'keys') g ON g->>'id' = gone->>'id'
				WHERE g->>'key_type' = a->>'key_type' AND g->>'key_value' = a->>'key_value')
			OR EXISTS (
				SELECT 1 FROM jsonb_array_elements(v_facts->'deleted') gone
				JOIN jsonb_array_elements(v_before->'facts') g ON g->>'id' = gone->>'id'
				CROSS JOIN LATERAL jsonb_array_elements(g->'identity_keys') ik
				WHERE ik->>'type' = a->>'key_type' AND ik->>'value' = a->>'key_value')
		UNION ALL
		-- Links to tasks and documents.
		SELECT 'w', 'l:' || (x->>'id')
		FROM jsonb_array_elements((v_links->'created') || (v_links->'deleted') || (v_links->'changed')) x
		UNION ALL
		SELECT 'p', 'l:' || (x->>'id') FROM jsonb_array_elements(v_links->'changed') x
		WHERE x->'after' ? 'entity_id'
		UNION ALL
		-- The kept link a dropped link was a duplicate of.
		SELECT 'l', 'l:' || (a->>'id')
		FROM jsonb_array_elements(v_links->'deleted') gone
		JOIN jsonb_array_elements(v_before->'links') g ON g->>'id' = gone->>'id'
		JOIN jsonb_array_elements(v_after->'links') a ON a->>'entity_id' = p_keep::text
			AND a->>'record_kind' = g->>'record_kind' AND a->>'record_id' = g->>'record_id'
		UNION ALL
		-- Look-alike pairs.
		SELECT 'w', 'c:' || (x->>'id')
		FROM jsonb_array_elements((v_cands->'created') || (v_cands->'changed')) x
		UNION ALL
		SELECT 'p', 'c:' || (x->>'id') FROM jsonb_array_elements(v_cands->'created') x
		UNION ALL
		-- The kept entry's pair with each entry the merged one was paired with.
		SELECT 'l', 'c:' || (a->>'id')
		FROM jsonb_array_elements(v_before->'candidates') g
		CROSS JOIN LATERAL (
			SELECT (CASE WHEN g->>'entity_a' = p_merge::text THEN g->>'entity_b' ELSE g->>'entity_a' END)::uuid AS other
		) o
		JOIN jsonb_array_elements(v_after->'candidates') a
			ON a->>'entity_a' = least(p_keep, o.other)::text AND a->>'entity_b' = greatest(p_keep, o.other)::text
		WHERE p_merge::text IN (g->>'entity_a', g->>'entity_b') AND o.other <> p_keep
		UNION ALL
		-- Names waiting for review.
		SELECT 'w', 'n:' || (x->>'id') FROM jsonb_array_elements(v_names->'changed') x
		UNION ALL
		-- "Not on this platform" notes.
		SELECT 'w', 'a:' || (x->>'entity_id') || ':' || (x->>'platform')
		FROM jsonb_array_elements((v_absences->'created') || (v_absences->'deleted')) x
		UNION ALL
		SELECT 'p', 'a:' || (x->>'entity_id') || ':' || (x->>'platform')
		FROM jsonb_array_elements(v_absences->'created') x
		UNION ALL
		SELECT 'l', 'a:' || p_keep::text || ':' || (g->>'platform')
		FROM jsonb_array_elements(v_before->'absences') g
		WHERE g->>'entity_id' = p_merge::text
	) s
	WHERE s.t IS NOT NULL;

	v_created := jsonb_build_object(
		'history_id', v_history,
		'merged_at', now(),
		'facts', coalesce((SELECT jsonb_agg(x->'id') FROM jsonb_array_elements(v_facts->'created') x), '[]'::jsonb),
		'fact_sources', v_cites->'created',
		'candidates', coalesce((SELECT jsonb_agg(x->'id') FROM jsonb_array_elements(v_cands->'created') x), '[]'::jsonb),
		'candidate_after', coalesce((
			SELECT jsonb_agg(jsonb_build_object('id', a->'id', 'status', a->'status', 'resolved_at', a->'resolved_at'))
			FROM jsonb_array_elements(v_cands->'created') x
			JOIN jsonb_array_elements(v_after->'candidates') a ON a->'id' = x->'id'), '[]'::jsonb),
		'keys', coalesce((SELECT jsonb_agg(x->'id') FROM jsonb_array_elements(v_keys->'created') x), '[]'::jsonb),
		'absences', v_absences->'created',
		'changed', jsonb_build_object(
			'facts', v_facts->'changed',
			'fact_sources', v_cites->'changed',
			'keys', v_keys->'changed',
			'links', v_links->'changed',
			'candidates', v_cands->'changed',
			'name_mentions', v_names->'changed'),
		'deleted', jsonb_build_object(
			'facts', coalesce((SELECT jsonb_agg(x->'id') FROM jsonb_array_elements(v_facts->'deleted') x), '[]'::jsonb),
			'keys', coalesce((SELECT jsonb_agg(x->'id') FROM jsonb_array_elements(v_keys->'deleted') x), '[]'::jsonb),
			'links', coalesce((SELECT jsonb_agg(x->'id') FROM jsonb_array_elements(v_links->'deleted') x), '[]'::jsonb),
			'absences', v_absences->'deleted'),
		'wrote', v_wrote,
		'leaned', v_leaned,
		'placed', v_placed);

	-- Wall-clock time, not now(): two merges in one transaction still need an order.
	INSERT INTO public.knowledge_merge_undo (owner_user_id, kept_id, merged_id, batch_id, history_id, before, created, created_at)
	VALUES (v_uid, p_keep, p_merge, p_batch, v_history, v_before, v_created, clock_timestamp())
	RETURNING id INTO v_undo;

	RETURN v_result || jsonb_build_object('undo_id', v_undo);
END;
$$;

REVOKE ALL ON FUNCTION public.knowledge_merge_entities_undoable(uuid, uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.knowledge_merge_entities_undoable(uuid, uuid, uuid, uuid) TO authenticated, service_role;

-- ============================================================================
-- 4. UNDO
-- ============================================================================

-- Puts one merge back. Refusals all use SQLSTATE KUNDO with a plain sentence; DETAIL names
-- the reason for the caller:
--   not_found       no such undo for this viewer (also another person's)
--   already_undone  this merge was already undone
--   merged_changed  the merged entry is no longer merged into the kept one
--   kept_changed    the kept entry is hidden, merged away or gone
--   later_merge     a newer merge that is still in place built on this one (HINT carries
--                   that merge's undo id): undo that one first
--   loop            a part_of link added since would make an entry part of itself
--   conflict        a row added (or something removed) since is in the way of a row the
--                   undo has to put back
-- A refusal changes nothing.
--
-- Returns {undo_id, kept, merged, facts_restored, citations_restored, keys_restored,
-- links_restored, mentions_restored}.
CREATE FUNCTION public.knowledge_undo_merge(p_undo uuid, p_viewer uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
	v_uid uuid := public.knowledge_viewer(p_viewer);
	v_undo public.knowledge_merge_undo;
	v_keep record;
	v_merge record;
	v_b jsonb;
	v_c jsonb;
	v_ch jsonb;
	v_del jsonb;
	v_blocker uuid;
	v_scope uuid[];
	v_pinned jsonb;
	v_ids uuid[];
	v_fact_ids uuid[] := '{}';
	v_key_ids uuid[] := '{}';
	v_link_ids uuid[] := '{}';
	v_citations integer := 0;
	v_mentions integer := 0;
	n integer;
BEGIN
	PERFORM pg_advisory_xact_lock(hashtextextended('knowledge-import:' || v_uid, 0));
	PERFORM pg_advisory_xact_lock(hashtextextended('knowledge-identity:' || v_uid, 0));

	SELECT * INTO v_undo FROM public.knowledge_merge_undo
	WHERE id = p_undo AND owner_user_id = v_uid
	FOR UPDATE;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'There is no merge to undo here.' USING ERRCODE = 'KUNDO', DETAIL = 'not_found';
	END IF;
	IF v_undo.undone_at IS NOT NULL THEN
		RAISE EXCEPTION 'This merge was already undone.' USING ERRCODE = 'KUNDO', DETAIL = 'already_undone';
	END IF;

	SELECT * INTO v_merge FROM public.knowledge_entities
	WHERE id = v_undo.merged_id AND scope = 'private' AND owner_user_id = v_uid
	FOR UPDATE;
	IF NOT FOUND OR v_merge.status <> 'merged' OR v_merge.merged_into_id IS DISTINCT FROM v_undo.kept_id THEN
		RAISE EXCEPTION 'The merged entry has changed since, so this merge can no longer be undone.'
			USING ERRCODE = 'KUNDO', DETAIL = 'merged_changed';
	END IF;
	PERFORM 1 FROM public.knowledge_entities
	WHERE id = v_undo.kept_id AND owner_user_id = v_uid
	FOR UPDATE;
	SELECT * INTO v_keep FROM public.knowledge_entities
	WHERE id = v_undo.kept_id AND (scope = 'public' OR owner_user_id = v_uid);
	IF NOT FOUND OR v_keep.status <> 'active' THEN
		RAISE EXCEPTION 'The entry that was kept is hidden or was merged into another entry. Bring it back first, then undo this merge.'
			USING ERRCODE = 'KUNDO', DETAIL = 'kept_changed';
	END IF;

	v_b := v_undo.before;
	v_c := v_undo.created;
	v_ch := coalesce(v_c->'changed', '{}'::jsonb);
	v_del := coalesce(v_c->'deleted', '{}'::jsonb);

	-- A newer merge that is still in place built on this one when it wrote a row this merge
	-- also wrote, or relied on a row this merge put on the kept entry. Putting this one back
	-- first would leave the newer merge half undone and its saved picture wrong. Merges that
	-- share no rows can be undone in any order.
	SELECT l.id INTO v_blocker
	FROM public.knowledge_merge_undo l
	WHERE l.owner_user_id = v_uid AND l.undone_at IS NULL AND l.id <> v_undo.id
		AND l.created_at > v_undo.created_at
		AND ((l.created->'wrote') ?| ARRAY(SELECT jsonb_array_elements_text(v_c->'wrote'))
			OR (l.created->'leaned') ?| ARRAY(SELECT jsonb_array_elements_text(v_c->'placed')))
	ORDER BY l.created_at DESC
	LIMIT 1;
	IF FOUND THEN
		RAISE EXCEPTION 'A newer merge built on this one. Undo that merge first.'
			USING ERRCODE = 'KUNDO', DETAIL = 'later_merge', HINT = v_blocker::text;
	END IF;

	BEGIN
		-- Identity keys first. A key value belongs to one entry at a time, so the keys the
		-- merge made have to go before the ones it removed can come back.
		DELETE FROM public.knowledge_entity_keys k
		WHERE k.owner_user_id = v_uid
			AND k.id IN (SELECT jsonb_array_elements_text(v_c->'keys')::uuid);

		WITH back AS (
			UPDATE public.knowledge_entity_keys k SET entity_id = v_undo.merged_id
			FROM jsonb_array_elements(v_ch->'keys') x
			JOIN jsonb_array_elements(v_b->'keys') o ON o->>'id' = x->>'id'
			WHERE k.id = (x->>'id')::uuid AND k.owner_user_id = v_uid
				AND x->'after'->>'entity_id' = v_undo.kept_id::text
				AND o->>'entity_id' = v_undo.merged_id::text
				AND k.entity_id = v_undo.kept_id
			RETURNING k.id)
		SELECT coalesce(array_agg(id), '{}') INTO v_ids FROM back;
		v_key_ids := v_key_ids || v_ids;

		UPDATE public.knowledge_entity_keys k SET fact_derived = (o->>'fact_derived')::boolean
		FROM jsonb_array_elements(v_ch->'keys') x
		JOIN jsonb_array_elements(v_b->'keys') o ON o->>'id' = x->>'id'
		WHERE k.id = (x->>'id')::uuid AND k.owner_user_id = v_uid
			AND x->'after' ? 'fact_derived'
			AND k.fact_derived = (x->'after'->>'fact_derived')::boolean;

		WITH back AS (
			INSERT INTO public.knowledge_entity_keys
			SELECT r.*
			FROM jsonb_array_elements(v_b->'keys') o
			CROSS JOIN LATERAL jsonb_populate_record(NULL::public.knowledge_entity_keys,
				o || jsonb_build_object('run_id',
					(SELECT g.id FROM public.knowledge_runs g WHERE g.id = (o->>'run_id')::uuid))) r
			WHERE o->>'id' IN (SELECT jsonb_array_elements_text(v_del->'keys'))
				AND r.owner_user_id = v_uid AND r.scope = 'private'
				AND EXISTS (SELECT 1 FROM public.knowledge_entities e WHERE e.id = r.entity_id)
			ON CONFLICT DO NOTHING
			RETURNING id)
		SELECT coalesce(array_agg(id), '{}') INTO v_ids FROM back;
		v_key_ids := v_key_ids || v_ids;

		-- The keys as they should end up. Putting facts back fires knowledge_sync_fact_keys,
		-- which adds and removes fact-derived keys on its own; these are restored after.
		v_scope := ARRAY(SELECT jsonb_array_elements_text(v_b->'key_scope')::uuid);
		SELECT coalesce(jsonb_agg(to_jsonb(k)), '[]'::jsonb) INTO v_pinned
		FROM public.knowledge_entity_keys k
		WHERE k.owner_user_id = v_uid AND k.entity_id = ANY (v_scope);

		-- What the merge added: citations on kept facts, and the "also known as".
		DELETE FROM public.knowledge_fact_sources s
		USING public.knowledge_facts f, jsonb_array_elements(v_c->'fact_sources') x
		WHERE f.id = s.fact_id AND f.owner_user_id = v_uid
			AND s.fact_id = (x->>'fact_id')::uuid AND s.source_id = (x->>'source_id')::uuid;
		DELETE FROM public.knowledge_facts f
		WHERE f.owner_user_id = v_uid
			AND v_undo.kept_id IN (f.entity_id, f.object_entity_id)
			AND f.id IN (SELECT jsonb_array_elements_text(v_c->'facts')::uuid);

		-- The merged entry is its own entry again. Only these two columns: anything else
		-- changed on it since stays.
		UPDATE public.knowledge_entities SET
			status = CASE WHEN v_b->'entities'->'merged'->>'status' IN ('active', 'hidden')
				THEN v_b->'entities'->'merged'->>'status' ELSE 'active' END,
			merged_into_id = NULL
		WHERE id = v_undo.merged_id AND owner_user_id = v_uid;

		-- Facts the merge dropped (duplicates, and links between the two entries) come back
		-- as they were, with their citations. The column list is spelled out because
		-- dedupe_key is generated; a run that no longer exists is left off, and a fact whose
		-- other entry was removed since stays gone with it.
		WITH back AS (
			INSERT INTO public.knowledge_facts (id, entity_id, predicate, object_entity_id, value_text,
				value, qualifiers, scope, owner_user_id, status, confidence, valid_from, valid_to,
				observed_at, created_via, run_id, created_at, updated_at, identity_keys)
			SELECT r.id, r.entity_id, r.predicate, r.object_entity_id, r.value_text,
				r.value, r.qualifiers, r.scope, r.owner_user_id, r.status, r.confidence, r.valid_from, r.valid_to,
				r.observed_at, r.created_via,
				(SELECT g.id FROM public.knowledge_runs g WHERE g.id = r.run_id),
				r.created_at, r.updated_at, r.identity_keys
			FROM jsonb_array_elements(v_b->'facts') o
			CROSS JOIN LATERAL jsonb_populate_record(NULL::public.knowledge_facts, o - 'citations') r
			WHERE o->>'id' IN (SELECT jsonb_array_elements_text(v_del->'facts'))
				AND r.owner_user_id = v_uid AND r.scope = 'private'
				AND v_undo.merged_id IN (r.entity_id, r.object_entity_id)
				AND EXISTS (SELECT 1 FROM public.knowledge_entities e WHERE e.id = r.entity_id)
				AND (r.object_entity_id IS NULL
					OR EXISTS (SELECT 1 FROM public.knowledge_entities e WHERE e.id = r.object_entity_id))
			ON CONFLICT DO NOTHING
			RETURNING id)
		SELECT coalesce(array_agg(id), '{}') INTO v_ids FROM back;
		v_fact_ids := v_fact_ids || v_ids;

		INSERT INTO public.knowledge_fact_sources
		SELECT r.*
		FROM jsonb_array_elements(v_b->'facts') o
		CROSS JOIN LATERAL jsonb_array_elements(o->'citations') oc
		CROSS JOIN LATERAL jsonb_populate_record(NULL::public.knowledge_fact_sources, oc) r
		WHERE (o->>'id')::uuid = ANY (v_ids) AND r.fact_id = (o->>'id')::uuid
			AND EXISTS (SELECT 1 FROM public.knowledge_sources src WHERE src.id = r.source_id)
		ON CONFLICT DO NOTHING;
		GET DIAGNOSTICS n = ROW_COUNT;
		v_citations := v_citations + n;

		-- Facts the merge moved go back to the merged entry: as the subject, then as the
		-- object. Only while they still sit where the merge put them.
		WITH back AS (
			UPDATE public.knowledge_facts f SET entity_id = v_undo.merged_id
			FROM jsonb_array_elements(v_ch->'facts') x
			JOIN jsonb_array_elements(v_b->'facts') o ON o->>'id' = x->>'id'
			WHERE f.id = (x->>'id')::uuid AND f.owner_user_id = v_uid
				AND x->'after'->>'entity_id' = v_undo.kept_id::text
				AND o->>'entity_id' = v_undo.merged_id::text
				AND f.entity_id = v_undo.kept_id
			RETURNING f.id)
		SELECT coalesce(array_agg(id), '{}') INTO v_ids FROM back;
		v_fact_ids := v_fact_ids || v_ids;

		WITH back AS (
			UPDATE public.knowledge_facts f SET object_entity_id = v_undo.merged_id
			FROM jsonb_array_elements(v_ch->'facts') x
			JOIN jsonb_array_elements(v_b->'facts') o ON o->>'id' = x->>'id'
			WHERE f.id = (x->>'id')::uuid AND f.owner_user_id = v_uid
				AND x->'after'->>'object_entity_id' = v_undo.kept_id::text
				AND o->>'object_entity_id' = v_undo.merged_id::text
				AND f.object_entity_id = v_undo.kept_id
			RETURNING f.id)
		SELECT coalesce(array_agg(id), '{}') INTO v_ids FROM back;
		v_fact_ids := v_fact_ids || v_ids;

		-- Kept facts a duplicate folded into: each column the merge changed goes back while
		-- it still holds what the merge left. One statement per column, so the key-sync and
		-- loop triggers only run for rows whose status or identity keys really go back.
		WITH back AS (
			UPDATE public.knowledge_facts f SET qualifiers = o->'qualifiers'
			FROM jsonb_array_elements(v_ch->'facts') x
			JOIN jsonb_array_elements(v_b->'facts') o ON o->>'id' = x->>'id'
			WHERE f.id = (x->>'id')::uuid AND f.owner_user_id = v_uid
				AND x->'after' ? 'qualifiers' AND f.qualifiers = x->'after'->'qualifiers'
			RETURNING f.id)
		SELECT coalesce(array_agg(id), '{}') INTO v_ids FROM back;
		v_fact_ids := v_fact_ids || v_ids;

		WITH back AS (
			UPDATE public.knowledge_facts f SET status = o->>'status'
			FROM jsonb_array_elements(v_ch->'facts') x
			JOIN jsonb_array_elements(v_b->'facts') o ON o->>'id' = x->>'id'
			WHERE f.id = (x->>'id')::uuid AND f.owner_user_id = v_uid
				AND x->'after' ? 'status' AND f.status = x->'after'->>'status'
			RETURNING f.id)
		SELECT coalesce(array_agg(id), '{}') INTO v_ids FROM back;
		v_fact_ids := v_fact_ids || v_ids;

		WITH back AS (
			UPDATE public.knowledge_facts f SET identity_keys = o->'identity_keys'
			FROM jsonb_array_elements(v_ch->'facts') x
			JOIN jsonb_array_elements(v_b->'facts') o ON o->>'id' = x->>'id'
			WHERE f.id = (x->>'id')::uuid AND f.owner_user_id = v_uid
				AND x->'after' ? 'identity_keys' AND f.identity_keys = x->'after'->'identity_keys'
			RETURNING f.id)
		SELECT coalesce(array_agg(id), '{}') INTO v_ids FROM back;
		v_fact_ids := v_fact_ids || v_ids;

		-- Citations on kept facts that took a duplicate's quote, date or qualifiers.
		UPDATE public.knowledge_fact_sources s SET
			quote = CASE WHEN x->'after' ? 'quote' AND s.quote IS NOT DISTINCT FROM (x->'after'->>'quote')
				THEN oc->>'quote' ELSE s.quote END,
			qualifiers = CASE WHEN x->'after' ? 'qualifiers' AND s.qualifiers = x->'after'->'qualifiers'
				THEN oc->'qualifiers' ELSE s.qualifiers END,
			created_at = CASE WHEN x->'after' ? 'created_at'
					AND s.created_at = (x->'after'->>'created_at')::timestamptz
				THEN (oc->>'created_at')::timestamptz ELSE s.created_at END
		FROM jsonb_array_elements(v_ch->'fact_sources') x
		JOIN jsonb_array_elements(v_b->'facts') o ON o->>'id' = x->>'fact_id'
		JOIN LATERAL jsonb_array_elements(o->'citations') oc ON oc->>'source_id' = x->>'source_id'
		JOIN public.knowledge_facts f ON f.id = (x->>'fact_id')::uuid AND f.owner_user_id = v_uid
		WHERE s.fact_id = f.id AND s.source_id = (x->>'source_id')::uuid;
		GET DIAGNOSTICS n = ROW_COUNT;
		v_citations := v_citations + n;

		-- Back to the pinned keys: drop fact-derived keys the triggers made on the way, and
		-- return any they removed.
		DELETE FROM public.knowledge_entity_keys k
		WHERE k.owner_user_id = v_uid AND k.fact_derived AND k.entity_id = ANY (v_scope)
			AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_pinned) p WHERE p->>'id' = k.id::text);
		INSERT INTO public.knowledge_entity_keys
		SELECT r.*
		FROM jsonb_array_elements(v_pinned) p
		CROSS JOIN LATERAL jsonb_populate_record(NULL::public.knowledge_entity_keys, p) r
		WHERE NOT EXISTS (SELECT 1 FROM public.knowledge_entity_keys k WHERE k.id = r.id)
			AND EXISTS (SELECT 1 FROM public.knowledge_entities e WHERE e.id = r.entity_id)
		ON CONFLICT DO NOTHING;

		-- Links to tasks and documents: dropped duplicates return, moved ones go back, and
		-- kept ones that took the duplicate's quote or origin get their own back.
		WITH back AS (
			INSERT INTO public.knowledge_record_links
			SELECT r.*
			FROM jsonb_array_elements(v_b->'links') o
			CROSS JOIN LATERAL jsonb_populate_record(NULL::public.knowledge_record_links, o) r
			WHERE o->>'id' IN (SELECT jsonb_array_elements_text(v_del->'links'))
				AND r.owner_user_id = v_uid AND r.entity_id = v_undo.merged_id
			ON CONFLICT DO NOTHING
			RETURNING id)
		SELECT coalesce(array_agg(id), '{}') INTO v_ids FROM back;
		v_link_ids := v_link_ids || v_ids;

		WITH back AS (
			UPDATE public.knowledge_record_links l SET entity_id = v_undo.merged_id
			FROM jsonb_array_elements(v_ch->'links') x
			JOIN jsonb_array_elements(v_b->'links') o ON o->>'id' = x->>'id'
			WHERE l.id = (x->>'id')::uuid AND l.owner_user_id = v_uid
				AND x->'after'->>'entity_id' = v_undo.kept_id::text
				AND o->>'entity_id' = v_undo.merged_id::text
				AND l.entity_id = v_undo.kept_id
			RETURNING l.id)
		SELECT coalesce(array_agg(id), '{}') INTO v_ids FROM back;
		v_link_ids := v_link_ids || v_ids;

		WITH back AS (
			UPDATE public.knowledge_record_links l SET
				quote = CASE WHEN x->'after' ? 'quote' AND l.quote IS NOT DISTINCT FROM (x->'after'->>'quote')
					THEN o->>'quote' ELSE l.quote END,
				created_via = CASE WHEN x->'after' ? 'created_via' AND l.created_via = x->'after'->>'created_via'
					THEN o->>'created_via' ELSE l.created_via END
			FROM jsonb_array_elements(v_ch->'links') x
			JOIN jsonb_array_elements(v_b->'links') o ON o->>'id' = x->>'id'
			WHERE l.id = (x->>'id')::uuid AND l.owner_user_id = v_uid
				AND (x->'after' ? 'quote' OR x->'after' ? 'created_via')
			RETURNING l.id)
		SELECT coalesce(array_agg(id), '{}') INTO v_ids FROM back;
		v_link_ids := v_link_ids || v_ids;

		-- Look-alike pairs. A pair the merge made for the kept entry goes, unless the person
		-- has answered it since. Pairs the merge changed (the pair of these two entries, and
		-- "different" answers it carried over) go back.
		DELETE FROM public.knowledge_merge_candidates m
		USING jsonb_array_elements(v_c->'candidate_after') x
		WHERE m.id = (x->>'id')::uuid AND m.owner_user_id = v_uid
			AND m.status = x->>'status'
			AND m.resolved_at IS NOT DISTINCT FROM (x->>'resolved_at')::timestamptz;

		UPDATE public.knowledge_merge_candidates m SET
			status = CASE WHEN x->'after' ? 'status' AND m.status = x->'after'->>'status'
				THEN o->>'status' ELSE m.status END,
			resolved_at = CASE WHEN x->'after' ? 'resolved_at'
					AND m.resolved_at IS NOT DISTINCT FROM (x->'after'->>'resolved_at')::timestamptz
				THEN (o->>'resolved_at')::timestamptz ELSE m.resolved_at END
		FROM jsonb_array_elements(v_ch->'candidates') x
		JOIN jsonb_array_elements(v_b->'candidates') o ON o->>'id' = x->>'id'
		WHERE m.id = (x->>'id')::uuid AND m.owner_user_id = v_uid;

		-- Names waiting for review that listed the merged entry.
		UPDATE public.knowledge_name_mentions m SET
			candidate_ids = CASE WHEN x->'after' ? 'candidate_ids'
					AND to_jsonb(m.candidate_ids) = x->'after'->'candidate_ids'
				THEN ARRAY(SELECT e.v::uuid
					FROM jsonb_array_elements_text(o->'candidate_ids') WITH ORDINALITY AS e(v, pos)
					ORDER BY e.pos)
				ELSE m.candidate_ids END,
			-- The merge only ever repoints an answer from the merged entry to the kept one.
			resolved_entity_id = CASE WHEN x->'after'->>'resolved_entity_id' = v_undo.kept_id::text
					AND o->>'resolved_entity_id' = v_undo.merged_id::text
					AND m.resolved_entity_id = v_undo.kept_id
				THEN v_undo.merged_id ELSE m.resolved_entity_id END,
			updated_at = CASE WHEN m.updated_at = (x->'after'->>'updated_at')::timestamptz
				THEN (o->>'updated_at')::timestamptz ELSE m.updated_at END
		FROM jsonb_array_elements(v_ch->'name_mentions') x
		JOIN jsonb_array_elements(v_b->'name_mentions') o ON o->>'id' = x->>'id'
		WHERE m.id = (x->>'id')::uuid AND m.owner_user_id = v_uid;

		-- Highlighted mentions in tasks and documents that followed the merged entry.
		UPDATE public.knowledge_mentions m SET
			entity_id = v_undo.merged_id,
			updated_at = CASE WHEN m.updated_at = (v_c->>'merged_at')::timestamptz
				THEN (x->>'updated_at')::timestamptz ELSE m.updated_at END
		FROM jsonb_array_elements(v_b->'mentions') x
		WHERE m.id = (x->>'id')::uuid AND m.owner_user_id = v_uid AND m.entity_id = v_undo.kept_id;
		GET DIAGNOSTICS v_mentions = ROW_COUNT;

		-- "Not on this platform" notes that followed the merged entry.
		DELETE FROM public.knowledge_account_absences a
		USING jsonb_array_elements(v_c->'absences') x
		WHERE a.owner_user_id = v_uid AND a.entity_id = v_undo.kept_id
			AND a.entity_id = (x->>'entity_id')::uuid AND a.platform = x->>'platform';
		INSERT INTO public.knowledge_account_absences
		SELECT r.*
		FROM jsonb_array_elements(v_b->'absences') o
		CROSS JOIN LATERAL jsonb_populate_record(NULL::public.knowledge_account_absences, o) r
		WHERE r.owner_user_id = v_uid AND r.entity_id = v_undo.merged_id
			AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_del->'absences') x
				WHERE x->>'entity_id' = o->>'entity_id' AND x->>'platform' = o->>'platform')
		ON CONFLICT DO NOTHING;
	EXCEPTION
		WHEN SQLSTATE 'KLOOP' THEN
			RAISE EXCEPTION 'This merge cannot be undone yet: a link added since then would make an entry part of itself. Remove that link, then undo.'
				USING ERRCODE = 'KUNDO', DETAIL = 'loop';
		WHEN unique_violation OR foreign_key_violation THEN
			RAISE EXCEPTION 'This merge cannot be undone: something added since then is in the way.'
				USING ERRCODE = 'KUNDO', DETAIL = 'conflict';
	END;

	UPDATE public.knowledge_merge_undo SET undone_at = now() WHERE id = v_undo.id AND owner_user_id = v_uid;

	RETURN jsonb_build_object(
		'undo_id', v_undo.id,
		'kept', v_undo.kept_id,
		'merged', v_undo.merged_id,
		'facts_restored', (SELECT count(DISTINCT i) FROM unnest(v_fact_ids) AS i),
		'citations_restored', v_citations,
		'keys_restored', (SELECT count(DISTINCT i) FROM unnest(v_key_ids) AS i),
		'links_restored', (SELECT count(DISTINCT i) FROM unnest(v_link_ids) AS i),
		'mentions_restored', v_mentions);
END;
$$;

REVOKE ALL ON FUNCTION public.knowledge_undo_merge(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.knowledge_undo_merge(uuid, uuid) TO authenticated, service_role;

COMMIT;
