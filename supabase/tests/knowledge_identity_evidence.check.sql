-- Isolated synthetic rows in the migration rehearsal.
BEGIN;
INSERT INTO public.knowledge_kinds(key,label,plural_label,description,shareable,sort_order)
VALUES ('person','Person','People','Person',true,10) ON CONFLICT DO NOTHING;
INSERT INTO public.knowledge_predicates(key,label,description,value_type,subject_kinds,object_kinds,cardinality,sort_order)
VALUES ('email','Email','Email','email','{person}','{}','many',70),
	('knows','Knows','Contact','entity','{person}','{person}','many',210) ON CONFLICT DO NOTHING;

DO $$
DECLARE
	u uuid:=gen_random_uuid(); actor uuid; project uuid:=gen_random_uuid(); task uuid:=gen_random_uuid();
	a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); me uuid:=gen_random_uuid();
	fa uuid:=gen_random_uuid(); fb uuid:=gen_random_uuid(); email_id uuid:=gen_random_uuid();
	sa uuid:=gen_random_uuid(); sb uuid:=gen_random_uuid(); review uuid:=gen_random_uuid();
BEGIN
	INSERT INTO auth.users(id,email) VALUES(u,'identity-check@example.test');
	INSERT INTO public.users(id,email) VALUES(u,'identity-check@example.test') ON CONFLICT DO NOTHING;
	INSERT INTO public.onto_actors(user_id,kind,name) SELECT u,'human','Reader'
	WHERE NOT EXISTS(SELECT FROM public.onto_actors WHERE user_id=u);
	SELECT id INTO STRICT actor FROM public.onto_actors WHERE user_id=u;
	INSERT INTO public.onto_projects(id,name,type_key,created_by) VALUES(project,'Review','project.base',actor);
	INSERT INTO public.onto_tasks(id,title,project_id,created_by) VALUES(task,'Meet Alex Kim',project,actor);
	PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated')::text,true);
	SET LOCAL ROLE authenticated;
	INSERT INTO public.knowledge_entities(id,kind,name,scope,owner_user_id)
	VALUES (a,'person','Alex Kim','private',u),(b,'person','Alex Kim','private',u),
		(c,'person','Alex Kim','private',u),(me,'person','Reader','private',u);
	INSERT INTO public.knowledge_facts(id,entity_id,object_entity_id,predicate,qualifiers,scope,owner_user_id)
	VALUES(fa,me,a,'knows','{"via":"phone"}','private',u),(fb,me,b,'knows','{"via":"instagram","dm":true}','private',u);
	INSERT INTO public.knowledge_sources(id,scope,owner_user_id,source_type,title)
	VALUES(sa,'private',u,'import','Phone'),(sb,'private',u,'import','Instagram');
	INSERT INTO public.knowledge_fact_sources(fact_id,source_id,quote,qualifiers)
	VALUES(fa,sa,'Phone card','{"via":"phone"}'),(fb,sb,'IG thread','{"via":"instagram","dm":true}');
	UPDATE public.knowledge_fact_sources SET created_at='2024-06-01T00:00:00Z' WHERE fact_id=fb AND source_id=sb;
	INSERT INTO public.knowledge_name_mentions(id,owner_user_id,record_kind,record_id,kind,name,normalized_name,quote,candidate_ids)
	VALUES(review,u,'task',task,'person','Alex Kim','alex kim','Meet Alex Kim',ARRAY[b,c]);
	INSERT INTO public.knowledge_record_links(owner_user_id,entity_id,record_kind,record_id,quote,created_via)
	VALUES(u,a,'task',task,NULL,'task'),(u,b,'task',task,'Meet Alex Kim','manual');
	PERFORM public.knowledge_reject_merge(ARRAY[b,c],NULL);
	PERFORM public.knowledge_merge_entities(a,b);
	IF (SELECT count(*) FROM public.knowledge_fact_sources WHERE fact_id=fa)<>2
		OR NOT EXISTS(SELECT FROM public.knowledge_fact_sources WHERE fact_id=fa AND source_id=sb AND created_at='2024-06-01T00:00:00Z' AND quote='IG thread' AND qualifiers->>'dm'='true')
		OR NOT EXISTS(SELECT FROM public.knowledge_merge_history WHERE merged_id=b AND original->'facts'->0->'citations'->0->>'source_id'=sb::text) THEN
		RAISE EXCEPTION 'Merge lost the original sources';
	END IF;
	IF NOT EXISTS(SELECT FROM public.knowledge_record_links WHERE entity_id=a AND record_id=task AND created_via='manual' AND quote='Meet Alex Kim')
		THEN RAISE EXCEPTION 'Merge discarded a manual link or its quote'; END IF;
	BEGIN
		PERFORM public.knowledge_merge_entities(a,c);
		RAISE EXCEPTION 'Merge ignored inherited different people decision';
	EXCEPTION WHEN SQLSTATE 'KDIFF' THEN NULL; END;
	BEGIN
		PERFORM public.knowledge_answer_name_mention(review,me);
		RAISE EXCEPTION 'Review accepted unrelated id';
	EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
	PERFORM public.knowledge_answer_name_mention(review,a);
	IF NOT EXISTS(SELECT FROM public.knowledge_record_links WHERE entity_id=a AND record_id=task AND created_via='manual')
		THEN RAISE EXCEPTION 'Review choice did not survive merge'; END IF;
	INSERT INTO public.knowledge_facts(id,entity_id,predicate,value_text,scope,owner_user_id,status,identity_keys)
	VALUES(email_id,a,'email','source@example.com','private',u,'suggested','[{"type":"email","value":"source@example.com"}]');
	IF EXISTS(SELECT FROM public.knowledge_entity_keys WHERE key_value='source@example.com') THEN RAISE EXCEPTION 'Suggested key routed'; END IF;
	UPDATE public.knowledge_facts SET status='active' WHERE id=email_id;
	IF NOT EXISTS(SELECT FROM public.knowledge_entity_keys WHERE entity_id=a AND fact_derived) THEN RAISE EXCEPTION 'Approved key missing'; END IF;
	UPDATE public.knowledge_facts SET status='retracted' WHERE id=email_id;
	IF EXISTS(SELECT FROM public.knowledge_entity_keys WHERE key_value='source@example.com') THEN RAISE EXCEPTION 'Retracted key routed'; END IF;
	UPDATE public.knowledge_facts SET status='active' WHERE id=email_id;
	INSERT INTO public.knowledge_entity_keys(entity_id,key_type,key_value,scope,owner_user_id)
	VALUES(a,'email','source@example.com','private',u) ON CONFLICT DO NOTHING;
	DELETE FROM public.knowledge_facts WHERE id=email_id;
	IF NOT EXISTS(SELECT FROM public.knowledge_entity_keys WHERE entity_id=a AND NOT fact_derived AND key_value='source@example.com')
		THEN RAISE EXCEPTION 'Independent key lost'; END IF;
END;
$$;
ROLLBACK;
