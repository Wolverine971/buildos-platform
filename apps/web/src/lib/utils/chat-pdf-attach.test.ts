// apps/web/src/lib/utils/chat-pdf-attach.test.ts
import { describe, expect, it, vi } from 'vitest';
import {
	CHAT_PDF_MAX_BYTES,
	attachPdfToChat,
	formatChatPdfBlock,
	type AttachedChatPdf
} from './chat-pdf-attach';

vi.mock('./signed-storage-upload', () => ({ uploadFileToSignedStorageUrl: vi.fn() }));

const ASSET_ID = '3f2a8c1e-0000-4000-8000-000000000001';
const PROJECT_ID = '9b1d0000-0000-4000-8000-000000000002';

const json = (data: unknown, status = 200) =>
	new Response(JSON.stringify(status < 400 ? { success: true, data } : data), { status });

/** The three endpoints the composer talks to, with the pages answer scripted per poll. */
function server(pageAnswers: Array<Record<string, unknown>>) {
	const calls: Array<{ url: string; body: any }> = [];
	const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
		if (url === '/api/onto/assets') {
			return json({
				asset: { id: ASSET_ID, storage_bucket: 'onto-assets' },
				upload: { signed_url: 'https://upload.test/x', path: 'p', token: 't' }
			});
		}
		if (url.endsWith('/complete')) return json({ asset: { id: ASSET_ID } });
		const answer = pageAnswers.length > 1 ? pageAnswers.shift()! : pageAnswers[0]!;
		return json(answer);
	});
	return { fetch: fetchMock as unknown as typeof fetch, calls };
}

const pdfFile = (name = 'lease.pdf', size = 2048) =>
	new File([new Uint8Array(size)], name, { type: 'application/pdf' });

const READ_ANSWER = {
	file: { status: 'complete', page_count: 2 },
	pages: [
		{ page_number: 1, picture_kind: 'none', text: 'Lease between Sam and Riverside LLC.' },
		{ page_number: 2, picture_kind: 'scan', text: '' }
	]
};

describe('attachPdfToChat', () => {
	it('saves the PDF to the chat project, then waits for the worker to read it', async () => {
		const api = server([
			{ file: { status: 'pending' }, pages: [] },
			{ file: { status: 'processing' }, pages: [] },
			READ_ANSWER
		]);
		const upload = vi.fn(async () => undefined);
		const steps: string[] = [];
		const waits: number[] = [];

		const pdf = await attachPdfToChat(pdfFile(), {
			projectId: PROJECT_ID,
			fetch: api.fetch,
			upload,
			onStep: (step) => steps.push(step),
			wait: async (ms) => void waits.push(ms)
		});

		expect(api.calls[0]).toEqual({
			url: '/api/onto/assets',
			body: {
				project_id: PROJECT_ID,
				file_name: 'lease.pdf',
				content_type: 'application/pdf',
				file_size_bytes: 2048
			}
		});
		expect(upload).toHaveBeenCalledWith(
			expect.objectContaining({ bucket: 'onto-assets', contentType: 'application/pdf' })
		);
		expect(api.calls[1]!.url).toBe(`/api/onto/assets/${ASSET_ID}/complete`);
		expect(api.calls.slice(2).map((call) => call.url)).toEqual(
			Array(3).fill(`/api/onto/assets/${ASSET_ID}/pages?text=1`)
		);
		expect(waits).toHaveLength(2);
		expect(steps).toEqual(['uploading', 'reading']);
		expect(pdf).toMatchObject({
			assetId: ASSET_ID,
			name: 'lease.pdf',
			keptIn: 'project',
			pageCount: 2,
			picturePages: 1,
			read: true
		});
	});

	it('keeps the PDF in the Workspace when the chat has no project', async () => {
		const api = server([READ_ANSWER]);
		const pdf = await attachPdfToChat(pdfFile(), {
			projectId: null,
			fetch: api.fetch,
			upload: vi.fn(async () => undefined)
		});
		expect(api.calls[0]!.body).toMatchObject({ workspace: true });
		expect(api.calls[0]!.body).not.toHaveProperty('project_id');
		expect(pdf.keptIn).toBe('workspace');
	});

	it('refuses a file that is too big before uploading anything', async () => {
		const api = server([READ_ANSWER]);
		const big = pdfFile('scan.pdf', 16);
		Object.defineProperty(big, 'size', { value: CHAT_PDF_MAX_BYTES + 1 });
		await expect(
			attachPdfToChat(big, { projectId: PROJECT_ID, fetch: api.fetch })
		).rejects.toThrow('scan.pdf is over 25 MB. Attach a smaller PDF.');
		expect(api.calls).toHaveLength(0);
	});

	it('passes on why a PDF could not be read', async () => {
		const api = server([
			{ file: { status: 'failed', error: 'This PDF is password protected.' }, pages: [] }
		]);
		await expect(
			attachPdfToChat(pdfFile('locked.pdf'), {
				projectId: PROJECT_ID,
				fetch: api.fetch,
				upload: vi.fn(async () => undefined)
			})
		).rejects.toThrow('locked.pdf: This PDF is password protected.');
	});

	it('stops waiting on a slow read and still hands back the saved file', async () => {
		const api = server([{ file: { status: 'processing' }, pages: [] }]);
		const pdf = await attachPdfToChat(pdfFile('long.pdf'), {
			projectId: PROJECT_ID,
			fetch: api.fetch,
			upload: vi.fn(async () => undefined),
			timeoutMs: 0
		});
		expect(pdf).toMatchObject({ assetId: ASSET_ID, read: false, pages: [] });
	});

	it('says so when the server will not take the file', async () => {
		const fetchMock = vi.fn(async () => json({ error: 'You do not have write access' }, 403));
		await expect(
			attachPdfToChat(pdfFile(), {
				projectId: PROJECT_ID,
				fetch: fetchMock as unknown as typeof fetch
			})
		).rejects.toThrow('You do not have write access');
	});
});

describe('formatChatPdfBlock', () => {
	const pdf = (overrides: Partial<AttachedChatPdf> = {}): AttachedChatPdf => ({
		assetId: ASSET_ID,
		name: 'lease.pdf',
		keptIn: 'project',
		pageCount: 2,
		picturePages: 0,
		read: true,
		pages: [
			{ page_number: 1, picture_kind: 'none', text: 'Lease between Sam and Riverside LLC.' },
			{ page_number: 2, picture_kind: 'none', text: 'Rent is due on the first.' }
		],
		...overrides
	});

	it('labels the saved file and includes every page when it fits', () => {
		expect(formatChatPdfBlock(pdf())).toBe(
			[
				`Attached file: lease.pdf (PDF, 2 pages, saved to this project's files, file id ${ASSET_ID}).`,
				'```text',
				'[Page 1]',
				'Lease between Sam and Riverside LLC.',
				'',
				'[Page 2]',
				'Rent is due on the first.',
				'```'
			].join('\n')
		);
	});

	it('says which pages hold a chart, picture or scan the text leaves out', () => {
		const block = formatChatPdfBlock(
			pdf({
				keptIn: 'workspace',
				picturePages: 1,
				pages: [
					{ page_number: 1, picture_kind: 'none', text: 'Lease.' },
					{ page_number: 2, picture_kind: 'scan', text: '' }
				]
			})
		);
		expect(block.split('\n')[0]).toBe(
			`Attached file: lease.pdf (PDF, 2 pages, saved to your Workspace files, file id ${ASSET_ID}). 1 page has a chart, picture or scan that is not in this text; read that page from the saved file.`
		);
		expect(block).toContain('[Page 2]\n(no text on this page)');
	});

	it('includes whole pages only and says the rest is in the file', () => {
		const pages = Array.from({ length: 40 }, (_, index) => ({
			page_number: index + 1,
			picture_kind: 'none',
			text: 'x'.repeat(990)
		}));
		// Each page takes its text plus a "[Page N]" line and a blank line: about 1,000.
		const block = formatChatPdfBlock(pdf({ pageCount: 40, pages }), 10_000);
		expect(block.match(/^\[Page \d+\]$/gm)).toHaveLength(9);
		expect(block.split('\n')[0]).toContain(
			'The first 9 pages are below; the rest is in the saved file.'
		);
	});

	it('gives only the label when nothing fits, or when the file is still being read', () => {
		const long = formatChatPdfBlock(
			pdf({ pages: [{ page_number: 1, picture_kind: 'none', text: 'x'.repeat(500) }] }),
			100
		);
		expect(long).toBe(
			`Attached file: lease.pdf (PDF, 2 pages, saved to this project's files, file id ${ASSET_ID}). Its text is too long to include here; read it from the saved file.`
		);
		expect(formatChatPdfBlock(pdf({ read: false, pages: [], pageCount: 0 }))).toBe(
			`Attached file: lease.pdf (PDF, saved to this project's files, file id ${ASSET_ID}). It is still being read; read it from the saved file.`
		);
	});
});
