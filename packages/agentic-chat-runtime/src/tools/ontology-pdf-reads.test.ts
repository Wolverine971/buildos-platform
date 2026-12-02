// packages/agentic-chat-runtime/src/tools/ontology-pdf-reads.test.ts
//
// PDFs kept as project files: finding one, its page index, reading pages, and the paid
// vision read of a chart or scanned page happening once.
import { describe, expect, it, vi } from 'vitest';
import { AgenticChatToolAccessDeniedError, type AgenticChatToolAccessPortV1 } from './access-port';
import {
	PDF_CHART_CAUTION,
	PDF_READ_MAX_CHARS_PER_CALL,
	PDF_READ_MAX_PAGES_PER_CALL,
	PDF_READ_MAX_PICTURE_READS_PER_CALL,
	__setAssetReadWaitMsForTests,
	getOntoAsset,
	readOntoAssetPages,
	searchOntoAssets
} from './ontology-asset-reads';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import {
	PDF_PAGE_PICTURE_MODEL,
	createOpenRouterPdfPageVisionV1,
	readPdfPagePicturesV1,
	type PdfPageVisionV1
} from './pdf-page-pictures';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const REPORT_ID = '33333333-3333-4333-8333-333333333333';
const LOGO_ID = '44444444-4444-4444-8444-444444444444';
const HIDDEN_PDF_ID = '55555555-5555-4555-8555-555555555555';
const UPLOADING_ID = '66666666-6666-4666-8666-666666666666';

type Row = Record<string, any>;

/** Enough of the Supabase client for these reads, with real filtering and real updates. */
function createClient(tables: Record<string, Row[]>) {
	const signed: string[] = [];
	function builder(table: string) {
		const filters: Array<(row: Row) => boolean> = [];
		let limit: number | null = null;
		let range: [number, number] | null = null;
		let patch: Row | null = null;
		/** `onto_assets.project_id` on a page row reads through to the page's file. */
		const field = (row: Row, column: string) => {
			if (!column.startsWith('onto_assets.')) return row[column];
			const file = (tables.onto_assets ?? []).find((asset) => asset.id === row.asset_id);
			return file?.[column.slice('onto_assets.'.length)];
		};
		const matching = () => (tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
		const settle = (single: boolean) => {
			let rows = matching();
			if (patch) for (const row of rows) Object.assign(row, patch);
			const count = rows.length;
			rows = [...rows].sort((a, b) => (a.page_number ?? 0) - (b.page_number ?? 0));
			if (range) rows = rows.slice(range[0], range[1] + 1);
			if (limit !== null) rows = rows.slice(0, limit);
			return single
				? { data: rows[0] ?? null, error: null }
				: { data: rows, count, error: null };
		};
		const query: Row = {
			select: () => query,
			update: (value: Row) => ((patch = value), query),
			eq: (column: string, value: unknown) => (
				filters.push((r) => r[column] === value),
				query
			),
			in: (column: string, values: unknown[]) => (
				filters.push((r) => values.includes(field(r, column))),
				query
			),
			is: (column: string, value: null) => (
				filters.push((r) => (field(r, column) ?? null) === value),
				query
			),
			gte: (column: string, value: number) => (
				filters.push((r) => r[column] >= value),
				query
			),
			lte: (column: string, value: number) => (
				filters.push((r) => r[column] <= value),
				query
			),
			// Keyword search over the file's own fields: `col.ilike."%word%"` alternatives.
			or: (filter: string) => {
				const terms = [...filter.matchAll(/(\w+)\.ilike\."%([^"%]*)%"/g)];
				if (terms.length) {
					filters.push((r) =>
						terms.some(([, column, word]) =>
							String(r[column!] ?? '')
								.toLowerCase()
								.includes(word!.toLowerCase())
						)
					);
				}
				return query;
			},
			lt: (column: string, value: string) => (
				filters.push((r) => r[column] !== null && r[column] < value),
				query
			),
			textSearch: (_column: string, text: string) => {
				const words = text.toLowerCase().split(/\s+/).filter(Boolean);
				filters.push((r) =>
					words.some((word) =>
						`${r.text} ${r.picture_text ?? ''}`.toLowerCase().includes(word)
					)
				);
				return query;
			},
			order: () => query,
			limit: (count: number) => ((limit = count), query),
			range: (from: number, to: number) => ((range = [from, to]), query),
			maybeSingle: async () => settle(true),
			then: (resolve: (value: unknown) => unknown) =>
				Promise.resolve(settle(false)).then(resolve)
		};
		return query;
	}
	const client = {
		from: builder,
		storage: {
			from: (bucket: string) => ({
				createSignedUrl: async (path: string) => {
					signed.push(`${bucket}/${path}`);
					return { data: { signedUrl: `https://signed.test/${path}` }, error: null };
				}
			})
		}
	};
	return { client: client as never, signed, tables };
}

function page(pageNumber: number, text: string, overrides: Row = {}): Row {
	return {
		id: `page-${pageNumber}`,
		asset_id: REPORT_ID,
		page_number: pageNumber,
		text,
		picture_kind: 'none',
		picture_status: 'none',
		picture_text: null,
		picture_claimed_at: null,
		image_path: `projects/${PROJECT_ID}/assets/${REPORT_ID}/pages/${String(pageNumber).padStart(4, '0')}.jpg`,
		...overrides
	};
}

function pdfAsset(id: string, overrides: Row = {}): Row {
	return {
		id,
		project_id: PROJECT_ID,
		kind: 'pdf',
		storage_bucket: 'onto-assets',
		original_filename: 'household-report.pdf',
		caption: null,
		ocr_status: 'complete',
		extraction_summary: 'Household report: 4-page PDF. 2 pages have charts, pictures or scans.',
		extracted_text: 'Page 1\nSummary of findings',
		extraction_metadata: {
			pdf: {
				page_count: 4,
				pages_read: 4,
				picture_pages: 2,
				title: 'Household report',
				outline: [
					{ title: 'Summary', page: 1, depth: 0 },
					{ title: 'Savings', page: 3, depth: 0 }
				]
			}
		},
		deleted_at: null,
		...overrides
	};
}

function tables(): Record<string, Row[]> {
	return {
		onto_assets: [
			pdfAsset(REPORT_ID),
			{
				id: LOGO_ID,
				project_id: PROJECT_ID,
				kind: 'image',
				original_filename: 'logo.png',
				caption: 'Household logo',
				ocr_status: 'complete',
				deleted_at: null
			},
			pdfAsset(HIDDEN_PDF_ID, { project_id: OTHER_PROJECT_ID }),
			pdfAsset(UPLOADING_ID, { ocr_status: 'pending', extraction_metadata: {} })
		],
		onto_asset_pages: [
			page(1, 'Summary of findings. Most households report doing okay.'),
			page(2, 'Figure 2. At least doing okay financially, by year.', {
				picture_kind: 'drawing',
				picture_status: 'unread'
			}),
			page(3, 'Savings. Emergency savings rose among renters.'),
			page(4, '', { picture_kind: 'scan', picture_status: 'unread' })
		],
		onto_asset_links: [],
		onto_documents: []
	};
}

function context(
	client: never,
	options: { vision?: PdfPageVisionV1; readable?: string[] } = {}
): AgenticChatSharedReadContextV1 {
	const readable = options.readable ?? [PROJECT_ID];
	const access: AgenticChatToolAccessPortV1 = {
		getActorId: vi.fn(async () => 'actor-1'),
		resolveProjectSummaries: vi.fn(async () =>
			readable.map((id) => ({ id, state_key: 'active' }))
		),
		assertProjectAccess: vi.fn(async (projectId: string) => {
			if (!readable.includes(projectId)) throw new AgenticChatToolAccessDeniedError();
		}),
		assertEntityAccess: vi.fn(async () => undefined)
	};
	return {
		client,
		access,
		userId: 'user-1',
		timezone: null,
		...(options.vision ? { pdfPageVision: options.vision } : {})
	};
}

const chartVision = () =>
	vi.fn<PdfPageVisionV1>(async ({ pageNumber }) => ({
		text: `Line chart on page ${pageNumber}: 77 percent in 2013 rising to 87 percent in 2023.`,
		model: 'test-vision'
	}));

// The tools wait for a PDF the worker is still reading; these tests do not.
__setAssetReadWaitMsForTests(0);

describe('finding a PDF', () => {
	it('lists PDFs beside images, with page counts and the pages that match', async () => {
		const fixture = createClient(tables());
		const result = await searchOntoAssets(context(fixture.client), {
			query: 'household',
			project_id: PROJECT_ID
		});
		// The word is in the PDF's file name and in the image's caption.
		expect(result.assets.find((asset) => asset.id === REPORT_ID)).toMatchObject({
			kind: 'pdf',
			file_name: 'household-report.pdf',
			page_count: 4,
			picture_pages: 2,
			matching_pages: [
				{ page: 1, snippet: 'Summary of findings. Most households report doing okay.' }
			]
		});
		const logo = result.assets.find((asset) => asset.id === LOGO_ID);
		expect(logo).toMatchObject({ kind: 'image' });
		expect(logo).not.toHaveProperty('matching_pages');
		expect(result.message).toContain('read_onto_asset_pages');
	});

	it('finds a PDF by a word that is only on one of its pages', async () => {
		const fixture = createClient(tables());
		// "renters" is on page 3 and nowhere in the file's own name, summary or first text.
		const result = await searchOntoAssets(context(fixture.client), { query: 'renters' });
		expect(result.assets.map((asset) => asset.id)).toEqual([REPORT_ID]);
		expect(result.assets[0]!.matching_pages).toEqual([
			{ page: 3, snippet: 'Savings. Emergency savings rose among renters.' }
		]);
		expect(result.total).toBe(1);

		// A page in a project the person cannot read stays out.
		const hidden = tables();
		hidden.onto_asset_pages.push({
			...page(1, 'Private note about renters.'),
			id: 'hidden-1',
			asset_id: HIDDEN_PDF_ID
		});
		const scoped = await searchOntoAssets(context(createClient(hidden).client), {
			query: 'renters'
		});
		expect(scoped.assets.map((asset) => asset.id)).toEqual([REPORT_ID]);
	});

	it('searches inside one PDF and says which matching pages carry a picture', async () => {
		const fixture = createClient(tables());
		const result = await searchOntoAssets(context(fixture.client), {
			asset_id: REPORT_ID,
			query: 'financially'
		});
		expect(result.assets).toHaveLength(1);
		expect(result.assets[0]!.matching_pages).toEqual([
			{
				page: 2,
				snippet: 'Figure 2. At least doing okay financially, by year.',
				picture: 'chart or drawing'
			}
		]);
		expect(result.message).toBe(
			'1 page match "financially". Read them with read_onto_asset_pages.'
		);
	});

	it('finds a page by what its chart was read to show', async () => {
		const fixture = createClient(tables());
		fixture.tables.onto_asset_pages![1]!.picture_text =
			'Bachelor degree holders reached 87 percent.';
		fixture.tables.onto_asset_pages![1]!.picture_status = 'read';
		const result = await searchOntoAssets(context(fixture.client), {
			asset_id: REPORT_ID,
			query: 'bachelor'
		});
		expect((result.assets[0]!.matching_pages as Row[]).map((match) => match.page)).toEqual([2]);
	});

	it('needs words to search inside a file, and keeps other projects out', async () => {
		const fixture = createClient(tables());
		const ctx = context(fixture.client);
		await expect(searchOntoAssets(ctx, { asset_id: REPORT_ID })).rejects.toThrow(
			'query is required when asset_id is given'
		);
		await expect(
			searchOntoAssets(ctx, { asset_id: HIDDEN_PDF_ID, query: 'savings' })
		).rejects.toBeInstanceOf(AgenticChatToolAccessDeniedError);
		const all = await searchOntoAssets(ctx, {});
		expect(all.assets.map((asset) => asset.id)).not.toContain(HIDDEN_PDF_ID);
	});
});

describe('opening a PDF', () => {
	it('gives the contents list and a page index that marks picture pages', async () => {
		const fixture = createClient(tables());
		const { asset, message } = await getOntoAsset(context(fixture.client), {
			asset_id: REPORT_ID
		});
		expect(asset).toMatchObject({
			kind: 'pdf',
			title: 'Household report',
			page_count: 4,
			outline: [
				{ title: 'Summary', page: 1, depth: 0 },
				{ title: 'Savings', page: 3, depth: 0 }
			]
		});
		expect(asset.pages).toEqual([
			{
				page: 1,
				chars: 55,
				starts: 'Summary of findings. Most households report doing okay.'
			},
			{
				page: 2,
				chars: 51,
				starts: 'Figure 2. At least doing okay financially, by year.',
				picture: 'chart or drawing',
				picture_read: false
			},
			{ page: 3, chars: 46, starts: 'Savings. Emergency savings rose among renters.' },
			{ page: 4, chars: 0, starts: null, picture: 'scan', picture_read: false }
		]);
		expect(asset).not.toHaveProperty('extracted_text_preview');
		expect(message).toContain('PDF with 4 pages');
		expect(JSON.stringify(asset)).not.toContain('image_path');
	});

	it('says so when the PDF is still being read', async () => {
		const fixture = createClient(tables());
		const { asset, message } = await getOntoAsset(context(fixture.client), {
			asset_id: UPLOADING_ID
		});
		expect(asset).not.toHaveProperty('pages');
		expect(message).toContain('still being read');
		const read = await readOntoAssetPages(context(fixture.client), {
			asset_id: UPLOADING_ID,
			start_page: 1
		});
		expect(read.pages).toEqual([]);
		expect(read.message).toContain('still being read');
	});
});

describe('a PDF attached a moment ago', () => {
	it('waits for the worker to finish reading it instead of sending the model away', async () => {
		__setAssetReadWaitMsForTests(5_000);
		vi.useFakeTimers();
		try {
			const data = tables();
			const uploading = data.onto_assets.find((asset) => asset.id === UPLOADING_ID)!;
			data.onto_asset_pages.push({
				...page(1, 'Lease terms.'),
				id: 'new-1',
				asset_id: UPLOADING_ID
			});
			const fixture = createClient(data);
			const pending = readOntoAssetPages(context(fixture.client), {
				asset_id: UPLOADING_ID,
				start_page: 1
			});
			// The worker finishes two seconds in.
			await vi.advanceTimersByTimeAsync(2_000);
			uploading.ocr_status = 'complete';
			uploading.extraction_metadata = { pdf: { page_count: 1, pages_read: 1 } };
			await vi.advanceTimersByTimeAsync(1_000);
			const result = await pending;
			expect(result.pages).toEqual([{ page: 1, text: 'Lease terms.' }]);
		} finally {
			vi.useRealTimers();
			__setAssetReadWaitMsForTests(0);
		}
	});
});

describe('reading pages', () => {
	it('returns the pages asked for, and reads a chart page the first time only', async () => {
		const fixture = createClient(tables());
		const vision = chartVision();
		const ctx = context(fixture.client, { vision });

		const first = await readOntoAssetPages(ctx, {
			asset_id: REPORT_ID,
			start_page: 1,
			end_page: 2
		});
		expect(first.pages).toEqual([
			{ page: 1, text: 'Summary of findings. Most households report doing okay.' },
			{
				page: 2,
				text: 'Figure 2. At least doing okay financially, by year.',
				picture: {
					kind: 'chart or drawing',
					status: 'read',
					shows: 'Line chart on page 2: 77 percent in 2013 rising to 87 percent in 2023.',
					// Chart values come from a vision model and are not exact.
					caution: PDF_CHART_CAUTION
				}
			}
		]);
		expect(first.next_page).toBe(3);
		expect(first.message).toBe('Pages 1 to 2 of 4.');
		expect(vision).toHaveBeenCalledTimes(1);
		expect(vision.mock.calls[0]![0]).toMatchObject({
			imageUrl: `https://signed.test/projects/${PROJECT_ID}/assets/${REPORT_ID}/pages/0002.jpg`,
			pageNumber: 2,
			pageText: 'Figure 2. At least doing okay financially, by year.',
			pictureKind: 'drawing'
		});
		// Saved on the page, with the model that read it.
		expect(fixture.tables.onto_asset_pages![1]).toMatchObject({
			picture_status: 'read',
			picture_model: 'test-vision',
			picture_text: 'Line chart on page 2: 77 percent in 2013 rising to 87 percent in 2023.'
		});

		const again = await readOntoAssetPages(ctx, { asset_id: REPORT_ID, start_page: 2 });
		expect(again.pages[0]).toMatchObject({ picture: { status: 'read' } });
		expect(vision).toHaveBeenCalledTimes(1);
	});

	it('returns the text and a plain note when no vision reader is available', async () => {
		const fixture = createClient(tables());
		const result = await readOntoAssetPages(context(fixture.client), {
			asset_id: REPORT_ID,
			start_page: 4
		});
		expect(result.pages).toEqual([
			{
				page: 4,
				text: '',
				picture: {
					kind: 'scan',
					status: 'not_read',
					note: 'The picture on this page has not been read yet. Ask for this page again to read it.'
				}
			}
		]);
		expect(result.next_page).toBeNull();
		expect(fixture.tables.onto_asset_pages![3]!.picture_status).toBe('unread');
	});

	it('caps pages, text and paid picture reads per call, and says where to continue', async () => {
		const many = tables();
		const pictures = PDF_READ_MAX_PICTURE_READS_PER_CALL + 2;
		many.onto_asset_pages = Array.from({ length: 30 }, (_, index) =>
			page(index + 1, `Page ${index + 1} body.`, {
				...(index < pictures ? { picture_kind: 'image', picture_status: 'unread' } : {})
			})
		);
		many.onto_assets[0]!.extraction_metadata.pdf.page_count = 30;
		many.onto_assets[0]!.extraction_metadata.pdf.pages_read = 30;
		const fixture = createClient(many);
		const vision = chartVision();

		const result = await readOntoAssetPages(context(fixture.client, { vision }), {
			asset_id: REPORT_ID,
			start_page: 1,
			end_page: 30
		});
		expect(result.pages).toHaveLength(PDF_READ_MAX_PAGES_PER_CALL);
		expect(result.next_page).toBe(PDF_READ_MAX_PAGES_PER_CALL + 1);
		expect(result.message).toContain('continue from next_page');
		expect(vision).toHaveBeenCalledTimes(PDF_READ_MAX_PICTURE_READS_PER_CALL);
		expect(
			result.pages.filter((p) => (p.picture as Row | undefined)?.status === 'not_read')
		).toHaveLength(2);

		// Three long pages: the third would pass the text budget, so it waits.
		const long = tables();
		const body = 'x'.repeat(PDF_READ_MAX_CHARS_PER_CALL / 2 - 100);
		long.onto_asset_pages = [page(1, body), page(2, body), page(3, body), page(4, 'end')];
		const longResult = await readOntoAssetPages(context(createClient(long).client), {
			asset_id: REPORT_ID,
			start_page: 1,
			end_page: 4
		});
		expect(longResult.pages.map((p) => p.page)).toEqual([1, 2]);
		expect(longResult.next_page).toBe(3);
	});

	it('refuses bad page numbers, images, and projects the person cannot read', async () => {
		const fixture = createClient(tables());
		const ctx = context(fixture.client);
		await expect(
			readOntoAssetPages(ctx, { asset_id: REPORT_ID, start_page: 0 })
		).rejects.toThrow('start_page must be a whole number, 1 or more');
		await expect(
			readOntoAssetPages(ctx, { asset_id: REPORT_ID, start_page: 9 })
		).rejects.toThrow('start_page 9 is past the last page (4)');
		await expect(
			readOntoAssetPages(ctx, { asset_id: REPORT_ID, start_page: 3, end_page: 2 })
		).rejects.toThrow('end_page must not be before start_page');
		await expect(readOntoAssetPages(ctx, { asset_id: LOGO_ID, start_page: 1 })).rejects.toThrow(
			'This file is an image, not a PDF'
		);
		await expect(
			readOntoAssetPages(ctx, { asset_id: HIDDEN_PDF_ID, start_page: 1 })
		).rejects.toBeInstanceOf(AgenticChatToolAccessDeniedError);
	});
});

describe('how sure a reading is', () => {
	it('flags a chart reading as approximate, and leaves a scan transcription unflagged', async () => {
		const fixture = createClient(tables());
		const result = await readOntoAssetPages(
			context(fixture.client, { vision: chartVision() }),
			{
				asset_id: REPORT_ID,
				start_page: 2,
				end_page: 4
			}
		);
		const picture = (pageNumber: number) =>
			result.pages.find((p) => p.page === pageNumber)!.picture as Row;
		expect(picture(2).caution).toContain('approximate');
		expect(picture(4)).toMatchObject({ kind: 'scan', status: 'read' });
		expect(picture(4)).not.toHaveProperty('caution');
	});
});

describe('readPdfPagePicturesV1', () => {
	const read = (
		fixture: ReturnType<typeof createClient>,
		vision: PdfPageVisionV1,
		pageNumbers: number[],
		now?: Date
	) =>
		readPdfPagePicturesV1(
			{ db: fixture.client, vision, ...(now ? { now: () => now } : {}) },
			{ assetId: REPORT_ID, storageBucket: 'onto-assets', pageNumbers }
		);

	it('pays for a page once when two readers open it together', async () => {
		const fixture = createClient(tables());
		let release: () => void = () => undefined;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const vision = vi.fn<PdfPageVisionV1>(async () => {
			await gate;
			return { text: 'A scanned lease, signed on the last line.', model: 'test-vision' };
		});

		const first = read(fixture, vision, [4]);
		const second = read(fixture, vision, [4]);
		// The second reader finds the page taken and does not start its own read.
		await expect(second).resolves.toEqual([{ pageNumber: 4, status: 'busy' }]);
		release();
		await expect(first).resolves.toEqual([
			{
				pageNumber: 4,
				status: 'read',
				text: 'A scanned lease, signed on the last line.',
				fresh: true
			}
		]);
		expect(vision).toHaveBeenCalledTimes(1);
	});

	it('records a failed read and lets the next open try again', async () => {
		const fixture = createClient(tables());
		const failing = vi.fn<PdfPageVisionV1>(async () => {
			throw new Error('provider overloaded');
		});
		await expect(read(fixture, failing, [2])).resolves.toEqual([
			{ pageNumber: 2, status: 'failed', error: 'provider overloaded' }
		]);
		expect(fixture.tables.onto_asset_pages![1]).toMatchObject({
			picture_status: 'failed',
			picture_error: 'provider overloaded'
		});

		const working = chartVision();
		const retried = await read(fixture, working, [2]);
		expect(retried[0]).toMatchObject({ status: 'read', fresh: true });
		expect(fixture.tables.onto_asset_pages![1]!.picture_error).toBeNull();
	});

	it('takes over a read that was abandoned, but not one in progress', async () => {
		const fixture = createClient(tables());
		const row = fixture.tables.onto_asset_pages![1]!;
		row.picture_status = 'reading';
		row.picture_claimed_at = '2026-11-29T12:00:00.000Z';
		const vision = chartVision();

		const oneMinuteLater = await read(fixture, vision, [2], new Date('2026-11-29T12:01:00Z'));
		expect(oneMinuteLater).toEqual([{ pageNumber: 2, status: 'busy' }]);
		expect(vision).not.toHaveBeenCalled();

		const threeMinutesLater = await read(
			fixture,
			vision,
			[2],
			new Date('2026-11-29T12:03:00Z')
		);
		expect(threeMinutesLater[0]).toMatchObject({ status: 'read', fresh: true });
	});

	it('skips pages with nothing to look at, and pages that do not exist', async () => {
		const fixture = createClient(tables());
		const vision = chartVision();
		await expect(read(fixture, vision, [1, 9])).resolves.toEqual([
			{ pageNumber: 1, status: 'none' },
			{ pageNumber: 9, status: 'missing' }
		]);
		expect(vision).not.toHaveBeenCalled();
	});
});

describe('createOpenRouterPdfPageVisionV1', () => {
	const respond = (body: unknown, status = 200) =>
		vi.fn(
			async (_url: string | URL | Request, _init?: RequestInit) =>
				new Response(JSON.stringify(body), { status })
		);

	it('sends one page picture under the private provider policy and returns the reading', async () => {
		const fetchMock = respond({
			choices: [{ message: { content: ' A bar chart of rent. ' } }]
		});
		const vision = createOpenRouterPdfPageVisionV1({
			apiKey: 'key-1',
			provider: { data_collection: 'deny', zdr: true },
			fetch: fetchMock as never
		});
		const result = await vision({
			imageUrl: 'https://signed.test/p2.jpg',
			pageNumber: 2,
			pageText: 'Figure 2. Rent by year.',
			pictureKind: 'drawing'
		});
		expect(result).toEqual({ text: 'A bar chart of rent.', model: PDF_PAGE_PICTURE_MODEL });

		const [url, init] = fetchMock.mock.calls[0]!;
		expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
		expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer key-1');
		const body = JSON.parse(String(init!.body));
		expect(body.model).toBe(PDF_PAGE_PICTURE_MODEL);
		expect(body.provider).toEqual({ data_collection: 'deny', zdr: true });
		const parts = body.messages[1].content;
		expect(parts[1]).toEqual({
			type: 'image_url',
			image_url: { url: 'https://signed.test/p2.jpg' }
		});
		// The page text goes along so the model adds to it.
		expect(parts[0].text).toContain('Page 2.');
		expect(parts[0].text).toContain('Figure 2. Rent by year.');
		expect(parts[0].text).not.toContain('Transcribe all readable text');
	});

	it('asks for a full transcription of a scanned page', async () => {
		const fetchMock = respond({ choices: [{ message: { content: 'LEASE AGREEMENT' } }] });
		const vision = createOpenRouterPdfPageVisionV1({
			apiKey: 'key-1',
			provider: {},
			fetch: fetchMock as never
		});
		await vision({
			imageUrl: 'https://signed.test/p4.jpg',
			pageNumber: 4,
			pageText: '',
			pictureKind: 'scan'
		});
		const body = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body));
		expect(body.messages[1].content[0].text).toContain('Transcribe all readable text');
	});

	it('fails loudly on a provider error or an empty answer', async () => {
		const refused = createOpenRouterPdfPageVisionV1({
			apiKey: 'key-1',
			provider: {},
			fetch: respond({ error: { message: 'Insufficient credits' } }, 402) as never
		});
		const input = { imageUrl: 'u', pageNumber: 1, pageText: '', pictureKind: 'scan' as const };
		await expect(refused(input)).rejects.toThrow('Insufficient credits');
		const empty = createOpenRouterPdfPageVisionV1({
			apiKey: 'key-1',
			provider: {},
			fetch: respond({ choices: [{ message: { content: '  ' } }] }) as never
		});
		await expect(empty(input)).rejects.toThrow('returned nothing');
	});
});
