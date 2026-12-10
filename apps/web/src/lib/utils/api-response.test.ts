// apps/web/src/lib/utils/api-response.test.ts
import { describe, expect, it } from 'vitest';
import { ApiResponse } from './api-response';

describe('ApiResponse cache headers', () => {
	it('keeps cached JSON private unless the caller opts into a shared cache', () => {
		const response = ApiResponse.success({ tasks: [] }, undefined, { maxAge: 60 });
		expect(response.headers.get('Cache-Control')).toBe('private, max-age=60');

		expect(ApiResponse.cached({ tasks: [] }).headers.get('Cache-Control')).toBe(
			'private, max-age=300'
		);
	});

	it('marks a response public only when explicitly requested', () => {
		const response = ApiResponse.cached({ page: 'public' }, undefined, 300, {
			public: true,
			staleWhileRevalidate: 3600
		});
		expect(response.headers.get('Cache-Control')).toBe(
			'public, max-age=300, stale-while-revalidate=3600'
		);
	});
});

describe('ApiResponse.revalidated', () => {
	const ask = (etag?: string) =>
		new Request(
			'https://build-os.com/api/x',
			etag ? { headers: { 'If-None-Match': etag } } : {}
		);

	it('sends the list with a fingerprint the first time', async () => {
		const response = ApiResponse.revalidated(ask(), { runs: [{ id: 1 }] });
		expect(response.status).toBe(200);
		expect(response.headers.get('ETag')).toMatch(/^"[0-9a-f]{32}"$/);
		expect(response.headers.get('Cache-Control')).toBe('private, no-cache');
		expect((await response.json()).data).toEqual({ runs: [{ id: 1 }] });
	});

	it('answers an empty 304 when nothing changed, even if a CDN weakened the fingerprint', async () => {
		const etag = ApiResponse.revalidated(ask(), { runs: [] }).headers.get('ETag')!;
		for (const sent of [etag, `W/${etag}`, `"other", ${etag}`]) {
			const response = ApiResponse.revalidated(ask(sent), { runs: [] });
			expect(response.status).toBe(304);
			expect(await response.text()).toBe('');
			expect(response.headers.get('ETag')).toBe(etag);
		}
	});

	it('sends the new list when it changed', () => {
		const etag = ApiResponse.revalidated(ask(), { runs: [] }).headers.get('ETag')!;
		expect(ApiResponse.revalidated(ask(etag), { runs: [{ id: 2 }] }).status).toBe(200);
	});

	it('ignores fields left out of the fingerprint, like a read-at time', () => {
		const first = ApiResponse.revalidated(
			ask(),
			{ live: { at: '10:00', cards: [] } },
			{ fingerprintOf: { cards: [] } }
		);
		const again = ApiResponse.revalidated(
			ask(first.headers.get('ETag')!),
			{ live: { at: '10:01', cards: [] } },
			{ fingerprintOf: { cards: [] } }
		);
		expect(again.status).toBe(304);
	});
});
