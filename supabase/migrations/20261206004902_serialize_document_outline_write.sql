BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE FUNCTION public.onto_document_refresh_outline(
	p_document_id uuid,
	p_content_hash text,
	p_outline jsonb
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
	v_project_id uuid;
BEGIN
	IF p_content_hash IS NULL OR p_outline->>'content_hash' IS DISTINCT FROM p_content_hash THEN
		RETURN false;
	END IF;

	-- Discover the parent without locking the document. The tree writer takes
	-- the same project lock before it writes a document or bumps its context version.
	SELECT d.project_id INTO v_project_id
	FROM public.onto_documents AS d
	WHERE d.id = p_document_id AND d.deleted_at IS NULL;

	IF NOT public.onto_lock_project_for_write(v_project_id) THEN
		RETURN false;
	END IF;

	UPDATE public.onto_documents AS d
	SET outline = p_outline
	WHERE d.id = p_document_id
		AND d.project_id = v_project_id
		AND d.deleted_at IS NULL
		AND d.content_hash = p_content_hash
		AND d.outline IS DISTINCT FROM p_outline;
	RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.onto_document_refresh_outline(uuid, text, jsonb)
	FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.onto_document_refresh_outline(uuid, text, jsonb)
	TO service_role;
COMMIT;
