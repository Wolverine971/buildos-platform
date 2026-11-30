// apps/web/src/lib/types/pdf-file.ts
//
// What the browser is told about a PDF kept as a project file and about each of its
// pages (GET /api/onto/assets/[id]/pages). Storage paths never leave the server.

export type PdfFileView = {
	id: string;
	project_id: string;
	name: string;
	/** pending | processing | complete | failed | skipped: the worker's read of the file. */
	status: string;
	error: string | null;
	page_count: number | null;
	pages_read: number | null;
	picture_pages: number | null;
	title: string | null;
	outline: Array<{ title: string; page: number | null; depth: number }>;
};

export type PdfPageView = {
	page_number: number;
	/** none | image | drawing | scan */
	picture_kind: string;
	/** none | unread | reading | read | failed */
	picture_status: string;
	picture_text: string | null;
	picture_error: string | null;
	image_width: number | null;
	image_height: number | null;
	text?: string;
};

/** POST /api/onto/assets/[id]/pages/[page]/read: the vision read of one page's picture. */
export type PdfPagePictureRead =
	| { pageNumber: number; status: 'read'; text: string; fresh: boolean }
	| { pageNumber: number; status: 'none' }
	| { pageNumber: number; status: 'busy' }
	| { pageNumber: number; status: 'failed'; error: string };
