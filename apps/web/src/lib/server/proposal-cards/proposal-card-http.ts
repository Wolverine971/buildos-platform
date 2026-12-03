// apps/web/src/lib/server/proposal-cards/proposal-card-http.ts
//
// Request parsing and failure responses shared by the four
// /api/chat/proposal-cards/[id] routes.
import { ApiResponse } from '$lib/utils/api-response';
import type { ProposalCardFailure } from './types';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** visibleDigest is a lowercase sha256 hex string. */
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

export function isUuid(value: unknown): value is string {
	return typeof value === 'string' && UUID_PATTERN.test(value);
}

export async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
	try {
		const parsed: unknown = await request.json();
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

/** Absent is fine (cancel, nest); present must be a digest. */
export function parseSeenDigest(
	value: unknown
): { ok: true; digest: string | null } | { ok: false } {
	if (value === undefined || value === null) return { ok: true, digest: null };
	return typeof value === 'string' && DIGEST_PATTERN.test(value)
		? { ok: true, digest: value }
		: { ok: false };
}

/** How many parts of a card a click may leave out; a card never has more than this. */
const MAX_SKIP_KEYS = 50;
/** A document id, or the `new-<n>` key of a document the card would create. */
const SKIP_KEY_PATTERN =
	/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|new-[1-9]\d?)$/i;

/** Absent is fine (nothing unticked); present must be a short list of row keys. */
export function parseSkipKeys(value: unknown): { ok: true; keys: string[] } | { ok: false } {
	if (value === undefined || value === null) return { ok: true, keys: [] };
	if (!Array.isArray(value) || value.length > MAX_SKIP_KEYS) return { ok: false };
	const keys: string[] = [];
	for (const entry of value) {
		if (typeof entry !== 'string' || !SKIP_KEY_PATTERN.test(entry)) return { ok: false };
		keys.push(entry.toLowerCase());
	}
	return { ok: true, keys: [...new Set(keys)] };
}

export function proposalCardFailureResponse(result: ProposalCardFailure): Response {
	return ApiResponse.error(result.message, result.status, result.code, result.details);
}
