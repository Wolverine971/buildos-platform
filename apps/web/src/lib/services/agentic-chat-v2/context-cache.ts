// apps/web/src/lib/services/agentic-chat-v2/context-cache.ts
import type { ChatContextType, ChatSession } from '@buildos/shared-types';
import type { ProjectFocus } from '$lib/types/agent-chat-enhancement';
import { buildAgenticChatContextCacheKeyInput, normalizeAgenticChatContextType } from './scope';

export const FASTCHAT_CONTEXT_CACHE_TTL_MS = 2 * 60 * 1000;
// 4 (2026-09-21): snapshots gained `userDisplayName`; bumping retires cached
// snapshots that predate it so the identity line names the user on the next
// turn instead of whenever the old snapshot happens to expire.
// 5 (2026-09-26, project stewards beta): project snapshots can carry a
// `steward` packet. Local dev and production share one database, so a
// snapshot written by code that predates stewards must not satisfy code that
// renders them (the steward would silently vanish until the snapshot expired).
// 6 (2026-09-29, tasker 113): the context RPCs stopped returning archived
// records. A snapshot built before that could still list archived tasks as
// overdue live work.
// 7 (2026-09-30, project hierarchy phase 1): project snapshots can carry a
// `project_family` (parent, shared-docs shelf, sub-projects). A snapshot from
// code that predates it would hide the hierarchy until it expired.
// 8 (2026-10-23, tasker 146): global snapshots carry `lay_of_the_land` (recent
// conversations and the Workspace shelf). An older snapshot would open Workspace
// chat without them until it expired.
// 9: child project entries carry their actor-specific write capability.
// 10 (2026-12-04, chat hierarchy review): calendar snapshots carry the Everything
// context and a `calendar_view`; project snapshots carry `viewer` and
// `other_projects`; global snapshots carry `shared_projects`. An older calendar
// snapshot holds only the Workspace id, so the chat would open blind until it expired.
// 11 (2026-12-05, You Are Here): project and calendar snapshots can carry a `frame` (where
// the opened item sits, its neighbors, the person's own tasks in a shared project). An older
// snapshot has none, so a shared project would keep guessing "my tasks" until it expired.
export const FASTCHAT_CONTEXT_CACHE_VERSION = 11;

export type FastChatPromptContextSnapshot = {
	contextType: ChatContextType;
	entityId?: string | null;
	projectId?: string | null;
	projectName?: string | null;
	focusEntityType?: string | null;
	focusEntityId?: string | null;
	focusEntityName?: string | null;
	contextLoadSource?:
		| 'rpc'
		| 'rpc_null_fallback'
		| 'rpc_error_fallback'
		| 'fallback'
		| 'none'
		| 'unknown_cached';
	/** IANA zone the prompt clock renders in; null means "fall back to UTC". */
	timezone?: string | null;
	/** The user's display name for the identity line; null renders "the signed-in user". */
	userDisplayName?: string | null;
	data?: Record<string, unknown> | string | null;
};

type FastChatContextLoadSource = NonNullable<FastChatPromptContextSnapshot['contextLoadSource']>;
const FASTCHAT_CONTEXT_LOAD_SOURCES = new Set<FastChatContextLoadSource>([
	'rpc',
	'rpc_null_fallback',
	'rpc_error_fallback',
	'fallback',
	'none',
	'unknown_cached'
]);

export type FastChatContextCache = {
	version: number;
	key: string;
	created_at: string;
	/** Source generation used to reject a snapshot after project/global writes. */
	invalidation_token?: string | null;
	/** When the reusable server-side snapshot was originally materialized. */
	materialized_at?: string | null;
	context: FastChatPromptContextSnapshot;
};

/** Browser readiness only; reusable context stays in the server-side snapshot store. */
export type FastChatContextWarmReceipt = Pick<
	FastChatContextCache,
	'version' | 'key' | 'created_at'
>;

/** Legacy session caches must not ride browser responses or worker session events. */
export function withoutFastChatContextCache(
	metadata: ChatSession['agent_metadata']
): ChatSession['agent_metadata'] {
	if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return metadata;
	const { fastchat_context_cache: _cache, ...rest } = metadata;
	return rest;
}

export function buildFastChatContextCacheKey(params: {
	contextType: ChatContextType;
	entityId?: string | null;
	projectFocus?: Pick<ProjectFocus, 'focusType' | 'focusEntityId' | 'projectId'> | null;
}): string {
	const normalized = buildAgenticChatContextCacheKeyInput(params);
	const focusType = normalized.projectFocus?.focusType ?? null;
	const focusEntityId = normalized.projectFocus?.focusEntityId ?? null;
	const projectId = normalized.projectFocus?.projectId ?? normalized.entityId ?? null;
	return [
		'v2',
		normalized.contextType,
		projectId ?? 'none',
		focusType ?? 'none',
		focusEntityId ?? 'none'
	].join('|');
}

export function isFastChatContextCacheFresh(
	cache: FastChatContextWarmReceipt | null | undefined,
	nowMs: number = Date.now()
): boolean {
	if (!cache?.created_at) return false;
	const createdAt = Date.parse(cache.created_at);
	if (!Number.isFinite(createdAt)) return false;
	return nowMs - createdAt <= FASTCHAT_CONTEXT_CACHE_TTL_MS;
}

function readString(
	record: Record<string, unknown>,
	camelKey: string,
	snakeKey: string
): string | null {
	const camel = record[camelKey];
	if (typeof camel === 'string') return camel;
	const snake = record[snakeKey];
	if (typeof snake === 'string') return snake;
	return null;
}

function normalizeContextLoadSource(value: string | null): FastChatContextLoadSource | null {
	if (!value) return null;
	return FASTCHAT_CONTEXT_LOAD_SOURCES.has(value as FastChatContextLoadSource)
		? (value as FastChatContextLoadSource)
		: null;
}

/**
 * Single normalization point for context snapshots arriving from outside the
 * process (request prewarm payloads, prepared prompt rows). Accepts the
 * legacy snake_case key variants and always returns the canonical camelCase
 * `FastChatPromptContextSnapshot` shape — downstream code must never
 * dual-read casings again.
 */
export function normalizeFastChatContextSnapshot(
	raw: unknown
): FastChatPromptContextSnapshot | null {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	const record = raw as Record<string, unknown>;
	const contextTypeRaw = readString(record, 'contextType', 'context_type');
	if (!contextTypeRaw) return null;

	const data = record.data;
	const contextLoadSource =
		normalizeContextLoadSource(
			readString(record, 'contextLoadSource', 'context_load_source')
		) ?? undefined;
	return {
		contextType: normalizeAgenticChatContextType(contextTypeRaw),
		entityId: readString(record, 'entityId', 'entity_id'),
		projectId: readString(record, 'projectId', 'project_id'),
		projectName: readString(record, 'projectName', 'project_name'),
		focusEntityType: readString(record, 'focusEntityType', 'focus_entity_type'),
		focusEntityId: readString(record, 'focusEntityId', 'focus_entity_id'),
		focusEntityName: readString(record, 'focusEntityName', 'focus_entity_name'),
		contextLoadSource,
		timezone: readString(record, 'timezone', 'timezone'),
		userDisplayName: readString(record, 'userDisplayName', 'user_display_name'),
		data:
			data && typeof data === 'object' && !Array.isArray(data)
				? (data as Record<string, unknown>)
				: typeof data === 'string'
					? data
					: null
	};
}

export function buildFastChatContextCacheEntry(params: {
	cacheKey: string;
	context: FastChatPromptContextSnapshot;
	createdAt?: string;
	invalidationToken?: string | null;
	materializedAt?: string | null;
}): FastChatContextCache {
	return {
		version: FASTCHAT_CONTEXT_CACHE_VERSION,
		key: params.cacheKey,
		created_at: params.createdAt ?? new Date().toISOString(),
		invalidation_token: params.invalidationToken ?? null,
		materialized_at: params.materializedAt ?? null,
		context: {
			contextType: params.context.contextType,
			entityId: params.context.entityId ?? null,
			projectId: params.context.projectId ?? null,
			projectName: params.context.projectName ?? null,
			focusEntityType: params.context.focusEntityType ?? null,
			focusEntityId: params.context.focusEntityId ?? null,
			focusEntityName: params.context.focusEntityName ?? null,
			contextLoadSource: params.context.contextLoadSource ?? undefined,
			timezone: params.context.timezone ?? null,
			userDisplayName: params.context.userDisplayName ?? null,
			data: params.context.data ?? null
		}
	};
}
