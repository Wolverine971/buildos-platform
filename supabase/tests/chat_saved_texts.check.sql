-- supabase/tests/chat_saved_texts.check.sql
-- Free disposable rehearsal only. Never execute this against a linked database.
--   pnpm db:rehearse supabase/migrations/20261215210000_label_chat_saved_text_queue_type.sql \
--     supabase/migrations/20261215210100_chat_saved_texts.sql \
--     --role-probe --check supabase/tests/chat_saved_texts.check.sql
--
-- Tasker 178. Owner O (actor, project PO with asset XO), other user B (project PB with asset XB).
-- O's chat C1 has two long user messages and one assistant message; O's chat C2 has one user
-- message; B's chat CB has one user message. Proves: grants (signed-in users read only, logged
-- out nothing, the save function is server-only), numbering 1 then 2 per chat, a repeat save
-- returns the same row, refusals (another user's message, an assistant message, a missing
-- message), an unreadable asset is stored as NULL, saved_document_id starts empty and is
-- cleared (row kept) when its document is deleted, owner-only reads, and that deleting the
-- message, the chat, or the chat through delete_my_chat_session removes the rows.
-- Synthetic local fixtures only, rolled back before the standing checks.

\set ON_ERROR_STOP on

BEGIN;

CREATE OR REPLACE FUNCTION pg_temp.assert_true(p_condition boolean, p_message text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
	IF NOT coalesce(p_condition, false) THEN
		RAISE EXCEPTION 'assertion_failed: %', p_message;
	END IF;
END;
$$;
GRANT EXECUTE ON FUNCTION pg_temp.assert_true(boolean, text) TO authenticated, anon, service_role;

-- Runs one statement as the current role and returns 'ok' or the SQLSTATE it raised.
CREATE OR REPLACE FUNCTION pg_temp.sqlstate_of(p_sql text)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
	EXECUTE p_sql;
	RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
	RETURN SQLSTATE;
END;
$$;
GRANT EXECUTE ON FUNCTION pg_temp.sqlstate_of(text) TO authenticated, anon, service_role;

-- Runs delete_my_chat_session as a signed-in user; returns 'ok' or the SQLSTATE it raised.
-- Copied from 20260924190100_account_deletion_completeness.test.sql.
CREATE OR REPLACE FUNCTION pg_temp.delete_chat_as(p_user uuid, p_session uuid)
RETURNS text
LANGUAGE plpgsql
AS $$
BEGIN
	PERFORM set_config(
		'request.jwt.claims',
		CASE WHEN p_user IS NULL THEN '' ELSE jsonb_build_object('sub', p_user)::text END,
		true
	);
	SET LOCAL ROLE authenticated;
	PERFORM public.delete_my_chat_session(p_session);
	RESET ROLE;
	RETURN 'ok';
EXCEPTION
	WHEN OTHERS THEN
		RETURN SQLSTATE;
END;
$$;

-- Users e1…0N, actors e1…1N, projects e1…2N, assets e1…3N, chats e1…4N, messages e1…5N.
INSERT INTO auth.users (id, email) VALUES
	('e1780000-0000-4000-8000-000000000001', 'saved-text-owner@example.com'),
	('e1780000-0000-4000-8000-000000000002', 'saved-text-other@example.com');
INSERT INTO public.users (id, email, name) VALUES
	('e1780000-0000-4000-8000-000000000001', 'saved-text-owner@example.com', 'Owner'),
	('e1780000-0000-4000-8000-000000000002', 'saved-text-other@example.com', 'Other')
	ON CONFLICT (id) DO NOTHING;
INSERT INTO public.onto_actors (id, kind, name, user_id, email) VALUES
	('e1780000-0000-4000-8000-000000000011', 'human', 'Owner', 'e1780000-0000-4000-8000-000000000001', 'saved-text-owner@example.com'),
	('e1780000-0000-4000-8000-000000000012', 'human', 'Other', 'e1780000-0000-4000-8000-000000000002', 'saved-text-other@example.com')
	ON CONFLICT DO NOTHING;
INSERT INTO public.onto_projects (id, name, type_key, created_by, state_key) VALUES
	('e1780000-0000-4000-8000-000000000021', 'Owner project', 'project.default', 'e1780000-0000-4000-8000-000000000011', 'active'),
	('e1780000-0000-4000-8000-000000000022', 'Other project', 'project.default', 'e1780000-0000-4000-8000-000000000012', 'active');
INSERT INTO public.onto_assets (id, project_id, storage_bucket, storage_path, content_type, file_size_bytes, created_by) VALUES
	('e1780000-0000-4000-8000-000000000031', 'e1780000-0000-4000-8000-000000000021', 'onto-assets',
		'projects/e1780000-0000-4000-8000-000000000021/assets/e1780000-0000-4000-8000-000000000031/plan.pdf',
		'application/pdf', 10, 'e1780000-0000-4000-8000-000000000011'),
	('e1780000-0000-4000-8000-000000000032', 'e1780000-0000-4000-8000-000000000022', 'onto-assets',
		'projects/e1780000-0000-4000-8000-000000000022/assets/e1780000-0000-4000-8000-000000000032/secret.pdf',
		'application/pdf', 10, 'e1780000-0000-4000-8000-000000000012');
INSERT INTO public.chat_sessions (id, user_id, context_type, status) VALUES
	('e1780000-0000-4000-8000-000000000041', 'e1780000-0000-4000-8000-000000000001', 'global', 'active'),
	('e1780000-0000-4000-8000-000000000042', 'e1780000-0000-4000-8000-000000000001', 'global', 'active'),
	('e1780000-0000-4000-8000-000000000043', 'e1780000-0000-4000-8000-000000000002', 'global', 'active');
INSERT INTO public.chat_messages (id, session_id, user_id, role, content) VALUES
	('e1780000-0000-4000-8000-000000000051', 'e1780000-0000-4000-8000-000000000041', 'e1780000-0000-4000-8000-000000000001', 'user', repeat('Field notes. ', 200)),
	('e1780000-0000-4000-8000-000000000052', 'e1780000-0000-4000-8000-000000000041', 'e1780000-0000-4000-8000-000000000001', 'user', repeat('Second paste é. ', 120)),
	('e1780000-0000-4000-8000-000000000053', 'e1780000-0000-4000-8000-000000000041', 'e1780000-0000-4000-8000-000000000001', 'assistant', repeat('Reply. ', 300)),
	('e1780000-0000-4000-8000-000000000054', 'e1780000-0000-4000-8000-000000000042', 'e1780000-0000-4000-8000-000000000001', 'user', repeat('Other chat. ', 200)),
	('e1780000-0000-4000-8000-000000000055', 'e1780000-0000-4000-8000-000000000043', 'e1780000-0000-4000-8000-000000000002', 'user', repeat('Not yours. ', 200));

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

SELECT pg_temp.assert_true(
	has_table_privilege('authenticated', 'public.chat_saved_texts', 'SELECT')
		AND NOT has_table_privilege('authenticated', 'public.chat_saved_texts', 'INSERT')
		AND NOT has_table_privilege('authenticated', 'public.chat_saved_texts', 'UPDATE')
		AND NOT has_table_privilege('authenticated', 'public.chat_saved_texts', 'DELETE')
		AND NOT has_table_privilege('authenticated', 'public.chat_saved_texts', 'TRUNCATE'),
	'signed-in users can only read saved texts'
);
SELECT pg_temp.assert_true(
	NOT has_table_privilege('anon', 'public.chat_saved_texts', 'SELECT')
		AND NOT has_table_privilege('anon', 'public.chat_saved_texts', 'INSERT')
		AND NOT has_table_privilege('anon', 'public.chat_saved_texts', 'UPDATE')
		AND NOT has_table_privilege('anon', 'public.chat_saved_texts', 'DELETE'),
	'logged-out callers get nothing on saved texts'
);
SELECT pg_temp.assert_true(
	has_function_privilege('service_role', 'public.save_chat_saved_text_v1(uuid, uuid, integer, jsonb, text, text[], uuid)', 'EXECUTE')
		AND NOT has_function_privilege('authenticated', 'public.save_chat_saved_text_v1(uuid, uuid, integer, jsonb, text, text[], uuid)', 'EXECUTE')
		AND NOT has_function_privilege('anon', 'public.save_chat_saved_text_v1(uuid, uuid, integer, jsonb, text, text[], uuid)', 'EXECUTE'),
	'the save function is server-only'
);
SELECT pg_temp.assert_true(
	(SELECT relrowsecurity FROM pg_class WHERE oid = 'public.chat_saved_texts'::regclass),
	'row security is on'
);

-- A signed-in user cannot call the save function, even for their own message.
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', 'e1780000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert_true(
	pg_temp.sqlstate_of($$SELECT public.save_chat_saved_text_v1('e1780000-0000-4000-8000-000000000051', 'e1780000-0000-4000-8000-000000000001', 2600, '[]'::jsonb)$$) = '42501',
	'a signed-in user cannot execute the save function'
);
RESET ROLE;

-- ---------------------------------------------------------------------------
-- Saving, as the server does
-- ---------------------------------------------------------------------------

SET LOCAL ROLE service_role;
-- First message, with an asset the owner cannot read: ordinal 1, asset dropped.
SELECT id, ordinal, asset_id FROM public.save_chat_saved_text_v1(
	'e1780000-0000-4000-8000-000000000051', 'e1780000-0000-4000-8000-000000000001', 2600,
	'[{"n":1,"start":0,"end":2600,"title":"Field notes."}]'::jsonb,
	'attached_file', ARRAY['secret.pdf'], 'e1780000-0000-4000-8000-000000000032');
-- Second message, with the owner's own asset: ordinal 2, asset kept.
SELECT id, ordinal, asset_id FROM public.save_chat_saved_text_v1(
	'e1780000-0000-4000-8000-000000000052', 'e1780000-0000-4000-8000-000000000001', 1920,
	'[{"n":1,"start":0,"end":1920,"title":"Second paste"}]'::jsonb,
	'attached_file', ARRAY['plan.pdf'], 'e1780000-0000-4000-8000-000000000031');
-- The other user's own message in their own chat.
SELECT id, ordinal FROM public.save_chat_saved_text_v1(
	'e1780000-0000-4000-8000-000000000055', 'e1780000-0000-4000-8000-000000000002', 2200, '[]'::jsonb);
-- Refusals.
SELECT pg_temp.assert_true(
	pg_temp.sqlstate_of($$SELECT public.save_chat_saved_text_v1('e1780000-0000-4000-8000-000000000055', 'e1780000-0000-4000-8000-000000000001', 2200, '[]'::jsonb)$$) = '42501',
	'another user''s message is refused'
);
SELECT pg_temp.assert_true(
	pg_temp.sqlstate_of($$SELECT public.save_chat_saved_text_v1('e1780000-0000-4000-8000-000000000053', 'e1780000-0000-4000-8000-000000000001', 2100, '[]'::jsonb)$$) = '22023',
	'an assistant message is refused'
);
SELECT pg_temp.assert_true(
	pg_temp.sqlstate_of($$SELECT public.save_chat_saved_text_v1('e1780000-0000-4000-8000-0000000000ff', 'e1780000-0000-4000-8000-000000000001', 2100, '[]'::jsonb)$$) = 'P0002',
	'a missing message is refused'
);
RESET ROLE;

SELECT pg_temp.assert_true(
	(SELECT ordinal = 1 AND asset_id IS NULL AND source_kind = 'attached_file'
		AND file_names = ARRAY['secret.pdf'] AND char_count = 2600 AND label_status = 'pending'
		AND jsonb_array_length(parts) = 1
	 FROM public.chat_saved_texts WHERE message_id = 'e1780000-0000-4000-8000-000000000051'),
	'first message is S1 and the unreadable asset is stored as NULL'
);
SELECT pg_temp.assert_true(
	(SELECT ordinal = 2 AND asset_id = 'e1780000-0000-4000-8000-000000000031'
	 FROM public.chat_saved_texts WHERE message_id = 'e1780000-0000-4000-8000-000000000052'),
	'second message is S2 and the owner''s own asset is kept'
);
SELECT pg_temp.assert_true(
	(SELECT t.content_sha256 = encode(sha256(convert_to(m.content, 'UTF8')), 'hex')
	 FROM public.chat_saved_texts t JOIN public.chat_messages m ON m.id = t.message_id
	 WHERE t.message_id = 'e1780000-0000-4000-8000-000000000052'),
	'content_sha256 is the hex sha256 of the message text'
);
SELECT pg_temp.assert_true(
	(SELECT ordinal = 1 FROM public.chat_saved_texts WHERE message_id = 'e1780000-0000-4000-8000-000000000055'),
	'numbering is per chat'
);

-- Saving the same message again returns the same row, unchanged, with no new row.
CREATE TEMP TABLE first_save ON COMMIT DROP AS
	SELECT * FROM public.chat_saved_texts WHERE message_id = 'e1780000-0000-4000-8000-000000000051';
CREATE TEMP TABLE repeat_save ON COMMIT DROP AS
	SELECT * FROM public.save_chat_saved_text_v1(
		'e1780000-0000-4000-8000-000000000051', 'e1780000-0000-4000-8000-000000000001', 99,
		'[]'::jsonb, 'pasted_text', '{}'::text[], 'e1780000-0000-4000-8000-000000000031');
SELECT pg_temp.assert_true(
	(SELECT r.id = f.id AND r.ordinal = 1 AND r.char_count = 2600 AND r.asset_id IS NULL
		AND r.source_kind = 'attached_file' AND r.parts = f.parts
	 FROM repeat_save r, first_save f),
	'a repeat save returns the first row unchanged'
);
SELECT pg_temp.assert_true(
	(SELECT count(*) FROM public.chat_saved_texts WHERE session_id = 'e1780000-0000-4000-8000-000000000041') = 2,
	'a repeat save adds no row'
);

-- Writes outside the function: a second row for one message, or a reused number, fail.
SELECT pg_temp.assert_true(
	pg_temp.sqlstate_of($$INSERT INTO public.chat_saved_texts (session_id, user_id, message_id, ordinal, char_count, content_sha256)
		VALUES ('e1780000-0000-4000-8000-000000000041', 'e1780000-0000-4000-8000-000000000001', 'e1780000-0000-4000-8000-000000000051', 9, 1, 'x')$$) = '23505',
	'one saved text per message'
);
SELECT pg_temp.assert_true(
	pg_temp.sqlstate_of($$INSERT INTO public.chat_saved_texts (session_id, user_id, message_id, ordinal, char_count, content_sha256)
		VALUES ('e1780000-0000-4000-8000-000000000041', 'e1780000-0000-4000-8000-000000000001', 'e1780000-0000-4000-8000-000000000053', 2, 1, 'x')$$) = '23505',
	'one message per number inside a chat'
);
SELECT pg_temp.assert_true(
	pg_temp.sqlstate_of($$INSERT INTO public.chat_saved_texts (session_id, user_id, message_id, ordinal, char_count, content_sha256, label_kind)
		VALUES ('e1780000-0000-4000-8000-000000000041', 'e1780000-0000-4000-8000-000000000001', 'e1780000-0000-4000-8000-000000000053', 3, 1, 'x', 'poem')$$) = '23514',
	'label_kind is one of the listed kinds'
);
SELECT pg_temp.assert_true(
	pg_temp.sqlstate_of($$INSERT INTO public.chat_saved_texts (session_id, user_id, message_id, ordinal, char_count, content_sha256, parts)
		VALUES ('e1780000-0000-4000-8000-000000000041', 'e1780000-0000-4000-8000-000000000001', 'e1780000-0000-4000-8000-000000000053', 3, 1, 'x', '{}'::jsonb)$$) = '23514',
	'parts is a list'
);

-- Save to project: a new row has no document; the server endpoint sets one; deleting that
-- document clears the column and keeps the row.
SELECT pg_temp.assert_true(
	(SELECT count(*) FROM public.chat_saved_texts WHERE saved_document_id IS NOT NULL) = 0,
	'a new saved text has no saved document'
);
INSERT INTO public.onto_documents (id, project_id, title, type_key, created_by) VALUES
	('e1780000-0000-4000-8000-000000000061', 'e1780000-0000-4000-8000-000000000021', 'Field notes', 'document.default', 'e1780000-0000-4000-8000-000000000011');
-- The rehearsal's service_role lacks production's BYPASSRLS, so the write runs as the local
-- superuser and the service role's grant is checked on its own.
SELECT pg_temp.assert_true(
	has_table_privilege('service_role', 'public.chat_saved_texts', 'UPDATE'),
	'the server can update saved texts'
);
UPDATE public.chat_saved_texts SET saved_document_id = 'e1780000-0000-4000-8000-000000000061'
	WHERE message_id = 'e1780000-0000-4000-8000-000000000051';
SELECT pg_temp.assert_true(
	(SELECT saved_document_id = 'e1780000-0000-4000-8000-000000000061' FROM public.chat_saved_texts WHERE message_id = 'e1780000-0000-4000-8000-000000000051'),
	'the server can record the saved document'
);
DELETE FROM public.onto_documents WHERE id = 'e1780000-0000-4000-8000-000000000061';
SELECT pg_temp.assert_true(
	(SELECT saved_document_id IS NULL FROM public.chat_saved_texts WHERE message_id = 'e1780000-0000-4000-8000-000000000051'),
	'deleting the saved document clears saved_document_id and keeps the saved text'
);

-- ---------------------------------------------------------------------------
-- Reads
-- ---------------------------------------------------------------------------

SELECT set_config('request.jwt.claims', jsonb_build_object('sub', 'e1780000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert_true(
	(SELECT count(*) FROM public.chat_saved_texts) = 2
		AND (SELECT array_agg(ordinal ORDER BY ordinal) FROM public.chat_saved_texts
			WHERE session_id = 'e1780000-0000-4000-8000-000000000041') = ARRAY[1, 2],
	'the owner sees their own saved texts, in order'
);
RESET ROLE;

SELECT set_config('request.jwt.claims', jsonb_build_object('sub', 'e1780000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert_true(
	NOT EXISTS (SELECT 1 FROM public.chat_saved_texts WHERE user_id = 'e1780000-0000-4000-8000-000000000001')
		AND (SELECT count(*) FROM public.chat_saved_texts) = 1,
	'a second signed-in user sees none of the owner''s saved texts'
);
RESET ROLE;

SELECT set_config('request.jwt.claims', '', true);
SET LOCAL ROLE anon;
SELECT pg_temp.assert_true(
	pg_temp.sqlstate_of('SELECT 1 FROM public.chat_saved_texts') = '42501',
	'a logged-out caller cannot read saved texts'
);
RESET ROLE;

-- ---------------------------------------------------------------------------
-- Deletion
-- ---------------------------------------------------------------------------

-- Deleting just the message removes its saved text and leaves the other one.
DELETE FROM public.chat_messages WHERE id = 'e1780000-0000-4000-8000-000000000052';
SELECT pg_temp.assert_true(
	NOT EXISTS (SELECT 1 FROM public.chat_saved_texts WHERE message_id = 'e1780000-0000-4000-8000-000000000052')
		AND EXISTS (SELECT 1 FROM public.chat_saved_texts WHERE message_id = 'e1780000-0000-4000-8000-000000000051'),
	'deleting a message removes its saved text only'
);

-- O's second chat gets its own numbering.
SELECT ordinal FROM public.save_chat_saved_text_v1(
	'e1780000-0000-4000-8000-000000000054', 'e1780000-0000-4000-8000-000000000001', 2400, '[]'::jsonb);
SELECT pg_temp.assert_true(
	(SELECT ordinal = 1 FROM public.chat_saved_texts WHERE message_id = 'e1780000-0000-4000-8000-000000000054'),
	'the other chat starts at 1'
);

-- Deleting the chat the way the app does (delete_my_chat_session) removes its saved texts.
SELECT pg_temp.assert_true(
	pg_temp.delete_chat_as('e1780000-0000-4000-8000-000000000001', 'e1780000-0000-4000-8000-000000000042') = 'ok',
	'delete_my_chat_session deletes a chat with a saved text'
);
SELECT pg_temp.assert_true(
	NOT EXISTS (SELECT 1 FROM public.chat_sessions WHERE id = 'e1780000-0000-4000-8000-000000000042')
		AND NOT EXISTS (SELECT 1 FROM public.chat_saved_texts WHERE session_id = 'e1780000-0000-4000-8000-000000000042'),
	'delete_my_chat_session removes the chat''s saved texts'
);

-- A plain chat delete cascades too.
DELETE FROM public.chat_sessions WHERE id = 'e1780000-0000-4000-8000-000000000041';
SELECT pg_temp.assert_true(
	NOT EXISTS (SELECT 1 FROM public.chat_saved_texts WHERE session_id = 'e1780000-0000-4000-8000-000000000041'),
	'deleting the chat removes its saved texts'
);
SELECT pg_temp.assert_true(
	(SELECT count(*) FROM public.chat_saved_texts) = 1,
	'the other user''s saved text is untouched'
);

ROLLBACK;
