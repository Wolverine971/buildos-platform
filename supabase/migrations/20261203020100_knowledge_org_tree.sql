-- supabase/migrations/20261203020100_knowledge_org_tree.sql
-- Tasker 174: organizations filed under organizations (part_of), read as a tree.
--
-- Three reads and one guard. Nothing that already exists is replaced.
--
--   knowledge_org_tree      an organization plus everything under it (or above it)
--   knowledge_org_people    the people tied to a set of organizations: THE definition of
--                           "connected to" (works_at, member_of, educated_at). The card, the
--                           Connections filters, chat and worker search all read this one.
--   knowledge_orgs_matching the organizations a typed name means (same test as the company
--                           filter in knowledge_connections, plus "also known as")
--   knowledge_facts_part_of_loop   a part_of link may never make an entry part of itself
--
-- The reads are SECURITY INVOKER and take p_viewer like knowledge_connections: a signed-in
-- caller is limited by row security, and a service-role caller (chat worker, MCP connector)
-- bypasses it, so every join filters owner-or-public by hand.
--
-- Rollback:
--   DROP TRIGGER knowledge_facts_part_of_loop ON public.knowledge_facts;
--   DROP FUNCTION public.knowledge_facts_part_of_loop_guard();
--   DROP FUNCTION public.knowledge_orgs_matching(text[], uuid);
--   DROP FUNCTION public.knowledge_org_people(uuid[], uuid);
--   DROP FUNCTION public.knowledge_org_tree(uuid[], uuid, boolean);
BEGIN;

SET LOCAL lock_timeout = '5s';

-- An organization and everything filed under it (p_up = false), or everything it is filed
-- under (p_up = true). One row per organization per root, at its shortest distance; parent_id
-- is the neighbor one step closer to the root. Only confirmed (active) org-to-org links count:
-- a suggested parent, or a link to a place, is not nesting. A hidden or merged entry stops the
-- walk, as it does on the card. The path array makes a loop harmless here even if the guard
-- below was bypassed (a private link and a later public one can still close one).
CREATE FUNCTION public.knowledge_org_tree(
	p_roots uuid[],
	p_viewer uuid DEFAULT NULL,
	p_up boolean DEFAULT false
)
RETURNS TABLE (root_id uuid, org_id uuid, parent_id uuid, depth integer)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
	WITH RECURSIVE me AS MATERIALIZED (
		SELECT public.knowledge_viewer(p_viewer) AS viewer
	),
	walk AS (
		SELECT e.id AS root_id, e.id AS org_id, NULL::uuid AS parent_id, 0 AS depth,
			ARRAY[e.id] AS path
		FROM me
		JOIN public.knowledge_entities e ON e.id = ANY (p_roots)
			AND e.kind = 'org' AND e.status = 'active'
			AND (e.owner_user_id = me.viewer OR e.scope = 'public')
		UNION ALL
		SELECT w.root_id, n.id, w.org_id, w.depth + 1, w.path || n.id
		FROM walk w
		CROSS JOIN me
		CROSS JOIN LATERAL (
			SELECT f.entity_id AS next_id
			FROM public.knowledge_facts f
			WHERE NOT p_up AND f.object_entity_id = w.org_id AND f.predicate = 'part_of'
				AND f.status = 'active' AND (f.owner_user_id = me.viewer OR f.scope = 'public')
			UNION ALL
			SELECT f.object_entity_id
			FROM public.knowledge_facts f
			WHERE p_up AND f.entity_id = w.org_id AND f.predicate = 'part_of'
				AND f.status = 'active' AND (f.owner_user_id = me.viewer OR f.scope = 'public')
		) step
		JOIN public.knowledge_entities n ON n.id = step.next_id
			AND n.kind = 'org' AND n.status = 'active'
			AND (n.owner_user_id = me.viewer OR n.scope = 'public')
		WHERE w.depth < 25 AND NOT n.id = ANY (w.path)
	)
	SELECT DISTINCT ON (w.root_id, w.org_id) w.root_id, w.org_id, w.parent_id, w.depth
	FROM walk w
	ORDER BY w.root_id, w.org_id, w.depth, w.parent_id
$$;

REVOKE ALL ON FUNCTION public.knowledge_org_tree(uuid[], uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.knowledge_org_tree(uuid[], uuid, boolean) TO authenticated, service_role;

-- The people tied to any of these organizations, one row per link. Statuses and the "which
-- people can the viewer see" rule are the ones knowledge_connections uses (its `seen` and
-- `jobs` blocks), so a card and a filtered people list always count the same people.
-- is_current reads the same qualifiers as a job; title falls back to the role qualifier.
CREATE FUNCTION public.knowledge_org_people(
	p_org_ids uuid[],
	p_viewer uuid DEFAULT NULL
)
RETURNS TABLE (person_id uuid, org_id uuid, predicate text, is_current boolean, title text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
	WITH me AS MATERIALIZED (
		SELECT public.knowledge_viewer(p_viewer) AS viewer
	),
	known AS MATERIALIZED (
		SELECT DISTINCT k.object_entity_id AS id
		FROM me
		JOIN public.knowledge_entities s ON s.owner_user_id = me.viewer AND s.is_self
		JOIN public.knowledge_facts k ON k.entity_id = s.id AND k.predicate = 'knows'
			AND k.owner_user_id = me.viewer AND k.status IN ('active', 'suggested', 'disputed')
	)
	SELECT f.entity_id, f.object_entity_id, f.predicate,
		(f.valid_to IS NULL AND (f.qualifiers->>'current') IS DISTINCT FROM 'false'
			AND NOT (f.qualifiers ? 'end')),
		nullif(btrim(coalesce(f.qualifiers->>'title', f.qualifiers->>'role')), '')
	FROM me
	JOIN public.knowledge_facts f ON f.object_entity_id = ANY (p_org_ids)
		AND f.predicate IN ('works_at', 'member_of', 'educated_at')
		AND f.status IN ('active', 'suggested', 'disputed')
		AND (f.owner_user_id = me.viewer OR f.scope = 'public')
	JOIN public.knowledge_entities o ON o.id = f.object_entity_id AND o.kind = 'org'
		AND o.status = 'active' AND (o.owner_user_id = me.viewer OR o.scope = 'public')
	JOIN public.knowledge_entities p ON p.id = f.entity_id AND p.kind = 'person'
		AND p.status = 'active' AND NOT p.is_self
		AND (p.owner_user_id = me.viewer
			OR (p.scope = 'public' AND EXISTS (SELECT 1 FROM known k WHERE k.id = p.id)))
$$;

REVOKE ALL ON FUNCTION public.knowledge_org_people(uuid[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.knowledge_org_people(uuid[], uuid) TO authenticated, service_role;

-- The organizations a typed name means: the same folded name, the name as a whole word (both
-- as in the company filter of knowledge_connections), or one of its "also known as" spellings,
-- so "USMC" still finds Marine Corps after the two were merged.
CREATE FUNCTION public.knowledge_orgs_matching(
	p_terms text[],
	p_viewer uuid DEFAULT NULL
)
RETURNS TABLE (org_id uuid, name text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
	WITH me AS MATERIALIZED (
		SELECT public.knowledge_viewer(p_viewer) AS viewer
	),
	terms AS MATERIALIZED (
		SELECT DISTINCT btrim(t) AS term
		FROM unnest(p_terms) AS t
		WHERE btrim(coalesce(t, '')) <> ''
		LIMIT 20
	)
	SELECT o.id, o.name
	FROM me
	JOIN public.knowledge_entities o ON o.kind = 'org' AND o.status = 'active'
		AND (o.owner_user_id = me.viewer OR o.scope = 'public')
	WHERE EXISTS (
			SELECT 1 FROM terms
			WHERE public.knowledge_fold_org_name(o.name) = public.knowledge_fold_org_name(terms.term)
				OR public.knowledge_text_has_term(o.name, terms.term))
		OR EXISTS (
			SELECT 1
			FROM public.knowledge_facts a
			JOIN terms ON public.knowledge_fold_org_name(a.value_text)
				= public.knowledge_fold_org_name(terms.term)
			WHERE a.entity_id = o.id AND a.predicate = 'alias' AND a.status = 'active'
				AND (a.owner_user_id = me.viewer OR a.scope = 'public'))
$$;

REVOKE ALL ON FUNCTION public.knowledge_orgs_matching(text[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.knowledge_orgs_matching(text[], uuid) TO authenticated, service_role;

-- A part_of link may never make an entry part of itself, however long the chain. The walk
-- goes up from the new parent and fails when it meets the new child. It ignores kinds and
-- entry status on purpose: a place can become an organization and a hidden entry can come
-- back, and neither may wake a loop. It reads as the row's owner (never auth.uid(), which is
-- null for the worker), sees that owner's links plus public ones, and holds the same lock a
-- merge takes so two tabs cannot each save half a loop. A merge that would close one fails
-- here and rolls back whole. SQLSTATE KLOOP is mapped to a plain sentence by the store.
CREATE FUNCTION public.knowledge_facts_part_of_loop_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
	v_loop boolean;
BEGIN
	PERFORM pg_advisory_xact_lock(hashtextextended(
		'knowledge-identity:' || coalesce(NEW.owner_user_id::text, 'public'), 0));
	WITH RECURSIVE up AS (
		SELECT NEW.object_entity_id AS id, ARRAY[NEW.object_entity_id] AS path
		UNION ALL
		SELECT f.object_entity_id, u.path || f.object_entity_id
		FROM up u
		JOIN public.knowledge_facts f ON f.entity_id = u.id AND f.predicate = 'part_of'
			AND f.status IN ('active', 'suggested', 'disputed')
			AND f.id IS DISTINCT FROM NEW.id
			AND f.object_entity_id IS NOT NULL
			AND (f.scope = 'public' OR f.owner_user_id IS NOT DISTINCT FROM NEW.owner_user_id)
		WHERE NOT f.object_entity_id = ANY (u.path) AND cardinality(u.path) < 200
	)
	SELECT EXISTS (SELECT 1 FROM up WHERE up.id = NEW.entity_id) INTO v_loop;
	IF v_loop THEN
		RAISE EXCEPTION 'That would make an entry part of itself' USING ERRCODE = 'KLOOP';
	END IF;
	RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.knowledge_facts_part_of_loop_guard() FROM PUBLIC, anon, authenticated;

-- Named to run after knowledge_facts_guard (triggers fire in name order), so kinds and scope
-- are already checked. The WHEN clause keeps imports and every other predicate free of it.
CREATE TRIGGER knowledge_facts_part_of_loop
	BEFORE INSERT OR UPDATE OF entity_id, object_entity_id, predicate, status
	ON public.knowledge_facts
	FOR EACH ROW
	WHEN (NEW.predicate = 'part_of' AND NEW.status IN ('active', 'suggested', 'disputed'))
	EXECUTE FUNCTION public.knowledge_facts_part_of_loop_guard();

COMMIT;
