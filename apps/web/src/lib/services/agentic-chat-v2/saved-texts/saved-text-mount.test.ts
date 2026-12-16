// apps/web/src/lib/services/agentic-chat-v2/saved-texts/saved-text-mount.test.ts
import { describe, expect, it, vi } from 'vitest';
import { READ_SAVED_TEXT_TOOL_NAME, type ChatToolDefinition } from '@buildos/shared-types';
import { getGatewaySurfaceForProfile } from '@buildos/agentic-chat-runtime/catalog';
import { applyEmailSurfaceMount } from '../email-surface-mount.server';
import {
	buildPreparedPromptKey,
	buildPreparedPromptSurface,
	type PreparedPromptRow
} from '../prepared-prompt-cache';
import { inspectPreparedPromptForWorkerAdmission } from '../prepared-prompt-consumer.server';
import { applySavedTextSurfaceMount, shouldMountSavedTextTool } from './saved-text-mount';

const SURFACE_KEY = 'worker_realtime:global';

function names(tools: ChatToolDefinition[]): string[] {
	return tools.map((tool) => tool.function?.name ?? '');
}

/** The tool list both admission and prewarm build: email mount, then the saved-text mount. */
function surface(savedTextCount: number): ChatToolDefinition[] {
	return applySavedTextSurfaceMount(
		applyEmailSurfaceMount(getGatewaySurfaceForProfile('global'), false),
		shouldMountSavedTextTool(savedTextCount)
	);
}

describe('saved-text tool mount', () => {
	it('adds read_saved_text only when the chat has a saved text', () => {
		const base = getGatewaySurfaceForProfile('global');
		expect(names(base)).not.toContain(READ_SAVED_TEXT_TOOL_NAME);
		// A chat with no saved text sends exactly today's tool list.
		expect(surface(0)).toEqual(base);
		const mounted = surface(1);
		expect(names(mounted)).toEqual([...names(base), READ_SAVED_TEXT_TOOL_NAME]);
	});

	it('is idempotent when the tool is already on the surface', () => {
		const once = surface(1);
		expect(applySavedTextSurfaceMount(once, true)).toEqual(once);
	});
});

function preparedRow(tools: ChatToolDefinition[]): { key: string; row: PreparedPromptRow } {
	const id = '11111111-1111-4111-8111-111111111111';
	const createdAt = new Date(Date.now() - 5_000).toISOString();
	const contextPayload = { contextType: 'global', data: {} };
	const { key, nonceSha256 } = buildPreparedPromptKey(id);
	const prepared = buildPreparedPromptSurface({
		surfaceProfile: 'global',
		contextType: 'global',
		contextPayload,
		conversationSummary: null,
		tools,
		envelope: {
			promptVariant: 'lite',
			systemPrompt: 'System prompt',
			sections: [],
			contextInventory: null,
			toolsSummary: null
		} as never,
		createdAt
	});
	return {
		key,
		row: {
			id,
			user_id: 'user-1',
			session_id: 'session-1',
			cache_key: 'v2|global|none|none|none',
			context_type: 'global',
			context_payload: contextPayload,
			conversation_summary: null,
			prepared_surfaces: { [prepared.surface_profile]: prepared },
			default_surface_profile: 'global',
			prompt_variant: 'lite',
			history_for_model: [],
			history_compressed: false,
			history_strategy: 'raw_history',
			raw_history_count: 0,
			history_for_model_count: 0,
			nonce_sha256: nonceSha256,
			expires_at: '2099-01-01T00:00:00.000Z',
			consumed_at: null,
			created_at: createdAt,
			updated_at: createdAt
		} as unknown as PreparedPromptRow
	};
}

function storeReturning(row: PreparedPromptRow) {
	const from = vi.fn(() => {
		const builder: Record<string, unknown> = {};
		for (const method of ['select', 'eq', 'is', 'order', 'limit']) {
			builder[method] = vi.fn(() => builder);
		}
		builder.maybeSingle = vi.fn(async () => ({ data: row, error: null }));
		builder.then = (onfulfilled: (value: unknown) => unknown) =>
			Promise.resolve({ data: [], error: null }).then(onfulfilled);
		return builder;
	});
	return { from };
}

async function inspect(preparedTools: ChatToolDefinition[], admissionTools: ChatToolDefinition[]) {
	const { key, row } = preparedRow(preparedTools);
	return inspectPreparedPromptForWorkerAdmission({
		supabase: storeReturning(row) as never,
		key,
		userId: 'user-1',
		sessionId: 'session-1',
		cacheKey: 'v2|global|none|none|none',
		surfaceProfile: SURFACE_KEY,
		contextType: 'global',
		tools: admissionTools
	});
}

describe('prewarm and admission agree on the saved-text tool', () => {
	it('adopts a ready-made prompt when both mounted it for a chat with a saved text', async () => {
		const tools = surface(1);
		await expect(inspect(tools, tools)).resolves.toMatchObject({ hit: true });
	});

	it('rejects a ready-made prompt built before the chat had a saved text', async () => {
		const result = await inspect(surface(0), surface(1));
		expect(result).toMatchObject({ hit: false, reason: 'stale_harness' });
	});

	it('changes nothing for a chat with no saved text', async () => {
		const base = getGatewaySurfaceForProfile('global');
		await expect(inspect(base, surface(0))).resolves.toMatchObject({ hit: true });
	});
});
