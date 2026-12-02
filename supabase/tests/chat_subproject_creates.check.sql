-- supabase/tests/chat_subproject_creates.check.sql
-- Disposable parent-chat regression. All fixtures roll back.
BEGIN;
-- The schema rehearsal creates bare roles. Match the hosted worker role for this rollback-only test.
ALTER ROLE service_role BYPASSRLS;
DO $$
DECLARE
	actor uuid := gen_random_uuid(); owner_actor uuid := gen_random_uuid();
	hub uuid := gen_random_uuid(); child uuid := gen_random_uuid(); plan_id uuid := gen_random_uuid();
	task_id uuid := gen_random_uuid(); folder uuid := gen_random_uuid(); doc_id uuid := gen_random_uuid();
	task_args jsonb; plan jsonb; doc jsonb; tree jsonb; children jsonb; family jsonb; res jsonb;
	sibling uuid := gen_random_uuid(); sibling_plan uuid := gen_random_uuid(); sibling_folder uuid := gen_random_uuid();
	wrong_plan jsonb;
	cmd regprocedure;
	table_doc uuid := gen_random_uuid(); row_id uuid := gen_random_uuid(); anchor jsonb;
BEGIN
	FOREACH cmd IN ARRAY ARRAY[
		'public.onto_chat_create_subproject_document(uuid,jsonb,uuid,integer,jsonb,jsonb)'::regprocedure,
		'public.onto_chat_create_subproject_task(uuid,jsonb,jsonb,boolean,uuid[],uuid,text,text,jsonb)'::regprocedure
	] LOOP
		ASSERT NOT has_function_privilege('authenticated', cmd, 'execute') AND NOT has_function_privilege('anon', cmd, 'execute');
		ASSERT has_function_privilege('service_role', cmd, 'execute');
	END LOOP;
	INSERT INTO public.onto_actors(id,kind,name) VALUES (actor,'agent','Chat fixture'), (owner_actor,'agent','Owner fixture');
	INSERT INTO public.onto_projects(id,name,type_key,created_by,state_key) VALUES
		(hub,'Wayne Strategies','project.default',owner_actor,'active'),
		(child,'Beyond Exit Planning','project.default',owner_actor,'active');
	PERFORM set_config('buildos.project_hierarchy_write','on',true);
	UPDATE public.onto_projects SET parent_project_id = hub WHERE id = child;
	INSERT INTO public.onto_project_members(project_id,actor_id,role_key,access) VALUES
		(hub,actor,'viewer','read'), (child,actor,'editor','write');
	INSERT INTO public.onto_plans(id,project_id,name,type_key,created_by) VALUES
		(plan_id,child,'Rod video','plan.default',owner_actor);
	INSERT INTO public.onto_documents(id,project_id,title,type_key,state_key,created_by) VALUES
		(folder,child,'Videos','document.default','draft',owner_actor);
	UPDATE public.onto_projects SET doc_structure = jsonb_build_object('version',1,'root',
		jsonb_build_array(jsonb_build_object('id',folder,'order',0))) WHERE id=child;
	INSERT INTO public.onto_documents(id,project_id,title,type_key,state_key,created_by) VALUES
		(table_doc,child,'Video table','document.table','draft',owner_actor);
	INSERT INTO public.onto_document_rows(id,document_id,row_number,position) VALUES (row_id,table_doc,1,1);
	anchor := jsonb_build_object('documentId',table_doc,'rowId',row_id,'rowNumber',1);
	PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
	SET LOCAL ROLE service_role;
	family := public.onto_project_family_v1(hub,actor);
	ASSERT (family#>>'{children,0,can_write}')::boolean IS TRUE;
	ASSERT public.onto_project_family_v1(child,actor)#>>'{parent,id}' = hub::text;

	task_args := jsonb_build_object('id',task_id,'project_id',child,'created_by',actor,'title','Contact Rod about the video',
		'type_key','task.default','due_at','2026-12-03T04:59:59Z');
	plan := jsonb_build_object('references',jsonb_build_array(jsonb_build_object('kind','plan','id',plan_id)),
		'entityContainment',jsonb_build_object('type','containment','child',jsonb_build_object('kind','task','id',task_id),
		'expectedEdges',NULL,'desiredEdges',jsonb_build_array(jsonb_build_object('project_id',child,'src_kind','plan','src_id',plan_id,
			'dst_kind','task','dst_id',task_id,'rel','has_task','props',jsonb_build_object('is_primary',true)))),
		'semantic','[]'::jsonb,'projectEdges','[]'::jsonb,'childContainment','[]'::jsonb);
	-- Both direct children are writable. Identical names for a plan and a folder in each
	-- child must never cause a create in one project to link to the other.
	INSERT INTO public.onto_projects(id,name,type_key,created_by,state_key,parent_project_id)
	VALUES (sibling,'Sibling project','project.default',owner_actor,'active',hub);
	INSERT INTO public.onto_project_members(project_id,actor_id,role_key,access) VALUES (sibling,actor,'editor','write');
	INSERT INTO public.onto_plans(id,project_id,name,type_key,created_by) VALUES (sibling_plan,sibling,'Rod video','plan.default',owner_actor);
	INSERT INTO public.onto_documents(id,project_id,title,type_key,state_key,created_by) VALUES
		(sibling_folder,sibling,'Videos','document.default','draft',owner_actor);
	wrong_plan := jsonb_set(jsonb_set(plan,'{references,0,id}',to_jsonb(sibling_plan)),
		'{entityContainment,desiredEdges,0,src_id}',to_jsonb(sibling_plan));
	BEGIN
		PERFORM public.onto_chat_create_subproject_task(hub,task_args,wrong_plan,false,NULL,NULL,'manual','rod-retry',anchor);
		RAISE EXCEPTION 'expected sibling plan rejection';
	EXCEPTION WHEN no_data_found THEN ASSERT SQLERRM = 'relationship_reference_not_found:plan'; END;
	ASSERT NOT EXISTS (SELECT 1 FROM public.onto_tasks WHERE id=task_id);
	ASSERT NOT EXISTS (SELECT 1 FROM public.onto_edges WHERE src_id=task_id OR dst_id=task_id);
	res := public.onto_chat_create_subproject_task(hub,task_args,plan,false,NULL,NULL,'manual','rod-retry',anchor);
	ASSERT (res->>'table_row_linked')::boolean IS TRUE;
	ASSERT res#>>'{task,project_id}' = child::text;
	ASSERT (res#>>'{task,due_at}')::timestamptz = '2026-12-03T04:59:59Z'::timestamptz;
	res := public.onto_chat_create_subproject_task(hub,task_args,plan,false,NULL,NULL,'manual','rod-retry',anchor);
	ASSERT (res->>'idempotent_replay')::boolean IS TRUE AND (res->>'table_row_linked')::boolean IS TRUE;
	ASSERT (SELECT count(*) = 1 FROM public.onto_edges WHERE src_id=task_id AND dst_id=table_doc AND props->>'row_id'=row_id::text);
	BEGIN
		PERFORM public.onto_chat_create_subproject_task(hub,task_args,plan,false,NULL,NULL,'manual','absent-row',
			jsonb_set(anchor,'{rowNumber}','2'));
		RAISE EXCEPTION 'expected row rejection';
	EXCEPTION WHEN invalid_parameter_value THEN ASSERT SQLERRM = 'chat_subproject_table_row_unavailable'; END;
	ASSERT (SELECT count(*) = 1 FROM public.onto_tasks WHERE project_id = child AND id = task_id);
	ASSERT NOT EXISTS (SELECT 1 FROM public.onto_tasks WHERE project_id = hub);
	ASSERT EXISTS (SELECT 1 FROM public.onto_edges WHERE src_id = plan_id AND dst_id = task_id);

	doc := jsonb_build_object('id',doc_id,'project_id',child,'created_by',actor,'title','Video notes',
		'state_key','draft','type_key','document.default','props','{}'::jsonb);
	children := jsonb_build_array(jsonb_build_object('document_id',folder,'children',jsonb_build_array(jsonb_build_object('id',doc_id,'order',0))));
	tree := jsonb_build_object('version',2,'root',jsonb_build_array(jsonb_build_object('id',folder,'order',0,
		'children',jsonb_build_array(jsonb_build_object('id',doc_id,'order',0)))));
	BEGIN
		PERFORM public.onto_chat_create_subproject_document(hub,doc,sibling_folder,1,tree,children);
		RAISE EXCEPTION 'expected folder rejection';
	EXCEPTION WHEN invalid_parameter_value THEN ASSERT SQLERRM = 'chat_subproject_folder_unavailable'; END;
	BEGIN
		PERFORM public.onto_chat_create_subproject_document(hub,doc,folder,3,jsonb_set(tree,'{version}','4'),children);
		RAISE EXCEPTION 'expected stale tree rejection';
	EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'doc_structure_version_conflict'; END;
	ASSERT NOT EXISTS (SELECT 1 FROM public.onto_documents WHERE id=doc_id);
	res := public.onto_chat_create_subproject_document(hub,doc,folder,1,tree,children);
	ASSERT res#>>'{document,project_id}' = child::text;
	ASSERT (SELECT doc_structure#>>'{root,0,children,0,id}' = doc_id::text FROM public.onto_projects WHERE id=child);
	res := public.onto_chat_create_subproject_document(hub,doc,folder,1,tree,children);
	ASSERT (res->>'replayed')::boolean IS TRUE;

	UPDATE public.onto_project_members SET access='read' WHERE project_id=child AND actor_id=actor;
	family := public.onto_project_family_v1(hub,actor);
	ASSERT EXISTS (SELECT 1 FROM jsonb_array_elements(family->'children') c WHERE c->>'id'=child::text AND c->'can_write'='false'::jsonb);
	ASSERT EXISTS (SELECT 1 FROM jsonb_array_elements(family->'children') c WHERE c->>'id'=sibling::text AND c->'can_write'='true'::jsonb);
	BEGIN
		PERFORM public.onto_chat_create_subproject_task(hub,task_args,plan,false,NULL,NULL,'manual','no-access');
		RAISE EXCEPTION 'expected permission rejection';
	EXCEPTION WHEN insufficient_privilege THEN ASSERT SQLERRM='chat_subproject_access_changed'; END;
	UPDATE public.onto_project_members SET access='write' WHERE project_id=child AND actor_id=actor;
	UPDATE public.onto_projects SET parent_project_id=NULL WHERE id=child;
	BEGIN
		PERFORM public.onto_chat_create_subproject_document(hub,doc,folder,1,tree,children);
		RAISE EXCEPTION 'expected detached child rejection';
	EXCEPTION WHEN insufficient_privilege THEN ASSERT SQLERRM='chat_subproject_access_changed'; END;
	RESET ROLE;
END;
$$;
ROLLBACK;
