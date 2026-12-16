-- supabase/migrations/20261215210100_chat_saved_texts.sql
--
-- Tasker 178 (a long paste stays readable for the whole chat), part 2 of 2.
-- Spec: tasker/178-long-paste-saved-for-chat.md, sections 2 and 8.
--
-- A long user message (pasted text, typed text, or attached file text) becomes a "saved text"
-- that later messages in the same chat can read back. The text itself stays in
-- chat_messages.content and is never copied here. A row holds a pointer to the message, a short
-- number inside the chat (S1, S2), a part list, and a label a background job writes later.
--
-- 1. public.chat_saved_texts: one row per saved message. Only the owner can read their rows.
--    Writes are server-only (no insert, update or delete policy). When the person taps
--    "Save to project", a server endpoint copies the text into a normal project document and
--    records it in saved_document_id, so a second tap or a reload does not make a second copy.
--    Deleting that document clears the column and keeps the row.
-- 2. public.save_chat_saved_text_v1(): server-only. Saves one message, safe to repeat, and
--    hands out the next number inside the chat under a per-chat lock.
--
-- Deleting the chat or the message removes the row (ON DELETE CASCADE from both), so
-- delete_my_chat_session and the account purge need no change.
-- The rule "1,500 characters or more" lives in code only
-- (CHAT_SAVED_TEXT_MIN_CHARS in packages/shared-types/src/chat-saved-text.ts).
--
-- Rollback:
--   DROP FUNCTION IF EXISTS public.save_chat_saved_text_v1(uuid, uuid, integer, jsonb, text, text[], uuid);
--   DROP TABLE IF EXISTS public.chat_saved_texts;
--   (the queue_type value from 20261215210000 stays.)

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Saved texts
-- ---------------------------------------------------------------------------

CREATE TABLE public.chat_saved_texts (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	created_at timestamptz NOT NULL DEFAULT now(),
	session_id uuid NOT NULL REFERENCES public.chat_sessions(id) ON DELETE CASCADE,
	user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
	-- The text is read from this message. It is not copied.
	message_id uuid NOT NULL UNIQUE REFERENCES public.chat_messages(id) ON DELETE CASCADE,
	-- 1, 2, 3 within one chat. The model sees it as S1, S2, S3.
	ordinal integer NOT NULL CHECK (ordinal > 0),
	source_kind text NOT NULL DEFAULT 'pasted_text'
		CHECK (source_kind IN ('pasted_text', 'attached_file')),
	file_names text[] NOT NULL DEFAULT '{}',
	-- A saved PDF the message came from. Stored only when the user can read it.
	asset_id uuid REFERENCES public.onto_assets(id) ON DELETE SET NULL,
	char_count integer NOT NULL CHECK (char_count >= 0),
	-- Hex sha256 of chat_messages.content at save time, so a reader can tell the text changed.
	content_sha256 text NOT NULL,
	-- [{ n, start, end, title }]: numbered parts, as JavaScript string offsets into the message.
	parts jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(parts) = 'array'),
	-- Written by the label_chat_saved_text job.
	label text CHECK (char_length(label) <= 80),
	contains text CHECK (char_length(contains) <= 240),
	label_kind text CHECK (
		label_kind IN ('notes', 'draft', 'instructions', 'reference', 'data', 'transcript', 'other')
	),
	label_status text NOT NULL DEFAULT 'pending'
		CHECK (label_status IN ('pending', 'labelled', 'failed')),
	labelled_at timestamptz,
	-- Set when the person taps Save to project: the document the text was copied into.
	saved_document_id uuid REFERENCES public.onto_documents(id) ON DELETE SET NULL,
	CONSTRAINT chat_saved_texts_session_ordinal_key UNIQUE (session_id, ordinal)
);

COMMENT ON TABLE public.chat_saved_texts IS
	'Long user messages kept readable for their whole chat (tasker 178). A pointer to chat_messages, a number inside the chat (S1, S2), a part list and a label. The text itself stays in chat_messages.content. saved_document_id is the project document a Save to project tap copied it into. Private to the chat owner; writes are server-only.';

-- The (session_id, ordinal) unique constraint serves "all saved texts of one chat, in order".
-- These three serve the user, asset and document foreign keys on delete.
CREATE INDEX chat_saved_texts_user_id_idx ON public.chat_saved_texts (user_id);
CREATE INDEX chat_saved_texts_asset_id_idx ON public.chat_saved_texts (asset_id)
	WHERE asset_id IS NOT NULL;
CREATE INDEX chat_saved_texts_saved_document_id_idx ON public.chat_saved_texts (saved_document_id)
	WHERE saved_document_id IS NOT NULL;

ALTER TABLE public.chat_saved_texts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chat_saved_texts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.chat_saved_texts TO authenticated;
GRANT ALL ON public.chat_saved_texts TO service_role;
CREATE POLICY chat_saved_texts_owner_read ON public.chat_saved_texts
	FOR SELECT TO authenticated USING ((SELECT auth.uid()) = user_id);

-- ---------------------------------------------------------------------------
-- 2. Save one message
-- ---------------------------------------------------------------------------

-- Server-only. The caller passes the signed-in user's id. Returns the row for the message,
-- unchanged when it already exists.
CREATE FUNCTION public.save_chat_saved_text_v1(
	p_message_id uuid,
	p_user_id uuid,
	p_char_count integer,
	p_parts jsonb,
	p_source_kind text DEFAULT 'pasted_text',
	p_file_names text[] DEFAULT '{}',
	p_asset_id uuid DEFAULT NULL
)
RETURNS public.chat_saved_texts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
	v_row public.chat_saved_texts;
	v_session_id uuid;
	v_message_user_id uuid;
	v_session_user_id uuid;
	v_role text;
	v_content text;
	v_actor_id uuid;
	v_asset_id uuid;
	v_ordinal integer;
BEGIN
	IF p_message_id IS NULL OR p_user_id IS NULL THEN
		RAISE EXCEPTION USING
			ERRCODE = '22004',
			MESSAGE = 'chat_saved_text_requires_message_and_user';
	END IF;

	SELECT m.session_id, m.user_id, m.role, m.content, s.user_id
	INTO v_session_id, v_message_user_id, v_role, v_content, v_session_user_id
	FROM public.chat_messages AS m
	JOIN public.chat_sessions AS s ON s.id = m.session_id
	WHERE m.id = p_message_id;

	IF NOT FOUND THEN
		RAISE EXCEPTION USING
			ERRCODE = 'P0002',
			MESSAGE = 'chat_saved_text_message_not_found',
			DETAIL = 'No chat message has this id.';
	END IF;
	IF v_message_user_id IS DISTINCT FROM p_user_id
		OR v_session_user_id IS DISTINCT FROM p_user_id THEN
		RAISE EXCEPTION USING
			ERRCODE = '42501',
			MESSAGE = 'chat_saved_text_message_not_owned',
			DETAIL = 'Only a message from your own chat can be saved.';
	END IF;
	IF v_role IS DISTINCT FROM 'user' THEN
		RAISE EXCEPTION USING
			ERRCODE = '22023',
			MESSAGE = 'chat_saved_text_not_user_message',
			DETAIL = 'Only a message the person wrote can be saved.';
	END IF;

	SELECT * INTO v_row FROM public.chat_saved_texts AS t WHERE t.message_id = p_message_id;
	IF FOUND THEN
		RETURN v_row;
	END IF;

	-- One numbering at a time per chat. Re-check after the lock: a call that raced this one
	-- may have saved the same message while this one waited.
	PERFORM pg_catalog.pg_advisory_xact_lock(
		pg_catalog.hashtextextended('chat-saved-text:' || v_session_id::text, 0)
	);
	SELECT * INTO v_row FROM public.chat_saved_texts AS t WHERE t.message_id = p_message_id;
	IF FOUND THEN
		RETURN v_row;
	END IF;

	-- The asset id comes from the browser. Keep it only when it is a live asset the user
	-- created or sits in a project the user owns or is an active member of. Otherwise NULL.
	IF p_asset_id IS NOT NULL THEN
		SELECT a.id INTO v_actor_id FROM public.onto_actors AS a WHERE a.user_id = p_user_id;
		IF v_actor_id IS NOT NULL THEN
			SELECT asset.id INTO v_asset_id
			FROM public.onto_assets AS asset
			WHERE asset.id = p_asset_id
				AND asset.deleted_at IS NULL
				AND (
					asset.created_by = v_actor_id
					OR public.actor_has_project_member_access(v_actor_id, asset.project_id, 'read')
				);
		END IF;
	END IF;

	SELECT coalesce(max(t.ordinal), 0) + 1 INTO v_ordinal
	FROM public.chat_saved_texts AS t
	WHERE t.session_id = v_session_id;

	INSERT INTO public.chat_saved_texts (
		session_id,
		user_id,
		message_id,
		ordinal,
		source_kind,
		file_names,
		asset_id,
		char_count,
		content_sha256,
		parts
	)
	VALUES (
		v_session_id,
		p_user_id,
		p_message_id,
		v_ordinal,
		coalesce(p_source_kind, 'pasted_text'),
		coalesce(p_file_names, '{}'::text[]),
		v_asset_id,
		p_char_count,
		pg_catalog.encode(
			pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')),
			'hex'
		),
		coalesce(p_parts, '[]'::jsonb)
	)
	RETURNING * INTO v_row;

	RETURN v_row;
END;
$$;

COMMENT ON FUNCTION public.save_chat_saved_text_v1(uuid, uuid, integer, jsonb, text, text[], uuid) IS
	'Server-only (tasker 178). Saves one long user message as a saved text of its chat and returns the row. Safe to repeat: a message already saved returns its row unchanged. Refuses a missing message, another user''s message, and a message the person did not write. An asset the user cannot read is stored as NULL.';

REVOKE ALL ON FUNCTION public.save_chat_saved_text_v1(uuid, uuid, integer, jsonb, text, text[], uuid)
	FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_chat_saved_text_v1(uuid, uuid, integer, jsonb, text, text[], uuid)
	TO service_role;

COMMIT;
