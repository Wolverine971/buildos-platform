// apps/web/src/routes/api/onto/assets/server.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
	ensureProjectAccessMock,
	getFileExtensionMock,
	adminSignedUploadMock,
	adminListMock,
	ensureWorkspaceProjectIdMock
} = vi.hoisted(() => ({
	ensureProjectAccessMock: vi.fn(),
	getFileExtensionMock: vi.fn((_name: string, contentType: string) =>
		contentType === 'application/pdf' ? 'pdf' : 'png'
	),
	adminSignedUploadMock: vi.fn(),
	adminListMock: vi.fn(),
	ensureWorkspaceProjectIdMock: vi.fn()
}));

vi.mock('@buildos/shared-agent-ops/ontology/ontology-projects.service', () => ({
	ensureWorkspaceProjectId: ensureWorkspaceProjectIdMock
}));

vi.mock('./shared', () => ({
	ensureProjectAccess: ensureProjectAccessMock,
	getFileExtension: getFileExtensionMock,
	isEntityKind: vi.fn(() => true),
	parsePositiveInt: vi.fn((value: string | null, fallback: number) => {
		const parsed = Number(value);
		if (!Number.isFinite(parsed)) return fallback;
		return Math.max(1, Math.floor(parsed));
	})
}));

vi.mock('$lib/supabase/admin', () => ({
	createAdminSupabaseClient: vi.fn(() => ({
		storage: {
			from: vi.fn(() => ({
				createSignedUploadUrl: adminSignedUploadMock,
				list: adminListMock
			}))
		}
	}))
}));

import { GET, POST } from './+server';

type AssetRow = {
	id: string;
	project_id: string;
	caption: string | null;
	alt_text: string | null;
	ocr_status: string;
	storage_bucket: string;
	storage_path: string;
};

function createListSupabase(assets: AssetRow[]) {
	const queryResult = {
		data: assets,
		error: null,
		count: assets.length
	};

	const queryBuilder: any = {
		select: vi.fn(() => queryBuilder),
		eq: vi.fn(() => queryBuilder),
		is: vi.fn(() => queryBuilder),
		order: vi.fn(() => queryBuilder),
		range: vi.fn(() => queryBuilder),
		in: vi.fn(() => queryBuilder),
		then: (onFulfilled: any, onRejected: any) =>
			Promise.resolve(queryResult).then(onFulfilled, onRejected)
	};

	return {
		from: vi.fn((table: string) => {
			if (table === 'onto_assets') return queryBuilder;
			throw new Error(`Unexpected table: ${table}`);
		})
	};
}

function createCreateSupabase(insertedAsset: AssetRow) {
	const insertSingle = vi.fn().mockResolvedValue({ data: insertedAsset, error: null });
	const insertSelectChain: any = {
		select: vi.fn(() => insertSelectChain),
		single: insertSingle
	};

	const deleteEq = vi.fn().mockResolvedValue({ data: null, error: null });

	const assetsTable = {
		insert: vi.fn((_row: AssetRow) => insertSelectChain),
		delete: vi.fn(() => ({ eq: deleteEq }))
	};

	return {
		assetsTable,
		from: vi.fn((table: string) => {
			if (table === 'onto_assets') return assetsTable;
			throw new Error(`Unexpected table: ${table}`);
		})
	};
}

const CREATED: AssetRow = {
	id: 'asset-created',
	project_id: 'project-1',
	caption: null,
	alt_text: null,
	ocr_status: 'pending',
	storage_bucket: 'onto-assets',
	storage_path: 'projects/project-1/assets/asset-created/original.pdf'
};

function postFile(body: Record<string, unknown>, supabase = createCreateSupabase(CREATED)) {
	const request = new Request('http://localhost/api/onto/assets', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body)
	});
	return {
		supabase,
		response: POST({ request, locals: createSessionLocals(supabase) } as any)
	};
}

function createSessionLocals(supabase: any, userId: string | null = 'user-1') {
	return {
		supabase,
		safeGetSession: vi.fn().mockResolvedValue(userId ? { user: { id: userId } } : null)
	};
}

describe('/api/onto/assets', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		ensureProjectAccessMock.mockResolvedValue({ actorId: 'actor-1' });
		adminSignedUploadMock.mockResolvedValue({
			data: {
				signedUrl: 'https://storage.example/upload',
				path: 'projects/project-1/assets/asset-created/original.png',
				token: 'upload-token'
			},
			error: null
		});
	});

	it('GET returns 401 when unauthenticated', async () => {
		const response = await GET({
			url: new URL('http://localhost/api/onto/assets?project_id=project-1'),
			locals: createSessionLocals(createListSupabase([]), null)
		} as any);

		expect(response.status).toBe(401);
	});

	it('GET returns project assets for authorized users', async () => {
		const assets: AssetRow[] = [
			{
				id: 'asset-1',
				project_id: 'project-1',
				caption: 'Site photo',
				alt_text: 'Site',
				ocr_status: 'complete',
				storage_bucket: 'onto-assets',
				storage_path: 'projects/project-1/assets/asset-1/original.png'
			}
		];

		const response = await GET({
			url: new URL('http://localhost/api/onto/assets?project_id=project-1&limit=10'),
			locals: createSessionLocals(createListSupabase(assets))
		} as any);
		const payload = await response.json();

		expect(response.status).toBe(200);
		expect(payload.success).toBe(true);
		expect(payload.data.assets).toHaveLength(1);
		expect(ensureProjectAccessMock).toHaveBeenCalledWith(
			expect.anything(),
			'project-1',
			'user-1',
			'read'
		);
	});

	it('GET ready_only leaves out photos whose upload never finished', async () => {
		const row = (id: string, ocr_status: string): AssetRow => ({
			id,
			project_id: 'project-1',
			caption: null,
			alt_text: null,
			ocr_status,
			storage_bucket: 'onto-assets',
			storage_path: `projects/project-1/assets/${id}/original.png`
		});
		// "landed" has its file; "broken" was written but its upload died.
		adminListMock.mockImplementation(async (folder: string) => ({
			data: folder.endsWith('/landed') ? [{ name: 'original.png' }] : [],
			error: null
		}));

		const response = await GET({
			url: new URL('http://localhost/api/onto/assets?project_id=project-1&ready_only=1'),
			locals: createSessionLocals(
				createListSupabase([
					row('read', 'complete'),
					row('landed', 'pending'),
					row('broken', 'pending')
				])
			)
		} as any);
		const payload = await response.json();

		expect(payload.data.assets.map((asset: AssetRow) => asset.id)).toEqual(['read', 'landed']);
		expect(payload.data.count).toBe(2);
		// A photo whose text was read is known to have its file: not checked.
		expect(adminListMock).toHaveBeenCalledTimes(2);
	});

	it('POST creates an asset row and signed upload URL', async () => {
		const insertedAsset: AssetRow = {
			id: 'asset-created',
			project_id: 'project-1',
			caption: null,
			alt_text: null,
			ocr_status: 'pending',
			storage_bucket: 'onto-assets',
			storage_path: 'projects/project-1/assets/asset-created/original.png'
		};

		const request = new Request('http://localhost/api/onto/assets', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				project_id: 'project-1',
				file_name: 'capture.png',
				content_type: 'image/png',
				file_size_bytes: 2048
			})
		});

		const response = await POST({
			request,
			locals: createSessionLocals(createCreateSupabase(insertedAsset))
		} as any);
		const payload = await response.json();

		expect(response.status).toBe(201);
		expect(payload.success).toBe(true);
		expect(payload.data.asset.id).toBe('asset-created');
		expect(payload.data.upload.signed_url).toBe('https://storage.example/upload');
		expect(ensureProjectAccessMock).toHaveBeenCalledWith(
			expect.anything(),
			'project-1',
			'user-1',
			'write'
		);
	});

	it('POST returns access error when project write access is denied', async () => {
		ensureProjectAccessMock.mockResolvedValueOnce({
			error: new Response(JSON.stringify({ success: false }), { status: 403 })
		});

		const request = new Request('http://localhost/api/onto/assets', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				project_id: 'project-1',
				file_name: 'capture.png',
				content_type: 'image/png',
				file_size_bytes: 2048
			})
		});

		const response = await POST({
			request,
			locals: createSessionLocals(
				createCreateSupabase({
					id: 'asset-created',
					project_id: 'project-1',
					caption: null,
					alt_text: null,
					ocr_status: 'pending',
					storage_bucket: 'onto-assets',
					storage_path: 'projects/project-1/assets/asset-created/original.png'
				})
			)
		} as any);

		expect(response.status).toBe(403);
	});

	it('GET lists images unless PDFs are asked for, so image screens never get a PDF', async () => {
		const images = createListSupabase([]);
		await GET({
			url: new URL('http://localhost/api/onto/assets?project_id=project-1'),
			locals: createSessionLocals(images)
		} as any);
		const imageQuery = images.from.mock.results[0]!.value;
		expect(imageQuery.eq).toHaveBeenCalledWith('kind', 'image');

		const pdfs = createListSupabase([]);
		await GET({
			url: new URL('http://localhost/api/onto/assets?project_id=project-1&kind=pdf'),
			locals: createSessionLocals(pdfs)
		} as any);
		expect(pdfs.from.mock.results[0]!.value.eq).toHaveBeenCalledWith('kind', 'pdf');

		const bad = await GET({
			url: new URL('http://localhost/api/onto/assets?project_id=project-1&kind=video'),
			locals: createSessionLocals(createListSupabase([]))
		} as any);
		expect(bad.status).toBe(400);
	});

	it('POST keeps a PDF as a project file of kind pdf', async () => {
		const { supabase, response } = postFile({
			project_id: 'project-1',
			file_name: 'lease.pdf',
			content_type: 'application/pdf',
			file_size_bytes: 2048
		});
		expect((await response).status).toBe(201);
		const saved = supabase.assetsTable.insert.mock.calls[0]![0];
		expect(saved).toMatchObject({
			project_id: 'project-1',
			kind: 'pdf',
			content_type: 'application/pdf',
			original_filename: 'lease.pdf',
			ocr_status: 'pending'
		});
		expect(saved.storage_path).toBe(`projects/project-1/assets/${saved.id}/original.pdf`);
	});

	it('POST puts a file in the Workspace when the chat has no project', async () => {
		ensureWorkspaceProjectIdMock.mockResolvedValue('workspace-9');
		const { supabase, response } = postFile({
			workspace: true,
			file_name: 'lease.pdf',
			content_type: 'application/pdf',
			file_size_bytes: 2048
		});
		expect((await response).status).toBe(201);
		expect(supabase.assetsTable.insert.mock.calls[0]![0]).toMatchObject({
			project_id: 'workspace-9',
			kind: 'pdf'
		});
		// The Workspace is still access-checked like any project.
		expect(ensureProjectAccessMock).toHaveBeenCalledWith(
			expect.anything(),
			'workspace-9',
			'user-1',
			'write'
		);
	});

	it('POST still refuses other file types, oversized files, and a missing project', async () => {
		const word = postFile({
			project_id: 'project-1',
			file_name: 'notes.docx',
			content_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
			file_size_bytes: 2048
		});
		expect((await word.response).status).toBe(400);

		const huge = postFile({
			project_id: 'project-1',
			file_name: 'scan.pdf',
			content_type: 'application/pdf',
			file_size_bytes: 26 * 1024 * 1024
		});
		const hugeResponse = await huge.response;
		expect(hugeResponse.status).toBe(400);
		expect((await hugeResponse.json()).error).toBe('PDF exceeds 25MB limit');

		const nowhere = postFile({
			file_name: 'lease.pdf',
			content_type: 'application/pdf',
			file_size_bytes: 2048
		});
		expect((await nowhere.response).status).toBe(400);
		expect(ensureWorkspaceProjectIdMock).not.toHaveBeenCalled();
	});
});
