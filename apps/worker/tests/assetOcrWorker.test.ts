// apps/worker/tests/assetOcrWorker.test.ts
import { deferred } from './helpers/deferred';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockSupabase = {
	from: vi.fn(),
	rpc: vi.fn(),
	storage: {
		from: vi.fn()
	}
};

const logWorkerErrorMock = vi.fn();

vi.mock('../src/lib/supabase', () => ({
	supabase: mockSupabase
}));

vi.mock('../src/lib/errorLogger', () => ({
	logWorkerError: logWorkerErrorMock
}));

const assetId = '17140000-0000-4000-8000-000000000002';
const projectId = '17140000-0000-4000-8000-000000000007';
const userId = '17140000-0000-4000-8000-000000000001';
const BASE_ASSET = {
	id: assetId,
	project_id: projectId,
	storage_project_id: projectId,
	storage_bucket: 'onto-assets',
	storage_path: `projects/${projectId}/assets/${assetId}/original.png`,
	content_type: 'image/png',
	ocr_status: 'pending',
	ocr_version: 1,
	ocr_started_at: null as string | null,
	extracted_text: null as string | null,
	extracted_text_source: 'ocr',
	extraction_summary: null,
	extraction_metadata: {},
	deleted_at: null
};

function wireAssetTable(
	asset: typeof BASE_ASSET,
	options: {
		// Resolves each update by its payload; defaults to a successful write.
		updateResult?: (payload: Record<string, unknown>) => { data: unknown; error: unknown };
	} = {}
) {
	const updatePayloads: Array<Record<string, unknown>> = [];
	const updateFilters: Array<Array<[string, unknown]>> = [];

	const query = (values: Record<string, unknown> | null) => {
		const filters: Array<[string, unknown]> = [];
		if (values) {
			updatePayloads.push(values);
			updateFilters.push(filters);
		}
		const run = () => {
			if (
				!asset ||
				!filters.every(([key, expected]) => {
					const actual = Reflect.get(asset, key);
					return Array.isArray(expected)
						? expected.includes(actual)
						: actual === expected;
				})
			)
				return { data: null, error: null };
			if (!values) return { data: { ...asset }, error: null };
			const result = options.updateResult?.(values) ?? {
				data: { id: asset.id },
				error: null
			};
			if (result.data && !result.error) Object.assign(asset, values);
			return result;
		};
		const by = (key: string, value: unknown) => {
			filters.push([key, value]);
			return builder;
		};
		const builder = {
			eq: by,
			is: by,
			in: by,
			select: () => builder,
			maybeSingle: async () => run(),
			then: (resolve: (value: ReturnType<typeof run>) => unknown) =>
				Promise.resolve(run()).then(resolve)
		};
		return builder;
	};
	const receipts = new Map<string, string>();
	let tick = 0;
	mockSupabase.rpc.mockImplementation(async (name: string, args: any) => {
		if (name === 'actor_has_project_member_access') {
			expect(args).toEqual({
				p_actor_id: 'actor-for-user',
				p_project_id: projectId,
				p_required_access: 'write'
			});
			return { data: true, error: null };
		}
		if (name === 'claim_asset_image_ocr') {
			expect(args.p_asset_id).toBe(assetId);
			expect(args.p_project_id).toBe(projectId);
			if (!asset || asset.ocr_status !== 'pending' || receipts.has(args.p_queue_row_id))
				return { data: null, error: null };
			const start = new Date(++tick).toISOString();
			receipts.set(args.p_queue_row_id, start);
			Object.assign(asset, { ocr_started_at: start, ocr_status: 'processing' });
			return { data: start, error: null };
		}
		expect(name).toBe('release_rejected_asset_image_ocr');
		expect(args.p_processing_token).toBe(OCR_JOB.processingToken);
		expect(receipts.get(args.p_queue_row_id)).toBe(args.p_started_at);
		receipts.delete(args.p_queue_row_id);
		Object.assign(asset, {
			ocr_started_at: null,
			ocr_status: args.p_retry ? 'pending' : 'failed'
		});
		return { data: null, error: null };
	});
	mockSupabase.from.mockImplementation((table: string) => {
		if (table === 'onto_assets')
			return {
				select: (fields: string) => {
					expect(fields.split(',').map((field) => field.trim())).toContain(
						'storage_project_id'
					);
					return query(null);
				},
				update: query
			};
		if (table === 'onto_actors')
			return {
				select: () => ({
					eq: (key: string, value: string) => ({
						maybeSingle: async () => ({
							data:
								key === 'user_id' && value === userId
									? { id: 'actor-for-user' }
									: null,
							error: null
						})
					})
				})
			};
		throw new Error('Unexpected table: ' + table);
	});

	return { updatePayloads, updateFilters };
}

function stubOcrResponse(output: Record<string, unknown>) {
	const fetchMock = vi.fn().mockResolvedValue({
		ok: true,
		json: async () => ({ choices: [{ message: { content: JSON.stringify(output) } }] })
	});
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}

const OCR_JOB = {
	id: 'job-ocr',
	queueRowId: '17140000-0000-4000-8000-000000000003',
	processingToken: '17140000-0000-4000-8000-000000000005',
	userId,
	attempts: 0,
	maxAttempts: 3,
	signal: new AbortController().signal,
	data: { assetId: assetId, projectId: projectId, userId: userId }
} as any;

function wireSignedUrlSuccess() {
	const createSignedUrl = vi.fn().mockResolvedValue({
		data: { signedUrl: 'https://signed.example/image.png' },
		error: null
	});
	mockSupabase.storage.from.mockReturnValue({ createSignedUrl });
	return { createSignedUrl };
}

async function importWorker() {
	vi.resetModules();
	return await import('../src/workers/assets/assetOcrWorker');
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubEnv('PRIVATE_OPENROUTER_API_KEY', 'test-openrouter-key');
	vi.stubEnv('OPENAI_API_KEY', '');
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe('asset OCR worker', () => {
	it('sends OCR only to OpenRouter with zero data retention required', async () => {
		wireAssetTable({ ...BASE_ASSET });
		wireSignedUrlSuccess();
		const fetchMock = stubOcrResponse({ extracted_text: 'Hi', summary: 'A sign' });

		const { processAssetOcrJob } = await importWorker();
		await processAssetOcrJob(OCR_JOB);

		const [url, init] = fetchMock.mock.calls[0]!;
		expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
		expect(init.headers.Authorization).toBe('Bearer test-openrouter-key');
		expect(JSON.parse(init.body)).toMatchObject({
			model: 'openai/gpt-4o-mini',
			provider: { data_collection: 'deny', zdr: true }
		});
	});

	it('never falls back to a direct OpenAI key when OpenRouter is not configured', async () => {
		process.env.PRIVATE_OPENROUTER_API_KEY = '';
		process.env.OPENAI_API_KEY = 'test-openai-key';
		wireAssetTable({ ...BASE_ASSET });
		wireSignedUrlSuccess();
		const fetchMock = stubOcrResponse({ extracted_text: 'Hi', summary: 'A sign' });

		const { processAssetOcrJob } = await importWorker();
		await expect(processAssetOcrJob(OCR_JOB)).rejects.toThrow(
			'Missing PRIVATE_OPENROUTER_API_KEY'
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('processes OCR successfully and persists complete status', async () => {
		const { updatePayloads } = wireAssetTable({ ...BASE_ASSET });
		const { createSignedUrl } = wireSignedUrlSuccess();

		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({
				choices: [
					{
						message: {
							content: JSON.stringify({
								extracted_text: 'Permit #1142 - Foundation inspection approved',
								summary: 'Inspection approval screenshot',
								confidence: 0.94,
								language: 'en'
							})
						}
					}
				]
			})
		});
		vi.stubGlobal('fetch', fetchMock);

		const { processAssetOcrJob } = await importWorker();
		const result = await processAssetOcrJob({
			...OCR_JOB,
			id: 'job-1',
			data: {
				assetId: assetId,
				projectId: projectId,
				userId: userId
			}
		} as any);

		expect(result.success).toBe(true);
		expect(result).toMatchObject({ ocrStatus: 'complete' });
		expect(createSignedUrl).toHaveBeenCalledWith(
			`projects/${projectId}/assets/${assetId}/original.png`,
			900
		);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(mockSupabase.rpc).toHaveBeenCalledWith(
			'claim_asset_image_ocr',
			expect.objectContaining({ p_asset_id: assetId })
		);
		expect(
			updatePayloads.some(
				(payload) =>
					payload.ocr_status === 'complete' &&
					typeof payload.extracted_text === 'string' &&
					payload.extracted_text_source === 'ocr'
			)
		).toBe(true);
		expect(logWorkerErrorMock).not.toHaveBeenCalled();
	});

	it('marks OCR job as failed and logs worker error on model failure', async () => {
		const { updatePayloads } = wireAssetTable({ ...BASE_ASSET });
		wireSignedUrlSuccess();

		const fetchMock = vi.fn().mockResolvedValue({
			ok: false,
			status: 500,
			json: async () => ({
				error: { message: 'Model overloaded' }
			})
		});
		vi.stubGlobal('fetch', fetchMock);

		const { processAssetOcrJob } = await importWorker();

		await expect(
			processAssetOcrJob({
				...OCR_JOB,
				id: 'job-2',
				data: {
					assetId: assetId,
					projectId: projectId,
					userId: userId
				}
			} as any)
		).rejects.toThrow('HTTP 500');

		expect(
			updatePayloads.some(
				(payload) =>
					payload.ocr_status === 'failed' &&
					typeof payload.ocr_error === 'string' &&
					String(payload.ocr_error).includes('HTTP 500')
			)
		).toBe(true);
		expect(logWorkerErrorMock).toHaveBeenCalledTimes(1);
	});

	it('preserves manual OCR text unless forceOverwrite is true', async () => {
		const manualAsset = {
			...BASE_ASSET,
			extracted_text: 'Manual corrected text',
			extracted_text_source: 'manual'
		};
		const { updatePayloads } = wireAssetTable(manualAsset);

		const { processAssetOcrJob } = await importWorker();
		const result = await processAssetOcrJob({
			...OCR_JOB,
			id: 'job-3',
			data: {
				assetId: assetId,
				projectId: projectId,
				userId: userId,
				forceOverwrite: false
			}
		} as any);

		expect(result.success).toBe(true);
		expect(result).toMatchObject({ skipped: true, reason: 'manual_preserved' });
		expect(updatePayloads).toHaveLength(1);
		expect(updatePayloads[0].ocr_status).toBe('complete');
		expect(mockSupabase.storage.from).not.toHaveBeenCalled();
	});

	it('completes an image with no readable text instead of retrying the paid call', async () => {
		const { updatePayloads } = wireAssetTable({ ...BASE_ASSET });
		wireSignedUrlSuccess();
		const fetchMock = stubOcrResponse({
			extracted_text: '',
			has_readable_text: false,
			summary: 'A photo of a sunset'
		});

		const { processAssetOcrJob } = await importWorker();
		const result = await processAssetOcrJob(OCR_JOB);

		expect(result).toMatchObject({ ocrStatus: 'complete' });
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(updatePayloads.at(-1)).toMatchObject({
			ocr_status: 'complete',
			extracted_text: '',
			extraction_summary: 'A photo of a sunset'
		});
	});

	it('preserves headers, empty cells and dates from a table screenshot', async () => {
		const { updatePayloads } = wireAssetTable({ ...BASE_ASSET });
		wireSignedUrlSuccess();
		stubOcrResponse({
			has_readable_text: true,
			extracted_text: [
				['Checkpoint', 'Owner', 'Date'],
				['Outage', '', '22/3/2027']
			],
			summary: 'A schedule'
		});
		const { processAssetOcrJob } = await importWorker();
		await processAssetOcrJob(OCR_JOB);
		expect(updatePayloads.at(-1)).toMatchObject({
			ocr_status: 'complete',
			extracted_text: 'Checkpoint\tOwner\tDate\nOutage\t\t22/3/2027'
		});
	});

	it.each([true, undefined])(
		'holds a summary-only read until a user requests a re-read (%s)',
		async (hasReadableText) => {
			const { updatePayloads } = wireAssetTable({ ...BASE_ASSET });
			wireSignedUrlSuccess();
			const fetchMock = stubOcrResponse({
				has_readable_text: hasReadableText,
				extracted_text: '',
				summary: 'A schedule'
			});
			const { processAssetOcrJob } = await importWorker();
			await expect(processAssetOcrJob(OCR_JOB)).rejects.toThrow('no transcript');
			expect(fetchMock).toHaveBeenCalledTimes(1);
			expect(updatePayloads.at(-1)?.ocr_status).toBe('failed');
		}
	);

	it('fails the job when the completion write fails instead of reporting success', async () => {
		const { updatePayloads } = wireAssetTable(
			{ ...BASE_ASSET },
			{
				updateResult: (payload) =>
					payload.ocr_status === 'complete'
						? { data: null, error: { message: 'connection reset' } }
						: { data: { id: assetId }, error: null }
			}
		);
		wireSignedUrlSuccess();
		stubOcrResponse({ extracted_text: 'Invoice 42', summary: 'An invoice' });

		const { processAssetOcrJob } = await importWorker();

		await expect(processAssetOcrJob(OCR_JOB)).rejects.toThrow('connection reset');
		expect(updatePayloads.at(-1)?.ocr_status).toBe('failed');
	});

	it('does not overwrite text the user saved while OCR was running', async () => {
		const { updatePayloads, updateFilters } = wireAssetTable(
			{ ...BASE_ASSET, ocr_version: 4 },
			{
				// The manual save bumped ocr_version, so the fenced write matches no row.
				updateResult: (payload) =>
					payload.ocr_status === 'complete'
						? { data: null, error: null }
						: { data: { id: assetId }, error: null }
			}
		);
		wireSignedUrlSuccess();
		stubOcrResponse({ extracted_text: 'Machine text', summary: 'An image' });

		const { processAssetOcrJob } = await importWorker();
		const result = await processAssetOcrJob(OCR_JOB);

		expect(result).toMatchObject({ skipped: true, reason: 'already_saved_or_superseded' });
		expect(updateFilters.at(-1)).toContainEqual(['ocr_version', 4]);
		expect(updatePayloads.some((payload) => payload.ocr_status === 'failed')).toBe(false);
	});

	it('does not retry when the asset no longer exists', async () => {
		wireAssetTable(null as any);

		const { processAssetOcrJob } = await importWorker();
		const { classifyQueueError } = await import('../src/lib/queueErrors');
		const error = await processAssetOcrJob(OCR_JOB).catch((caught) => caught);

		expect(error?.name).toBe('PermanentQueueError');
		expect(classifyQueueError(error).kind).toBe('permanent');
	});
});

// Failure: untrusted or stale job metadata reaches private Storage or changes an unrelated asset.
// Trigger: an invalid ID, owner mismatch, revoked writer, moved asset, or invalid stored object pointer.
// Expected: rejection before any file read or provider request, with no cross-project failure cleanup.
it.each([
	'invalid id',
	'metadata owner',
	'revoked writer',
	'moved asset',
	'wrong object',
	'wrong PDF object'
])('blocks %s before reading the file', async (fault) => {
	const asset = { ...BASE_ASSET };
	const data = { ...OCR_JOB.data };
	if (fault === 'invalid id') data.assetId = 'invalid';
	if (fault === 'metadata owner') data.userId = assetId;
	if (fault === 'moved asset') asset.project_id = userId;
	if (fault.includes('object')) asset.storage_path = 'unrelated/original';
	if (fault === 'wrong PDF object') asset.content_type = 'application/pdf';
	const { updatePayloads } = wireAssetTable(asset);
	if (fault === 'revoked writer')
		mockSupabase.rpc.mockResolvedValueOnce({ data: false, error: null });
	const http = stubOcrResponse({ extracted_text: 'text' });
	const { processAssetOcrJob } = await importWorker();
	await expect(processAssetOcrJob({ ...OCR_JOB, data })).rejects.toMatchObject({
		kind: 'permanent'
	});
	expect(http).not.toHaveBeenCalled();
	expect(mockSupabase.storage.from).not.toHaveBeenCalled();
	if (!fault.includes('object')) expect(updatePayloads).toHaveLength(0);
});

// Failure: after a project move OCR either reads the wrong object or rejects the legitimate upload.
// Trigger: the current project grants write access but the immutable storage project differs.
// Expected: only the original object for that asset is signed.
it('reads a moved upload from its storage project', async () => {
	const asset = {
		...BASE_ASSET,
		storage_project_id: userId,
		storage_path: `projects/${userId}/assets/${assetId}/original.png`
	};
	wireAssetTable(asset);
	const { createSignedUrl } = wireSignedUrlSuccess();
	stubOcrResponse({ extracted_text: 'moved' });
	const { processAssetOcrJob } = await importWorker();
	await expect(processAssetOcrJob(OCR_JOB)).resolves.toMatchObject({ ocrStatus: 'complete' });
	expect(createSignedUrl).toHaveBeenCalledWith(asset.storage_path, 900);
});

// Failure: two workers pay for one image, or a replay pays again after a committed save.
// Trigger: hold the provider response while a distinct queue row runs, then replay after completion.
// Expected: the second worker skips and all three invocations together make one HTTP POST.
it('submits once during overlap and after completion', async () => {
	wireAssetTable({ ...BASE_ASSET });
	wireSignedUrlSuccess();
	const entered = deferred<void>(),
		reply = deferred<Response>();
	const http = vi.fn(async () => {
		entered.resolve();
		return reply.promise;
	});
	vi.stubGlobal('fetch', http);
	const { processAssetOcrJob } = await importWorker();
	const first = processAssetOcrJob(OCR_JOB);
	await entered.promise;
	try {
		await expect(
			processAssetOcrJob({ ...OCR_JOB, queueRowId: projectId })
		).resolves.toMatchObject({ skipped: true });
	} finally {
		reply.resolve(
			Response.json({ choices: [{ message: { content: '{"extracted_text":"paid"}' } }] })
		);
		await first;
	}
	await expect(processAssetOcrJob(OCR_JOB)).resolves.toMatchObject({ skipped: true });
	expect(http).toHaveBeenCalledTimes(1);
});

// Failure: an ambiguous response is automatically resubmitted or a credit/rate rejection loses queue backoff.
// Trigger: the first POST receives a transport failure, 402 or 429, and the queue redelivers.
// Expected: uncertain delivery stays held; only a confirmed rejection authorizes another POST.
it.each([0, 402, 429])('handles provider outcome %s across queue attempts', async (status) => {
	const asset = { ...BASE_ASSET };
	wireAssetTable(asset);
	wireSignedUrlSuccess();
	const http = vi.fn(async () => {
		if (!status) throw new Error('response lost');
		return new Response(null, { status });
	});
	vi.stubGlobal('fetch', http);
	const { processAssetOcrJob } = await importWorker();
	await expect(processAssetOcrJob(OCR_JOB)).rejects.toThrow();
	const second = processAssetOcrJob({ ...OCR_JOB, attempts: 2 });
	if (status) await expect(second).rejects.toThrow();
	else await expect(second).rejects.toMatchObject({ kind: 'permanent' });
	expect(http).toHaveBeenCalledTimes(status ? 2 : 1);
	expect(asset.ocr_status).toBe('failed');
});

// Failure: losing the save acknowledgement marks an already-completed asset failed and repeats billing.
// Trigger: inject an error immediately before or after the first save commits, then restart.
// Expected: one provider POST, the saved text remains complete, and the second job skips.
it.each(['before', 'after'])('keeps the paid result on a fault %s commit', async (cut) => {
	const asset = { ...BASE_ASSET };
	let injected = false;
	wireAssetTable(asset, {
		updateResult: (values) => {
			if (!injected && values.ocr_status === 'complete') {
				injected = true;
				if (cut === 'after') Object.assign(asset, values);
				return { data: null, error: { message: 'lost acknowledgement' } };
			}
			return { data: { id: assetId }, error: null };
		}
	});
	wireSignedUrlSuccess();
	const http = stubOcrResponse({ extracted_text: 'Paid words' });
	const { processAssetOcrJob } = await importWorker();
	await processAssetOcrJob(OCR_JOB);
	await expect(processAssetOcrJob(OCR_JOB)).resolves.toMatchObject({ skipped: true });
	expect(asset).toMatchObject({ ocr_status: 'complete', extracted_text: 'Paid words' });
	expect(http).toHaveBeenCalledTimes(1);
});

// Failure: the worker dies after submitting an image, before its success or failure handler can run.
// Trigger: abandon a pending HTTP response and run a fresh worker against the durable processing state.
// Expected: no second POST or change to the pending result. SQL separately verifies stalled-job recovery.
it('holds image OCR when the provider response never reaches the worker', async () => {
	const asset = { ...BASE_ASSET };
	wireAssetTable(asset);
	wireSignedUrlSuccess();
	const sent = deferred<void>();
	const http = vi.fn(async () => {
		sent.resolve();
		return new Promise<Response>(() => {});
	});
	vi.stubGlobal('fetch', http);
	const { processAssetOcrJob } = await importWorker();
	void processAssetOcrJob(OCR_JOB);
	await sent.promise;
	await expect(
		processAssetOcrJob({ ...OCR_JOB, processingToken: assetId })
	).resolves.toMatchObject({ skipped: true });
	expect(asset.ocr_status).toBe('processing');
	expect(http).toHaveBeenCalledTimes(1);
});

// Failure: the worker sends after an ungranted or unacknowledged database claim.
// Trigger: signing succeeds, but the claim returns no permission or its response is lost.
// Expected: no HTTP call and no failure cleanup that could erase the actual owner's result.
it.each(['denied', 'lost'])('requires an acknowledged dispatch (%s)', async (outcome) => {
	const { updatePayloads } = wireAssetTable({ ...BASE_ASSET });
	mockSupabase.rpc.mockResolvedValueOnce({ data: true, error: null }).mockResolvedValueOnce({
		data: null,
		error: outcome === 'lost' ? { message: 'claim reply lost' } : null
	});
	wireSignedUrlSuccess();
	const http = stubOcrResponse({ extracted_text: 'text' });
	const { processAssetOcrJob } = await importWorker();
	const result = processAssetOcrJob(OCR_JOB);
	if (outcome === 'lost') await expect(result).rejects.toThrow('claim reply lost');
	else await expect(result).resolves.toMatchObject({ skipped: true });
	expect(http).not.toHaveBeenCalled();
	expect(updatePayloads).toHaveLength(0);
});
