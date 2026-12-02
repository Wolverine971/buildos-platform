-- supabase/tests/fixtures/asset_image_ocr_dispatch.sql
INSERT INTO auth.users(id,email) VALUES ('17140000-0000-4000-8000-000000000001','ocr@example.test');
INSERT INTO public.users(id,email) VALUES ('17140000-0000-4000-8000-000000000001','ocr@example.test') ON CONFLICT DO NOTHING;
INSERT INTO public.onto_actors(user_id,name,kind) VALUES ('17140000-0000-4000-8000-000000000001','OCR fixture','human') ON CONFLICT DO NOTHING;
INSERT INTO public.onto_projects(id,name,type_key,created_by) SELECT '17140000-0000-4000-8000-000000000007','OCR fixture','project.base',id
FROM public.onto_actors WHERE user_id='17140000-0000-4000-8000-000000000001';
INSERT INTO public.onto_assets(id,project_id,created_by,content_type,storage_path,file_size_bytes)
SELECT '17140000-0000-4000-8000-000000000002',id,created_by,'image/png',
    'projects/17140000-0000-4000-8000-000000000007/assets/17140000-0000-4000-8000-000000000002/original.png',8
FROM public.onto_projects WHERE id='17140000-0000-4000-8000-000000000007';
INSERT INTO public.queue_jobs(id,queue_job_id,user_id,metadata,status,job_type,processing_token,scheduled_for)
SELECT q::uuid,q,'17140000-0000-4000-8000-000000000001',jsonb_build_object('assetId','17140000-0000-4000-8000-000000000002',
    'projectId','17140000-0000-4000-8000-000000000007','userId','17140000-0000-4000-8000-000000000001'),
    'processing','extract_onto_asset_ocr',t::uuid,now()
FROM (VALUES ('17140000-0000-4000-8000-000000000003','17140000-0000-4000-8000-000000000005'),
             ('17140000-0000-4000-8000-000000000004','17140000-0000-4000-8000-000000000006')) AS jobs(q,t);
