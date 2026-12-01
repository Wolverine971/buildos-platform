-- Preserve contact evidence across merges and apply confirmed identity decisions to every writer.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.knowledge_fact_sources ADD COLUMN qualifiers jsonb NOT NULL DEFAULT '{}';
UPDATE public.knowledge_fact_sources c SET qualifiers=f.qualifiers
FROM public.knowledge_facts f WHERE c.fact_id=f.id AND f.predicate='knows'
	AND f.qualifiers<>'{}'::jsonb
	AND NOT EXISTS (SELECT FROM public.knowledge_fact_sources other
		WHERE other.fact_id=c.fact_id AND other.source_id<>c.source_id);
UPDATE public.knowledge_predicates SET qualifier_keys=ARRAY['via','since','context','mutual','dm'] WHERE key='knows';

-- Explicit import identifiers and identifiers learned solely from a fact have different lifetimes.
ALTER TABLE public.knowledge_entity_keys ADD COLUMN fact_derived boolean NOT NULL DEFAULT false;
ALTER TABLE public.knowledge_facts ADD COLUMN identity_keys jsonb NOT NULL DEFAULT '[]';
ALTER TABLE public.knowledge_facts ADD CONSTRAINT knowledge_facts_identity_keys_array CHECK (jsonb_typeof(identity_keys)='array') NOT VALID;
-- Recover the association for legacy keys where the owning record and stored value agree.
-- A run-stamped or imported key may be explicitly supported by its original export.
WITH legacy AS (
	SELECT f.id, jsonb_agg(jsonb_build_object('type',k.key_type,'value',k.key_value)) AS keys
	FROM public.knowledge_facts f JOIN public.knowledge_entity_keys k ON k.entity_id=f.entity_id
		AND k.owner_user_id=f.owner_user_id
	WHERE (f.predicate=k.key_type AND f.predicate IN ('email','phone','url') AND lower(f.value_text)=k.key_value)
		OR (f.predicate='profile_url' AND k.key_type='url' AND lower(rtrim(f.value_text,'/'))=k.key_value)
		OR (f.predicate='profile_url' AND k.key_type='linkedin' AND
			lower(substring(f.value_text FROM '^https?://(?:[a-zA-Z0-9-]+[.])*linkedin[.]com/((?:in|pub|company|school)/[^/?#]+)'))=k.key_value)
	GROUP BY f.id
) UPDATE public.knowledge_facts f SET identity_keys=legacy.keys FROM legacy WHERE f.id=legacy.id;
UPDATE public.knowledge_entity_keys k SET fact_derived=true
	WHERE k.run_id IS NULL AND EXISTS (SELECT FROM public.knowledge_facts f WHERE f.owner_user_id=k.owner_user_id
		AND f.entity_id=k.entity_id AND f.identity_keys @> jsonb_build_array(jsonb_build_object('type',k.key_type,'value',k.key_value)))
	AND NOT EXISTS (SELECT FROM public.knowledge_facts f WHERE f.owner_user_id=k.owner_user_id
		AND f.entity_id=k.entity_id AND f.created_via='import' AND f.identity_keys @> jsonb_build_array(jsonb_build_object('type',k.key_type,'value',k.key_value)));
DELETE FROM public.knowledge_entity_keys k WHERE k.fact_derived
	AND NOT EXISTS (SELECT FROM public.knowledge_facts f WHERE f.owner_user_id=k.owner_user_id
		AND f.entity_id=k.entity_id AND f.status='active' AND f.identity_keys @> jsonb_build_array(jsonb_build_object('type',k.key_type,'value',k.key_value)));

CREATE FUNCTION public.knowledge_sync_fact_keys() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
	IF TG_OP<>'INSERT' AND OLD.identity_keys<>'[]' AND OLD.owner_user_id IS NOT NULL THEN
		DELETE FROM public.knowledge_entity_keys k WHERE k.owner_user_id=OLD.owner_user_id AND k.entity_id=OLD.entity_id
			AND k.fact_derived AND OLD.identity_keys @> jsonb_build_array(jsonb_build_object('type',k.key_type,'value',k.key_value))
			AND NOT EXISTS (SELECT FROM public.knowledge_facts f WHERE f.entity_id=k.entity_id AND f.owner_user_id=k.owner_user_id
				AND f.status='active' AND f.identity_keys @> jsonb_build_array(jsonb_build_object('type',k.key_type,'value',k.key_value)));
	END IF;
	IF TG_OP<>'DELETE' AND NEW.status='active' AND NEW.owner_user_id IS NOT NULL AND NEW.identity_keys<>'[]' THEN
		INSERT INTO public.knowledge_entity_keys(entity_id,key_type,key_value,scope,owner_user_id,run_id,fact_derived)
		SELECT NEW.entity_id,k.type,k.value,'private',NEW.owner_user_id,NEW.run_id,true
		FROM jsonb_to_recordset(NEW.identity_keys) AS k(type text,value text)
		ON CONFLICT DO NOTHING;
	END IF;
	RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.knowledge_sync_fact_keys() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.knowledge_sync_fact_keys() TO authenticated,service_role;
CREATE TRIGGER knowledge_sync_fact_keys AFTER INSERT OR UPDATE OF identity_keys,status OR DELETE ON public.knowledge_facts
	FOR EACH ROW EXECUTE FUNCTION public.knowledge_sync_fact_keys();

-- An import can independently corroborate an existing fact-derived key. Its evidence survives
-- later removal of the fact, without ever transferring a key from another person.
CREATE FUNCTION public.knowledge_confirm_explicit_key() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
	UPDATE public.knowledge_entity_keys SET fact_derived=false
	WHERE fact_derived AND entity_id=NEW.entity_id AND owner_user_id=NEW.owner_user_id
		AND scope=NEW.scope AND key_type=NEW.key_type AND key_value=NEW.key_value;
	RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.knowledge_confirm_explicit_key() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.knowledge_confirm_explicit_key() TO authenticated,service_role;
CREATE TRIGGER knowledge_confirm_explicit_key BEFORE INSERT ON public.knowledge_entity_keys
	FOR EACH ROW WHEN (NOT NEW.fact_derived) EXECUTE FUNCTION public.knowledge_confirm_explicit_key();

CREATE TABLE public.knowledge_merge_history (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	owner_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
	kept_id uuid NOT NULL,
	merged_id uuid NOT NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	original jsonb NOT NULL
);
CREATE INDEX knowledge_merge_history_owner ON public.knowledge_merge_history(owner_user_id, merged_id);
ALTER TABLE public.knowledge_merge_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY knowledge_merge_history_read ON public.knowledge_merge_history FOR SELECT TO authenticated
	USING (owner_user_id=(SELECT auth.uid()));
CREATE POLICY knowledge_merge_history_insert ON public.knowledge_merge_history FOR INSERT TO authenticated
	WITH CHECK (owner_user_id=(SELECT auth.uid()));
REVOKE ALL ON public.knowledge_merge_history FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.knowledge_merge_history TO authenticated;
GRANT ALL ON public.knowledge_merge_history TO service_role;

-- The review follows the source record's live membership, even after access is revoked.
CREATE TABLE public.knowledge_name_mentions (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	owner_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
	record_kind text NOT NULL CHECK (record_kind IN ('task','document')),
	record_id uuid NOT NULL,
	kind text NOT NULL CHECK (kind IN ('person','org')),
	name text NOT NULL,
	normalized_name text NOT NULL,
	quote text,
	candidate_ids uuid[] NOT NULL,
	status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','dismissed','resolved')),
	resolved_entity_id uuid REFERENCES public.knowledge_entities(id) ON DELETE SET NULL,
	updated_at timestamptz NOT NULL DEFAULT now(),
	UNIQUE(owner_user_id,record_kind,record_id,kind,normalized_name)
);
CREATE INDEX knowledge_name_mentions_review ON public.knowledge_name_mentions(owner_user_id,id) WHERE status='pending';
ALTER TABLE public.knowledge_name_mentions ENABLE ROW LEVEL SECURITY;
CREATE POLICY knowledge_name_mentions_own ON public.knowledge_name_mentions TO authenticated
	USING (owner_user_id=(SELECT auth.uid()) AND (
		(record_kind='task' AND EXISTS (SELECT FROM public.onto_tasks t JOIN public.onto_projects p ON p.id=t.project_id
			WHERE t.id=record_id AND t.deleted_at IS NULL AND t.archived_at IS NULL AND p.deleted_at IS NULL
			AND public.current_actor_has_project_member_access(t.project_id,'read')))
		OR (record_kind='document' AND EXISTS (SELECT FROM public.onto_documents d JOIN public.onto_projects p ON p.id=d.project_id
			WHERE d.id=record_id AND d.deleted_at IS NULL AND d.archived_at IS NULL AND p.deleted_at IS NULL
			AND public.current_actor_has_project_member_access(d.project_id,'read')))));
REVOKE ALL ON public.knowledge_name_mentions FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.knowledge_name_mentions TO authenticated;
GRANT ALL ON public.knowledge_name_mentions TO service_role;

CREATE FUNCTION public.knowledge_answer_name_mention(p_id uuid,p_entity uuid) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
	viewer uuid := auth.uid();
	m public.knowledge_name_mentions;
BEGIN
	IF viewer IS NULL THEN RAISE insufficient_privilege; END IF;
	PERFORM pg_advisory_xact_lock(hashtextextended('knowledge-identity:' || viewer,0));
	SELECT * INTO STRICT m FROM public.knowledge_name_mentions WHERE id=p_id AND owner_user_id=viewer FOR UPDATE;
	IF m.status<>'pending' THEN RAISE EXCEPTION 'Mention already reviewed' USING ERRCODE='22023'; END IF;
	IF p_entity IS NOT NULL THEN
		IF NOT EXISTS (
			SELECT FROM (
				SELECT concat_ws(' ',title,description) AS body FROM public.onto_tasks WHERE m.record_kind='task' AND id=m.record_id
				UNION ALL SELECT concat_ws(' ',title,content) FROM public.onto_documents WHERE m.record_kind='document' AND id=m.record_id
			) AS source_text WHERE strpos(lower(regexp_replace(body,'[[:space:]]+',' ','g')),lower(m.name))>0
		) THEN RAISE EXCEPTION 'The source no longer contains this name' USING ERRCODE='22023'; END IF;
		IF NOT (p_entity=ANY(m.candidate_ids)) OR NOT EXISTS (SELECT FROM public.knowledge_entities
			WHERE id=p_entity AND owner_user_id=viewer AND status='active' AND NOT is_self AND kind=m.kind) THEN
			RAISE EXCEPTION 'Choose a current candidate' USING ERRCODE='22023';
		END IF;
		INSERT INTO public.knowledge_record_links(entity_id,owner_user_id,record_kind,record_id,quote,created_via)
			VALUES(p_entity,viewer,m.record_kind,m.record_id,m.quote,'manual')
			ON CONFLICT (entity_id,owner_user_id,record_kind,record_id) DO UPDATE
			SET created_via='manual',quote=coalesce(excluded.quote,knowledge_record_links.quote);
	END IF;
	UPDATE public.knowledge_name_mentions SET status=CASE WHEN p_entity IS NULL THEN 'dismissed' ELSE 'resolved' END,
		resolved_entity_id=p_entity,updated_at=now() WHERE id=p_id AND owner_user_id=viewer;
END;
$$;
REVOKE ALL ON FUNCTION public.knowledge_answer_name_mention(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.knowledge_answer_name_mention(uuid,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.knowledge_merge_entities(p_keep uuid, p_merge uuid, p_viewer uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
	v_uid uuid := public.knowledge_viewer(p_viewer);
	v_keep record;
	v_merge record;
	duplicate record;
	v_moved integer := 0;
	v_dropped integer := 0;
BEGIN
	IF p_keep IS NULL OR p_merge IS NULL OR p_keep = p_merge THEN
		RAISE EXCEPTION 'Expected two different entities' USING ERRCODE = '22023';
	END IF;

	-- Serialize decisions with the rejection writer, including service-role readers.
	PERFORM pg_advisory_xact_lock(hashtextextended('knowledge-import:' || v_uid, 0));
	PERFORM pg_advisory_xact_lock(hashtextextended('knowledge-identity:' || v_uid, 0));
	SELECT * INTO v_merge FROM public.knowledge_entities
	WHERE id = p_merge AND scope = 'private' AND owner_user_id = v_uid AND status <> 'merged' AND NOT is_self
	FOR UPDATE;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'You can only merge away your own entities' USING ERRCODE = '42501';
	END IF;
	SELECT * INTO v_keep FROM public.knowledge_entities
	WHERE id = p_keep AND status = 'active' AND (scope = 'public' OR owner_user_id = v_uid);
	IF NOT FOUND THEN
		RAISE EXCEPTION 'Entity to keep not found' USING ERRCODE = '42501';
	END IF;
	IF v_keep.kind <> v_merge.kind THEN
		RAISE EXCEPTION 'Only entities of the same kind can merge' USING ERRCODE = '22023';
	END IF;

	IF EXISTS (SELECT FROM public.knowledge_merge_candidates
		WHERE owner_user_id = v_uid AND status = 'rejected'
			AND entity_a = least(p_keep,p_merge) AND entity_b = greatest(p_keep,p_merge)) THEN
		RAISE EXCEPTION 'These entries were marked as different.' USING ERRCODE = 'KDIFF';
	END IF;

	-- Preserve the original associations, including competing quotes and qualifiers on one source.
	INSERT INTO public.knowledge_merge_history(owner_user_id, kept_id, merged_id, original)
	SELECT v_uid, p_keep, p_merge, jsonb_build_object(
		'entity', to_jsonb(v_merge),
		'facts', coalesce((SELECT jsonb_agg(to_jsonb(f) || jsonb_build_object('citations',
			coalesce((SELECT jsonb_agg(to_jsonb(s)) FROM public.knowledge_fact_sources s WHERE s.fact_id=f.id),'[]'::jsonb)))
			FROM public.knowledge_facts f WHERE f.owner_user_id=v_uid AND p_merge IN (f.entity_id,f.object_entity_id)), '[]'::jsonb),
		'keys', coalesce((SELECT jsonb_agg(to_jsonb(k)) FROM public.knowledge_entity_keys k
			WHERE k.owner_user_id=v_uid AND k.entity_id=p_merge), '[]'::jsonb),
		'links', coalesce((SELECT jsonb_agg(to_jsonb(l)) FROM public.knowledge_record_links l
			WHERE l.owner_user_id=v_uid AND l.entity_id=p_merge), '[]'::jsonb)
	);

	-- Find both incoming and outgoing duplicate facts before either endpoint moves.
	FOR duplicate IN SELECT f.id AS gone, k.id AS kept, f.qualifiers AS gone_qualifiers, f.identity_keys AS gone_keys, f.status AS gone_status
		FROM public.knowledge_facts f JOIN public.knowledge_facts k
		ON k.owner_user_id=f.owner_user_id AND k.predicate=f.predicate AND k.id<>f.id
		AND k.entity_id=CASE WHEN f.entity_id=p_merge THEN p_keep ELSE f.entity_id END
		AND k.object_entity_id IS NOT DISTINCT FROM
			(CASE WHEN f.object_entity_id=p_merge THEN p_keep ELSE f.object_entity_id END)
		AND (f.object_entity_id IS NOT NULL OR lower(btrim(k.value_text))=lower(btrim(f.value_text)))
		WHERE f.owner_user_id=v_uid AND p_merge IN (f.entity_id, f.object_entity_id)
	LOOP
		INSERT INTO public.knowledge_fact_sources(fact_id,source_id,quote,qualifiers,created_at)
		SELECT duplicate.kept, source_id, quote, qualifiers, created_at FROM public.knowledge_fact_sources
		WHERE fact_id=duplicate.gone
		ON CONFLICT (fact_id,source_id) DO UPDATE SET
			created_at=least(knowledge_fact_sources.created_at,excluded.created_at),
			quote=coalesce(knowledge_fact_sources.quote,excluded.quote),
			qualifiers=excluded.qualifiers || knowledge_fact_sources.qualifiers;
		DELETE FROM public.knowledge_facts WHERE id=duplicate.gone;
		UPDATE public.knowledge_facts SET qualifiers=duplicate.gone_qualifiers || qualifiers,
			status=CASE WHEN status='suggested' AND duplicate.gone_status='active' THEN 'active' ELSE status END,
			identity_keys=(SELECT coalesce(jsonb_agg(DISTINCT k),'[]') FROM jsonb_array_elements(identity_keys || duplicate.gone_keys) k)
		WHERE id=duplicate.kept;
		v_dropped := v_dropped+1;
	END LOOP;

	-- A relationship between the two collapses to nothing.
	DELETE FROM public.knowledge_facts
	WHERE owner_user_id = v_uid
		AND ((entity_id = p_merge AND object_entity_id = p_keep)
			OR (entity_id = p_keep AND object_entity_id = p_merge));

	UPDATE public.knowledge_facts SET entity_id = p_keep
	WHERE entity_id = p_merge AND owner_user_id = v_uid;
	GET DIAGNOSTICS v_moved = ROW_COUNT;

	-- Incoming relationships from the caller's own facts point at the kept entity.
	UPDATE public.knowledge_facts SET object_entity_id = p_keep
	WHERE object_entity_id = p_merge AND owner_user_id = v_uid;

	DELETE FROM public.knowledge_entity_keys k
	WHERE k.entity_id = p_merge AND EXISTS (
		SELECT 1 FROM public.knowledge_entity_keys o
		WHERE o.entity_id = p_keep AND o.key_type = k.key_type AND o.key_value = k.key_value
			AND o.scope = k.scope AND o.owner_user_id IS NOT DISTINCT FROM k.owner_user_id);
	UPDATE public.knowledge_entity_keys SET entity_id = p_keep
	WHERE entity_id = p_merge AND owner_user_id = v_uid;

	-- A reader must not remove a link which the user confirmed on the absorbed entry.
	UPDATE public.knowledge_record_links k SET
		quote=coalesce(k.quote,l.quote),
		created_via=CASE WHEN k.created_via IN ('system','task','backfill') THEN l.created_via ELSE k.created_via END
	FROM public.knowledge_record_links l WHERE l.entity_id=p_merge AND k.entity_id=p_keep
		AND k.owner_user_id=v_uid AND l.owner_user_id=v_uid AND k.record_kind=l.record_kind AND k.record_id=l.record_id;
	DELETE FROM public.knowledge_record_links l
	WHERE l.entity_id = p_merge AND l.owner_user_id = v_uid AND EXISTS (
		SELECT 1 FROM public.knowledge_record_links o
		WHERE o.entity_id = p_keep AND o.owner_user_id = v_uid
			AND o.record_kind = l.record_kind AND o.record_id = l.record_id);
	UPDATE public.knowledge_record_links SET entity_id = p_keep
	WHERE entity_id = p_merge AND owner_user_id = v_uid;

	-- The old name stays findable as a private alias.
	IF v_merge.normalized_name <> v_keep.normalized_name THEN
		INSERT INTO public.knowledge_facts (entity_id, predicate, value_text, scope, owner_user_id, created_via)
		VALUES (p_keep, 'alias', v_merge.name, 'private', v_uid, 'manual')
		ON CONFLICT DO NOTHING;
	END IF;

	-- Preserve exclusions after either endpoint takes a new canonical id.
	INSERT INTO public.knowledge_merge_candidates(owner_user_id,entity_a,entity_b,reason,score,status,resolved_at)
	SELECT v_uid,least(p_keep,other),greatest(p_keep,other),reason,score,'rejected',resolved_at
	FROM (SELECT CASE WHEN entity_a=p_merge THEN entity_b ELSE entity_a END AS other,reason,score,resolved_at
		FROM public.knowledge_merge_candidates WHERE owner_user_id=v_uid AND status='rejected'
			AND p_merge IN (entity_a,entity_b)) AS rejections
	WHERE other<>p_keep
	ON CONFLICT (owner_user_id,entity_a,entity_b) DO UPDATE SET status='rejected',resolved_at=excluded.resolved_at;
	INSERT INTO public.knowledge_merge_candidates(owner_user_id,entity_a,entity_b,reason,question,origin,score)
	SELECT v_uid,least(p_keep,other),greatest(p_keep,other),reason,question,origin,score FROM (
		SELECT CASE WHEN entity_a=p_merge THEN entity_b ELSE entity_a END AS other,reason,question,origin,score
		FROM public.knowledge_merge_candidates WHERE owner_user_id=v_uid AND status='pending' AND p_merge IN (entity_a,entity_b)
	) questions WHERE other<>p_keep ON CONFLICT DO NOTHING;
	UPDATE public.knowledge_name_mentions SET
		candidate_ids=ARRAY(SELECT DISTINCT value FROM unnest(array_replace(candidate_ids,p_merge,p_keep)) value),
		resolved_entity_id=CASE WHEN resolved_entity_id=p_merge THEN p_keep ELSE resolved_entity_id END,
		updated_at=now()
	WHERE owner_user_id=v_uid AND (p_merge=ANY(candidate_ids) OR resolved_entity_id=p_merge);
	UPDATE public.knowledge_entities SET status = 'merged', merged_into_id = p_keep WHERE id = p_merge;
	UPDATE public.knowledge_merge_candidates SET status = 'merged', resolved_at = now()
	WHERE owner_user_id = v_uid AND status = 'pending'
		AND ((entity_a = p_keep AND entity_b = p_merge) OR (entity_a = p_merge AND entity_b = p_keep));

	RETURN jsonb_build_object('kept', p_keep, 'merged', p_merge, 'facts_moved', v_moved, 'duplicates_dropped', v_dropped);
END;
$$;


-- Earlier versions retained decisions on retired IDs. Follow both endpoints through all
-- historical merges so the next review can honor the original answer.
WITH RECURSIVE paths AS (
	SELECT e.id AS original_id,e.id,e.merged_into_id,e.status,ARRAY[e.id] AS path
	FROM public.knowledge_entities e WHERE EXISTS (SELECT FROM public.knowledge_merge_candidates m
		WHERE m.status IN ('rejected','pending') AND e.id IN (m.entity_a,m.entity_b))
	UNION ALL SELECT p.original_id,e.id,e.merged_into_id,e.status,p.path || e.id
	FROM paths p JOIN public.knowledge_entities e ON e.id=p.merged_into_id
	WHERE p.status='merged' AND NOT e.id=ANY(p.path)
), transferred AS (
	SELECT DISTINCT ON (m.owner_user_id,least(a.id,b.id),greatest(a.id,b.id))
		m.owner_user_id,least(a.id,b.id) AS x,greatest(a.id,b.id) AS y,m.reason,m.score,m.status,m.resolved_at
	FROM public.knowledge_merge_candidates m JOIN paths a ON a.original_id=m.entity_a AND a.status='active'
	JOIN paths b ON b.original_id=m.entity_b AND b.status='active'
	WHERE m.status IN ('pending','rejected') AND a.id<>b.id AND (a.id<>m.entity_a OR b.id<>m.entity_b)
	ORDER BY m.owner_user_id,least(a.id,b.id),greatest(a.id,b.id),(m.status='rejected') DESC,m.score DESC,m.id
)
INSERT INTO public.knowledge_merge_candidates(owner_user_id,entity_a,entity_b,reason,score,status,resolved_at)
SELECT owner_user_id,x,y,reason,score,status,resolved_at FROM transferred
ON CONFLICT (owner_user_id,entity_a,entity_b) DO UPDATE SET status='rejected',resolved_at=excluded.resolved_at
WHERE excluded.status='rejected' AND knowledge_merge_candidates.status='pending';

-- Rejecting and merging share a transaction lock. A stale dialog must never reject a retired id.
CREATE FUNCTION public.knowledge_reject_merge(p_ids uuid[], p_candidate uuid, p_viewer uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
	viewer uuid := public.knowledge_viewer(p_viewer);
	ids uuid[];
BEGIN
	PERFORM pg_advisory_xact_lock(hashtextextended('knowledge-identity:' || viewer, 0));
	IF p_candidate IS NOT NULL THEN
		SELECT ARRAY[entity_a,entity_b] INTO ids FROM public.knowledge_merge_candidates
		WHERE id=p_candidate AND owner_user_id=viewer AND status IN ('pending','rejected');
	ELSE
		SELECT array_agg(DISTINCT id) INTO ids FROM unnest(p_ids) id;
	END IF;
	IF coalesce(cardinality(ids),0) NOT BETWEEN 2 AND 26 OR
		(SELECT count(*) FROM public.knowledge_entities e WHERE e.id=ANY(ids) AND e.status='active'
			AND (e.owner_user_id=viewer OR (p_candidate IS NOT NULL AND e.scope='public')))<>cardinality(ids) THEN
		RAISE EXCEPTION 'The entries changed. Refresh the review.' USING ERRCODE='22023';
	END IF;
	INSERT INTO public.knowledge_merge_candidates(owner_user_id,entity_a,entity_b,reason,score,status,resolved_at)
	SELECT viewer,a,b,'Marked different',0.5,'rejected',now() FROM unnest(ids) a CROSS JOIN unnest(ids) b WHERE a<b
	ON CONFLICT (owner_user_id,entity_a,entity_b) DO UPDATE SET status='rejected',resolved_at=now();
END;
$$;
REVOKE ALL ON FUNCTION public.knowledge_reject_merge(uuid[],uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_reject_merge(uuid[],uuid,uuid) TO authenticated,service_role;

CREATE OR REPLACE FUNCTION public.knowledge_import_linkedin(p_rows jsonb, p_file_name text, p_run_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
	viewer uuid := auth.uid();
	me uuid;
	src uuid;
	source_hash text := 'linkedin:' || md5(p_rows::text);
	c record;
	f record;
	person uuid;
	org uuid;
	orgs uuid[] := '{}';
	name_matches uuid[];
	org_matches uuid[];
	full_name text;
	first_name text;
	company_key text;
	company_source_key text;
	profile_key text;
	replay_key text;
	profile_owner uuid;
	email_owner uuid;
	email_owners uuid[];
	headline text;
	fact_id uuid;
	created integer := 0;
	matched integer := 0;
	added integer := 0;
	existing integer := 0;
	reviews integer := 0;
	n integer;
BEGIN
	IF viewer IS NULL OR NOT EXISTS (SELECT FROM public.knowledge_runs
		WHERE id = p_run_id AND owner_user_id = viewer AND run_type = 'import') THEN
		RAISE EXCEPTION 'An import run owned by the caller is required' USING ERRCODE = '42501';
	END IF;
	IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 1500 THEN
		RAISE EXCEPTION 'A batch must contain 1 to 1500 connections' USING ERRCODE = '22023';
	END IF;

	-- One lock for every import write and every undo: a reconnect or two tabs can submit the
	-- same file to different web instances, and an undo must not race a batch it would orphan.
	PERFORM pg_advisory_xact_lock(hashtextextended('knowledge-import:' || viewer, 0));
	SELECT id INTO me FROM public.knowledge_entities WHERE owner_user_id = viewer AND is_self;
	IF me IS NULL THEN
		INSERT INTO public.knowledge_entities(kind, name, scope, owner_user_id, is_self, created_via)
		SELECT 'person', coalesce(nullif(left(btrim(name), 300), ''), 'Me'), 'private', viewer, true, 'system'
		FROM public.users WHERE id = viewer ON CONFLICT (owner_user_id) WHERE is_self DO NOTHING;
		SELECT id INTO STRICT me FROM public.knowledge_entities WHERE owner_user_id = viewer AND is_self;
	END IF;
	SELECT id INTO src FROM public.knowledge_sources WHERE owner_user_id = viewer
		AND source_type = 'import' AND content_hash = source_hash LIMIT 1;
	IF src IS NULL THEN
		INSERT INTO public.knowledge_sources(scope, owner_user_id, source_type, title, content_hash, meta)
		VALUES ('private', viewer, 'import', left(p_file_name, 200), source_hash,
			jsonb_build_object('format', 'linkedin_csv', 'contacts', jsonb_array_length(p_rows), 'run_id', p_run_id))
		RETURNING id INTO src;
	END IF;

	FOR c IN SELECT * FROM jsonb_to_recordset(p_rows) AS x(name text, given_name text,
		profile_url text, linkedin_key text, email text, company text, title text, connected_on date)
	LOOP
		full_name := lower(regexp_replace(btrim(c.name), '\s+', ' ', 'g'));
		first_name := lower(btrim(c.given_name));
		profile_key := nullif(c.linkedin_key, '');
		-- A row without a profile still needs a stable identity on an exact replay.
		replay_key := 'linkedin-row:' || md5(to_jsonb(c)::text);
		headline := CASE WHEN c.title IS NOT NULL THEN concat_ws(' at ', c.title, c.company) END;
		org := NULL;
		company_key := public.knowledge_fold_org_name(c.company);
		IF c.company IS NOT NULL THEN
			SELECT array_agg(e.id ORDER BY (e.normalized_name = lower(c.company)) DESC, e.created_at, e.id)
			INTO org_matches FROM public.knowledge_entities e
			WHERE e.owner_user_id = viewer AND e.kind = 'org' AND e.status = 'active'
				AND (e.normalized_org_name = company_key OR e.normalized_name = lower(c.company));
			-- The key follows an explicit merge even when the survivor has a different name.
			company_source_key := 'linkedin-company:' || md5(lower(c.company));
			SELECT e.id INTO org FROM public.knowledge_entity_keys k
			JOIN public.knowledge_entities e ON e.id = k.entity_id
			WHERE k.owner_user_id = viewer AND k.key_type = 'external' AND k.key_value = company_source_key
				AND e.kind = 'org' AND e.status = 'active';
			org := coalesce(org, org_matches[1]);
			IF org IS NULL THEN
				SELECT e.id INTO org FROM public.knowledge_facts a JOIN public.knowledge_entities e ON e.id = a.entity_id
				WHERE a.owner_user_id = viewer AND a.predicate = 'alias' AND a.status = 'active'
					AND lower(btrim(a.value_text)) = lower(c.company) AND e.kind = 'org' AND e.status = 'active'
				ORDER BY e.created_at, e.id LIMIT 1;
			END IF;
			IF org IS NULL THEN
				INSERT INTO public.knowledge_entities(kind, name, scope, owner_user_id, created_via, run_id)
				VALUES ('org', c.company, 'private', viewer, 'import', p_run_id) RETURNING id INTO org;
			END IF;
			INSERT INTO public.knowledge_entity_keys(entity_id, key_type, key_value, scope, owner_user_id, run_id)
			VALUES (org, 'external', company_source_key, 'private', viewer, p_run_id) ON CONFLICT DO NOTHING;
			orgs := array_append(orgs, org);
			-- "thecadre" could be "The Cadre". A joined prefix alone is ambiguous
			-- (as in "Theater"), so offer the pair for review without merging either record.
			INSERT INTO public.knowledge_merge_candidates(owner_user_id, entity_a, entity_b, reason)
			SELECT viewer, least(org, e.id), greatest(org, e.id), 'Company names have a similar spelling'
			FROM public.knowledge_entities e WHERE e.owner_user_id = viewer AND e.kind = 'org'
				AND e.status = 'active' AND e.id <> org AND (e.id = ANY(org_matches)
					OR e.normalized_org_name = 'the' || company_key
					OR (left(company_key, 3) = 'the' AND e.normalized_org_name = substr(company_key, 4)))
			ON CONFLICT (owner_user_id, entity_a, entity_b) DO NOTHING;
			GET DIAGNOSTICS n = ROW_COUNT;
			reviews := reviews + n;
		END IF;

		-- The observation key makes both successful and disputed imports replayable.
		SELECT e.id INTO person FROM public.knowledge_entity_keys k
		JOIN public.knowledge_entities e ON e.id=k.entity_id
		WHERE k.owner_user_id=viewer AND k.key_type='external' AND k.key_value=replay_key
			AND e.kind='person' AND e.status='active' AND NOT e.is_self;
		SELECT e.id INTO profile_owner FROM public.knowledge_entity_keys k
		JOIN public.knowledge_entities e ON e.id=k.entity_id
		WHERE k.key_type='linkedin' AND k.key_value=profile_key AND (k.owner_user_id=viewer OR k.scope='public')
			AND e.kind='person' AND e.status='active' AND NOT e.is_self
		ORDER BY (k.scope='private') DESC LIMIT 1;
		SELECT array_agg(DISTINCT e.id) INTO email_owners FROM (
			SELECT entity_id FROM public.knowledge_entity_keys WHERE owner_user_id=viewer AND key_type='email' AND key_value=c.email
			UNION SELECT entity_id FROM public.knowledge_facts WHERE owner_user_id=viewer AND predicate='email' AND status='active' AND value_text=c.email
		) holders JOIN public.knowledge_entities e ON e.id=holders.entity_id WHERE e.kind='person' AND e.status='active' AND NOT e.is_self;
		email_owner := CASE WHEN cardinality(email_owners)=1 THEN email_owners[1] END;
		name_matches := array_append(email_owners,profile_owner);
		IF person IS NULL THEN
			IF profile_owner IS NOT NULL AND (coalesce(cardinality(email_owners),0)=0 OR email_owner=profile_owner) THEN
				person := profile_owner;
			ELSIF profile_owner IS NULL AND email_owner IS NOT NULL AND strpos(full_name,' ')>0
				AND EXISTS (SELECT FROM public.knowledge_entities WHERE id=email_owner AND normalized_name=full_name)
				AND NOT EXISTS (SELECT FROM public.knowledge_entity_keys WHERE entity_id=email_owner
					AND key_type='linkedin' AND key_value<>profile_key) THEN
				person := email_owner;
			END IF;
			IF person IS NULL THEN
				SELECT array_agg(e.id) INTO name_matches FROM public.knowledge_entities e
				WHERE e.kind='person' AND e.status='active' AND NOT e.is_self AND
					((e.id=ANY(email_owners) OR e.id=profile_owner) OR (e.owner_user_id=viewer AND
					(e.normalized_name=full_name OR EXISTS (SELECT FROM public.knowledge_facts a
						WHERE a.entity_id=e.id AND a.owner_user_id=viewer AND a.predicate='alias'
						AND a.status='active' AND lower(btrim(a.value_text))=full_name))));
			END IF;
		END IF;
		IF person IS NULL THEN
			INSERT INTO public.knowledge_entities(kind, name, summary, scope, owner_user_id, created_via, run_id)
			VALUES ('person', c.name, left(coalesce(headline, c.company), 300), 'private', viewer, 'import', p_run_id)
			RETURNING id INTO person;
			created := created + 1;
		ELSE
			matched := matched + 1;
			-- Fill an empty summary, or refresh one an earlier import wrote (a LinkedIn headline or
			-- the bare company name). A summary the owner wrote is never replaced.
			UPDATE public.knowledge_entities e SET summary = left(coalesce(headline, c.company), 300)
			WHERE e.id = person AND e.owner_user_id = viewer AND coalesce(headline, c.company) IS NOT NULL
				AND e.summary IS DISTINCT FROM left(coalesce(headline, c.company), 300)
				AND (e.summary IS NULL OR (e.edited_at IS NULL AND (e.summary = left(c.company, 300)
					OR EXISTS (SELECT FROM public.knowledge_facts h WHERE h.entity_id = e.id
						AND h.owner_user_id = viewer AND h.predicate = 'headline' AND h.created_via = 'import'
						AND left(h.value_text, 300) = e.summary))));
		END IF;
		INSERT INTO public.knowledge_entity_keys(entity_id, key_type, key_value, scope, owner_user_id, run_id)
		SELECT person, k.kind, k.val, 'private', viewer, p_run_id FROM (VALUES
			('external', replay_key), ('linkedin', profile_key), ('email', c.email)
		) k(kind, val) WHERE k.val IS NOT NULL ON CONFLICT DO NOTHING;

		-- The export's structured given name + a current works_at on the same employer
		-- can suggest a task's one-word person. Neither clue alone is enough.
		INSERT INTO public.knowledge_merge_candidates(owner_user_id, entity_a, entity_b, reason)
		SELECT viewer, least(person, e.id), greatest(person, e.id),
			CASE WHEN e.id = ANY(name_matches) THEN 'Contact name or identifiers need review' ELSE 'Same given name and employer' END
		FROM public.knowledge_entities e WHERE e.id <> person AND (e.owner_user_id = viewer OR e.id=ANY(name_matches))
			AND e.kind = 'person' AND e.status = 'active' AND NOT e.is_self
			AND (e.id = ANY(name_matches) OR (e.normalized_name = first_name
				AND strpos(first_name, ' ') = 0 AND org IS NOT NULL
				AND (e.created_via IN ('task','backfill') OR EXISTS (SELECT FROM public.knowledge_record_links l
					WHERE l.entity_id = e.id AND l.owner_user_id = viewer AND l.record_kind = 'task'))
				AND EXISTS (SELECT FROM public.knowledge_facts w JOIN public.knowledge_entities employer
					ON employer.id = w.object_entity_id WHERE w.entity_id = e.id AND w.owner_user_id = viewer
					AND w.predicate = 'works_at' AND w.status = 'active' AND w.valid_to IS NULL
					AND (w.qualifiers->>'current') IS DISTINCT FROM 'false' AND NOT (w.qualifiers ? 'end')
					AND (employer.id = org OR employer.normalized_org_name = company_key))))

		ON CONFLICT (owner_user_id, entity_a, entity_b) DO NOTHING;
		GET DIAGNOSTICS n = ROW_COUNT;
		reviews := reviews + n;

		FOR f IN SELECT * FROM (VALUES
			(me, 'knows', person, NULL::text, jsonb_strip_nulls(jsonb_build_object('via', 'linkedin', 'since', c.connected_on))),
			(person, 'works_at', org, NULL, jsonb_strip_nulls(jsonb_build_object('title', c.title, 'current', true))),
			(person, 'connected_on', NULL, c.connected_on::text, '{}'::jsonb),
			(person, 'email', NULL, c.email, '{}'::jsonb),
			(person, 'profile_url', NULL, c.profile_url, '{"platform":"linkedin"}'::jsonb),
			(person, 'headline', NULL, headline, '{}'::jsonb)
		) facts(subject_id, pred, object_id, val, qual) WHERE object_id IS NOT NULL OR val IS NOT NULL
		LOOP
			SELECT id INTO fact_id FROM public.knowledge_facts WHERE owner_user_id = viewer
				AND entity_id = f.subject_id AND predicate = f.pred
				AND dedupe_key = md5(f.subject_id::text || '|' || f.pred || '|' || coalesce(f.object_id::text, lower(btrim(f.val))));
			IF fact_id IS NULL THEN
				INSERT INTO public.knowledge_facts(entity_id, predicate, object_entity_id, value_text,
					qualifiers, scope, owner_user_id, created_via, run_id)
				VALUES (f.subject_id, f.pred, f.object_id, f.val, f.qual, 'private', viewer, 'import', p_run_id)
				RETURNING id INTO fact_id;
				added := added + 1;
			ELSE
				-- Preserve how the user originally met someone. LinkedIn's date has its own fact.
				UPDATE public.knowledge_facts SET qualifiers = CASE WHEN f.pred = 'knows' AND qualifiers ? 'via'
					THEN qualifiers ELSE qualifiers || f.qual END, status = 'active'
				WHERE id = fact_id AND (status IN ('superseded','retracted') OR qualifiers IS DISTINCT FROM
					CASE WHEN f.pred = 'knows' AND qualifiers ? 'via' THEN qualifiers ELSE qualifiers || f.qual END);
				existing := existing + 1;
			END IF;
			IF f.pred IN ('headline','connected_on') THEN
				UPDATE public.knowledge_facts SET status = 'superseded' WHERE entity_id = person
					AND predicate = f.pred AND owner_user_id = viewer AND status = 'active' AND id <> fact_id;
			END IF;
			INSERT INTO public.knowledge_fact_sources(fact_id, source_id, qualifiers) VALUES (fact_id, src, f.qual) ON CONFLICT DO NOTHING;
		END LOOP;
	END LOOP;
	RETURN jsonb_build_object('people_created', created, 'people_matched', matched, 'possible_duplicates', reviews,
		'org_ids', to_jsonb(ARRAY(SELECT DISTINCT id FROM unnest(orgs) AS o(id))), 'facts_added', added, 'facts_existing', existing);
END;
$$;

COMMIT;
