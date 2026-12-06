// apps/worker/tests/documentOutlineRefresh.test.ts
import { describe, expect, it, vi } from 'vitest';
import {
	extractOutline,
	hashDocumentContent
} from '@buildos/shared-agent-ops/utils/document-outline';
import {
	refreshDocumentOutline,
	type OutlineRefreshClient
} from '../src/workers/embeddings/documentOutlineRefresh';

const DOC = '50000000-0000-4000-8000-000000000005';
const TEXT = '## Budget\n$300K.\n## Team\nBoard.';

function fakeClient(row: Record<string, unknown> | null, writeError = false) {
	const rpc = vi.fn<OutlineRefreshClient['rpc']>().mockResolvedValue({
		data: !writeError,
		error: writeError ? { message: 'denied' } : null
	});
	const query = {
		select: () => query,
		eq: () => query,
		maybeSingle: async () => ({ data: row, error: null })
	};
	return { client: { from: () => query, rpc }, rpc };
}

describe('refreshDocumentOutline', () => {
	it('writes a missing outline, guarded by the hash it was computed from', async () => {
		const hash = hashDocumentContent(TEXT);
		const { client, rpc } = fakeClient({
			content: TEXT,
			content_hash: hash,
			outline: null,
			deleted_at: null
		});
		await expect(refreshDocumentOutline(client, DOC)).resolves.toBe('written');
		expect(rpc).toHaveBeenCalledWith('onto_document_refresh_outline', {
			p_document_id: DOC,
			p_content_hash: hash,
			p_outline: extractOutline(TEXT)
		});
		rpc.mockResolvedValue({ data: false, error: null });
		await expect(refreshDocumentOutline(client, DOC)).resolves.toBe('skipped');
	});

	it('leaves a fresh outline alone and skips deleted documents', async () => {
		const hash = hashDocumentContent(TEXT);
		const fresh = fakeClient({
			content: TEXT,
			content_hash: hash,
			outline: extractOutline(TEXT),
			deleted_at: null
		});
		await expect(refreshDocumentOutline(fresh.client, DOC)).resolves.toBe('fresh');
		const deleted = fakeClient({
			content: TEXT,
			content_hash: hash,
			outline: null,
			deleted_at: '2026-11-01T00:00:00Z'
		});
		await expect(refreshDocumentOutline(deleted.client, DOC)).resolves.toBe('skipped');
		expect(fresh.rpc).not.toHaveBeenCalled();
		expect(deleted.rpc).not.toHaveBeenCalled();
	});

	it('never throws, so the embedding job still runs', async () => {
		const { client } = fakeClient(
			{
				content: TEXT,
				content_hash: hashDocumentContent(TEXT),
				outline: extractOutline('## Old'),
				deleted_at: null
			},
			true
		);
		await expect(refreshDocumentOutline(client, DOC)).resolves.toBe('failed');
		const broken = {
			from: () => {
				throw new Error('network');
			}
		} as unknown as OutlineRefreshClient;
		await expect(refreshDocumentOutline(broken, DOC)).resolves.toBe('failed');
	});
});
