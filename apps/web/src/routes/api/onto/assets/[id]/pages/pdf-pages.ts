// apps/web/src/routes/api/onto/assets/[id]/pages/pdf-pages.ts
//
// Shared by the page routes of a PDF kept as a project file: what the browser is told
// about the file and about one page. Storage paths never leave the server.
import type { Database } from '@buildos/shared-types';
import type { PdfFileView, PdfPageView } from '$lib/types/pdf-file';

type PageRow = Database['public']['Tables']['onto_asset_pages']['Row'];

export const PDF_PAGE_LIST_SELECT =
	'page_number, picture_kind, picture_status, picture_text, picture_error, image_width, image_height';

export function pdfFileView(asset: Record<string, any>): PdfFileView {
	const pdf =
		asset.extraction_metadata && typeof asset.extraction_metadata === 'object'
			? ((asset.extraction_metadata as Record<string, any>).pdf ?? {})
			: {};
	const count = (value: unknown) =>
		typeof value === 'number' && Number.isFinite(value) ? value : null;
	return {
		id: String(asset.id),
		project_id: String(asset.project_id),
		name: String(asset.caption?.trim() || asset.original_filename || 'PDF'),
		status: String(asset.ocr_status ?? 'pending'),
		error: typeof asset.ocr_error === 'string' ? asset.ocr_error : null,
		page_count: count(pdf.page_count),
		pages_read: count(pdf.pages_read),
		picture_pages: count(pdf.picture_pages),
		title: typeof pdf.title === 'string' ? pdf.title : null,
		outline: (Array.isArray(pdf.outline) ? pdf.outline : [])
			.filter((entry: any) => entry && typeof entry.title === 'string')
			.map((entry: any) => ({
				title: String(entry.title),
				page: count(entry.page),
				depth: count(entry.depth) ?? 0
			}))
	};
}

export function pdfPageView(row: Partial<PageRow>, includeText: boolean): PdfPageView {
	return {
		page_number: Number(row.page_number),
		picture_kind: String(row.picture_kind ?? 'none'),
		picture_status: String(row.picture_status ?? 'none'),
		picture_text: row.picture_text ?? null,
		picture_error: row.picture_error ?? null,
		image_width: row.image_width ?? null,
		image_height: row.image_height ?? null,
		...(includeText ? { text: row.text ?? '' } : {})
	};
}

/** A page number from the URL, or null when it is not a whole number from 1 up. */
export function parsePageNumber(value: string | undefined): number | null {
	if (!value || !/^\d{1,5}$/.test(value)) return null;
	const page = Number(value);
	return page >= 1 ? page : null;
}
