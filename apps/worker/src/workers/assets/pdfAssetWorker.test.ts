// apps/worker/src/workers/assets/pdfAssetWorker.test.ts
import { describe, expect, it, vi } from 'vitest';
import { PermanentQueueError } from '../../lib/queueErrors';
import {
	PDF_READER_MODEL,
	joinPdfText,
	pdfPageImagePath,
	processPdfAsset,
	summarizePdf
} from './pdfAssetWorker';
import { PdfUnreadableError, type PdfPageRead, type PdfRead } from './pdfReader';

type Row = Record<string, any>;

const ASSET = {
	id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
	project_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
	storage_bucket: 'onto-assets',
	storage_path:
		'projects/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/assets/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/original.pdf',
	original_filename: 'household-report.pdf',
	ocr_version: 1,
	extraction_metadata: { uploaded_from: 'chat' }
};

const page = (pageNumber: number, text: string, pictureKind: PdfPageRead['pictureKind']) => ({
	pageNumber,
	text,
	pictureKind,
	imageCount: pictureKind === 'image' || pictureKind === 'scan' ? 1 : 0,
	drawingCount: pictureKind === 'drawing' ? 60 : 0
});

const READ: PdfRead = {
	pageCount: 3,
	title: 'Household report',
	outline: [
		{ title: 'Summary', pageNumber: 1, depth: 0 },
		{ title: 'By education', pageNumber: 2, depth: 1 },
		{ title: 'Savings', pageNumber: 3, depth: 0 }
	],
	pages: [
		page(1, 'Summary of findings.', 'none'),
		page(2, 'Figure 2. Doing okay, by year.', 'drawing'),
		page(3, '', 'scan')
	]
};

/** A service client that records page rows, file uploads and the file update. */
function fakeDb(options: { savedPages?: Row[]; uploadError?: string } = {}) {
	const pages = new Map<number, Row>(
		(options.savedPages ?? []).map((row) => [row.page_number, row])
	);
	const uploads: Array<{ path: string; bytes: number; options: Row }> = [];
	let assetUpdate: Row | null = null;
	const db = {
		from(table: string) {
			const filters: Array<(row: Row) => boolean> = [];
			const query: Row = {
				select: () => query,
				maybeSingle: async () => ({ data: { id: ASSET.id }, error: null }),
				is: (column: string, value: unknown) => query.eq(column, value),
				eq: (column: string, value: unknown) => (
					filters.push((row) => row[column] === value),
					query
				),
				upsert: async (rows: Row[]) => {
					for (const row of rows) pages.set(row.page_number, { ...row });
					return { error: null };
				},
				update: (value: Row) => {
					if (table === 'onto_assets') assetUpdate = value;
					return query;
				},
				then: (resolve: (value: unknown) => unknown) =>
					Promise.resolve({
						data:
							table === 'onto_asset_pages'
								? [...pages.values()].filter((row) => filters.every((f) => f(row)))
								: [],
						error: null
					}).then(resolve)
			};
			return query;
		},
		storage: {
			from: () => ({
				download: async () => ({
					data: new Blob([new Uint8Array([1, 2, 3])]),
					error: null
				}),
				upload: async (path: string, body: Buffer, uploadOptions: Row) => {
					if (options.uploadError) return { error: { message: options.uploadError } };
					uploads.push({ path, bytes: body.length, options: uploadOptions });
					return { error: null };
				}
			})
		}
	};
	return { db, pages, uploads, assetUpdate: () => assetUpdate as Row | null };
}

const render = vi.fn(async (_bytes: Uint8Array, onPage: (image: any) => Promise<void>) => {
	for (const pageNumber of [1, 2, 3]) {
		await onPage({
			pageNumber,
			jpeg: Buffer.from([0xff, 0xd8, 0xff]),
			width: 1082,
			height: 1400
		});
	}
});

describe('processPdfAsset', () => {
	it('saves every page with its text, its picture and whether it needs a vision read', async () => {
		const fake = fakeDb();
		const result = await processPdfAsset({
			db: fake.db,
			asset: ASSET,
			readPdf: async () => READ,
			renderPdfPages: render
		});
		expect(result).toMatchObject({ pageCount: 3, pagesRead: 3, picturePages: 2 });

		expect(fake.uploads.map((upload) => upload.path)).toEqual([
			`projects/${ASSET.project_id}/assets/${ASSET.id}/pages/0001.jpg`,
			`projects/${ASSET.project_id}/assets/${ASSET.id}/pages/0002.jpg`,
			`projects/${ASSET.project_id}/assets/${ASSET.id}/pages/0003.jpg`
		]);
		expect(fake.uploads[0]!.options).toEqual({ contentType: 'image/jpeg', upsert: true });

		expect([...fake.pages.values()]).toEqual([
			expect.objectContaining({
				asset_id: ASSET.id,
				page_number: 1,
				text: 'Summary of findings.',
				picture_kind: 'none',
				picture_status: 'none',
				image_path: pdfPageImagePath(ASSET, 1),
				image_width: 1082,
				image_height: 1400
			}),
			expect.objectContaining({
				page_number: 2,
				picture_kind: 'drawing',
				picture_status: 'unread',
				picture_text: null
			}),
			expect.objectContaining({
				page_number: 3,
				text: '',
				picture_kind: 'scan',
				picture_status: 'unread'
			})
		]);
	});

	it('puts the whole text and a plain summary on the file, and keeps what was already there', async () => {
		const fake = fakeDb();
		await processPdfAsset({
			db: fake.db,
			asset: ASSET,
			readPdf: async () => READ,
			renderPdfPages: render
		});
		const update = fake.assetUpdate()!;
		expect(update).toMatchObject({
			ocr_status: 'complete',
			ocr_model: PDF_READER_MODEL,
			ocr_version: 2,
			extracted_text:
				'Page 1\nSummary of findings.\n\nPage 2\nFigure 2. Doing okay, by year.',
			extraction_summary:
				'Household report: 3-page PDF. 2 pages have charts, pictures or scans. Sections: Summary; Savings.'
		});
		expect(update.extraction_metadata).toMatchObject({
			uploaded_from: 'chat',
			pdf: {
				page_count: 3,
				pages_read: 3,
				picture_pages: 2,
				title: 'Household report',
				outline: [
					{ title: 'Summary', page: 1, depth: 0 },
					{ title: 'By education', page: 2, depth: 1 },
					{ title: 'Savings', page: 3, depth: 0 }
				]
			}
		});
	});

	it('keeps a picture reading that was already paid for when the file is read again', async () => {
		const fake = fakeDb({
			savedPages: [
				{
					asset_id: ASSET.id,
					page_number: 2,
					picture_status: 'read',
					picture_text: 'Line chart: 77 percent rising to 87 percent.',
					picture_model: 'openai/gpt-4o-mini',
					picture_read_at: '2026-11-29T12:00:00.000Z'
				},
				// A failed read is not kept: the page goes back to unread.
				{ asset_id: ASSET.id, page_number: 3, picture_status: 'failed', picture_text: null }
			]
		});
		await processPdfAsset({
			db: fake.db,
			asset: ASSET,
			readPdf: async () => READ,
			renderPdfPages: render
		});
		expect(fake.pages.get(2)).toMatchObject({
			picture_status: 'read',
			picture_text: 'Line chart: 77 percent rising to 87 percent.',
			picture_model: 'openai/gpt-4o-mini',
			picture_read_at: '2026-11-29T12:00:00.000Z'
		});
		expect(fake.pages.get(3)).toMatchObject({ picture_status: 'unread', picture_text: null });
	});

	it('strips characters the database cannot store', async () => {
		const fake = fakeDb();
		await processPdfAsset({
			db: fake.db,
			asset: ASSET,
			readPdf: async () => ({
				...READ,
				title: 'Bad\u0000title',
				pages: [page(1, 'Sum\u0000mary', 'none')]
			}),
			renderPdfPages: async () => undefined
		});
		expect(fake.pages.get(1)!.text).toBe('Summary');
		expect(JSON.stringify(fake.assetUpdate())).not.toContain('\\u0000');
	});

	it('does not retry a PDF that is locked or damaged, and stops when a page cannot be saved', async () => {
		const locked = processPdfAsset({
			db: fakeDb().db,
			asset: ASSET,
			readPdf: async () => {
				throw new PdfUnreadableError('password', 'This PDF is password protected.');
			},
			renderPdfPages: render
		});
		await expect(locked).rejects.toBeInstanceOf(PermanentQueueError);
		await expect(locked).rejects.toThrow('This PDF is password protected.');

		const fake = fakeDb({ uploadError: 'bucket is full' });
		await expect(
			processPdfAsset({
				db: fake.db,
				asset: ASSET,
				readPdf: async () => READ,
				renderPdfPages: render
			})
		).rejects.toThrow('Could not save page 1: bucket is full');
		expect(fake.assetUpdate()).toBeNull();
	});
});

describe('summarizePdf and joinPdfText', () => {
	it('falls back to the file name and says when only part was read', () => {
		expect(
			summarizePdf(
				{ pageCount: 900, title: null, outline: [], pages: [page(1, 'a', 'none')] },
				'big.pdf'
			)
		).toBe('big.pdf: 900-page PDF. Only the first 1 pages were read.');
	});

	it('keeps whole pages and stops before the text limit', () => {
		const pages = Array.from({ length: 5 }, (_, i) => page(i + 1, 'x'.repeat(30_000), 'none'));
		const text = joinPdfText(pages);
		expect(text.length).toBeLessThanOrEqual(100_000);
		expect(text.match(/^Page \d+$/gm)).toEqual(['Page 1', 'Page 2', 'Page 3']);
	});
});
