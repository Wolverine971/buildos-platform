// apps/web/src/routes/api/onto/assets/[id]/pages/server.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	ensureAssetAccess: vi.fn(),
	readPictures: vi.fn(),
	createVision: vi.fn(() => 'vision-fn'),
	signedUrl: vi.fn(),
	admin: { marker: 'admin-client' } as Record<string, any>
}));

vi.mock('$env/static/private', () => ({ PRIVATE_OPENROUTER_API_KEY: 'key-1' }));
vi.mock('../../shared', () => ({ ensureAssetAccess: mocks.ensureAssetAccess }));
vi.mock('$lib/supabase/admin', () => ({ createAdminSupabaseClient: () => mocks.admin }));
vi.mock('@buildos/smart-llm', () => ({
	OPENROUTER_PRIVATE_PROVIDER: { data_collection: 'deny', zdr: true }
}));
vi.mock('@buildos/agentic-chat-runtime/tools', () => ({
	createOpenRouterPdfPageVisionV1: mocks.createVision,
	readPdfPagePicturesV1: mocks.readPictures
}));

import { GET as listPages } from './+server';
import { GET as getPage } from './[page]/+server';
import { GET as getImage } from './[page]/image/+server';
import { POST as readPicture } from './[page]/read/+server';

const PROJECT = 'p1';
const ASSET = {
	id: 'a1',
	project_id: PROJECT,
	kind: 'pdf',
	storage_bucket: 'onto-assets',
	original_filename: 'household-report.pdf',
	caption: null,
	ocr_status: 'complete',
	ocr_error: null,
	extraction_metadata: {
		pdf: {
			page_count: 2,
			pages_read: 2,
			picture_pages: 1,
			title: 'Household report',
			outline: [{ title: 'Summary', page: 1, depth: 0 }]
		}
	}
};
const PAGES = [
	{
		page_number: 1,
		picture_kind: 'none',
		picture_status: 'none',
		picture_text: null,
		picture_error: null,
		image_width: 1082,
		image_height: 1400,
		image_path: `projects/${PROJECT}/assets/a1/pages/0001.jpg`,
		text: 'Summary of findings.'
	},
	{
		page_number: 2,
		picture_kind: 'drawing',
		picture_status: 'unread',
		picture_text: null,
		picture_error: null,
		image_width: 1082,
		image_height: 1400,
		image_path: `projects/${PROJECT}/assets/a1/pages/0002.jpg`,
		text: 'Figure 2.'
	}
];

/** The signed-in person's client: page rows, filtered by the page number asked for. */
function userClient(pages = PAGES) {
	const selects: string[] = [];
	const client = {
		from: () => {
			let rows = pages;
			const query: Record<string, any> = {
				select: (columns: string) => (selects.push(columns), query),
				eq: (column: string, value: unknown) => (
					(rows = rows.filter((row: Record<string, any>) =>
						column === 'asset_id' ? true : row[column] === value
					)),
					query
				),
				order: () => query,
				limit: () => query,
				maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
				then: (resolve: (value: unknown) => unknown) =>
					Promise.resolve({ data: rows, error: null }).then(resolve)
			};
			return query;
		}
	};
	return { client, selects };
}

function event(options: {
	page?: string;
	search?: string;
	signedIn?: boolean;
	client?: ReturnType<typeof userClient>;
}) {
	const client = options.client ?? userClient();
	const url = new URL(`http://localhost/api/onto/assets/a1/pages${options.search ?? ''}`);
	return {
		params: { id: 'a1', ...(options.page ? { page: options.page } : {}) },
		url,
		request: new Request(url, { method: 'POST' }),
		locals: {
			supabase: client.client,
			safeGetSession: async () =>
				options.signedIn === false ? null : { user: { id: 'user-1' } }
		}
	} as any;
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.ensureAssetAccess.mockResolvedValue({ asset: ASSET, actorId: 'actor-1' });
	mocks.signedUrl.mockResolvedValue({
		data: { signedUrl: 'https://signed.test/p' },
		error: null
	});
	mocks.admin.storage = { from: vi.fn(() => ({ createSignedUrl: mocks.signedUrl })) };
});

describe('GET /api/onto/assets/[id]/pages', () => {
	it('describes the file and its pages without page text or storage paths', async () => {
		const client = userClient();
		const response = await listPages(event({ client }));
		const { data } = await response.json();
		expect(response.status).toBe(200);
		expect(data.file).toEqual({
			id: 'a1',
			project_id: PROJECT,
			name: 'household-report.pdf',
			status: 'complete',
			error: null,
			page_count: 2,
			pages_read: 2,
			picture_pages: 1,
			title: 'Household report',
			outline: [{ title: 'Summary', page: 1, depth: 0 }]
		});
		expect(data.pages.map((page: any) => [page.page_number, page.picture_kind])).toEqual([
			[1, 'none'],
			[2, 'drawing']
		]);
		expect(data.pages[0]).not.toHaveProperty('text');
		expect(JSON.stringify(data)).not.toContain('image_path');
		// The page body is not even asked for (picture_text is the short chart reading).
		expect(client.selects[0]!.split(', ')).not.toContain('text');
	});

	it('includes page text when asked, checks read access, and refuses a file that is not a PDF', async () => {
		const withText = await (await listPages(event({ search: '?text=1' }))).json();
		expect(withText.data.pages[1].text).toBe('Figure 2.');
		expect(mocks.ensureAssetAccess).toHaveBeenCalledWith(
			expect.anything(),
			'a1',
			'user-1',
			'read'
		);

		mocks.ensureAssetAccess.mockResolvedValueOnce({ asset: { ...ASSET, kind: 'image' } });
		expect((await listPages(event({}))).status).toBe(400);
		expect((await listPages(event({ signedIn: false }))).status).toBe(401);
	});

	it('returns one page with its text', async () => {
		const response = await getPage(event({ page: '2' }));
		expect((await response.json()).data.page).toMatchObject({
			page_number: 2,
			picture_kind: 'drawing',
			picture_status: 'unread',
			text: 'Figure 2.'
		});
		expect((await getPage(event({ page: '9' }))).status).toBe(404);
		expect((await getPage(event({ page: '0' }))).status).toBe(400);
		expect((await getPage(event({ page: 'two' }))).status).toBe(400);
	});
});

describe('GET /api/onto/assets/[id]/pages/[page]/image', () => {
	it('redirects to a signed copy of the saved page picture, smaller when a width is given', async () => {
		const full = await getImage(event({ page: '2' }));
		expect(full.status).toBe(302);
		expect(full.headers.get('Location')).toBe('https://signed.test/p');
		expect(mocks.signedUrl).toHaveBeenLastCalledWith(
			`projects/${PROJECT}/assets/a1/pages/0002.jpg`,
			1800,
			{ transform: undefined }
		);

		await getImage(event({ page: '2', search: '?width=160' }));
		expect(mocks.signedUrl.mock.lastCall![2]).toEqual({
			transform: { width: 160, resize: 'contain' }
		});
		await getImage(event({ page: '2', search: '?width=99999' }));
		expect(mocks.signedUrl.mock.lastCall![2].transform.width).toBe(2000);
	});

	it('never signs a path outside the file’s own page folder', async () => {
		const elsewhere = userClient([
			{ ...PAGES[0]!, image_path: 'projects/other/assets/zz/pages/0001.jpg' }
		]);
		expect((await getImage(event({ page: '1', client: elsewhere }))).status).toBe(404);
		const climbing = userClient([
			{ ...PAGES[0]!, image_path: `projects/${PROJECT}/assets/a1/pages/../../secret.jpg` }
		]);
		expect((await getImage(event({ page: '1', client: climbing }))).status).toBe(404);
		expect(mocks.signedUrl).not.toHaveBeenCalled();
	});
});

describe('POST /api/onto/assets/[id]/pages/[page]/read', () => {
	it('reads the one page asked for, with the service client and the private provider policy', async () => {
		mocks.readPictures.mockResolvedValue([
			{ pageNumber: 2, status: 'read', text: 'Line chart rising to 87 percent.', fresh: true }
		]);
		const response = await readPicture(event({ page: '2' }));
		expect((await response.json()).data.picture).toEqual({
			pageNumber: 2,
			status: 'read',
			text: 'Line chart rising to 87 percent.',
			fresh: true
		});
		expect(mocks.createVision).toHaveBeenCalledWith({
			apiKey: 'key-1',
			provider: { data_collection: 'deny', zdr: true }
		});
		const [deps, input] = mocks.readPictures.mock.calls[0]!;
		expect(deps).toMatchObject({ db: mocks.admin, vision: 'vision-fn' });
		expect(input).toMatchObject({
			assetId: 'a1',
			storageBucket: 'onto-assets',
			pageNumbers: [2]
		});
	});

	it('spends nothing for a visitor, a bad page number, an image, or a page that is not there', async () => {
		expect((await readPicture(event({ page: '2', signedIn: false }))).status).toBe(401);
		expect((await readPicture(event({ page: 'x' }))).status).toBe(400);
		mocks.ensureAssetAccess.mockResolvedValueOnce({ asset: { ...ASSET, kind: 'image' } });
		expect((await readPicture(event({ page: '2' }))).status).toBe(400);
		mocks.ensureAssetAccess.mockResolvedValueOnce({
			error: new Response('{}', { status: 403 })
		});
		expect((await readPicture(event({ page: '2' }))).status).toBe(403);
		expect(mocks.readPictures).not.toHaveBeenCalled();

		mocks.readPictures.mockResolvedValue([{ pageNumber: 40, status: 'missing' }]);
		expect((await readPicture(event({ page: '40' }))).status).toBe(404);
	});
});
