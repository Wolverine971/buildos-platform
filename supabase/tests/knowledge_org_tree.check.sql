-- supabase/tests/knowledge_org_tree.check.sql
-- Disposable schema rehearsal only (20261203020000, 20261203020100). Organizations filed under
-- organizations read as a tree, people roll up through it, a loop can never be saved, and
-- nobody sees another account's entries.
--
--   Marine Corps (also known as USMC)        Ann works there
--     Recon                                  Cy studied there
--       BRC                                  Ben was part of it
--       1st Force Recon                      Dee works there (suggested)
--       4th Recon Company  (also under ↓)    Gus used to work there
--     Marine Corps Reserve
--       4th Recon Company
--     Hidden Co (hidden)  →  Deep Unit       dropped: a hidden entry stops the walk
--     Maybe Unit (suggested link)            dropped: not confirmed
--   Marine Corps is "part of" Quantico (a place): not nesting
--   Public Corps (public)  →  Alice's Shop (hers), Bob's Shop (his)
\set VERBOSITY terse
BEGIN;
INSERT INTO public.knowledge_kinds (key, label, plural_label, description, shareable, sort_order)
VALUES ('person', 'Person', 'People', 'Person', true, 10), ('org', 'Organization', 'Organizations', 'Org', true, 20),
	('place', 'Place', 'Places', 'Place', true, 30)
ON CONFLICT DO NOTHING;
INSERT INTO public.knowledge_predicates
	(key, label, description, value_type, subject_kinds, object_kinds, cardinality, sort_order)
VALUES
	('alias', 'Also known as', 'Alias', 'text', '{}', '{}', 'many', 10),
	('knows', 'Knows', 'Contact', 'entity', '{person}', '{person}', 'many', 210),
	('works_at', 'Works at', 'Employer', 'entity', '{person}', '{org}', 'many', 200),
	('educated_at', 'Studied at', 'School', 'entity', '{person}', '{org}', 'many', 205),
	('member_of', 'Was part of', 'Group', 'entity', '{person}', '{org}', 'many', 207),
	('part_of', 'Part of', 'Parent', 'entity', '{org,place}', '{org,place}', 'many', 220)
ON CONFLICT DO NOTHING;

DO $$
DECLARE
	alice uuid := gen_random_uuid();
	bob uuid := gen_random_uuid();
	me uuid; ann uuid; ben uuid; cy uuid; dee uuid; gus uuid; hid uuid; zed uuid;
	mc uuid; recon uuid; brc uuid; force uuid; reserve uuid; recon4 uuid;
	hiddenco uuid; deep uuid; maybe uuid; quantico uuid; town uuid;
	pub uuid; ashop uuid; bshop uuid;
	chain uuid[] := '{}';
	link uuid; back uuid;
	i integer;
	got text;
	n integer;
BEGIN
	INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
	SELECT v.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', v.email, '', now(), now(), now()
	FROM (VALUES (alice, 'kt-alice@example.test'), (bob, 'kt-bob@example.test')) AS v(id, email)
	ON CONFLICT (id) DO NOTHING;
	INSERT INTO public.users (id, email, name) VALUES
		(alice, 'kt-alice@example.test', 'Alice'), (bob, 'kt-bob@example.test', 'Bob')
	ON CONFLICT (id) DO NOTHING;

	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via, is_self)
	VALUES ('person', 'Alice', 'private', alice, 'system', true) RETURNING id INTO me;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('person', 'Ann', 'private', alice, 'import') RETURNING id INTO ann;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('person', 'Ben', 'private', alice, 'import') RETURNING id INTO ben;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('person', 'Cy', 'private', alice, 'import') RETURNING id INTO cy;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('person', 'Dee', 'private', alice, 'import') RETURNING id INTO dee;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('person', 'Gus', 'private', alice, 'import') RETURNING id INTO gus;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via, status, hidden_reason)
	VALUES ('person', 'Hid', 'private', alice, 'task', 'hidden', 'orphan') RETURNING id INTO hid;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('person', 'Zed', 'private', bob, 'import') RETURNING id INTO zed;

	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('org', 'Marine Corps', 'private', alice, 'import') RETURNING id INTO mc;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('org', 'Recon', 'private', alice, 'import') RETURNING id INTO recon;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('org', 'BRC', 'private', alice, 'import') RETURNING id INTO brc;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('org', '1st Force Recon', 'private', alice, 'import') RETURNING id INTO force;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('org', 'Marine Corps Reserve', 'private', alice, 'import') RETURNING id INTO reserve;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('org', '4th Recon Company', 'private', alice, 'import') RETURNING id INTO recon4;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via, status, hidden_reason)
	VALUES ('org', 'Hidden Co', 'private', alice, 'task', 'hidden', 'orphan') RETURNING id INTO hiddenco;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('org', 'Deep Unit', 'private', alice, 'import') RETURNING id INTO deep;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('org', 'Maybe Unit', 'private', alice, 'import') RETURNING id INTO maybe;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('place', 'Quantico', 'private', alice, 'enrichment') RETURNING id INTO quantico;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('place', 'Triangle', 'private', alice, 'enrichment') RETURNING id INTO town;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('org', 'Public Corps', 'public', NULL, 'system') RETURNING id INTO pub;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('org', 'Alice''s Shop', 'private', alice, 'import') RETURNING id INTO ashop;
	INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
	VALUES ('org', 'Bob''s Shop', 'private', bob, 'import') RETURNING id INTO bshop;

	INSERT INTO public.knowledge_facts (entity_id, predicate, object_entity_id, value_text, qualifiers, scope, owner_user_id, status) VALUES
		(recon, 'part_of', mc, NULL, '{}', 'private', alice, 'active'),
		(brc, 'part_of', recon, NULL, '{}', 'private', alice, 'active'),
		(force, 'part_of', recon, NULL, '{}', 'private', alice, 'active'),
		(reserve, 'part_of', mc, NULL, '{}', 'private', alice, 'active'),
		(recon4, 'part_of', recon, NULL, '{}', 'private', alice, 'active'),
		(recon4, 'part_of', reserve, NULL, '{}', 'private', alice, 'active'),
		(hiddenco, 'part_of', mc, NULL, '{}', 'private', alice, 'active'),
		(deep, 'part_of', hiddenco, NULL, '{}', 'private', alice, 'active'),
		(maybe, 'part_of', mc, NULL, '{}', 'private', alice, 'suggested'),
		(mc, 'part_of', quantico, NULL, '{}', 'private', alice, 'active'),
		(ashop, 'part_of', pub, NULL, '{}', 'private', alice, 'active'),
		(bshop, 'part_of', pub, NULL, '{}', 'private', bob, 'active'),
		(mc, 'alias', NULL, 'USMC', '{}', 'private', alice, 'active'),
		(ann, 'works_at', mc, NULL, '{"title":"Captain","current":true}', 'private', alice, 'active'),
		(ben, 'member_of', brc, NULL, '{"role":"Student"}', 'private', alice, 'active'),
		(cy, 'educated_at', recon, NULL, '{}', 'private', alice, 'active'),
		(dee, 'works_at', force, NULL, '{}', 'private', alice, 'suggested'),
		(gus, 'works_at', recon4, NULL, '{"end":"2019"}', 'private', alice, 'active'),
		(hid, 'works_at', mc, NULL, '{}', 'private', alice, 'active'),
		(me, 'member_of', mc, NULL, '{}', 'private', alice, 'active'),
		(zed, 'works_at', bshop, NULL, '{}', 'private', bob, 'active');

	-- Down: everything under Marine Corps, each once; the hidden entry and what is under it,
	-- the suggested link and the place are not nesting.
	SELECT string_agg(e.name || ':' || t.depth, ',' ORDER BY e.name), count(*)
	INTO got, n
	FROM public.knowledge_org_tree(ARRAY[mc], alice) t JOIN public.knowledge_entities e ON e.id = t.org_id;
	IF got <> '1st Force Recon:2,4th Recon Company:2,BRC:2,Marine Corps:0,Marine Corps Reserve:1,Recon:1' OR n <> 6 THEN
		RAISE EXCEPTION 'tree down: got "%" (%)', got, n;
	END IF;
	-- Up: BRC's path, and a place parent is ignored.
	SELECT string_agg(e.name || ':' || t.depth, ',' ORDER BY t.depth) INTO got
	FROM public.knowledge_org_tree(ARRAY[brc], alice, true) t JOIN public.knowledge_entities e ON e.id = t.org_id;
	IF got <> 'BRC:0,Recon:1,Marine Corps:2' THEN RAISE EXCEPTION 'tree up: got "%"', got; END IF;
	-- Two roots keep their own rows; a place or a stranger's entry is not a root.
	SELECT count(*) INTO n FROM public.knowledge_org_tree(ARRAY[recon, reserve, quantico, bshop], alice);
	IF n <> 6 THEN RAISE EXCEPTION 'two roots: got % rows', n; END IF;

	-- People: every kind of tie, at every level, current or not, suggested included (as the
	-- company filter counts them); never the viewer's own entry or a hidden person.
	SELECT string_agg(e.name || ':' || p.predicate || ':' || p.is_current || ':' || coalesce(p.title, '-'), ',' ORDER BY e.name)
	INTO got
	FROM public.knowledge_org_people(
		ARRAY(SELECT org_id FROM public.knowledge_org_tree(ARRAY[mc], alice)), alice) p
	JOIN public.knowledge_entities e ON e.id = p.person_id;
	IF got <> 'Ann:works_at:true:Captain,Ben:member_of:true:Student,Cy:educated_at:true:-,Dee:works_at:true:-,Gus:works_at:false:-' THEN
		RAISE EXCEPTION 'people rolled up: got "%"', got;
	END IF;
	SELECT string_agg(e.name, ',' ORDER BY e.name) INTO got
	FROM public.knowledge_org_people(
		ARRAY(SELECT org_id FROM public.knowledge_org_tree(ARRAY[recon], alice)), alice) p
	JOIN public.knowledge_entities e ON e.id = p.person_id;
	IF got <> 'Ben,Cy,Dee,Gus' THEN RAISE EXCEPTION 'people under Recon: got "%"', got; END IF;

	-- Names: a whole word, the folded name, or an "also known as".
	SELECT string_agg(m.name, ',' ORDER BY m.name) INTO got FROM public.knowledge_orgs_matching(ARRAY['recon'], alice) m;
	IF got <> '1st Force Recon,4th Recon Company,Recon' THEN RAISE EXCEPTION 'match recon: got "%"', got; END IF;
	SELECT string_agg(m.name, ',' ORDER BY m.name) INTO got FROM public.knowledge_orgs_matching(ARRAY['usmc'], alice) m;
	IF got <> 'Marine Corps' THEN RAISE EXCEPTION 'match alias: got "%"', got; END IF;
	SELECT string_agg(m.name, ',' ORDER BY m.name) INTO got
	FROM public.knowledge_orgs_matching(ARRAY['The Marine-Corps', ' '], alice) m;
	IF got <> 'Marine Corps' THEN RAISE EXCEPTION 'match folded: got "%"', got; END IF;
	SELECT count(*) INTO n FROM public.knowledge_orgs_matching(ARRAY['shop'], alice);
	IF n <> 1 THEN RAISE EXCEPTION 'match showed another account: %', n; END IF;
	SELECT count(*) INTO n FROM public.knowledge_orgs_matching('{}'::text[], alice);
	IF n <> 0 THEN RAISE EXCEPTION 'no terms matched %', n; END IF;

	-- Loops are refused: two entries, a chain of three, a chain of seven, places, and waking
	-- a retracted link.
	BEGIN
		INSERT INTO public.knowledge_facts (entity_id, predicate, object_entity_id, scope, owner_user_id)
		VALUES (recon, 'part_of', brc, 'private', alice);
		RAISE EXCEPTION 'saved a two-entry loop';
	EXCEPTION WHEN SQLSTATE 'KLOOP' THEN NULL;
	END;
	BEGIN
		INSERT INTO public.knowledge_facts (entity_id, predicate, object_entity_id, scope, owner_user_id, status)
		VALUES (mc, 'part_of', brc, 'private', alice, 'suggested');
		RAISE EXCEPTION 'saved a three-entry loop as a suggestion';
	EXCEPTION WHEN SQLSTATE 'KLOOP' THEN NULL;
	END;
	FOR i IN 1..7 LOOP
		INSERT INTO public.knowledge_entities (kind, name, scope, owner_user_id, created_via)
		VALUES ('org', 'Chain ' || i, 'private', alice, 'import') RETURNING id INTO link;
		chain := chain || link;
		IF i > 1 THEN
			INSERT INTO public.knowledge_facts (entity_id, predicate, object_entity_id, scope, owner_user_id)
			VALUES (chain[i - 1], 'part_of', chain[i], 'private', alice);
		END IF;
	END LOOP;
	BEGIN
		INSERT INTO public.knowledge_facts (entity_id, predicate, object_entity_id, scope, owner_user_id)
		VALUES (chain[7], 'part_of', chain[1], 'private', alice);
		RAISE EXCEPTION 'saved a seven-entry loop';
	EXCEPTION WHEN SQLSTATE 'KLOOP' THEN NULL;
	END;
	INSERT INTO public.knowledge_facts (entity_id, predicate, object_entity_id, scope, owner_user_id)
	VALUES (quantico, 'part_of', town, 'private', alice);
	BEGIN
		INSERT INTO public.knowledge_facts (entity_id, predicate, object_entity_id, scope, owner_user_id)
		VALUES (town, 'part_of', quantico, 'private', alice);
		RAISE EXCEPTION 'saved a loop between places';
	EXCEPTION WHEN SQLSTATE 'KLOOP' THEN NULL;
	END;
	INSERT INTO public.knowledge_facts (entity_id, predicate, object_entity_id, scope, owner_user_id, status)
	VALUES (chain[2], 'part_of', chain[1], 'private', alice, 'retracted') RETURNING id INTO back;
	BEGIN
		UPDATE public.knowledge_facts SET status = 'active' WHERE id = back;
		RAISE EXCEPTION 'woke a retracted link into a loop';
	EXCEPTION WHEN SQLSTATE 'KLOOP' THEN NULL;
	END;
	-- A second parent is not a loop, and other predicates never meet the guard.
	INSERT INTO public.knowledge_facts (entity_id, predicate, object_entity_id, scope, owner_user_id)
	VALUES (brc, 'part_of', reserve, 'private', alice);
	DELETE FROM public.knowledge_facts WHERE entity_id = brc AND object_entity_id = reserve;

	-- A merge across a chain (BRC sits under Recon under Marine Corps) is refused whole.
	BEGIN
		PERFORM public.knowledge_merge_entities(mc, brc, alice);
		RAISE EXCEPTION 'merged an entry into its own grandparent';
	EXCEPTION WHEN SQLSTATE 'KLOOP' THEN NULL;
	END;
	BEGIN
		PERFORM public.knowledge_merge_entities(brc, mc, alice);
		RAISE EXCEPTION 'merged an entry into its own grandchild';
	EXCEPTION WHEN SQLSTATE 'KLOOP' THEN NULL;
	END;
	IF (SELECT count(*) FROM public.knowledge_entities WHERE id IN (mc, brc) AND status = 'active') <> 2
		OR NOT EXISTS (SELECT FROM public.knowledge_facts WHERE entity_id = brc AND object_entity_id = recon AND status = 'active')
		OR EXISTS (SELECT FROM public.knowledge_merge_history WHERE merged_id IN (mc, brc)) THEN
		RAISE EXCEPTION 'a refused merge left something behind';
	END IF;
	-- A parent and its direct child still merge; the link between them goes and people move.
	PERFORM public.knowledge_merge_entities(recon, force, alice);
	SELECT string_agg(e.name, ',' ORDER BY e.name) INTO got
	FROM public.knowledge_org_tree(ARRAY[recon], alice) t JOIN public.knowledge_entities e ON e.id = t.org_id;
	IF got <> '4th Recon Company,BRC,Recon' THEN RAISE EXCEPTION 'after a direct merge: got "%"', got; END IF;
	IF NOT EXISTS (SELECT FROM public.knowledge_org_people(ARRAY[recon], alice) p WHERE p.person_id = dee) THEN
		RAISE EXCEPTION 'a direct merge lost a person';
	END IF;

	-- A server caller passes the viewer: under a public entry each account sees only its own.
	SELECT string_agg(e.name, ',' ORDER BY e.name) INTO got
	FROM public.knowledge_org_tree(ARRAY[pub], alice) t JOIN public.knowledge_entities e ON e.id = t.org_id;
	IF got <> 'Alice''s Shop,Public Corps' THEN RAISE EXCEPTION 'server read for Alice: got "%"', got; END IF;
	SELECT string_agg(e.name, ',' ORDER BY e.name) INTO got
	FROM public.knowledge_org_people(
		ARRAY(SELECT org_id FROM public.knowledge_org_tree(ARRAY[pub], bob)), bob) p
	JOIN public.knowledge_entities e ON e.id = p.person_id;
	IF got <> 'Zed' THEN RAISE EXCEPTION 'server read for Bob: got "%"', got; END IF;
	SELECT count(*) INTO n FROM public.knowledge_org_people(ARRAY[bshop, mc], alice);
	IF n <> 1 THEN RAISE EXCEPTION 'Alice read Bob''s people: %', n; END IF;
	BEGIN
		PERFORM public.knowledge_org_tree(ARRAY[mc], NULL);
		RAISE EXCEPTION 'read with no viewer';
	EXCEPTION WHEN insufficient_privilege THEN NULL;
	END;

	-- Signed in: the same answers through row security, the guard still holds, and nobody
	-- reads as someone else.
	PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', alice, 'role', 'authenticated')::text, true);
	SET LOCAL ROLE authenticated;
	SELECT string_agg(e.name, ',' ORDER BY e.name) INTO got
	FROM public.knowledge_org_tree(ARRAY[pub]) t JOIN public.knowledge_entities e ON e.id = t.org_id;
	IF got <> 'Alice''s Shop,Public Corps' THEN RAISE EXCEPTION 'signed in tree: got "%"', got; END IF;
	SELECT string_agg(e.name, ',' ORDER BY e.name) INTO got
	FROM public.knowledge_org_people(ARRAY(SELECT org_id FROM public.knowledge_org_tree(ARRAY[mc]))) p
	JOIN public.knowledge_entities e ON e.id = p.person_id;
	IF got <> 'Ann,Ben,Cy,Dee,Gus' THEN RAISE EXCEPTION 'signed in people: got "%"', got; END IF;
	SELECT count(*) INTO n FROM public.knowledge_orgs_matching(ARRAY['shop']);
	IF n <> 1 THEN RAISE EXCEPTION 'signed in match: %', n; END IF;
	BEGIN
		INSERT INTO public.knowledge_facts (entity_id, predicate, object_entity_id, scope, owner_user_id)
		VALUES (mc, 'part_of', recon4, 'private', alice);
		RAISE EXCEPTION 'signed in: saved a loop';
	EXCEPTION WHEN SQLSTATE 'KLOOP' THEN NULL;
	END;
	INSERT INTO public.knowledge_facts (entity_id, predicate, object_entity_id, scope, owner_user_id)
	VALUES (maybe, 'part_of', recon, 'private', alice);
	BEGIN
		PERFORM public.knowledge_org_tree(ARRAY[mc], bob);
		RAISE EXCEPTION 'read the tree as another viewer';
	EXCEPTION WHEN insufficient_privilege THEN NULL;
	END;
	BEGIN
		PERFORM public.knowledge_org_people(ARRAY[mc], bob);
		RAISE EXCEPTION 'read people as another viewer';
	EXCEPTION WHEN insufficient_privilege THEN NULL;
	END;
	PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', bob, 'role', 'authenticated')::text, true);
	SELECT string_agg(e.name, ',' ORDER BY e.name) INTO got
	FROM public.knowledge_org_tree(ARRAY[pub, mc]) t JOIN public.knowledge_entities e ON e.id = t.org_id;
	IF got <> 'Bob''s Shop,Public Corps' THEN RAISE EXCEPTION 'another account: got "%"', got; END IF;
	RESET ROLE;
END;
$$;

ROLLBACK;
