// apps/web/src/routes/api/account/exports/[id]/download/server.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { loadExportById } from '$lib/server/user-data-export';
import type { RequestHandler } from './$types';
import { exportRow, fakeUserClient, routeEvent } from '$lib/test-helpers/fake-user-data-exports';

const createSignedUrl = vi.fn();
vi.mock('$lib/supabase/admin', () => ({
	createAdminSupabaseClient: () => ({
		storage: {
			from: (bucket: string) => ({
				createSignedUrl: (...args: unknown[]) => createSignedUrl(bucket, ...args)
			})
		}
	})
}));
vi.mock('$lib/server/route-error', async () => {
	const { ApiResponse } = await import('$lib/utils/api-response');
	return {
		routeErrorResponse: vi.fn(async () =>
			ApiResponse.error('Could not prepare your download', 500)
		)
	};
});

vi.mock('../../../../../../../../worker/src/lib/supabase', () => ({ supabase: {} }));
import { processUserDataExportJob } from '../../../../../../../../worker/src/workers/export/userDataExportWorker';
import { GET } from './+server';

type Event = Parameters<RequestHandler>[0];
const EXPORT_ID = '33333333-3333-4333-8333-333333333333';
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

function signedResponse(exp: number) {
	const payload = Buffer.from(JSON.stringify({ exp })).toString('base64url');
	return {
		data: { signedUrl: `https://storage.test/signed?token=header.${payload}.signature` },
		error: null
	};
}

function readyRow(overrides: Parameters<typeof exportRow>[0] = {}) {
	return exportRow({
		id: EXPORT_ID,
		status: 'ready',
		storage_path: `user-1/${EXPORT_ID}.zip`,
		part_count: 1,
		byte_size: 2048,
		completed_at: '2026-09-24T12:00:00.000Z',
		expires_at: inDays(7),
		...overrides
	});
}

function download(
	rows: ReturnType<typeof exportRow>[],
	options: { userId?: string | null; part?: string; id?: string } = {}
) {
	const { client } = fakeUserClient(rows);
	const id = options.id ?? EXPORT_ID;
	const query = options.part === undefined ? '' : `?part=${options.part}`;
	return GET(
		routeEvent(client, {
			userId: options.userId,
			params: { id },
			url: `https://build-os.test/api/account/exports/${id}/download${query}`
		}) as unknown as Event
	);
}

describe('GET /api/account/exports/[id]/download', () => {
	beforeEach(() => {
		createSignedUrl.mockReset();
		createSignedUrl.mockImplementation((_bucket, _path, ttl) =>
			signedResponse(Math.floor(Date.now() / 1000) + ttl)
		);
	});

	it('requires a session', async () => {
		const response = await download([readyRow()], { userId: null });
		expect(response.status).toBe(401);
		expect(createSignedUrl).not.toHaveBeenCalled();
	});

	it('redirects the owner to a one-hour signed URL for the zip', async () => {
		const response = await download([readyRow()]);

		expect(response.status).toBe(303);
		expect(response.headers.get('location')).toBe(
			createSignedUrl.mock.results[0]!.value.data.signedUrl
		);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(createSignedUrl).toHaveBeenCalledWith(
			'user-exports',
			`user-1/${EXPORT_ID}.zip`,
			3600,
			{
				download: 'buildos-data-2026-09-24.zip'
			}
		);
	});

	it('signs later parts by their part name', async () => {
		const response = await download([readyRow({ part_count: 3 })], { part: '2' });
		expect(response.status).toBe(303);
		expect(createSignedUrl).toHaveBeenCalledWith(
			'user-exports',
			`user-1/${EXPORT_ID}.part2.zip`,
			3600,
			{ download: 'buildos-data-2026-09-24-part2.zip' }
		);
	});

	it('does not reveal or sign another user’s export', async () => {
		const response = await download([
			readyRow({ user_id: 'user-2', storage_path: `user-2/${EXPORT_ID}.zip` })
		]);
		expect(response.status).toBe(404);
		expect(createSignedUrl).not.toHaveBeenCalled();
	});

	it.each([
		['status expired', { status: 'expired', storage_path: null }],
		['window passed', { expires_at: inDays(-1) }]
	])('answers 410 once the download expired (%s)', async (_label, overrides) => {
		const response = await download([readyRow(overrides)]);
		expect(response.status).toBe(410);
		expect(createSignedUrl).not.toHaveBeenCalled();
	});

	it.each(['queued', 'running', 'failed'])(
		'answers 409 while the export is %s',
		async (status) => {
			const response = await download([
				exportRow({ id: EXPORT_ID, status, expires_at: null, storage_path: null })
			]);
			expect(response.status).toBe(409);
			expect(createSignedUrl).not.toHaveBeenCalled();
		}
	);

	it('rejects parts that do not exist and malformed input', async () => {
		expect((await download([readyRow({ part_count: 2 })], { part: '3' })).status).toBe(404);
		expect((await download([readyRow()], { part: '0' })).status).toBe(400);
		expect((await download([readyRow()], { part: 'x' })).status).toBe(400);
		expect((await download([readyRow()], { id: 'not-a-uuid' })).status).toBe(404);
		expect(createSignedUrl).not.toHaveBeenCalled();
	});

	// Failure: a late download remains usable beyond the original export deadline.
	// Trigger: download a published retry, replay its queue job, then download again near the original expiry.
	// Expected: both signed lifetimes end at the original deadline and a subsecond window gets no link.
	it('bounds every signature by the remaining whole seconds', async () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date('2026-11-29T12:00:00Z'));
			const userId = '00000000-0000-4000-8000-000000000001';
			const row = readyRow({
				user_id: userId,
				storage_path: `${userId}/${EXPORT_ID}.aaaaaaaa-0000-4000-8000-000000000001.zip`,
				expires_at: '2026-11-29T12:01:30.500Z'
			});
			expect((await download([row], { userId })).status).toBe(303);
			vi.advanceTimersByTime(60_000);
			const { client, rpcCalls } = fakeUserClient([row]);
			const replay = await processUserDataExportJob(
				{
					id: 'export-replay',
					correlationId: null,
					userId,
					attempts: 1,
					data: { userId, exportId: EXPORT_ID },
					signal: new AbortController().signal,
					updateProgress: vi.fn(),
					log: vi.fn()
				},
				{ db: client as unknown as Parameters<typeof loadExportById>[0] }
			);
			expect(replay).toMatchObject({ success: false, skipped: true, reason: 'ready' });
			expect(rpcCalls).toHaveLength(0);
			expect((await download([row], { userId })).status).toBe(303);
			vi.advanceTimersByTime(30_000);
			expect((await download([row], { userId })).status).toBe(410);
			expect(createSignedUrl.mock.calls.map((call) => call[2])).toEqual([90, 30]);
		} finally {
			vi.useRealTimers();
		}
	});

	// Failure: a slow signer starts the requested relative lifetime after the route calculated it.
	// Trigger: Storage returns tokens whose actual expiry exceeds the export deadline.
	// Expected: a late token never reaches the browser, including on a second signing attempt.
	it('withholds links that Storage signed past the deadline', async () => {
		const deadline = Date.parse('2026-11-30T12:00:00Z');
		vi.useFakeTimers();
		try {
			vi.setSystemTime(deadline - 90_000);
			const row = readyRow({ expires_at: new Date(deadline).toISOString() });
			const late = signedResponse(deadline / 1000 + 1);
			createSignedUrl.mockResolvedValueOnce(late);
			const response = await download([row]);
			expect(response.status).toBe(303);
			expect(response.headers.get('location')).not.toBe(late.data.signedUrl);
			createSignedUrl.mockResolvedValue(late);
			const refused = await download([row]);
			expect(refused.headers.get('location')).toBeNull();
			expect(refused.status).toBe(500);
		} finally {
			vi.useRealTimers();
		}
	});

	// Failure: the signer follows another archive's saved pointer or mixes parts from a retry.
	// Trigger: an owned row points to a different export, or contains the winning retry's first part.
	// Expected: reject a mismatched pointer and sign exactly the winning set's second part.
	it('binds every part to the owner, export and published attempt', async () => {
		const base = `user-1/${EXPORT_ID}.aaaaaaaa-0000-4000-8000-000000000001`;
		for (const storage_path of [
			`user-2/${EXPORT_ID}.zip`,
			'user-1/aaaaaaaa-0000-4000-8000-000000000001.zip'
		]) {
			expect((await download([readyRow({ storage_path })])).status).not.toBe(303);
		}
		const row = readyRow({ storage_path: base + '.zip', part_count: 2 });
		expect((await download([row], { part: '2' })).status).toBe(303);
		expect(createSignedUrl.mock.calls.map((call) => call[1])).toEqual([base + '.part2.zip']);
	});

	it('fails closed when signing fails', async () => {
		createSignedUrl.mockResolvedValue({ data: null, error: { message: 'boom' } });
		expect((await download([readyRow()])).status).toBe(500);
	});
});
