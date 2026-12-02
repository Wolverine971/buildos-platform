// apps/worker/src/workers/assets/pdfAssetWorker.ts
//
// What happens to a PDF kept as a project file (onto_assets.kind = 'pdf') after upload.
// Free: no model is called here.
//
//   1. Read every page's text and work out which pages carry a picture, chart or scan.
//   2. Save a JPEG of every page next to the original, for the page reader and for the
//      vision model that reads a picture page the first time someone opens it.
//   3. Save one onto_asset_pages row per page.
//   4. Put the whole text and a plain summary on the file itself, so project search and
//      the agent's file search find it the way they find an image's OCR text.
//
// Running it again (the "re-read" action) keeps any picture reading already paid for.

import { type Database, type Json, buildAssetOcrCompleteUpdate } from '@buildos/shared-types';
import { isCanonicalAssetStorageLocation } from '@buildos/supabase-client';
import { PermanentQueueError } from '../../lib/queueErrors';
import {
	PdfUnreadableError,
	readPdf as defaultReadPdf,
	renderPdfPages as defaultRenderPdfPages,
	type PdfPageRead,
	type PdfRead
} from './pdfReader';

export const PDF_READER_MODEL = 'pdf.js';
/** The cap the image OCR path already puts on a file's searchable text. */
const ASSET_TEXT_MAX_CHARS = 100_000;
const ASSET_SUMMARY_MAX_CHARS = 1000;
const OUTLINE_MAX_ENTRIES = 100;
const PAGE_ROW_BATCH = 50;

type AssetRow = Pick<
	Database['public']['Tables']['onto_assets']['Row'],
	| 'id'
	| 'project_id'
	| 'storage_bucket'
	| 'storage_path'
	| 'original_filename'
	| 'ocr_version'
	| 'extraction_metadata'
>;

type PageInsert = Database['public']['Tables']['onto_asset_pages']['Insert'];

/** The slice of the Supabase service client this job uses. */
export type PdfAssetDb = {
	from(table: string): any;
	storage: { from(bucket: string): any };
};

export type PdfAssetResult = {
	superseded?: boolean;
	pageCount: number;
	pagesRead: number;
	picturePages: number;
	textLength: number;
};

/** Postgres text cannot hold a NUL, and PDFs sometimes carry them. */
function clean(text: string): string {
	return text.includes('\u0000') ? text.replaceAll('\u0000', '') : text;
}

export function pdfPageImagePath(asset: Pick<AssetRow, 'project_id' | 'id'>, pageNumber: number) {
	return `projects/${asset.project_id}/assets/${asset.id}/pages/${String(pageNumber).padStart(4, '0')}.jpg`;
}

/** One plain sentence or two about the file, built from the file itself. */
export function summarizePdf(read: PdfRead, filename: string | null): string {
	const name = read.title || filename || 'PDF';
	const picturePages = read.pages.filter((page) => page.pictureKind !== 'none').length;
	const parts = [`${name}: ${read.pageCount}-page PDF.`];
	if (picturePages > 0) {
		parts.push(
			`${picturePages} ${picturePages === 1 ? 'page has' : 'pages have'} charts, pictures or scans.`
		);
	}
	if (read.pages.length < read.pageCount) {
		parts.push(`Only the first ${read.pages.length} pages were read.`);
	}
	const sections = read.outline.filter((entry) => entry.depth === 0).map((entry) => entry.title);
	if (sections.length > 0) parts.push(`Sections: ${sections.join('; ')}.`);
	const summary = parts.join(' ');
	return summary.length <= ASSET_SUMMARY_MAX_CHARS
		? summary
		: `${summary.slice(0, ASSET_SUMMARY_MAX_CHARS - 3)}...`;
}

/** The file's searchable text: each page under a "Page N" line, whole pages only. */
export function joinPdfText(pages: PdfPageRead[]): string {
	let out = '';
	for (const page of pages) {
		if (!page.text) continue;
		const block = `${out ? '\n\n' : ''}Page ${page.pageNumber}\n${page.text}`;
		if (out.length + block.length > ASSET_TEXT_MAX_CHARS) break;
		out += block;
	}
	return out;
}

export async function processPdfAsset(input: {
	db: PdfAssetDb;
	asset: AssetRow;
	startedAt?: number;
	readPdf?: typeof defaultReadPdf;
	renderPdfPages?: typeof defaultRenderPdfPages;
}): Promise<PdfAssetResult> {
	const { db, asset } = input;
	const readPdf = input.readPdf ?? defaultReadPdf;
	const renderPdfPages = input.renderPdfPages ?? defaultRenderPdfPages;
	const startedAt = input.startedAt ?? Date.now();

	if (!isCanonicalAssetStorageLocation(asset)) {
		throw new PermanentQueueError('asset_pdf_bad_path', 'Asset storage location is not valid');
	}
	const bucket = db.storage.from(asset.storage_bucket);
	const { data: file, error: downloadError } = await bucket.download(asset.storage_path);
	if (downloadError || !file) {
		throw new Error(`Could not download the PDF: ${downloadError?.message ?? 'no file'}`);
	}
	const bytes = new Uint8Array(await (file as Blob).arrayBuffer());

	let read: PdfRead;
	try {
		read = await readPdf(bytes);
	} catch (error) {
		if (error instanceof PdfUnreadableError) {
			throw new PermanentQueueError(`asset_pdf_${error.reason}`, error.message);
		}
		throw error;
	}

	// A picture reading already paid for survives a re-read.
	const { data: existingRows, error: existingError } = await db
		.from('onto_asset_pages')
		.select('page_number, picture_status, picture_text, picture_model, picture_read_at')
		.eq('asset_id', asset.id)
		.eq('picture_status', 'read');
	if (existingError) throw new Error(`Could not load saved pages: ${existingError.message}`);
	const alreadyRead = new Map<number, Record<string, unknown>>(
		((existingRows ?? []) as Array<Record<string, unknown>>).map((row) => [
			Number(row.page_number),
			row
		])
	);

	const images = new Map<number, { path: string; width: number; height: number }>();
	await renderPdfPages(bytes, async ({ pageNumber, jpeg, width, height }) => {
		const path = pdfPageImagePath(asset, pageNumber);
		const { error: uploadError } = await bucket.upload(path, jpeg, {
			contentType: 'image/jpeg',
			upsert: true
		});
		if (uploadError) {
			throw new Error(`Could not save page ${pageNumber}: ${uploadError.message}`);
		}
		images.set(pageNumber, { path, width, height });
	});

	const rows: PageInsert[] = read.pages.map((page) => {
		const image = images.get(page.pageNumber);
		const kept = page.pictureKind === 'none' ? undefined : alreadyRead.get(page.pageNumber);
		return {
			asset_id: asset.id,
			page_number: page.pageNumber,
			text: clean(page.text),
			picture_kind: page.pictureKind,
			picture_status: page.pictureKind === 'none' ? 'none' : kept ? 'read' : 'unread',
			picture_text: kept ? ((kept.picture_text as string | null) ?? null) : null,
			picture_model: kept ? ((kept.picture_model as string | null) ?? null) : null,
			picture_read_at: kept ? ((kept.picture_read_at as string | null) ?? null) : null,
			picture_error: null,
			picture_claimed_at: null,
			image_path: image?.path ?? null,
			image_width: image?.width ?? null,
			image_height: image?.height ?? null
		};
	});
	for (let i = 0; i < rows.length; i += PAGE_ROW_BATCH) {
		const { error: pageError } = await db
			.from('onto_asset_pages')
			.upsert(rows.slice(i, i + PAGE_ROW_BATCH), { onConflict: 'asset_id,page_number' });
		if (pageError) throw new Error(`Could not save pages: ${pageError.message}`);
	}

	const text = clean(joinPdfText(read.pages));
	const picturePages = read.pages.filter((page) => page.pictureKind !== 'none').length;
	const nowIso = new Date().toISOString();
	const complete = buildAssetOcrCompleteUpdate({
		asset,
		model: PDF_READER_MODEL,
		extractedText: text,
		summary: clean(summarizePdf(read, asset.original_filename)),
		latencyMs: Date.now() - startedAt,
		nowIso
	});
	const { data: saved, error: assetError } = await db
		.from('onto_assets')
		.update({
			...complete,
			extraction_metadata: {
				...(complete.extraction_metadata as Record<string, Json>),
				pdf: {
					page_count: read.pageCount,
					pages_read: read.pages.length,
					picture_pages: picturePages,
					title: read.title ? clean(read.title) : null,
					outline: read.outline.slice(0, OUTLINE_MAX_ENTRIES).map((entry) => ({
						title: clean(entry.title),
						page: entry.pageNumber,
						depth: entry.depth
					}))
				}
			} as Json
		})
		.eq('id', asset.id)
		.eq('project_id', asset.project_id)
		.eq('ocr_version', asset.ocr_version)
		.eq('ocr_status', 'processing')
		.is('deleted_at', null)
		.select('id')
		.maybeSingle();
	if (assetError) throw new Error(`Could not save the PDF's text: ${assetError.message}`);

	return {
		...(!saved ? { superseded: true } : {}),
		pageCount: read.pageCount,
		pagesRead: read.pages.length,
		picturePages,
		textLength: text.length
	};
}
