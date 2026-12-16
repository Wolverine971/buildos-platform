-- supabase/migrations/20261216120000_onto_artifacts.sql
--
-- Artifacts: interactive pages kept in a project (a status dashboard, a client update, a
-- decision helper). Lean version, 2026-12-16.
--
-- An artifact is not a document. A document is text people edit. An artifact is a small web
-- page: a body of HTML and one script, written by a model against fixed rules, that BuildOS
-- wraps in its own page shell and only ever shows inside a locked frame
-- (packages/shared-agent-ops/src/artifacts/shell.ts). The body is never served as a page of
-- its own from a BuildOS address.
--
-- Naming: the tables are onto_artifacts / onto_artifact_versions. They have nothing to do
-- with chat_turn_input_artifacts (the frozen input of a chat turn).
--
-- 1. public.onto_artifacts: one row per artifact. origin says where it was made:
--    'internal' = written inside BuildOS by its own page writer, 'external' = made elsewhere
--    and saved in (not built yet; the column is here so that needs no table change).
-- 2. public.onto_artifact_versions: every saved version, oldest to newest. A version holds
--    the body, the data the page reads (a frozen copy, kept as json so key order survives)
--    and what was asked for. head_version on the artifact names the current one. No
--    project_id here: a version belongs to its artifact, and the artifact's project decides
--    who can read it.
-- 3. Four functions a signed-in person calls through the web. Each takes the project write
--    lock first (which also proves the caller may write to the project):
--      onto_artifact_save_version    save a chat draft: a new artifact, or the next version.
--                                    Safe to repeat (one version per chat card).
--      onto_artifact_undo_save       take that save back while it is still the newest.
--      onto_artifact_restore_version copy an older version forward as the newest.
--      onto_artifact_set_deleted     remove an artifact from the project, or put it back.
--    There are no insert, update or delete policies: these functions are the only writers.
--
-- People: created_by points at onto_actors with ON DELETE SET NULL, like documents. Deleting a
-- project deletes its artifacts (ON DELETE CASCADE).
-- Combine projects: an artifact stays with the archived source project for now
-- ('leave_behind' below). Moving them is a follow-up to the fold function.
--
-- Rollback:
--   DROP FUNCTION IF EXISTS public.onto_artifact_set_deleted(uuid, boolean);
--   DROP FUNCTION IF EXISTS public.onto_artifact_restore_version(uuid, integer);
--   DROP FUNCTION IF EXISTS public.onto_artifact_undo_save(uuid);
--   DROP FUNCTION IF EXISTS public.onto_artifact_save_version(uuid, uuid, uuid, integer, text, text, text, json, text, text, integer);
--   DROP TABLE IF EXISTS public.onto_artifact_versions;
--   DROP TABLE IF EXISTS public.onto_artifacts;
--   DELETE FROM private.project_fold_table_policy WHERE table_name = 'onto_artifacts';

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Artifacts
-- ---------------------------------------------------------------------------

CREATE TABLE public.onto_artifacts (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	project_id uuid NOT NULL REFERENCES public.onto_projects(id) ON DELETE CASCADE,
	title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
	origin text NOT NULL DEFAULT 'internal' CHECK (origin IN ('internal', 'external')),
	-- Where an external artifact came from (tool name, file name). Empty for internal ones.
	source jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(source) = 'object'),
	head_version integer NOT NULL DEFAULT 1 CHECK (head_version >= 1),
	created_by uuid REFERENCES public.onto_actors(id) ON DELETE SET NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	deleted_at timestamptz
);

CREATE INDEX idx_onto_artifacts_project
	ON public.onto_artifacts (project_id, updated_at DESC)
	WHERE deleted_at IS NULL;
CREATE INDEX idx_onto_artifacts_created_by
	ON public.onto_artifacts (created_by)
	WHERE created_by IS NOT NULL;

CREATE TRIGGER trg_onto_artifacts_updated_at
	BEFORE UPDATE ON public.onto_artifacts
	FOR EACH ROW
	EXECUTE FUNCTION set_updated_at();

ALTER TABLE public.onto_artifacts ENABLE ROW LEVEL SECURITY;

CREATE POLICY onto_artifacts_select_read
	ON public.onto_artifacts FOR SELECT
	USING (deleted_at IS NULL AND current_actor_has_project_access(project_id, 'read'));

REVOKE ALL ON TABLE public.onto_artifacts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.onto_artifacts TO authenticated;
GRANT ALL ON TABLE public.onto_artifacts TO service_role;

COMMENT ON TABLE public.onto_artifacts IS
	'Interactive pages kept in a project. Written only by the onto_artifact_* functions. Not chat_turn_input_artifacts.';

DO $fold$
BEGIN
	IF to_regclass('private.project_fold_table_policy') IS NOT NULL THEN
		INSERT INTO private.project_fold_table_policy (table_schema, table_name, column_name, action, reason)
		VALUES
			('public', 'onto_artifacts', 'project_id', 'leave_behind',
				'Artifacts stay with the archived source project for now; the fold does not move them yet (lean artifacts, 2026-12-16).')
		ON CONFLICT DO NOTHING;
	END IF;
END
$fold$;

-- ---------------------------------------------------------------------------
-- 2. Versions
-- ---------------------------------------------------------------------------

CREATE TABLE public.onto_artifact_versions (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	artifact_id uuid NOT NULL REFERENCES public.onto_artifacts(id) ON DELETE CASCADE,
	number integer NOT NULL CHECK (number >= 1),
	title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
	-- The model-written body (sections and one script). Shown only inside the page shell.
	body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 150000),
	body_hash text NOT NULL CHECK (body_hash ~ '^[0-9a-f]{64}$'),
	-- The data the page reads, frozen when the page was drafted. json, not jsonb: the page
	-- must get the same key order it was drafted and shown with.
	data json NOT NULL DEFAULT '{}'::json
		CHECK (json_typeof(data) = 'object' AND octet_length(data::text) <= 400000),
	data_source text NOT NULL DEFAULT 'none' CHECK (data_source IN ('project', 'none')),
	shell_version integer NOT NULL DEFAULT 1 CHECK (shell_version >= 1),
	-- What was asked for: the brief of a new page, or the change.
	request text CHECK (request IS NULL OR char_length(request) <= 4000),
	change_source text NOT NULL DEFAULT 'chat' CHECK (change_source IN ('chat', 'restore')),
	-- The chat card this version was saved from. One version per card makes a save repeatable.
	source_card_id uuid,
	restore_of_version integer CHECK (restore_of_version IS NULL OR restore_of_version >= 1),
	created_by uuid REFERENCES public.onto_actors(id) ON DELETE SET NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	CONSTRAINT onto_artifact_versions_artifact_number_key UNIQUE (artifact_id, number),
	CONSTRAINT onto_artifact_versions_source_card_key UNIQUE (source_card_id)
);

CREATE INDEX idx_onto_artifact_versions_created_by
	ON public.onto_artifact_versions (created_by)
	WHERE created_by IS NOT NULL;

ALTER TABLE public.onto_artifact_versions ENABLE ROW LEVEL SECURITY;

CREATE POLICY onto_artifact_versions_select_read
	ON public.onto_artifact_versions FOR SELECT
	USING (
		EXISTS (
			SELECT 1
			FROM public.onto_artifacts a
			WHERE a.id = onto_artifact_versions.artifact_id
				AND a.deleted_at IS NULL
				AND current_actor_has_project_access(a.project_id, 'read')
		)
	);

REVOKE ALL ON TABLE public.onto_artifact_versions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.onto_artifact_versions TO authenticated;
GRANT ALL ON TABLE public.onto_artifact_versions TO service_role;

COMMENT ON TABLE public.onto_artifact_versions IS
	'Every saved version of an artifact. onto_artifacts.head_version names the current one.';

-- ---------------------------------------------------------------------------
-- 3. Save a chat draft
-- ---------------------------------------------------------------------------
-- Returns {status, artifact_id, version}. status is one of:
--   saved                 a new artifact (version 1) or the next version of p_artifact_id
--   already_saved         this card was saved before; the same artifact and version come back
--   project_unavailable   the caller cannot write to the project, or it is gone or archived
--   artifact_gone         the artifact to add a version to is deleted or in another project
-- p_base_version is the version the draft was made from. A newer version saved since does not
-- block the save: this becomes the newest and the other stays in the history.

CREATE FUNCTION public.onto_artifact_save_version(
	p_card_id uuid,
	p_project_id uuid,
	p_artifact_id uuid,
	p_base_version integer,
	p_title text,
	p_body text,
	p_body_hash text,
	p_data json,
	p_data_source text,
	p_request text,
	p_shell_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
	v_actor_id uuid;
	v_existing record;
	v_artifact public.onto_artifacts;
	v_artifact_id uuid;
	v_number integer;
	v_archived boolean;
BEGIN
	IF auth.uid() IS NULL THEN
		RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'artifact_save_requires_sign_in';
	END IF;
	IF p_card_id IS NULL OR p_project_id IS NULL
		OR nullif(btrim(p_title), '') IS NULL
		OR nullif(p_body, '') IS NULL
		OR p_body_hash IS NULL
		OR p_data IS NULL
		OR p_data_source IS NULL THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'artifact_save_invalid_arguments';
	END IF;

	-- The project lock comes before any write, and proves the caller may write here.
	IF NOT public.onto_lock_project_for_write(p_project_id) THEN
		RETURN jsonb_build_object('status', 'project_unavailable');
	END IF;
	SELECT (project.archived_at IS NOT NULL OR project.merged_into_project_id IS NOT NULL)
	INTO v_archived
	FROM public.onto_projects AS project
	WHERE project.id = p_project_id;
	IF coalesce(v_archived, true) THEN
		RETURN jsonb_build_object('status', 'project_unavailable');
	END IF;

	SELECT version.artifact_id, version.number, artifact.project_id, artifact.deleted_at
	INTO v_existing
	FROM public.onto_artifact_versions AS version
	JOIN public.onto_artifacts AS artifact ON artifact.id = version.artifact_id
	WHERE version.source_card_id = p_card_id;
	IF FOUND THEN
		-- A card id seen before only counts for the project it was saved in.
		IF v_existing.project_id <> p_project_id OR v_existing.deleted_at IS NOT NULL THEN
			RETURN jsonb_build_object('status', 'artifact_gone');
		END IF;
		RETURN jsonb_build_object(
			'status', 'already_saved',
			'artifact_id', v_existing.artifact_id,
			'version', v_existing.number
		);
	END IF;

	v_actor_id := public.current_actor_id();

	IF p_artifact_id IS NULL THEN
		INSERT INTO public.onto_artifacts (project_id, title, origin, head_version, created_by)
		VALUES (p_project_id, btrim(p_title), 'internal', 1, v_actor_id)
		RETURNING id INTO v_artifact_id;
		v_number := 1;
	ELSE
		SELECT * INTO v_artifact
		FROM public.onto_artifacts AS artifact
		WHERE artifact.id = p_artifact_id
		FOR UPDATE;
		IF NOT FOUND OR v_artifact.deleted_at IS NOT NULL OR v_artifact.project_id <> p_project_id THEN
			RETURN jsonb_build_object('status', 'artifact_gone');
		END IF;
		v_artifact_id := v_artifact.id;
		v_number := v_artifact.head_version + 1;
		UPDATE public.onto_artifacts AS artifact
		SET head_version = v_number, title = btrim(p_title)
		WHERE artifact.id = v_artifact_id;
	END IF;

	INSERT INTO public.onto_artifact_versions (
		artifact_id, number, title, body, body_hash, data, data_source, shell_version,
		request, change_source, source_card_id, created_by
	)
	VALUES (
		v_artifact_id, v_number, btrim(p_title), p_body, p_body_hash, p_data, p_data_source,
		coalesce(p_shell_version, 1), nullif(btrim(coalesce(p_request, '')), ''), 'chat',
		p_card_id, v_actor_id
	);

	RETURN jsonb_build_object('status', 'saved', 'artifact_id', v_artifact_id, 'version', v_number);
END;
$function$;

REVOKE ALL ON FUNCTION public.onto_artifact_save_version(uuid, uuid, uuid, integer, text, text, text, json, text, text, integer)
	FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.onto_artifact_save_version(uuid, uuid, uuid, integer, text, text, text, json, text, text, integer)
	TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Undo that save
-- ---------------------------------------------------------------------------
-- Returns {status, artifact_id, version, removed}. status is one of:
--   undone                version 1 removes the whole artifact; a later version removes only
--                         itself and the one before becomes current again
--   not_newest            a newer version was saved since; nothing changed
--   not_found             nothing was saved from this card (or it is already undone)
--   project_unavailable   the caller cannot write to the project

CREATE FUNCTION public.onto_artifact_undo_save(p_card_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
	v_project_id uuid;
	v_artifact_id uuid;
	v_number integer;
	v_head integer;
	v_previous_title text;
BEGIN
	IF auth.uid() IS NULL THEN
		RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'artifact_undo_requires_sign_in';
	END IF;
	IF p_card_id IS NULL THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'artifact_undo_invalid_arguments';
	END IF;

	SELECT artifact.project_id INTO v_project_id
	FROM public.onto_artifact_versions AS version
	JOIN public.onto_artifacts AS artifact ON artifact.id = version.artifact_id
	WHERE version.source_card_id = p_card_id;
	IF NOT FOUND THEN
		RETURN jsonb_build_object('status', 'not_found');
	END IF;
	IF NOT public.onto_lock_project_for_write(v_project_id) THEN
		RETURN jsonb_build_object('status', 'project_unavailable');
	END IF;

	-- Read again under the lock: the row may have moved on while we waited.
	SELECT version.artifact_id, version.number, artifact.head_version
	INTO v_artifact_id, v_number, v_head
	FROM public.onto_artifact_versions AS version
	JOIN public.onto_artifacts AS artifact ON artifact.id = version.artifact_id
	WHERE version.source_card_id = p_card_id
	FOR UPDATE OF artifact;
	IF NOT FOUND THEN
		RETURN jsonb_build_object('status', 'not_found');
	END IF;
	IF v_number <> v_head THEN
		RETURN jsonb_build_object(
			'status', 'not_newest', 'artifact_id', v_artifact_id, 'version', v_number
		);
	END IF;

	IF v_number = 1 THEN
		DELETE FROM public.onto_artifacts AS artifact WHERE artifact.id = v_artifact_id;
		RETURN jsonb_build_object(
			'status', 'undone', 'artifact_id', v_artifact_id, 'version', v_number,
			'removed', 'artifact'
		);
	END IF;

	DELETE FROM public.onto_artifact_versions AS version
	WHERE version.artifact_id = v_artifact_id AND version.number = v_number;
	SELECT version.number, version.title INTO v_head, v_previous_title
	FROM public.onto_artifact_versions AS version
	WHERE version.artifact_id = v_artifact_id
	ORDER BY version.number DESC
	LIMIT 1;
	UPDATE public.onto_artifacts AS artifact
	SET head_version = v_head, title = v_previous_title
	WHERE artifact.id = v_artifact_id;

	RETURN jsonb_build_object(
		'status', 'undone', 'artifact_id', v_artifact_id, 'version', v_number,
		'removed', 'version'
	);
END;
$function$;

REVOKE ALL ON FUNCTION public.onto_artifact_undo_save(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.onto_artifact_undo_save(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Bring an older version back
-- ---------------------------------------------------------------------------
-- Nothing is overwritten: the older version is copied forward as the newest.
-- Returns {status, artifact_id, version}: restored | already_current | not_found |
-- project_unavailable.

CREATE FUNCTION public.onto_artifact_restore_version(p_artifact_id uuid, p_version integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
	v_project_id uuid;
	v_artifact public.onto_artifacts;
	v_source public.onto_artifact_versions;
	v_number integer;
BEGIN
	IF auth.uid() IS NULL THEN
		RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'artifact_restore_requires_sign_in';
	END IF;
	IF p_artifact_id IS NULL OR p_version IS NULL OR p_version < 1 THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'artifact_restore_invalid_arguments';
	END IF;

	SELECT artifact.project_id INTO v_project_id
	FROM public.onto_artifacts AS artifact
	WHERE artifact.id = p_artifact_id AND artifact.deleted_at IS NULL;
	IF NOT FOUND THEN
		RETURN jsonb_build_object('status', 'not_found');
	END IF;
	IF NOT public.onto_lock_project_for_write(v_project_id) THEN
		RETURN jsonb_build_object('status', 'project_unavailable');
	END IF;

	SELECT * INTO v_artifact
	FROM public.onto_artifacts AS artifact
	WHERE artifact.id = p_artifact_id AND artifact.deleted_at IS NULL
	FOR UPDATE;
	IF NOT FOUND THEN
		RETURN jsonb_build_object('status', 'not_found');
	END IF;
	IF v_artifact.head_version = p_version THEN
		RETURN jsonb_build_object(
			'status', 'already_current', 'artifact_id', p_artifact_id, 'version', p_version
		);
	END IF;
	SELECT * INTO v_source
	FROM public.onto_artifact_versions AS version
	WHERE version.artifact_id = p_artifact_id AND version.number = p_version;
	IF NOT FOUND THEN
		RETURN jsonb_build_object('status', 'not_found');
	END IF;

	v_number := v_artifact.head_version + 1;
	UPDATE public.onto_artifacts AS artifact
	SET head_version = v_number, title = v_source.title
	WHERE artifact.id = p_artifact_id;
	INSERT INTO public.onto_artifact_versions (
		artifact_id, number, title, body, body_hash, data, data_source, shell_version,
		request, change_source, restore_of_version, created_by
	)
	VALUES (
		p_artifact_id, v_number, v_source.title, v_source.body, v_source.body_hash, v_source.data,
		v_source.data_source, v_source.shell_version, v_source.request, 'restore', p_version,
		public.current_actor_id()
	);

	RETURN jsonb_build_object('status', 'restored', 'artifact_id', p_artifact_id, 'version', v_number);
END;
$function$;

REVOKE ALL ON FUNCTION public.onto_artifact_restore_version(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.onto_artifact_restore_version(uuid, integer) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Remove from the project, or put back
-- ---------------------------------------------------------------------------
-- A removed artifact keeps its versions; nobody can read it until it is put back.
-- Returns {status, artifact_id}: deleted | restored | not_found | project_unavailable.

CREATE FUNCTION public.onto_artifact_set_deleted(p_artifact_id uuid, p_deleted boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
	v_project_id uuid;
BEGIN
	IF auth.uid() IS NULL THEN
		RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'artifact_delete_requires_sign_in';
	END IF;
	IF p_artifact_id IS NULL OR p_deleted IS NULL THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'artifact_delete_invalid_arguments';
	END IF;

	SELECT artifact.project_id INTO v_project_id
	FROM public.onto_artifacts AS artifact
	WHERE artifact.id = p_artifact_id;
	IF NOT FOUND THEN
		RETURN jsonb_build_object('status', 'not_found');
	END IF;
	IF NOT public.onto_lock_project_for_write(v_project_id) THEN
		RETURN jsonb_build_object('status', 'project_unavailable');
	END IF;

	UPDATE public.onto_artifacts AS artifact
	SET deleted_at = CASE WHEN p_deleted THEN coalesce(artifact.deleted_at, now()) ELSE NULL END
	WHERE artifact.id = p_artifact_id;

	RETURN jsonb_build_object(
		'status', CASE WHEN p_deleted THEN 'deleted' ELSE 'restored' END,
		'artifact_id', p_artifact_id
	);
END;
$function$;

REVOKE ALL ON FUNCTION public.onto_artifact_set_deleted(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.onto_artifact_set_deleted(uuid, boolean) TO authenticated, service_role;

COMMIT;
