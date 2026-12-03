-- supabase/tests/knowledge_merge_undo.check.sql
-- Disposable schema rehearsal only (20261203090000, after 20261203020000 and 20261203020100).
-- A merge of two knowledge entries can be undone, and the undo puts back exactly what the
-- merge changed: every row compared as jsonb before the merge and after the undo. The only
-- columns left out are the two updated_at stamps a guard trigger overwrites on every write
-- (knowledge_entities, knowledge_facts).
--
--   pnpm db:rehearse supabase/migrations/20261203020000_knowledge_member_of.sql \
--     supabase/migrations/20261203020100_knowledge_org_tree.sql \
--     supabase/migrations/20261203090000_knowledge_merge_undo.sql \
--     --check supabase/tests/knowledge_merge_undo.check.sql --role-probe
--
-- Cases:
--   1  two organizations with everything a merge touches, through the server (viewer passed)
--   2  the same, signed in (row security), then a second undo is refused
--   3  work done after the merge survives the undo
--   4  nobody else can undo it; the saved picture cannot be rewritten
--   5  refused while the kept entry is hidden or merged away, or the merged entry was changed
--   6  a link between the two entries comes back; a clash or a loop made since is refused whole
--   7  two people with the same employer and the same "I know them"
--   8  the plain merge still works and saves no undo
--   9  two merges into one entry: newest first always works; oldest first works when the two
--      share no rows and is refused when the newer one built on the older one
--   10 the kept entry is a shared (public) one
\set VERBOSITY terse
BEGIN;
INSERT INTO public.knowledge_kinds (key, label, plural_label, description, shareable, sort_order)
VALUES ('person', 'Person', 'People', 'Person', true, 10), ('org', 'Organization', 'Organizations', 'Org', true, 20)
ON CONFLICT DO NOTHING;
INSERT INTO public.knowledge_predicates
	(key, label, description, value_type, subject_kinds, object_kinds, cardinality, sort_order)
VALUES
	('alias', 'Also known as', 'Alias', 'text', '{}', '{}', 'many', 10),
	('homepage', 'Website', 'Website', 'url', '{person,org}', '{}', 'one', 50),
	('email', 'Email', 'Email', 'email', '{person,org}', '{}', 'many', 70),
	('works_at', 'Works at', 'Employer', 'entity', '{person}', '{org}', 'many', 200),
	('knows', 'Knows', 'Contact', 'entity', '{person}', '{person}', 'many', 210),
	('part_of', 'Part of', 'Parent', 'entity', '{org,place}', '{org,place}', 'many', 220),
	('industry', 'Industry', 'Industry', 'text', '{org}', '{}', 'many', 300)
ON CONFLICT DO NOTHING;

CREATE TEMP TABLE kmu_ctx (ctx_uid uuid PRIMARY KEY, ctx_task uuid NOT NULL) ON COMMIT DROP;

-- Every knowledge row of one account, as jsonb. Reads as the table owner so a signed-in
-- caller gets the same full picture.
CREATE FUNCTION pg_temp.kmu_state(p_uid uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
	SELECT jsonb_build_object(
		'entities', (SELECT coalesce(jsonb_agg(to_jsonb(e) - 'updated_at' ORDER BY e.id), '[]')
			FROM public.knowledge_entities e WHERE e.owner_user_id = p_uid),
		'facts', (SELECT coalesce(jsonb_agg(to_jsonb(f) - 'updated_at' ORDER BY f.id), '[]')
			FROM public.knowledge_facts f WHERE f.owner_user_id = p_uid),
		'fact_sources', (SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.fact_id, s.source_id), '[]')
			FROM public.knowledge_fact_sources s JOIN public.knowledge_facts f ON f.id = s.fact_id
			WHERE f.owner_user_id = p_uid),
		'keys', (SELECT coalesce(jsonb_agg(to_jsonb(k) ORDER BY k.id), '[]')
			FROM public.knowledge_entity_keys k WHERE k.owner_user_id = p_uid),
		'links', (SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.id), '[]')
			FROM public.knowledge_record_links l WHERE l.owner_user_id = p_uid),
		'candidates', (SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.id), '[]')
			FROM public.knowledge_merge_candidates c WHERE c.owner_user_id = p_uid),
		'name_mentions', (SELECT coalesce(jsonb_agg(to_jsonb(n) ORDER BY n.id), '[]')
			FROM public.knowledge_name_mentions n WHERE n.owner_user_id = p_uid),
		'mentions', (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id), '[]')
			FROM public.knowledge_mentions t WHERE t.owner_user_id = p_uid),
		'absences', (SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.entity_id, a.platform), '[]')
			FROM public.knowledge_account_absences a WHERE a.owner_user_id = p_uid))
$$;

CREATE FUNCTION pg_temp.kmu_same(p_label text, p_want jsonb, p_got jsonb) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
	v_table text;
	v_missing jsonb;
	v_extra jsonb;
BEGIN
	FOR v_table IN SELECT jsonb_object_keys(p_want) LOOP
		IF p_want->v_table IS DISTINCT FROM p_got->v_table THEN
			SELECT jsonb_agg(w) INTO v_missing FROM jsonb_array_elements(p_want->v_table) w
			WHERE NOT EXISTS (SELECT FROM jsonb_array_elements(p_got->v_table) g WHERE g = w);
			SELECT jsonb_agg(g) INTO v_extra FROM jsonb_array_elements(p_got->v_table) g
			WHERE NOT EXISTS (SELECT FROM jsonb_array_elements(p_want->v_table) w WHERE g = w);
			RAISE EXCEPTION '%: % is not back as it was. Wanted only: %  Got only: %',
				p_label, v_table, left(v_missing::text, 1800), left(v_extra::text, 1800);
		END IF;
	END LOOP;
END;
$$;

-- The undo must be refused with SQLSTATE KUNDO and this reason; returns the hint.
CREATE FUNCTION pg_temp.kmu_refused(p_undo uuid, p_viewer uuid, p_reason text, p_label text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
	v_detail text;
	v_hint text;
	v_msg text;
BEGIN
	BEGIN
		PERFORM public.knowledge_undo_merge(p_undo, p_viewer);
	EXCEPTION WHEN SQLSTATE 'KUNDO' THEN
		GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL, v_hint = PG_EXCEPTION_HINT, v_msg = MESSAGE_TEXT;
		IF v_detail IS DISTINCT FROM p_reason THEN
			RAISE EXCEPTION '%: refused as "%" (%), wanted "%"', p_label, v_detail, v_msg, p_reason;
		END IF;
		RETURN v_hint;
	END;
	RAISE EXCEPTION '%: the undo went through, wanted the refusal "%"', p_label, p_reason;
END;
$$;

-- An account with a project and one task (names waiting for review are tied to a real task).
CREATE FUNCTION pg_temp.kmu_person(p_email text, p_name text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
	v_uid uuid := gen_random_uuid();
	v_actor uuid;
	v_project uuid := gen_random_uuid();
	v_task uuid := gen_random_uuid();
BEGIN
	INSERT INTO auth.users (id, email) VALUES (v_uid, p_email);
	INSERT INTO public.users (id, email, name) VALUES (v_uid, p_email, p_name) ON CONFLICT DO NOTHING;
	INSERT INTO public.onto_actors (user_id, kind, name)
	SELECT v_uid, 'human', p_name WHERE NOT EXISTS (SELECT FROM public.onto_actors WHERE user_id = v_uid);
	SELECT id INTO STRICT v_actor FROM public.onto_actors WHERE user_id = v_uid;
	INSERT INTO public.onto_projects (id, name, type_key, created_by) VALUES (v_project, p_name || ' project', 'project.base', v_actor);
	INSERT INTO public.onto_tasks (id, title, project_id, created_by) VALUES (v_task, 'Meet Acme', v_project, v_actor);
	INSERT INTO kmu_ctx VALUES (v_uid, v_task);
	RETURN v_uid;
END;
$$;

CREATE FUNCTION pg_temp.kmu_entity(p_uid uuid, p_kind text, p_name text, p_self boolean DEFAULT false) RETURNS uuid
LANGUAGE sql AS $$
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via, is_self)
	VALUES (p_kind, p_name, 'private', p_uid, CASE WHEN p_self THEN 'system' ELSE 'import' END, p_self)
	RETURNING id
$$;

CREATE FUNCTION pg_temp.kmu_fact(
	p_uid uuid, p_subject uuid, p_predicate text, p_object uuid, p_value text,
	p_qualifiers jsonb DEFAULT '{}', p_status text DEFAULT 'active', p_identity jsonb DEFAULT '[]'
) RETURNS uuid
LANGUAGE sql AS $$
	INSERT INTO public.knowledge_facts (entity_id, predicate, object_entity_id, value_text, qualifiers, scope,
		owner_user_id, status, identity_keys, created_via, observed_at, created_at)
	VALUES (p_subject, p_predicate, p_object, p_value, p_qualifiers, 'private', p_uid, p_status, p_identity,
		'import', '2025-05-05T05:05:05Z', '2025-05-05T05:05:05Z')
	RETURNING id
$$;

CREATE FUNCTION pg_temp.kmu_source(p_uid uuid, p_title text) RETURNS uuid
LANGUAGE sql AS $$
	INSERT INTO public.knowledge_sources (scope, owner_user_id, source_type, title)
	VALUES ('private', p_uid, 'import', p_title) RETURNING id
$$;

CREATE FUNCTION pg_temp.kmu_cite(p_fact uuid, p_source uuid, p_quote text, p_at timestamptz, p_qualifiers jsonb DEFAULT '{}') RETURNS void
LANGUAGE sql AS $$
	INSERT INTO public.knowledge_fact_sources (fact_id, source_id, quote, created_at, qualifiers)
	VALUES (p_fact, p_source, p_quote, p_at, p_qualifiers)
$$;

CREATE FUNCTION pg_temp.kmu_pair(
	p_uid uuid, p_a uuid, p_b uuid, p_status text DEFAULT 'pending', p_question text DEFAULT NULL
) RETURNS uuid
LANGUAGE sql AS $$
	INSERT INTO public.knowledge_merge_candidates (owner_user_id, entity_a, entity_b, reason, score, status, resolved_at, question, origin)
	VALUES (p_uid, least(p_a, p_b), greatest(p_a, p_b), 'Similar names', 0.7, p_status,
		CASE WHEN p_status = 'pending' THEN NULL ELSE '2025-01-01T00:00:00Z'::timestamptz END,
		p_question, CASE WHEN p_question IS NULL THEN 'name' ELSE 'identity' END)
	RETURNING id
$$;

-- Acme (kept) and Acme Incorporated (merged away), with one of everything a merge touches.
--
--   same fact on both      industry "Software" / " software": the kept one is only suggested,
--                          each has its own quote on the same import, the merged one has a
--                          second citation
--   same email on both     the kept one is only suggested, so the identity key lives on the
--                          merged entry (a key value belongs to one entry at a time: this is
--                          what "the same key on both" looks like in this schema)
--   only on the merged     its website; an import key and a LinkedIn key
--   people                 Pat works at the merged one; Quinn works at both
--   filing                 Acme Labs is part of the merged one; the merged one is part of
--                          Parent Co
--   tasks and documents    both linked to the same task; the merged one also to a document
--   look-alikes            Acme + merged (waiting), merged + Intl (waiting), merged + Other
--                          (marked different), merged + Third (marked different) while
--                          Acme + Third is still waiting
--   names to review        one listing the merged entry, one already answered with it
--   mentions               two on the merged entry, one on Acme
--   not on a platform      both "not on LinkedIn"; the merged one also "no phone"
CREATE FUNCTION pg_temp.kmu_seed_orgs(p_uid uuid) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
	v_task uuid := (SELECT ctx_task FROM kmu_ctx WHERE ctx_uid = p_uid);
	v_doc uuid := gen_random_uuid();
	k uuid := pg_temp.kmu_entity(p_uid, 'org', 'Acme');
	m uuid := pg_temp.kmu_entity(p_uid, 'org', 'Acme Incorporated');
	parent uuid := pg_temp.kmu_entity(p_uid, 'org', 'Parent Co');
	labs uuid := pg_temp.kmu_entity(p_uid, 'org', 'Acme Labs');
	o1 uuid := pg_temp.kmu_entity(p_uid, 'org', 'Acme Intl');
	o2 uuid := pg_temp.kmu_entity(p_uid, 'org', 'Acme Other');
	o3 uuid := pg_temp.kmu_entity(p_uid, 'org', 'Acme Third');
	pat uuid := pg_temp.kmu_entity(p_uid, 'person', 'Pat Doe');
	quinn uuid := pg_temp.kmu_entity(p_uid, 'person', 'Quinn Roe');
	s1 uuid := pg_temp.kmu_source(p_uid, 'Contacts export');
	s2 uuid := pg_temp.kmu_source(p_uid, 'Second export');
	v_email jsonb := '[{"type":"email","value":"hi@acme.example"}]';
	k_ind uuid; m_ind uuid; m_home uuid; k_email uuid; m_email uuid; k_hw uuid;
	pat_job uuid; quinn_m uuid; quinn_k uuid;
BEGIN
	k_ind := pg_temp.kmu_fact(p_uid, k, 'industry', NULL, 'Software', '{"from":"k"}', 'suggested');
	m_ind := pg_temp.kmu_fact(p_uid, m, 'industry', NULL, ' software', '{"note":"m"}');
	k_hw := pg_temp.kmu_fact(p_uid, k, 'industry', NULL, 'Hardware');
	m_home := pg_temp.kmu_fact(p_uid, m, 'homepage', NULL, 'https://acme.example');
	k_email := pg_temp.kmu_fact(p_uid, k, 'email', NULL, 'hi@acme.example', '{}', 'suggested', v_email);
	m_email := pg_temp.kmu_fact(p_uid, m, 'email', NULL, 'hi@acme.example', '{"label":"main"}', 'active', v_email);
	pat_job := pg_temp.kmu_fact(p_uid, pat, 'works_at', m, NULL, '{"title":"CEO"}');
	quinn_m := pg_temp.kmu_fact(p_uid, quinn, 'works_at', m, NULL, '{"title":"CTO"}');
	quinn_k := pg_temp.kmu_fact(p_uid, quinn, 'works_at', k, NULL, '{"current":true}');
	PERFORM pg_temp.kmu_fact(p_uid, labs, 'part_of', m, NULL);
	PERFORM pg_temp.kmu_fact(p_uid, m, 'part_of', parent, NULL);
	PERFORM pg_temp.kmu_cite(k_ind, s1, NULL, '2025-03-01T00:00:00Z', '{"k":1}');
	PERFORM pg_temp.kmu_cite(m_ind, s1, 'm says', '2024-06-01T00:00:00Z', '{"m":1}');
	PERFORM pg_temp.kmu_cite(m_ind, s2, 'm second', '2024-07-01T00:00:00Z');
	PERFORM pg_temp.kmu_cite(k_hw, s1, 'hardware', '2024-08-01T00:00:00Z');
	PERFORM pg_temp.kmu_cite(m_home, s2, 'site', '2024-09-01T00:00:00Z');
	PERFORM pg_temp.kmu_cite(pat_job, s1, 'Pat, CEO', '2024-10-01T00:00:00Z', '{"title":"CEO"}');

	INSERT INTO public.knowledge_entity_keys (entity_id, key_type, key_value, scope, owner_user_id, created_at) VALUES
		(k, 'external', 'k-ext-' || p_uid, 'private', p_uid, '2025-02-02T00:00:00Z'),
		(m, 'external', 'm-ext-' || p_uid, 'private', p_uid, '2025-02-03T00:00:00Z'),
		(m, 'linkedin', 'company/acme-inc-' || p_uid, 'private', p_uid, '2025-02-04T00:00:00Z');
	IF NOT EXISTS (SELECT FROM public.knowledge_entity_keys WHERE entity_id = m AND key_type = 'email' AND fact_derived)
		OR EXISTS (SELECT FROM public.knowledge_entity_keys WHERE entity_id = k AND key_type = 'email') THEN
		RAISE EXCEPTION 'seed: the email key should sit on the merged entry only';
	END IF;

	INSERT INTO public.knowledge_record_links (entity_id, owner_user_id, record_kind, record_id, quote, created_via, created_at) VALUES
		(k, p_uid, 'task', v_task, NULL, 'task', '2025-04-01T00:00:00Z'),
		(m, p_uid, 'task', v_task, 'Meet Acme Inc', 'manual', '2025-04-02T00:00:00Z'),
		(m, p_uid, 'document', v_doc, 'doc quote', 'chat', '2025-04-03T00:00:00Z'),
		(k, p_uid, 'project', gen_random_uuid(), 'untouched', 'manual', '2025-04-04T00:00:00Z');

	PERFORM pg_temp.kmu_pair(p_uid, k, m);
	PERFORM pg_temp.kmu_pair(p_uid, m, o1, 'pending', 'Same company?');
	PERFORM pg_temp.kmu_pair(p_uid, m, o2, 'rejected');
	PERFORM pg_temp.kmu_pair(p_uid, m, o3, 'rejected');
	PERFORM pg_temp.kmu_pair(p_uid, k, o3);

	INSERT INTO public.knowledge_name_mentions (owner_user_id, record_kind, record_id, kind, name, normalized_name, quote, candidate_ids, status, resolved_entity_id, updated_at) VALUES
		(p_uid, 'task', v_task, 'org', 'Acme', 'acme', 'Meet Acme', ARRAY[m, o1], 'pending', NULL, '2024-01-01T00:00:00Z'),
		(p_uid, 'task', v_task, 'org', 'Acme Inc', 'acme inc', NULL, ARRAY[m], 'resolved', m, '2024-01-02T00:00:00Z');

	INSERT INTO public.knowledge_mentions (owner_user_id, entity_id, record_kind, record_id, field, start_offset, end_offset, text, updated_at) VALUES
		(p_uid, m, 'task', v_task, 'title', 5, 9, 'Acme', '2024-02-02T00:00:00Z'),
		(p_uid, m, 'task', v_task, 'description', 0, 4, 'Acme', '2024-02-03T00:00:00Z'),
		(p_uid, k, 'document', v_doc, 'content', 0, 4, 'Acme', '2024-02-04T00:00:00Z');

	INSERT INTO public.knowledge_account_absences (entity_id, platform, owner_user_id, created_at) VALUES
		(m, 'linkedin', p_uid, '2024-03-01T00:00:00Z'), (m, 'phone', p_uid, '2024-03-02T00:00:00Z'),
		(k, 'linkedin', p_uid, '2024-03-03T00:00:00Z');

	RETURN jsonb_build_object('k', k, 'm', m, 'parent', parent, 'labs', labs, 'o1', o1, 'o2', o2, 'o3', o3,
		'pat', pat, 'quinn', quinn, 's1', s1, 's2', s2, 'task', v_task, 'k_ind', k_ind, 'm_ind', m_ind,
		'm_home', m_home, 'k_email', k_email, 'm_email', m_email, 'k_hw', k_hw, 'pat_job', pat_job,
		'quinn_m', quinn_m, 'quinn_k', quinn_k);
END;
$$;

-- Cases 1 and 2: merge, check the merge really happened, undo, compare, undo again.
-- Runs as whoever calls it: the server (p_viewer set) or a signed-in person (p_viewer null).
CREATE FUNCTION pg_temp.kmu_big_case(p_uid uuid, p_viewer uuid, ids jsonb, p_label text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
	k uuid := (ids->>'k')::uuid;
	m uuid := (ids->>'m')::uuid;
	k_ind uuid := (ids->>'k_ind')::uuid;
	s1 uuid := (ids->>'s1')::uuid;
	v_task uuid := (ids->>'task')::uuid;
	v_base jsonb := pg_temp.kmu_state(p_uid);
	v_batch uuid;
	v_undo uuid;
	r jsonb;
	saved public.knowledge_merge_undo;
BEGIN
	INSERT INTO public.knowledge_tidy_batches (owner_user_id, entity_id, actions)
	VALUES (p_uid, k, '{"merges":1}') RETURNING id INTO v_batch;

	r := public.knowledge_merge_entities_undoable(k, m, p_viewer, v_batch);
	v_undo := (r->>'undo_id')::uuid;
	IF v_undo IS NULL OR r->>'kept' <> k::text OR r->>'merged' <> m::text
		OR (r->>'duplicates_dropped')::int <> 3 OR (r->>'facts_moved')::int <> 2 THEN
		RAISE EXCEPTION '%: merge answered %', p_label, r;
	END IF;

	-- The merge really happened.
	IF NOT EXISTS (SELECT FROM public.knowledge_entities WHERE id = m AND status = 'merged' AND merged_into_id = k) THEN
		RAISE EXCEPTION '%: the entry was not merged', p_label;
	END IF;
	IF EXISTS (SELECT FROM public.knowledge_facts WHERE owner_user_id = p_uid AND m IN (entity_id, object_entity_id))
		OR EXISTS (SELECT FROM public.knowledge_entity_keys WHERE entity_id = m)
		OR EXISTS (SELECT FROM public.knowledge_record_links WHERE entity_id = m)
		OR EXISTS (SELECT FROM public.knowledge_mentions WHERE entity_id = m)
		OR EXISTS (SELECT FROM public.knowledge_account_absences WHERE entity_id = m) THEN
		RAISE EXCEPTION '%: something stayed on the merged entry', p_label;
	END IF;
	IF NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = (ids->>'m_home')::uuid AND entity_id = k)
		OR NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = (ids->>'pat_job')::uuid AND object_entity_id = k)
		OR NOT EXISTS (SELECT FROM public.knowledge_facts WHERE entity_id = k AND predicate = 'alias' AND value_text = 'Acme Incorporated')
		OR EXISTS (SELECT FROM public.knowledge_facts WHERE id IN ((ids->>'m_ind')::uuid, (ids->>'m_email')::uuid, (ids->>'quinn_m')::uuid)) THEN
		RAISE EXCEPTION '%: facts did not move, fold or gain the old name', p_label;
	END IF;
	IF NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = k_ind AND status = 'active' AND qualifiers = '{"from":"k","note":"m"}')
		OR (SELECT count(*) FROM public.knowledge_fact_sources WHERE fact_id = k_ind) <> 2
		OR NOT EXISTS (SELECT FROM public.knowledge_fact_sources WHERE fact_id = k_ind AND source_id = s1
			AND quote = 'm says' AND created_at = '2024-06-01T00:00:00Z' AND qualifiers = '{"k":1,"m":1}') THEN
		RAISE EXCEPTION '%: the duplicate fact did not fold into the kept one', p_label;
	END IF;
	IF NOT EXISTS (SELECT FROM public.knowledge_entity_keys WHERE entity_id = k AND key_type = 'email' AND fact_derived)
		OR (SELECT count(*) FROM public.knowledge_entity_keys WHERE entity_id = k AND owner_user_id = p_uid) <> 4 THEN
		RAISE EXCEPTION '%: keys did not move', p_label;
	END IF;
	IF NOT EXISTS (SELECT FROM public.knowledge_record_links WHERE entity_id = k AND record_id = v_task
			AND created_via = 'manual' AND quote = 'Meet Acme Inc')
		OR (SELECT count(*) FROM public.knowledge_record_links WHERE entity_id = k) <> 3 THEN
		RAISE EXCEPTION '%: links did not move', p_label;
	END IF;
	IF (SELECT string_agg(e.name || ':' || c.status, ',' ORDER BY e.name)
		FROM public.knowledge_merge_candidates c
		JOIN public.knowledge_entities e ON e.id = CASE WHEN c.entity_a = k THEN c.entity_b ELSE c.entity_a END
		WHERE c.owner_user_id = p_uid AND k IN (c.entity_a, c.entity_b))
		IS DISTINCT FROM 'Acme Incorporated:merged,Acme Intl:pending,Acme Other:rejected,Acme Third:rejected' THEN
		RAISE EXCEPTION '%: look-alike pairs were not carried over', p_label;
	END IF;
	IF EXISTS (SELECT FROM public.knowledge_name_mentions WHERE owner_user_id = p_uid AND (m = ANY (candidate_ids) OR resolved_entity_id = m))
		OR (SELECT count(*) FROM public.knowledge_name_mentions WHERE owner_user_id = p_uid AND k = ANY (candidate_ids)) <> 2
		OR (SELECT count(*) FROM public.knowledge_mentions WHERE entity_id = k) <> 3
		OR (SELECT count(*) FROM public.knowledge_account_absences WHERE entity_id = k) <> 2 THEN
		RAISE EXCEPTION '%: names, mentions or platform notes did not follow', p_label;
	END IF;

	-- What was saved.
	SELECT * INTO STRICT saved FROM public.knowledge_merge_undo WHERE id = v_undo;
	IF saved.owner_user_id <> p_uid OR saved.kept_id <> k OR saved.merged_id <> m
		OR saved.batch_id IS DISTINCT FROM v_batch OR saved.undone_at IS NOT NULL
		OR NOT EXISTS (SELECT FROM public.knowledge_merge_history h WHERE h.id = saved.history_id AND h.kept_id = k AND h.merged_id = m) THEN
		RAISE EXCEPTION '%: the undo row is wrong', p_label;
	END IF;
	IF saved.before->'entities'->'merged'->>'status' <> 'active'
		OR jsonb_array_length(saved.before->'facts') <> 11
		OR jsonb_array_length(saved.before->'mentions') <> 2
		OR jsonb_array_length(saved.created->'facts') <> 1
		OR jsonb_array_length(saved.created->'fact_sources') <> 1
		OR jsonb_array_length(saved.created->'keys') <> 1
		OR jsonb_array_length(saved.created->'candidates') <> 2
		OR jsonb_array_length(saved.created->'absences') <> 1
		OR jsonb_array_length(saved.created->'deleted'->'facts') <> 3
		OR jsonb_array_length(saved.created->'deleted'->'keys') <> 1
		OR jsonb_array_length(saved.created->'deleted'->'links') <> 1
		OR jsonb_array_length(saved.created->'deleted'->'absences') <> 2
		OR jsonb_array_length(saved.created->'changed'->'facts') <> 7
		OR jsonb_array_length(saved.created->'changed'->'fact_sources') <> 1
		OR jsonb_array_length(saved.created->'changed'->'keys') <> 2
		OR jsonb_array_length(saved.created->'changed'->'links') <> 2
		OR jsonb_array_length(saved.created->'changed'->'candidates') <> 2
		OR jsonb_array_length(saved.created->'changed'->'name_mentions') <> 2 THEN
		RAISE EXCEPTION '%: the saved picture is wrong: %', p_label, jsonb_pretty(saved.created - 'wrote' - 'leaned' - 'placed');
	END IF;
	-- The untouched kept fact is in the picture but not in what changed.
	IF saved.created::text LIKE '%' || (ids->>'k_hw') || '%' THEN
		RAISE EXCEPTION '%: an untouched fact was recorded as changed', p_label;
	END IF;

	r := public.knowledge_undo_merge(v_undo, p_viewer);
	PERFORM pg_temp.kmu_same(p_label, v_base, pg_temp.kmu_state(p_uid));
	IF r->>'undo_id' <> v_undo::text OR r->>'kept' <> k::text OR r->>'merged' <> m::text
		OR (r->>'facts_restored')::int <> 10 OR (r->>'keys_restored')::int <> 3
		OR (r->>'links_restored')::int <> 3 OR (r->>'mentions_restored')::int <> 2
		OR (r->>'citations_restored')::int <> 3 THEN
		RAISE EXCEPTION '%: undo answered %', p_label, r;
	END IF;
	IF NOT EXISTS (SELECT FROM public.knowledge_merge_undo WHERE id = v_undo AND undone_at IS NOT NULL)
		OR NOT EXISTS (SELECT FROM public.knowledge_merge_history WHERE id = saved.history_id)
		OR NOT EXISTS (SELECT FROM public.knowledge_tidy_batches WHERE id = v_batch AND undone_at IS NULL) THEN
		RAISE EXCEPTION '%: the undo was not recorded, or it touched the log or the batch', p_label;
	END IF;

	-- A second undo is refused and changes nothing.
	PERFORM pg_temp.kmu_refused(v_undo, p_viewer, 'already_undone', p_label || ', second undo');
	PERFORM pg_temp.kmu_same(p_label || ', after the refused second undo', v_base, pg_temp.kmu_state(p_uid));
END;
$$;

-- The rehearsal database gives new functions to no one by default.
GRANT EXECUTE ON FUNCTION pg_temp.kmu_state(uuid), pg_temp.kmu_same(text, jsonb, jsonb),
	pg_temp.kmu_refused(uuid, uuid, text, text), pg_temp.kmu_big_case(uuid, uuid, jsonb, text)
TO authenticated, service_role;

DO $$
DECLARE
	alice uuid := pg_temp.kmu_person('kmu-alice@example.test', 'Alice');
	bob uuid := pg_temp.kmu_person('kmu-bob@example.test', 'Bob');
	carol uuid := pg_temp.kmu_person('kmu-carol@example.test', 'Carol');
	dave uuid := pg_temp.kmu_person('kmu-dave@example.test', 'Dave');
	erin uuid := pg_temp.kmu_person('kmu-erin@example.test', 'Erin');
	ids jsonb;
	k uuid; m uuid; z uuid; a uuid; b uuid; org uuid; me uuid; pat uuid;
	s1 uuid; s2 uuid;
	f1 uuid; f2 uuid; f3 uuid;
	extra_fact uuid; extra_link uuid; pair uuid;
	base jsonb; mid jsonb;
	r jsonb;
	u1 uuid; u2 uuid;
	hint text;
	n integer;
	v_task uuid;
BEGIN
	-- ------------------------------------------------------------------------
	-- 1. Through the server: no session, the viewer is passed.
	-- ------------------------------------------------------------------------
	ids := pg_temp.kmu_seed_orgs(alice);
	PERFORM pg_temp.kmu_big_case(alice, alice, ids, '1 server');
	BEGIN
		PERFORM public.knowledge_merge_entities_undoable((ids->>'k')::uuid, (ids->>'m')::uuid, NULL);
		RAISE EXCEPTION '1: merged with no viewer';
	EXCEPTION WHEN insufficient_privilege THEN NULL;
	END;

	-- ------------------------------------------------------------------------
	-- 5. Refused while the kept entry is hidden or merged away, or the merged entry was
	--    changed by hand. (Alice, through the server.)
	-- ------------------------------------------------------------------------
	k := (ids->>'k')::uuid;
	m := (ids->>'m')::uuid;
	z := pg_temp.kmu_entity(alice, 'org', 'Zenith');
	base := pg_temp.kmu_state(alice);
	u1 := (public.knowledge_merge_entities_undoable(k, m, alice)->>'undo_id')::uuid;
	mid := pg_temp.kmu_state(alice);

	UPDATE public.knowledge_entities SET status = 'hidden' WHERE id = k;
	PERFORM pg_temp.kmu_refused(u1, alice, 'kept_changed', '5 kept entry hidden');
	UPDATE public.knowledge_entities SET status = 'active' WHERE id = k;

	UPDATE public.knowledge_entities SET status = 'active', merged_into_id = NULL WHERE id = m;
	PERFORM pg_temp.kmu_refused(u1, alice, 'merged_changed', '5 merged entry brought back by hand');
	UPDATE public.knowledge_entities SET status = 'merged', merged_into_id = z WHERE id = m;
	PERFORM pg_temp.kmu_refused(u1, alice, 'merged_changed', '5 merged entry pointed elsewhere');
	UPDATE public.knowledge_entities SET status = 'merged', merged_into_id = k WHERE id = m;
	PERFORM pg_temp.kmu_same('5 refusals changed nothing', mid, pg_temp.kmu_state(alice));

	u2 := (public.knowledge_merge_entities_undoable(z, k, alice)->>'undo_id')::uuid;
	PERFORM pg_temp.kmu_refused(u1, alice, 'kept_changed', '5 kept entry merged away');
	PERFORM public.knowledge_undo_merge(u2, alice);
	PERFORM pg_temp.kmu_same('5 undo of the outer merge', mid, pg_temp.kmu_state(alice));
	PERFORM public.knowledge_undo_merge(u1, alice);
	PERFORM pg_temp.kmu_same('5 undo of the inner merge', base, pg_temp.kmu_state(alice));

	-- A batch that belongs to someone else, or to nobody, is refused before anything moves.
	INSERT INTO public.knowledge_tidy_batches (owner_user_id) VALUES (bob) RETURNING id INTO pair;
	BEGIN
		PERFORM public.knowledge_merge_entities_undoable(k, m, alice, pair);
		RAISE EXCEPTION '5: merged into another account''s batch';
	EXCEPTION WHEN invalid_parameter_value THEN NULL;
	END;

	-- ------------------------------------------------------------------------
	-- 2. Signed in, through row security.
	-- ------------------------------------------------------------------------
	ids := pg_temp.kmu_seed_orgs(bob);
	k := (ids->>'k')::uuid;
	m := (ids->>'m')::uuid;
	s1 := (ids->>'s1')::uuid;
	PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', bob, 'role', 'authenticated')::text, true);
	SET LOCAL ROLE authenticated;
	PERFORM pg_temp.kmu_big_case(bob, NULL, ids, '2 signed in');

	-- ------------------------------------------------------------------------
	-- 3. Work done after the merge survives the undo.
	-- ------------------------------------------------------------------------
	base := pg_temp.kmu_state(bob);
	u1 := (public.knowledge_merge_entities_undoable(k, m)->>'undo_id')::uuid;
	-- New on the kept entry: a fact with a citation, and a link.
	INSERT INTO public.knowledge_facts (entity_id, predicate, value_text, scope, owner_user_id)
	VALUES (k, 'industry', 'Retail', 'private', bob) RETURNING id INTO extra_fact;
	INSERT INTO public.knowledge_fact_sources (fact_id, source_id, quote) VALUES (extra_fact, s1, 'added later');
	INSERT INTO public.knowledge_record_links (entity_id, owner_user_id, record_kind, record_id, quote)
	VALUES (k, bob, 'goal', gen_random_uuid(), 'added later') RETURNING id INTO extra_link;
	-- An edit to a kept fact the merge never touched.
	UPDATE public.knowledge_facts SET qualifiers = '{"edited":true}' WHERE id = (ids->>'k_hw')::uuid;
	-- An edit to the very column the merge changed on the kept duplicate.
	UPDATE public.knowledge_facts SET qualifiers = '{"mine":1}' WHERE id = (ids->>'k_ind')::uuid;
	-- An answer to a look-alike pair the merge made for the kept entry.
	UPDATE public.knowledge_merge_candidates SET status = 'rejected', resolved_at = now()
	WHERE owner_user_id = bob AND entity_a = least(k, (ids->>'o1')::uuid) AND entity_b = greatest(k, (ids->>'o1')::uuid)
	RETURNING id INTO pair;
	IF pair IS NULL THEN RAISE EXCEPTION '3: the carried-over pair is missing'; END IF;

	PERFORM public.knowledge_undo_merge(u1);
	IF NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = extra_fact AND entity_id = k AND value_text = 'Retail')
		OR NOT EXISTS (SELECT FROM public.knowledge_fact_sources WHERE fact_id = extra_fact AND quote = 'added later')
		OR NOT EXISTS (SELECT FROM public.knowledge_record_links WHERE id = extra_link AND entity_id = k) THEN
		RAISE EXCEPTION '3: a fact or link added after the merge did not survive the undo';
	END IF;
	IF NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = (ids->>'k_hw')::uuid AND qualifiers = '{"edited":true}') THEN
		RAISE EXCEPTION '3: an edit to an untouched fact was overwritten';
	END IF;
	IF NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = (ids->>'k_ind')::uuid AND qualifiers = '{"mine":1}' AND status = 'suggested') THEN
		RAISE EXCEPTION '3: a later edit was overwritten, or the untouched column did not go back';
	END IF;
	IF NOT EXISTS (SELECT FROM public.knowledge_merge_candidates WHERE id = pair AND status = 'rejected') THEN
		RAISE EXCEPTION '3: an answer given after the merge was thrown away';
	END IF;
	-- Take the later work away again: everything else is exactly as before.
	DELETE FROM public.knowledge_facts WHERE id = extra_fact;
	DELETE FROM public.knowledge_record_links WHERE id = extra_link;
	DELETE FROM public.knowledge_merge_candidates WHERE id = pair;
	UPDATE public.knowledge_facts SET qualifiers = '{}' WHERE id = (ids->>'k_hw')::uuid;
	UPDATE public.knowledge_facts SET qualifiers = '{"from":"k"}' WHERE id = (ids->>'k_ind')::uuid;
	PERFORM pg_temp.kmu_same('3 later work survives', base, pg_temp.kmu_state(bob));

	-- What the person removed after the merge stays removed: a fact that had moved, and a
	-- person whose link to the merged entry had been dropped as a duplicate.
	u1 := (public.knowledge_merge_entities_undoable(k, m)->>'undo_id')::uuid;
	DELETE FROM public.knowledge_facts WHERE id = (ids->>'m_home')::uuid;
	DELETE FROM public.knowledge_entities WHERE id = (ids->>'quinn')::uuid;
	PERFORM public.knowledge_undo_merge(u1);
	IF EXISTS (SELECT FROM public.knowledge_facts WHERE id IN ((ids->>'m_home')::uuid, (ids->>'quinn_m')::uuid))
		OR NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = (ids->>'m_ind')::uuid AND entity_id = m)
		OR NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = (ids->>'pat_job')::uuid AND object_entity_id = m) THEN
		RAISE EXCEPTION '3: something removed after the merge came back, or the rest did not';
	END IF;
	base := pg_temp.kmu_state(bob);

	-- ------------------------------------------------------------------------
	-- 4. Nobody else can undo it, and the saved picture cannot be rewritten.
	-- ------------------------------------------------------------------------
	u1 := (public.knowledge_merge_entities_undoable(k, m)->>'undo_id')::uuid;
	mid := pg_temp.kmu_state(bob);
	BEGIN
		UPDATE public.knowledge_merge_undo SET before = '{}' WHERE id = u1;
		RAISE EXCEPTION '4: the saved picture was rewritten';
	EXCEPTION WHEN insufficient_privilege THEN NULL;
	END;
	BEGIN
		DELETE FROM public.knowledge_merge_undo WHERE id = u1;
		RAISE EXCEPTION '4: the undo row was deleted';
	EXCEPTION WHEN insufficient_privilege THEN NULL;
	END;
	-- Alice, signed in.
	PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', alice, 'role', 'authenticated')::text, true);
	IF EXISTS (SELECT FROM public.knowledge_merge_undo WHERE id = u1)
		OR EXISTS (SELECT FROM public.knowledge_tidy_batches WHERE owner_user_id = bob) THEN
		RAISE EXCEPTION '4: another account can read the undo row or the batch';
	END IF;
	PERFORM pg_temp.kmu_refused(u1, NULL, 'not_found', '4 another account, signed in');
	BEGIN
		PERFORM public.knowledge_undo_merge(u1, bob);
		RAISE EXCEPTION '4: undid a merge while posing as its owner';
	EXCEPTION WHEN insufficient_privilege THEN NULL;
	END;
	BEGIN
		INSERT INTO public.knowledge_merge_undo (owner_user_id, kept_id, merged_id, before, created)
		VALUES (bob, k, m, '{}', '{}');
		RAISE EXCEPTION '4: wrote an undo row for another account';
	EXCEPTION WHEN insufficient_privilege THEN NULL;
	END;
	-- Nobody signed in at all.
	SET LOCAL ROLE anon;
	PERFORM set_config('request.jwt.claims', '', true);
	BEGIN
		PERFORM public.knowledge_undo_merge(u1, bob);
		RAISE EXCEPTION '4: undid a merge without signing in';
	EXCEPTION WHEN insufficient_privilege THEN NULL;
	END;
	BEGIN
		PERFORM public.knowledge_merge_entities_undoable(k, m, bob);
		RAISE EXCEPTION '4: merged without signing in';
	EXCEPTION WHEN insufficient_privilege THEN NULL;
	END;
	RESET ROLE;
	-- Alice, through the server.
	PERFORM pg_temp.kmu_refused(u1, alice, 'not_found', '4 another account, through the server');
	PERFORM pg_temp.kmu_refused(gen_random_uuid(), bob, 'not_found', '4 no such undo');
	PERFORM pg_temp.kmu_same('4 refusals changed nothing', mid, pg_temp.kmu_state(bob));
	-- Bob still can.
	PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', bob, 'role', 'authenticated')::text, true);
	SET LOCAL ROLE authenticated;
	PERFORM public.knowledge_undo_merge(u1);
	PERFORM pg_temp.kmu_same('4 owner undo', base, pg_temp.kmu_state(bob));
	RESET ROLE;

	-- ------------------------------------------------------------------------
	-- 6. A link between the two entries, which the merge drops, comes back. The merged
	--    entry was hidden before the merge and is hidden again after. A link added since
	--    that would close a loop is refused whole. (Carol, signed in.)
	-- ------------------------------------------------------------------------
	k := pg_temp.kmu_entity(carol, 'org', 'Globex');
	m := pg_temp.kmu_entity(carol, 'org', 'Globex Labs');
	UPDATE public.knowledge_entities SET status = 'hidden', hidden_reason = 'orphan' WHERE id = m;
	s1 := pg_temp.kmu_source(carol, 'Notes');
	f1 := pg_temp.kmu_fact(carol, m, 'part_of', k, NULL, '{"since":"2020"}');
	PERFORM pg_temp.kmu_cite(f1, s1, 'Labs sits under Globex', '2024-05-05T00:00:00Z');
	f2 := pg_temp.kmu_fact(carol, m, 'industry', NULL, 'Research');
	PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', carol, 'role', 'authenticated')::text, true);
	SET LOCAL ROLE authenticated;
	base := pg_temp.kmu_state(carol);
	u1 := (public.knowledge_merge_entities_undoable(k, m)->>'undo_id')::uuid;
	IF EXISTS (SELECT FROM public.knowledge_facts WHERE id = f1)
		OR NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = f2 AND entity_id = k) THEN
		RAISE EXCEPTION '6: the link between the two entries survived the merge';
	END IF;
	-- The same fact written onto the merged entry since: the moved one cannot go back.
	INSERT INTO public.knowledge_facts (entity_id, predicate, value_text, scope, owner_user_id)
	VALUES (m, 'industry', 'research', 'private', carol) RETURNING id INTO f3;
	mid := pg_temp.kmu_state(carol);
	PERFORM pg_temp.kmu_refused(u1, NULL, 'conflict', '6 something in the way');
	PERFORM pg_temp.kmu_same('6 a refused undo changes nothing (conflict)', mid, pg_temp.kmu_state(carol));
	DELETE FROM public.knowledge_facts WHERE id = f3;
	-- The kept entry filed under the merged one since: the dropped link would close a loop.
	INSERT INTO public.knowledge_facts (entity_id, predicate, object_entity_id, scope, owner_user_id)
	VALUES (k, 'part_of', m, 'private', carol) RETURNING id INTO f3;
	mid := pg_temp.kmu_state(carol);
	PERFORM pg_temp.kmu_refused(u1, NULL, 'loop', '6 a loop made since');
	PERFORM pg_temp.kmu_same('6 a refused undo changes nothing', mid, pg_temp.kmu_state(carol));
	IF EXISTS (SELECT FROM public.knowledge_merge_undo WHERE id = u1 AND undone_at IS NOT NULL) THEN
		RAISE EXCEPTION '6: a refused undo was marked done';
	END IF;
	DELETE FROM public.knowledge_facts WHERE id = f3;
	PERFORM public.knowledge_undo_merge(u1);
	PERFORM pg_temp.kmu_same('6 link between the two', base, pg_temp.kmu_state(carol));
	IF NOT EXISTS (SELECT FROM public.knowledge_entities WHERE id = m AND status = 'hidden' AND hidden_reason = 'orphan' AND merged_into_id IS NULL)
		OR NOT EXISTS (SELECT FROM public.knowledge_fact_sources WHERE fact_id = f1 AND quote = 'Labs sits under Globex') THEN
		RAISE EXCEPTION '6: the hidden entry or the link''s citation is not back';
	END IF;
	RESET ROLE;

	-- ------------------------------------------------------------------------
	-- 10. The kept entry is a shared (public) one: Carol's own rows move onto it and come
	--     back, and the shared entry itself is never written. (Carol, signed in.)
	-- ------------------------------------------------------------------------
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('org', 'Hooli', 'public', NULL, 'system') RETURNING id INTO z;
	m := pg_temp.kmu_entity(carol, 'org', 'Hooli Local');
	me := pg_temp.kmu_entity(carol, 'person', 'Gavin');
	f1 := pg_temp.kmu_fact(carol, m, 'industry', NULL, 'Search');
	f2 := pg_temp.kmu_fact(carol, z, 'industry', NULL, 'search', '{"mine":true}', 'suggested');
	f3 := pg_temp.kmu_fact(carol, me, 'works_at', m, NULL, '{"title":"CEO"}');
	PERFORM pg_temp.kmu_cite(f1, s1, 'local', '2024-05-06T00:00:00Z');
	SELECT ctx_task INTO v_task FROM kmu_ctx WHERE ctx_uid = carol;
	INSERT INTO public.knowledge_entity_keys (entity_id, key_type, key_value, scope, owner_user_id)
	VALUES (m, 'external', 'hooli-local-' || carol, 'private', carol);
	INSERT INTO public.knowledge_record_links (entity_id, owner_user_id, record_kind, record_id, quote)
	VALUES (m, carol, 'task', v_task, 'Call Hooli');
	INSERT INTO public.knowledge_mentions (owner_user_id, entity_id, record_kind, record_id, field, start_offset, end_offset, text, updated_at)
	VALUES (carol, m, 'task', v_task, 'title', 5, 10, 'Hooli', '2024-02-02T00:00:00Z');
	SELECT to_jsonb(e) INTO r FROM public.knowledge_entities e WHERE e.id = z;
	PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', carol, 'role', 'authenticated')::text, true);
	SET LOCAL ROLE authenticated;
	base := pg_temp.kmu_state(carol);
	u1 := (public.knowledge_merge_entities_undoable(z, m)->>'undo_id')::uuid;
	IF EXISTS (SELECT FROM public.knowledge_facts WHERE id = f1)
		OR NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = f2 AND status = 'active')
		OR NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = f3 AND object_entity_id = z)
		OR (SELECT count(*) FROM public.knowledge_mentions WHERE entity_id = z AND owner_user_id = carol) <> 1 THEN
		RAISE EXCEPTION '10: the merge into a shared entry did not happen as expected';
	END IF;
	PERFORM public.knowledge_undo_merge(u1);
	PERFORM pg_temp.kmu_same('10 shared kept entry', base, pg_temp.kmu_state(carol));
	RESET ROLE;
	IF (SELECT to_jsonb(e) FROM public.knowledge_entities e WHERE e.id = z) IS DISTINCT FROM r THEN
		RAISE EXCEPTION '10: the shared entry itself was written';
	END IF;

	-- ------------------------------------------------------------------------
	-- 7. People: both work at the same organization and Dave knows both. (Dave, signed in.)
	-- ------------------------------------------------------------------------
	me := pg_temp.kmu_entity(dave, 'person', 'Dave', true);
	k := pg_temp.kmu_entity(dave, 'person', 'Sam Lee');
	m := pg_temp.kmu_entity(dave, 'person', 'Samuel Lee');
	org := pg_temp.kmu_entity(dave, 'org', 'Initech');
	s1 := pg_temp.kmu_source(dave, 'Phone');
	s2 := pg_temp.kmu_source(dave, 'LinkedIn');
	f1 := pg_temp.kmu_fact(dave, k, 'works_at', org, NULL, '{"title":"Engineer"}');
	f2 := pg_temp.kmu_fact(dave, m, 'works_at', org, NULL, '{"current":true}');
	PERFORM pg_temp.kmu_cite(f1, s1, 'Sam, Initech', '2024-01-05T00:00:00Z', '{"title":"Engineer"}');
	PERFORM pg_temp.kmu_cite(f2, s2, 'Samuel at Initech', '2023-01-05T00:00:00Z', '{"current":true}');
	f1 := pg_temp.kmu_fact(dave, me, 'knows', k, NULL, '{"via":"phone"}');
	f3 := pg_temp.kmu_fact(dave, me, 'knows', m, NULL, '{"via":"linkedin","since":"2020"}');
	PERFORM pg_temp.kmu_cite(f1, s1, 'Phone card', '2024-01-06T00:00:00Z', '{"via":"phone"}');
	PERFORM pg_temp.kmu_cite(f3, s2, 'Connection', '2023-01-06T00:00:00Z', '{"via":"linkedin"}');
	PERFORM pg_temp.kmu_fact(dave, m, 'email', NULL, 'sam@initech.example', '{}', 'active', '[{"type":"email","value":"sam@initech.example"}]');
	INSERT INTO public.knowledge_entity_keys (entity_id, key_type, key_value, scope, owner_user_id)
	VALUES (m, 'linkedin', 'in/samuel-lee-' || dave, 'private', dave);
	INSERT INTO public.knowledge_account_absences (entity_id, platform, owner_user_id) VALUES
		(k, 'instagram', dave), (m, 'instagram', dave), (m, 'facebook', dave);
	PERFORM pg_temp.kmu_pair(dave, k, m);
	PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', dave, 'role', 'authenticated')::text, true);
	SET LOCAL ROLE authenticated;
	base := pg_temp.kmu_state(dave);
	r := public.knowledge_merge_entities_undoable(k, m);
	IF (r->>'duplicates_dropped')::int <> 2 OR (r->>'facts_moved')::int <> 1
		OR EXISTS (SELECT FROM public.knowledge_facts WHERE id IN (f2, f3))
		OR NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = f1 AND qualifiers = '{"via":"phone","since":"2020"}')
		OR (SELECT count(*) FROM public.knowledge_fact_sources WHERE fact_id = f1) <> 2
		OR (SELECT count(*) FROM public.knowledge_entity_keys WHERE entity_id = k) <> 2 THEN
		RAISE EXCEPTION '7: the two people did not merge as expected: %', r;
	END IF;
	PERFORM public.knowledge_undo_merge((r->>'undo_id')::uuid);
	PERFORM pg_temp.kmu_same('7 people', base, pg_temp.kmu_state(dave));

	-- ------------------------------------------------------------------------
	-- 8. The plain merge still works and saves no undo.
	-- ------------------------------------------------------------------------
	SELECT count(*) INTO n FROM public.knowledge_merge_undo;
	r := public.knowledge_merge_entities(k, m);
	IF r ? 'undo_id' OR (r->>'duplicates_dropped')::int <> 2
		OR NOT EXISTS (SELECT FROM public.knowledge_entities WHERE id = m AND status = 'merged' AND merged_into_id = k)
		OR (SELECT count(*) FROM public.knowledge_merge_undo) <> n THEN
		RAISE EXCEPTION '8: the plain merge changed: %', r;
	END IF;
	RESET ROLE;

	-- ------------------------------------------------------------------------
	-- 9a. Two merges into one entry where the newer one built on the older one: both carry
	--     the same fact, and one name waiting for review lists all three. Oldest first is
	--     refused and names the newer merge; newest first, then oldest, restores all three.
	--     (Erin, signed in.)
	-- ------------------------------------------------------------------------
	SELECT ctx_task INTO v_task FROM kmu_ctx WHERE ctx_uid = erin;
	k := pg_temp.kmu_entity(erin, 'org', 'Kappa');
	a := pg_temp.kmu_entity(erin, 'org', 'Kappa One');
	b := pg_temp.kmu_entity(erin, 'org', 'Kappa Two');
	s1 := pg_temp.kmu_source(erin, 'Export');
	f1 := pg_temp.kmu_fact(erin, a, 'industry', NULL, 'Shared', '{"a":1}');
	f2 := pg_temp.kmu_fact(erin, b, 'industry', NULL, 'shared', '{"b":1}');
	PERFORM pg_temp.kmu_cite(f1, s1, 'from one', '2024-01-01T00:00:00Z');
	PERFORM pg_temp.kmu_cite(f2, s1, 'from two', '2023-01-01T00:00:00Z');
	PERFORM pg_temp.kmu_fact(erin, a, 'homepage', NULL, 'https://one.example');
	PERFORM pg_temp.kmu_fact(erin, b, 'homepage', NULL, 'https://two.example');
	INSERT INTO public.knowledge_name_mentions (owner_user_id, record_kind, record_id, kind, name, normalized_name, candidate_ids, updated_at)
	VALUES (erin, 'task', v_task, 'org', 'Kappa', 'kappa', ARRAY[a, b, k], '2024-01-01T00:00:00Z');
	PERFORM pg_temp.kmu_pair(erin, k, a);
	PERFORM pg_temp.kmu_pair(erin, k, b);
	PERFORM pg_temp.kmu_pair(erin, a, b);
	PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', erin, 'role', 'authenticated')::text, true);
	SET LOCAL ROLE authenticated;
	base := pg_temp.kmu_state(erin);
	u1 := (public.knowledge_merge_entities_undoable(k, a)->>'undo_id')::uuid;
	u2 := (public.knowledge_merge_entities_undoable(k, b)->>'undo_id')::uuid;
	IF EXISTS (SELECT FROM public.knowledge_facts WHERE id = f2)
		OR NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = f1 AND entity_id = k AND qualifiers = '{"a":1,"b":1}') THEN
		RAISE EXCEPTION '9a: the second merge did not fold into the fact the first one moved';
	END IF;
	mid := pg_temp.kmu_state(erin);
	hint := pg_temp.kmu_refused(u1, NULL, 'later_merge', '9a oldest first');
	IF hint IS DISTINCT FROM u2::text THEN RAISE EXCEPTION '9a: the refusal named "%", not the newer merge', hint; END IF;
	PERFORM pg_temp.kmu_same('9a a refused undo changes nothing', mid, pg_temp.kmu_state(erin));
	PERFORM public.knowledge_undo_merge(u2);
	IF NOT EXISTS (SELECT FROM public.knowledge_entities WHERE id = b AND status = 'active')
		OR NOT EXISTS (SELECT FROM public.knowledge_entities WHERE id = a AND status = 'merged')
		OR NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = f1 AND entity_id = k AND qualifiers = '{"a":1}')
		OR NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = f2 AND entity_id = b AND qualifiers = '{"b":1}') THEN
		RAISE EXCEPTION '9a: undoing the newer merge did not leave the older one in place';
	END IF;
	PERFORM public.knowledge_undo_merge(u1);
	PERFORM pg_temp.kmu_same('9a newest first', base, pg_temp.kmu_state(erin));
	RESET ROLE;

	-- ------------------------------------------------------------------------
	-- 9c. The newer merge wrote nothing the older one wrote, but it leaned on it: its fact
	--     was dropped as a duplicate of the very fact the older merge had moved in, with
	--     nothing to fold. Oldest first would take that fact away, so it is refused.
	-- ------------------------------------------------------------------------
	k := pg_temp.kmu_entity(erin, 'org', 'Mu');
	a := pg_temp.kmu_entity(erin, 'org', 'Mu One');
	b := pg_temp.kmu_entity(erin, 'org', 'Mu Two');
	f1 := pg_temp.kmu_fact(erin, a, 'industry', NULL, 'Same');
	f2 := pg_temp.kmu_fact(erin, b, 'industry', NULL, 'Same');
	PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', erin, 'role', 'authenticated')::text, true);
	SET LOCAL ROLE authenticated;
	base := pg_temp.kmu_state(erin);
	u1 := (public.knowledge_merge_entities_undoable(k, a)->>'undo_id')::uuid;
	u2 := (public.knowledge_merge_entities_undoable(k, b)->>'undo_id')::uuid;
	IF (SELECT created->'changed'->'facts' FROM public.knowledge_merge_undo WHERE id = u2) <> '[]'::jsonb THEN
		RAISE EXCEPTION '9c: the newer merge was meant to change no fact';
	END IF;
	hint := pg_temp.kmu_refused(u1, NULL, 'later_merge', '9c oldest first, leaned on');
	IF hint IS DISTINCT FROM u2::text THEN RAISE EXCEPTION '9c: the refusal named "%", not the newer merge', hint; END IF;
	PERFORM public.knowledge_undo_merge(u2);
	PERFORM public.knowledge_undo_merge(u1);
	PERFORM pg_temp.kmu_same('9c newest first', base, pg_temp.kmu_state(erin));
	RESET ROLE;

	-- ------------------------------------------------------------------------
	-- 9b. Two merges into one entry that share no rows, even though all three were
	--     look-alikes of each other: oldest first works, and the entry merged later stays
	--     merged until its own undo. Run as the real server role.
	-- ------------------------------------------------------------------------
	k := pg_temp.kmu_entity(erin, 'org', 'Lambda');
	a := pg_temp.kmu_entity(erin, 'org', 'Lambda East');
	b := pg_temp.kmu_entity(erin, 'org', 'Lambda West');
	pat := pg_temp.kmu_entity(erin, 'person', 'Pat East');
	f1 := pg_temp.kmu_fact(erin, a, 'industry', NULL, 'Shipping');
	f2 := pg_temp.kmu_fact(erin, b, 'industry', NULL, 'Rail');
	f3 := pg_temp.kmu_fact(erin, pat, 'works_at', a, NULL, '{"title":"Lead"}');
	PERFORM pg_temp.kmu_cite(f1, s1, 'east', '2024-01-01T00:00:00Z');
	PERFORM pg_temp.kmu_cite(f2, s1, 'west', '2024-01-02T00:00:00Z');
	INSERT INTO public.knowledge_entity_keys (entity_id, key_type, key_value, scope, owner_user_id) VALUES
		(a, 'external', 'east-' || erin, 'private', erin), (b, 'external', 'west-' || erin, 'private', erin);
	INSERT INTO public.knowledge_record_links (entity_id, owner_user_id, record_kind, record_id, quote) VALUES
		(a, erin, 'task', v_task, 'east task'), (b, erin, 'document', gen_random_uuid(), 'west doc');
	INSERT INTO public.knowledge_mentions (owner_user_id, entity_id, record_kind, record_id, field, start_offset, end_offset, text, updated_at) VALUES
		(erin, a, 'task', v_task, 'title', 0, 4, 'East', '2024-02-02T00:00:00Z'),
		(erin, b, 'task', v_task, 'title', 5, 9, 'West', '2024-02-03T00:00:00Z');
	PERFORM pg_temp.kmu_pair(erin, k, a);
	PERFORM pg_temp.kmu_pair(erin, k, b);
	PERFORM pg_temp.kmu_pair(erin, a, b);
	PERFORM set_config('request.jwt.claims', '', true);
	ALTER ROLE service_role BYPASSRLS;
	SET LOCAL ROLE service_role;
	base := pg_temp.kmu_state(erin);
	u1 := (public.knowledge_merge_entities_undoable(k, a, erin)->>'undo_id')::uuid;
	u2 := (public.knowledge_merge_entities_undoable(k, b, erin)->>'undo_id')::uuid;
	PERFORM public.knowledge_undo_merge(u1, erin);
	IF NOT EXISTS (SELECT FROM public.knowledge_entities WHERE id = a AND status = 'active')
		OR NOT EXISTS (SELECT FROM public.knowledge_entities WHERE id = b AND status = 'merged' AND merged_into_id = k)
		OR NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = f1 AND entity_id = a)
		OR NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = f3 AND object_entity_id = a)
		OR NOT EXISTS (SELECT FROM public.knowledge_facts WHERE id = f2 AND entity_id = k)
		OR NOT EXISTS (SELECT FROM public.knowledge_facts WHERE entity_id = k AND predicate = 'alias' AND value_text = 'Lambda West')
		OR EXISTS (SELECT FROM public.knowledge_facts WHERE entity_id = k AND predicate = 'alias' AND value_text = 'Lambda East')
		OR (SELECT count(*) FROM public.knowledge_mentions WHERE entity_id = k) <> 1
		OR (SELECT count(*) FROM public.knowledge_entity_keys WHERE entity_id = k) <> 1 THEN
		RAISE EXCEPTION '9b: undoing the older merge first disturbed the newer one, or did not restore';
	END IF;
	PERFORM public.knowledge_undo_merge(u2, erin);
	PERFORM pg_temp.kmu_same('9b oldest first', base, pg_temp.kmu_state(erin));
	RESET ROLE;
END;
$$;

ROLLBACK;
