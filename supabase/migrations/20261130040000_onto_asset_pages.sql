-- supabase/migrations/20261130040000_onto_asset_pages.sql
--
-- Pages of a PDF kept as a project file (onto_assets.kind = 'pdf').
--
-- The worker reads a PDF once at upload: each page's text, whether the page carries a
-- picture, chart or scan a text reader cannot see, and a JPEG of the page. A picture page
-- is read by a vision model the first time the agent or a person opens it, and the result
-- is saved here so it is paid for once.
--
-- No project_id column: a page belongs to its file, and the file's project decides who can
-- read it. Only the service role writes.

CREATE TABLE IF NOT EXISTS public.onto_asset_pages (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	asset_id uuid NOT NULL REFERENCES public.onto_assets(id) ON DELETE CASCADE,
	page_number integer NOT NULL CHECK (page_number >= 1),
	text text NOT NULL DEFAULT '',
	picture_kind text NOT NULL DEFAULT 'none'
		CHECK (picture_kind IN ('none', 'image', 'drawing', 'scan')),
	picture_status text NOT NULL DEFAULT 'none'
		CHECK (picture_status IN ('none', 'unread', 'reading', 'read', 'failed')),
	picture_text text,
	picture_model text,
	picture_error text,
	picture_claimed_at timestamptz,
	picture_read_at timestamptz,
	image_path text,
	image_width integer,
	image_height integer,
	search_vector tsvector,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	CONSTRAINT onto_asset_pages_asset_page_key UNIQUE (asset_id, page_number)
);

CREATE INDEX IF NOT EXISTS idx_onto_asset_pages_search_vector
	ON public.onto_asset_pages USING gin (search_vector);

CREATE OR REPLACE FUNCTION public.set_onto_asset_pages_search_vector()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
	NEW.search_vector := to_tsvector(
		'english',
		concat_ws(' ', coalesce(NEW.text, ''), coalesce(NEW.picture_text, ''))
	);
	RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_onto_asset_pages_search_vector() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_onto_asset_pages_search_vector ON public.onto_asset_pages;
CREATE TRIGGER trg_onto_asset_pages_search_vector
	BEFORE INSERT OR UPDATE OF text, picture_text
	ON public.onto_asset_pages
	FOR EACH ROW
	EXECUTE FUNCTION public.set_onto_asset_pages_search_vector();

DROP TRIGGER IF EXISTS trg_onto_asset_pages_updated_at ON public.onto_asset_pages;
CREATE TRIGGER trg_onto_asset_pages_updated_at
	BEFORE UPDATE ON public.onto_asset_pages
	FOR EACH ROW
	EXECUTE FUNCTION set_updated_at();

ALTER TABLE public.onto_asset_pages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS onto_asset_pages_select_read ON public.onto_asset_pages;
CREATE POLICY onto_asset_pages_select_read
	ON public.onto_asset_pages FOR SELECT
	USING (
		EXISTS (
			SELECT 1
			FROM public.onto_assets a
			WHERE a.id = onto_asset_pages.asset_id
				AND a.deleted_at IS NULL
				AND current_actor_has_project_access(a.project_id, 'read')
		)
	);

REVOKE ALL ON TABLE public.onto_asset_pages FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.onto_asset_pages TO authenticated;
GRANT ALL ON TABLE public.onto_asset_pages TO service_role;
