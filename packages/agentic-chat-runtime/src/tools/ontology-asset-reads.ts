// packages/agentic-chat-runtime/src/tools/ontology-asset-reads.ts
//
// Project image reads for Agentic Chat (2026-09-22). Images attached in a
// project chat are stored as `onto_assets`; the project document tree shows an
// image under the document it has an `attachment` link to, and on the
// project's Images shelf when it has none. These reads let the model find an
// image it did not receive in the current message ("put the logo in the
// website doc") and see where it is filed. Metadata and bounded OCR text only:
// never storage paths, signed URLs, or pixels.
//
// PDFs (2026-11-29) are project files too (`kind = 'pdf'`). The worker reads each page's
// text at upload and saves it in `onto_asset_pages`. The model browses a PDF the way it
// browses Gmail: search finds the file and the pages that match, get shows its contents
// list and page index, and read_onto_asset_pages returns a few pages at a time. A chart,
// diagram or scanned page is read by a vision model the first time it is opened here,
// and the reading is saved.

import { isValidUUID } from '@buildos/shared-types';
import {
	AGENTIC_CHAT_NO_READABLE_PROJECTS_SENTINEL,
	readableProjectIdsFromSummaries
} from './access-port';
import { applyKeywordSearch, type AgenticChatSharedReadContextV1 } from './ontology-reads';
import { readPdfPagePicturesV1, type PdfPagePictureReadV1 } from './pdf-page-pictures';

const ASSET_SUMMARY_MAX_CHARS = 300;
const ASSET_TEXT_PREVIEW_MAX_CHARS = 1500;
const ASSET_OCR_STATUSES = new Set(['pending', 'processing', 'complete', 'failed', 'skipped']);
const ASSET_KINDS = ['image', 'pdf'];
const ASSET_LIST_SELECT =
	'id, project_id, kind, original_filename, caption, alt_text, ocr_status, extraction_summary, extraction_metadata, updated_at';
const ASSET_DETAIL_SELECT = `${ASSET_LIST_SELECT}, content_type, width, height, extracted_text, created_at`;

/** Pages of one PDF the model gets per read_onto_asset_pages call. */
export const PDF_READ_MAX_PAGES_PER_CALL = 10;
/** Page text returned per call; whole pages only, except a single page longer than this. */
export const PDF_READ_MAX_CHARS_PER_CALL = 16_000;
/** Paid vision reads one call may start. The rest wait for the next call. */
export const PDF_READ_MAX_PICTURE_READS_PER_CALL = 4;
const PDF_PICTURE_SHOWS_MAX_CHARS = 3000;
/** Sent with every chart reading, so the model does not quote a misread number as fact. */
export const PDF_CHART_CAUTION =
	'Read off the picture by a vision model. A value can be attached to the wrong series or year, so give exact numbers as approximate and name the page so the user can check.';
/** Upper bound for a chat read of a newly uploaded file. */
let assetReadWaitMs = 20_000;
const ASSET_READ_POLL_MS = 1_000;
/** Test hook for files whose OCR job is still pending. */
export function __setAssetReadWaitMsForTests(ms: number): void {
	assetReadWaitMs = ms;
}
const PDF_PAGE_INDEX_MAX_ENTRIES = 150;
const PDF_PAGE_STARTS_MAX_CHARS = 80;
const PDF_OUTLINE_MAX_ENTRIES = 60;
const PDF_MATCHING_PAGES_PER_FILE = 3;
const PDF_PAGE_SEARCH_MAX_ROWS = 40;
const PDF_SNIPPET_RADIUS = 140;
const PAGE_SELECT = 'asset_id, page_number, text, picture_kind, picture_status, picture_text';

const PICTURE_LABEL: Record<string, string> = {
	image: 'picture',
	drawing: 'chart or drawing',
	scan: 'scan'
};

export interface SharedSearchOntoAssetsArgs {
	query?: string;
	project_id?: string;
	/** Search inside one PDF: the result is the pages that match. */
	asset_id?: string;
	ocr_status?: string;
	include_text_preview?: boolean;
	limit?: number;
	offset?: number;
}

export interface SharedGetOntoAssetArgs {
	asset_id: string;
	include_text_preview?: boolean;
	text_offset?: number;
}

export interface SharedReadOntoAssetPagesArgs {
	asset_id: string;
	start_page: number;
	end_page?: number;
}

/** Where the document tree shows the image; null means the Images shelf. */
export type AgenticChatAssetPlacementV1 = {
	document_id: string;
	document_title: string | null;
} | null;

export class AgenticChatAssetReadQueryError extends Error {
	readonly name = 'AgenticChatAssetReadQueryError';
	constructor(
		readonly stage: 'assets' | 'links' | 'documents' | 'pages',
		readonly cause: unknown
	) {
		super(
			typeof (cause as { message?: unknown } | null)?.message === 'string'
				? String((cause as { message: string }).message)
				: `Failed to load image ${stage}`
		);
	}
}

function boundedText(value: unknown, maxChars: number): string | null {
	if (typeof value !== 'string') return null;
	const normalized = value.replace(/\s+/g, ' ').trim();
	if (!normalized) return null;
	return normalized.length <= maxChars
		? normalized
		: `${normalized.slice(0, Math.max(0, maxChars - 3))}...`;
}

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
	return Math.min(max, Math.max(min, Math.floor(value)));
}

/**
 * The first document attachment link per image (the tree shows one placement),
 * resolved to live, unarchived documents of the image's own project.
 */
async function loadAssetPlacements(
	context: AgenticChatSharedReadContextV1,
	assets: ReadonlyArray<{ id: string; project_id: string }>
): Promise<Map<string, AgenticChatAssetPlacementV1>> {
	const placements = new Map<string, AgenticChatAssetPlacementV1>();
	if (assets.length === 0) return placements;
	const db = context.client as any;
	const { data: links, error: linkError } = await db
		.from('onto_asset_links')
		.select('asset_id, entity_id, project_id, created_at')
		.in(
			'asset_id',
			assets.map((asset) => asset.id)
		)
		.eq('entity_kind', 'document')
		.eq('role', 'attachment')
		.order('created_at', { ascending: true });
	if (linkError) throw new AgenticChatAssetReadQueryError('links', linkError);
	const projectByAsset = new Map(assets.map((asset) => [asset.id, asset.project_id]));
	const firstLink = new Map<string, string>();
	for (const link of Array.isArray(links) ? links : []) {
		if (typeof link?.asset_id !== 'string' || typeof link?.entity_id !== 'string') continue;
		if (link.project_id !== projectByAsset.get(link.asset_id)) continue;
		if (!firstLink.has(link.asset_id)) firstLink.set(link.asset_id, link.entity_id);
	}
	const documentIds = [...new Set(firstLink.values())];
	const titles = new Map<string, { title: string | null; project_id: string }>();
	if (documentIds.length > 0) {
		const { data: documents, error: documentError } = await db
			.from('onto_documents')
			.select('id, title, project_id')
			.in('id', documentIds)
			.is('deleted_at', null)
			.is('archived_at', null);
		if (documentError) throw new AgenticChatAssetReadQueryError('documents', documentError);
		for (const document of Array.isArray(documents) ? documents : []) {
			if (typeof document?.id !== 'string') continue;
			titles.set(document.id, {
				title: typeof document.title === 'string' ? document.title : null,
				project_id: String(document.project_id)
			});
		}
	}
	for (const asset of assets) {
		const documentId = firstLink.get(asset.id);
		const document = documentId ? titles.get(documentId) : undefined;
		// A link to a deleted/archived/foreign document is not a visible filing.
		placements.set(
			asset.id,
			documentId && document && document.project_id === asset.project_id
				? { document_id: documentId, document_title: document.title }
				: null
		);
	}
	return placements;
}

type PdfOutlineEntry = { title: string; page: number | null; depth: number };

/** What the worker recorded about a PDF when it read it (extraction_metadata.pdf). */
function pdfFacts(row: Record<string, any>): {
	pageCount: number | null;
	pagesRead: number | null;
	picturePages: number | null;
	title: string | null;
	outline: PdfOutlineEntry[];
} {
	const pdf =
		row.extraction_metadata && typeof row.extraction_metadata === 'object'
			? ((row.extraction_metadata as Record<string, any>).pdf ?? {})
			: {};
	const count = (value: unknown) =>
		typeof value === 'number' && Number.isFinite(value) ? value : null;
	return {
		pageCount: count(pdf.page_count),
		pagesRead: count(pdf.pages_read),
		picturePages: count(pdf.picture_pages),
		title: boundedText(pdf.title, ASSET_SUMMARY_MAX_CHARS),
		outline: (Array.isArray(pdf.outline) ? pdf.outline : [])
			.filter((entry: any) => entry && typeof entry.title === 'string')
			.slice(0, PDF_OUTLINE_MAX_ENTRIES)
			.map((entry: any) => ({
				title: String(entry.title).slice(0, 200),
				page: count(entry.page),
				depth: count(entry.depth) ?? 0
			}))
	};
}

/** The stretch of a page around the first place a search word appears. */
function pageSnippet(text: string, query: string): string {
	const flat = text.replace(/\s+/g, ' ').trim();
	const lower = flat.toLowerCase();
	const words = query
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter((word) => word.length >= 3);
	let at = -1;
	for (const word of words) {
		const found = lower.indexOf(word);
		if (found >= 0 && (at < 0 || found < at)) at = found;
	}
	if (at < 0) return flat.slice(0, PDF_SNIPPET_RADIUS * 2);
	const start = Math.max(0, at - PDF_SNIPPET_RADIUS);
	const end = Math.min(flat.length, at + PDF_SNIPPET_RADIUS);
	return `${start > 0 ? '...' : ''}${flat.slice(start, end)}${end < flat.length ? '...' : ''}`;
}

type PdfPageMatch = { page: number; snippet: string; picture?: string };

/** Pages of the given PDFs whose text, or whose picture reading, matches the query. */
async function searchPdfPages(
	context: AgenticChatSharedReadContextV1,
	assetIds: string[],
	query: string,
	perFile: number
): Promise<Map<string, PdfPageMatch[]>> {
	const matches = new Map<string, PdfPageMatch[]>();
	if (assetIds.length === 0 || !query) return matches;
	const { data, error } = await (context.client as any)
		.from('onto_asset_pages')
		.select(PAGE_SELECT)
		.in('asset_id', assetIds)
		.textSearch('search_vector', query, { type: 'websearch', config: 'english' })
		.order('page_number', { ascending: true })
		.limit(PDF_PAGE_SEARCH_MAX_ROWS);
	if (error) throw new AgenticChatAssetReadQueryError('pages', error);
	for (const row of Array.isArray(data) ? data : []) {
		const list = matches.get(row.asset_id) ?? [];
		if (list.length >= perFile) continue;
		const combined = [row.text, row.picture_text].filter(Boolean).join(' ');
		list.push({
			page: row.page_number,
			snippet: pageSnippet(combined, query),
			...(row.picture_kind !== 'none' ? { picture: PICTURE_LABEL[row.picture_kind] } : {})
		});
		matches.set(row.asset_id, list);
	}
	return matches;
}

function serializeAsset(
	row: Record<string, any>,
	placement: AgenticChatAssetPlacementV1,
	options: { detail: boolean; includeTextPreview: boolean }
): Record<string, unknown> {
	const pdf = row.kind === 'pdf' ? pdfFacts(row) : null;
	return {
		id: row.id,
		project_id: row.project_id,
		kind: row.kind === 'pdf' ? 'pdf' : 'image',
		...(pdf ? { page_count: pdf.pageCount, picture_pages: pdf.picturePages } : {}),
		caption: boundedText(row.caption, ASSET_SUMMARY_MAX_CHARS),
		file_name: boundedText(row.original_filename, ASSET_SUMMARY_MAX_CHARS),
		alt_text: boundedText(row.alt_text, ASSET_SUMMARY_MAX_CHARS),
		summary: boundedText(row.extraction_summary, ASSET_SUMMARY_MAX_CHARS),
		ocr_status: typeof row.ocr_status === 'string' ? row.ocr_status : null,
		// `filed_under` carries no `id` key on purpose: it is a placement, not a
		// second entity the read returned.
		filed_under: placement,
		...(options.detail
			? {
					content_type: typeof row.content_type === 'string' ? row.content_type : null,
					width: typeof row.width === 'number' ? row.width : null,
					height: typeof row.height === 'number' ? row.height : null,
					created_at: row.created_at ?? null
				}
			: {}),
		updated_at: row.updated_at ?? null,
		...(options.includeTextPreview
			? {
					extracted_text_preview: boundedText(
						row.extracted_text,
						ASSET_TEXT_PREVIEW_MAX_CHARS
					)
				}
			: {})
	};
}

export async function searchOntoAssets(
	context: AgenticChatSharedReadContextV1,
	args: SharedSearchOntoAssetsArgs
): Promise<{ assets: Record<string, unknown>[]; total: number; message: string }> {
	const query = typeof args.query === 'string' ? args.query.trim() : '';
	const limit = clampInteger(args.limit, 12, 1, 50);
	const offset = clampInteger(args.offset, 0, 0, 10_000);
	const ocrStatus =
		typeof args.ocr_status === 'string' ? args.ocr_status.trim().toLowerCase() : '';
	if (ocrStatus && !ASSET_OCR_STATUSES.has(ocrStatus)) {
		throw new Error(`ocr_status must be one of: ${[...ASSET_OCR_STATUSES].join(', ')}`);
	}
	const includeTextPreview = args.include_text_preview === true;
	const projectId =
		typeof args.project_id === 'string' && args.project_id.trim()
			? args.project_id.trim()
			: null;
	if (projectId && !isValidUUID(projectId)) throw new Error('Invalid project_id: expected UUID');

	const insideAssetId =
		typeof args.asset_id === 'string' && args.asset_id.trim() ? args.asset_id.trim() : null;
	if (insideAssetId) return searchInsidePdf(context, insideAssetId, query);

	let dbQuery = (context.client as any)
		.from('onto_assets')
		.select(includeTextPreview ? `${ASSET_LIST_SELECT}, extracted_text` : ASSET_LIST_SELECT, {
			count: 'exact'
		})
		.in('kind', ASSET_KINDS)
		.is('deleted_at', null);
	let scopeProjectIds: string[];
	if (projectId) {
		await context.access.assertProjectAccess(projectId, 'read');
		dbQuery = dbQuery.eq('project_id', projectId);
		scopeProjectIds = [projectId];
	} else {
		const readable = readableProjectIdsFromSummaries(
			await context.access.resolveProjectSummaries()
		);
		dbQuery =
			readable.length > 0
				? dbQuery.in('project_id', readable)
				: dbQuery.eq('project_id', AGENTIC_CHAT_NO_READABLE_PROJECTS_SENTINEL);
		scopeProjectIds = readable;
	}
	if (ocrStatus) dbQuery = dbQuery.eq('ocr_status', ocrStatus);
	if (query) {
		dbQuery = applyKeywordSearch(dbQuery, query, [
			'original_filename',
			'caption',
			'alt_text',
			'extraction_summary',
			'extracted_text'
		]);
	}
	const { data, count, error } = await dbQuery
		.order('updated_at', { ascending: false })
		.range(offset, offset + limit - 1);
	if (error) throw new AgenticChatAssetReadQueryError('assets', error);
	const rows = (Array.isArray(data) ? data : []).filter(
		(row: any) => typeof row?.id === 'string' && typeof row?.project_id === 'string'
	);
	// A long PDF's own searchable text stops at its first 100,000 characters, and a chart's
	// reading lives only on its page. So a first page of results also looks through the
	// pages themselves, and adds any PDF found only there.
	let foundByPage = 0;
	if (query && !ocrStatus && offset === 0 && rows.length < limit) {
		const extra = await findPdfsByPage(
			context,
			scopeProjectIds,
			query,
			new Set(rows.map((row: any) => row.id)),
			limit - rows.length,
			includeTextPreview
		);
		rows.push(...extra);
		foundByPage = extra.length;
	}
	const placements = await loadAssetPlacements(context, rows);
	const pdfIds = rows.filter((row: any) => row.kind === 'pdf').map((row: any) => row.id);
	const pageMatches = await searchPdfPages(context, pdfIds, query, PDF_MATCHING_PAGES_PER_FILE);
	const assets = rows.map((row: Record<string, any>) => ({
		...serializeAsset(row, placements.get(row.id) ?? null, {
			detail: false,
			includeTextPreview
		}),
		...(pageMatches.has(row.id) ? { matching_pages: pageMatches.get(row.id) } : {})
	}));
	return {
		assets,
		total: (typeof count === 'number' ? count : assets.length - foundByPage) + foundByPage,
		message:
			`Found ${assets.length} project file${assets.length === 1 ? '' : 's'}${query ? ` matching "${query}"` : ''}. ` +
			`filed_under null means the project's shelf (Images or Files). ` +
			(pdfIds.length > 0
				? 'For a PDF, read pages with read_onto_asset_pages, or search inside it by passing its asset_id here.'
				: '')
	};
}

/** PDFs in the given projects with a page that matches, leaving out ones already found. */
async function findPdfsByPage(
	context: AgenticChatSharedReadContextV1,
	projectIds: string[],
	query: string,
	alreadyFound: Set<string>,
	room: number,
	includeTextPreview: boolean
): Promise<Record<string, any>[]> {
	if (projectIds.length === 0 || room <= 0) return [];
	const db = context.client as any;
	const { data: hits, error } = await db
		.from('onto_asset_pages')
		.select('asset_id, onto_assets!inner(project_id, deleted_at)')
		.in('onto_assets.project_id', projectIds)
		.is('onto_assets.deleted_at', null)
		.textSearch('search_vector', query, { type: 'websearch', config: 'english' })
		.limit(PDF_PAGE_SEARCH_MAX_ROWS);
	if (error) throw new AgenticChatAssetReadQueryError('pages', error);
	const ids = [
		...new Set(
			(Array.isArray(hits) ? hits : [])
				.map((hit: any) => hit.asset_id as string)
				.filter((id: string) => typeof id === 'string' && !alreadyFound.has(id))
		)
	].slice(0, room);
	if (ids.length === 0) return [];
	const { data, error: assetError } = await db
		.from('onto_assets')
		.select(includeTextPreview ? `${ASSET_LIST_SELECT}, extracted_text` : ASSET_LIST_SELECT)
		.in('id', ids)
		.in('project_id', projectIds)
		.eq('kind', 'pdf')
		.is('deleted_at', null);
	if (assetError) throw new AgenticChatAssetReadQueryError('assets', assetError);
	return (Array.isArray(data) ? data : []).filter(
		(row: any) => typeof row?.id === 'string' && typeof row?.project_id === 'string'
	);
}

async function loadPdfForRead(
	context: AgenticChatSharedReadContextV1,
	assetId: string,
	toolName: string
): Promise<Record<string, any>> {
	if (!assetId) throw new Error(`asset_id is required for ${toolName}`);
	if (!isValidUUID(assetId)) throw new Error('Invalid asset_id: expected UUID');
	const { data: row, error } = await (context.client as any)
		.from('onto_assets')
		.select(`${ASSET_LIST_SELECT}, storage_bucket`)
		.eq('id', assetId)
		.is('deleted_at', null)
		.maybeSingle();
	if (error) throw new AgenticChatAssetReadQueryError('assets', error);
	if (!row || typeof row.project_id !== 'string') throw new Error('File not found');
	await context.access.assertProjectAccess(row.project_id, 'read');
	if (row.kind !== 'pdf') {
		throw new Error('This file is an image, not a PDF. Use get_onto_asset for images.');
	}
	return waitForAssetRead(context, row, `${ASSET_LIST_SELECT}, storage_bucket`);
}

/**
 * Let the upload's existing worker finish before asking the user for the file again.
 * Pin re-reads to the project whose access was checked, even if the file moves.
 */
async function waitForAssetRead(
	context: AgenticChatSharedReadContextV1,
	row: Record<string, any>,
	columns: string
): Promise<Record<string, any>> {
	let current = row;
	const deadline = Date.now() + assetReadWaitMs;
	while (
		(current.ocr_status === 'pending' || current.ocr_status === 'processing') &&
		Date.now() < deadline &&
		!context.signal?.aborted
	) {
		await new Promise((resolve) => setTimeout(resolve, ASSET_READ_POLL_MS));
		context.signal?.throwIfAborted();
		const { data, error } = await (context.client as any)
			.from('onto_assets')
			.select(columns)
			.eq('id', row.id)
			.eq('project_id', row.project_id)
			.is('deleted_at', null)
			.maybeSingle();
		if (error) throw new AgenticChatAssetReadQueryError('assets', error);
		if (!data) throw new Error('File not found');
		current = data;
	}
	context.signal?.throwIfAborted();
	return current;
}

/** A PDF whose pages are not saved yet: still being read, or the read failed. */
function pdfNotReadyMessage(row: Record<string, any>): string | null {
	if (row.ocr_status === 'complete') return null;
	return row.ocr_status === 'failed'
		? 'This PDF could not be read. Tell the user; they can re-upload it or try "Read again" in the project.'
		: 'This PDF was just uploaded and is still being read. Try again in a few seconds.';
}

async function searchInsidePdf(
	context: AgenticChatSharedReadContextV1,
	assetId: string,
	query: string
): Promise<{ assets: Record<string, unknown>[]; total: number; message: string }> {
	if (!query) throw new Error('query is required when asset_id is given');
	const row = await loadPdfForRead(context, assetId, 'search_onto_assets');
	const notReady = pdfNotReadyMessage(row);
	const pages = notReady
		? []
		: ((await searchPdfPages(context, [assetId], query, 12)).get(assetId) ?? []);
	return {
		assets: [
			{
				...serializeAsset(row, null, { detail: false, includeTextPreview: false }),
				matching_pages: pages
			}
		],
		total: 1,
		message:
			notReady ??
			(pages.length > 0
				? `${pages.length} page${pages.length === 1 ? '' : 's'} match "${query}". Read them with read_onto_asset_pages.`
				: `No page matches "${query}". Try other words, or read pages by number.`)
	};
}

export async function getOntoAsset(
	context: AgenticChatSharedReadContextV1,
	args: SharedGetOntoAssetArgs
): Promise<{ asset: Record<string, unknown>; message: string }> {
	const assetId = typeof args.asset_id === 'string' ? args.asset_id.trim() : '';
	if (!assetId) throw new Error('asset_id is required for get_onto_asset');
	if (!isValidUUID(assetId)) throw new Error('Invalid asset_id: expected UUID');

	const { data: row, error } = await (context.client as any)
		.from('onto_assets')
		.select(ASSET_DETAIL_SELECT)
		.eq('id', assetId)
		.in('kind', ASSET_KINDS)
		.is('deleted_at', null)
		.maybeSingle();
	if (error) throw new AgenticChatAssetReadQueryError('assets', error);
	if (!row || typeof row.project_id !== 'string') throw new Error('File not found');
	await context.access.assertProjectAccess(row.project_id, 'read');

	const placements = await loadAssetPlacements(context, [row]);
	const placement = placements.get(row.id) ?? null;
	if (row.kind === 'pdf') {
		return getPdfAsset(
			context,
			await waitForAssetRead(context, row, `${ASSET_LIST_SELECT}, storage_bucket`),
			placement
		);
	}
	const includeText = args.include_text_preview !== false;
	const image = includeText ? await waitForAssetRead(context, row, ASSET_DETAIL_SELECT) : row;
	const asset = serializeAsset(image, placement, { detail: true, includeTextPreview: false });
	let message = placement
		? `Image is filed under "${placement.document_title ?? placement.document_id}".`
		: "Image is on the project's Images shelf (not filed under a document).";
	if (includeText) {
		const transcript = typeof image.extracted_text === 'string' ? image.extracted_text : '';
		const offset = clampInteger(args.text_offset, 0, 0, transcript.length);
		const end = offset + ASSET_TEXT_PREVIEW_MAX_CHARS;
		asset.extracted_text_preview = transcript.slice(offset, end) || null;
		if (end < transcript.length) asset.next_text_offset = end;
		if (!transcript && image.ocr_status === 'complete')
			message +=
				' No text was transcribed. For exact values, ask for the source file or pasted rows.';
	}
	return { asset, message };
}

async function getPdfAsset(
	context: AgenticChatSharedReadContextV1,
	row: Record<string, any>,
	placement: AgenticChatAssetPlacementV1
): Promise<{ asset: Record<string, unknown>; message: string }> {
	const facts = pdfFacts(row);
	const base = serializeAsset(row, placement, { detail: true, includeTextPreview: false });
	const notReady = pdfNotReadyMessage(row);
	if (notReady) return { asset: base, message: notReady };

	const { data, error } = await (context.client as any)
		.from('onto_asset_pages')
		.select('page_number, text, picture_kind, picture_status')
		.eq('asset_id', row.id)
		.order('page_number', { ascending: true })
		.limit(PDF_PAGE_INDEX_MAX_ENTRIES);
	if (error) throw new AgenticChatAssetReadQueryError('pages', error);
	const pages = (Array.isArray(data) ? data : []).map((page: Record<string, any>) => ({
		page: page.page_number,
		chars: typeof page.text === 'string' ? page.text.length : 0,
		starts: boundedText(page.text, PDF_PAGE_STARTS_MAX_CHARS),
		...(page.picture_kind !== 'none'
			? {
					picture: PICTURE_LABEL[page.picture_kind],
					picture_read: page.picture_status === 'read'
				}
			: {})
	}));
	const listed = pages.length;
	const total = facts.pagesRead ?? facts.pageCount ?? listed;
	return {
		asset: {
			...base,
			title: facts.title,
			outline: facts.outline,
			pages,
			...(listed < total ? { pages_listed: listed } : {})
		},
		message:
			`PDF with ${facts.pageCount ?? listed} pages. ` +
			`Read pages with read_onto_asset_pages (up to ${PDF_READ_MAX_PAGES_PER_CALL} at a time), ` +
			`or search inside it with search_onto_assets and this asset_id. ` +
			`A page marked with "picture" has a chart, picture or scan; reading that page also reads the picture.` +
			(listed < total ? ` Only the first ${listed} pages are listed here.` : '')
	};
}

function pictureForModel(
	page: Record<string, any>,
	read: PdfPagePictureReadV1 | undefined
): Record<string, unknown> | undefined {
	if (page.picture_kind === 'none') return undefined;
	const kind = PICTURE_LABEL[page.picture_kind];
	const saved = page.picture_status === 'read' ? String(page.picture_text ?? '') : null;
	const shows = read?.status === 'read' ? read.text : saved;
	if (shows !== null) {
		return {
			kind,
			status: 'read',
			shows: shows.slice(0, PDF_PICTURE_SHOWS_MAX_CHARS),
			// Measured 2026-11-30: a vision model gets most chart values right and swaps a
			// few between close series. A scan's transcription has been reliable.
			...(page.picture_kind === 'drawing' ? { caution: PDF_CHART_CAUTION } : {})
		};
	}
	if (read?.status === 'failed') {
		return {
			kind,
			status: 'failed',
			note: 'The picture on this page could not be read just now. The page text above is complete.'
		};
	}
	return {
		kind,
		status: 'not_read',
		note:
			read?.status === 'busy'
				? 'The picture on this page is being read right now. Ask for this page again in a moment.'
				: 'The picture on this page has not been read yet. Ask for this page again to read it.'
	};
}

export async function readOntoAssetPages(
	context: AgenticChatSharedReadContextV1,
	args: SharedReadOntoAssetPagesArgs
): Promise<{
	asset_id: string;
	file_name: string | null;
	page_count: number | null;
	pages: Record<string, unknown>[];
	next_page: number | null;
	message: string;
}> {
	const assetId = typeof args.asset_id === 'string' ? args.asset_id.trim() : '';
	const row = await loadPdfForRead(context, assetId, 'read_onto_asset_pages');
	const facts = pdfFacts(row);
	const fileName = boundedText(row.original_filename, ASSET_SUMMARY_MAX_CHARS);
	const notReady = pdfNotReadyMessage(row);
	if (notReady) {
		return {
			asset_id: row.id,
			file_name: fileName,
			page_count: facts.pageCount,
			pages: [],
			next_page: null,
			message: notReady
		};
	}

	if (!Number.isInteger(args.start_page) || args.start_page < 1) {
		throw new Error('start_page must be a whole number, 1 or more');
	}
	const startPage = args.start_page;
	const lastPage = facts.pagesRead ?? facts.pageCount ?? startPage;
	if (startPage > lastPage) {
		throw new Error(`start_page ${startPage} is past the last page (${lastPage})`);
	}
	const askedEnd =
		typeof args.end_page === 'number' && Number.isInteger(args.end_page)
			? args.end_page
			: startPage;
	if (askedEnd < startPage) throw new Error('end_page must not be before start_page');
	const endPage = Math.min(askedEnd, lastPage, startPage + PDF_READ_MAX_PAGES_PER_CALL - 1);

	const { data, error } = await (context.client as any)
		.from('onto_asset_pages')
		.select(PAGE_SELECT)
		.eq('asset_id', row.id)
		.gte('page_number', startPage)
		.lte('page_number', endPage)
		.order('page_number', { ascending: true });
	if (error) throw new AgenticChatAssetReadQueryError('pages', error);
	const found = (Array.isArray(data) ? data : []) as Record<string, any>[];

	// Whole pages until the budget is spent; the first page always comes back.
	const kept: Record<string, any>[] = [];
	let used = 0;
	for (const page of found) {
		const length = typeof page.text === 'string' ? page.text.length : 0;
		if (kept.length > 0 && used + length > PDF_READ_MAX_CHARS_PER_CALL) break;
		kept.push(page);
		used += length;
	}

	const toRead = kept
		.filter((page) => page.picture_kind !== 'none' && page.picture_status !== 'read')
		.slice(0, PDF_READ_MAX_PICTURE_READS_PER_CALL)
		.map((page) => page.page_number as number);
	const reads = new Map<number, PdfPagePictureReadV1>();
	if (toRead.length > 0 && context.pdfPageVision) {
		for (const read of await readPdfPagePicturesV1(
			{ db: context.client, vision: context.pdfPageVision },
			{
				assetId: row.id,
				storageBucket: String(row.storage_bucket),
				pageNumbers: toRead,
				signal: context.signal
			}
		)) {
			reads.set(read.pageNumber, read);
		}
	}

	const pages = kept.map((page) => {
		const text = typeof page.text === 'string' ? page.text : '';
		const truncated = text.length > PDF_READ_MAX_CHARS_PER_CALL;
		const picture = pictureForModel(page, reads.get(page.page_number));
		return {
			page: page.page_number,
			text: truncated ? text.slice(0, PDF_READ_MAX_CHARS_PER_CALL) : text,
			...(truncated ? { text_truncated: true } : {}),
			...(picture ? { picture } : {})
		};
	});
	const lastReturned = kept.length > 0 ? (kept[kept.length - 1]!.page_number as number) : null;
	const nextPage = lastReturned !== null && lastReturned < lastPage ? lastReturned + 1 : null;
	const stoppedEarly = lastReturned !== null && lastReturned < Math.min(askedEnd, lastPage);
	return {
		asset_id: row.id,
		file_name: fileName,
		page_count: facts.pageCount,
		pages,
		next_page: nextPage,
		message:
			pages.length === 0
				? `No saved pages between ${startPage} and ${endPage}.`
				: `Pages ${pages[0]!.page} to ${lastReturned} of ${facts.pageCount ?? lastPage}.` +
					(stoppedEarly
						? ` Stopped before page ${askedEnd} to keep this read small; continue from next_page.`
						: '')
	};
}
