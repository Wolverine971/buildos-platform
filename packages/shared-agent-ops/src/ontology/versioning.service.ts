// packages/shared-agent-ops/src/ontology/versioning.service.ts
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json, JsonObject } from '@buildos/shared-types';
import { extractOutline } from '../utils/document-outline';

type Supabase = SupabaseClient<Database>;

export const DEFAULT_DOCUMENT_VERSION_WINDOW_MINUTES = 60;
const INLINE_STORAGE_URI = 'inline://document-snapshot';

export type DocumentSnapshot = {
	title: string | null;
	content: string | null;
	description: string | null;
	props: JsonObject;
	state_key: string | null;
	type_key: string | null;
	project_id: string | null;
};

export type DocumentVersionProps = {
	sealed?: boolean;
	snapshot: DocumentSnapshot;
	snapshot_hash: string;
	previous_snapshot_hash?: string;
	window: {
		started_at: string;
		ended_at: string;
	};
	change_count: number;
	change_source?: string | null;
	is_merged: boolean;
	pii_redacted?: boolean;
	restored_by_user_id?: string;
	restore_of_version?: number;
};

type VersionRow = {
	id: string;
	number: number;
	created_by: string;
	created_at: string;
	props: Json | null;
};

type CreateOrMergeVersionParams = {
	supabase: Supabase;
	documentId: string;
	actorId: string;
	snapshot: DocumentSnapshot;
	previousSnapshot?: DocumentSnapshot | null;
	mergeWindowMinutes?: number;
	changeSource?: string | null;
	piiRedacted?: boolean;
	forceCreateVersion?: boolean;
	/** Restores are permanent checkpoints; later edits must not merge into them. */
	restore?: { versionNumber: number; userId: string };
};

type VersioningResult =
	| { status: 'skipped'; reason: 'no_change' }
	| {
			status: 'created' | 'merged';
			versionNumber: number;
			versionId: string;
	  };

function safeProps(input: Json | null): Partial<DocumentVersionProps> {
	if (!input || typeof input !== 'object' || Array.isArray(input)) {
		return {};
	}
	return input as Partial<DocumentVersionProps>;
}

function hashSnapshot(snapshot: DocumentSnapshot): string {
	return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

function buildWindow(
	start: string | undefined,
	end: string
): { started_at: string; ended_at: string } {
	return {
		started_at: start ?? end,
		ended_at: end
	};
}

/**
 * Is this version's coalescing window still open?
 *
 * A version whose window is open can still absorb further edits from the same
 * actor, which means its snapshot is not final. History surfaces must present
 * such a version as work in progress rather than as a sealed revision — see
 * "Option A" in
 * docs/archive/apps/web/docs/features/document-service/SWITCHING_BAR_AND_REVISED_ROADMAP_2026-08-26.md §5.3.
 *
 * Only the newest version of a document can have an open window; callers are
 * responsible for applying this to the latest row only.
 */
export function isVersionWindowOpen(
	input: {
		window?: { started_at: string; ended_at: string } | null;
		createdAt?: string | null;
	},
	options: { now?: Date; mergeWindowMinutes?: number } = {}
): boolean {
	const now = options.now ?? new Date();
	const mergeWindowMs =
		(options.mergeWindowMinutes ?? DEFAULT_DOCUMENT_VERSION_WINDOW_MINUTES) * 60 * 1000;

	const boundary = input.window?.ended_at || input.window?.started_at || input.createdAt;
	if (!boundary) return false;

	const boundaryMs = new Date(boundary).getTime();
	if (Number.isNaN(boundaryMs)) return false;

	return now.getTime() - boundaryMs <= mergeWindowMs;
}

/** Postgres unique-violation SQLSTATE. */
const UNIQUE_VIOLATION = '23505';

/** Attempts to claim a free version number when writers race for the same one. */
const MAX_VERSION_NUMBER_ATTEMPTS = 5;

function isUniqueViolation(error: unknown): boolean {
	return (
		typeof error === 'object' &&
		error !== null &&
		(error as { code?: string }).code === UNIQUE_VIOLATION
	);
}

/**
 * Project Knowledge Layer (L0): refresh the derived heading-outline cache.
 *
 * Best-effort and isolated — never let outline maintenance break the version
 * write. The `update_onto_documents_updated_at` trigger ignores outline-only
 * writes, so this does not bump the document's audit/recency timestamp. Read
 * tools recompute live, so a transient failure here is harmless.
 */
async function persistDocumentOutline(
	supabase: Supabase,
	documentId: string,
	content: string | null
): Promise<void> {
	try {
		const outline = extractOutline(content);
		const { error } = await supabase.rpc('onto_document_refresh_outline', {
			p_document_id: documentId,
			p_content_hash: outline.content_hash,
			p_outline: outline as unknown as Json
		});
		if (error) throw error;
	} catch (error) {
		console.warn('[versioning] Failed to persist document outline:', error);
	}
}

export function toDocumentSnapshot(document: Record<string, any>): DocumentSnapshot {
	return {
		title: (document.title as string) ?? null,
		content: (document.content as string) ?? null,
		description: (document.description as string) ?? null,
		props: document.props ?? {},
		state_key: (document.state_key as string) ?? null,
		type_key: (document.type_key as string) ?? null,
		project_id: (document.project_id as string) ?? null
	};
}

/**
 * Create or merge a document version using a per-user time window.
 * - New version on first create or when actor changes or window expires.
 * - Merge (update existing version) when same actor edits within window.
 * - Skip when no content change compared to previous snapshot.
 */
export async function createOrMergeDocumentVersion(
	params: CreateOrMergeVersionParams
): Promise<VersioningResult> {
	const {
		supabase,
		documentId,
		actorId,
		snapshot,
		previousSnapshot,
		changeSource,
		mergeWindowMinutes = DEFAULT_DOCUMENT_VERSION_WINDOW_MINUTES,
		piiRedacted,
		restore,
		forceCreateVersion = Boolean(restore)
	} = params;

	const now = new Date();
	const nowIso = now.toISOString();
	const snapshotHash = hashSnapshot(snapshot);

	if (
		!forceCreateVersion &&
		!restore &&
		previousSnapshot &&
		hashSnapshot(previousSnapshot) === snapshotHash
	) {
		return { status: 'skipped', reason: 'no_change' };
	}

	// Refresh the derived outline cache whenever a version is created or merged
	// (i.e. whenever the document actually changed). Awaited but error-swallowed.
	await persistDocumentOutline(supabase, documentId, snapshot.content);

	const mergeWindowMs = mergeWindowMinutes * 60 * 1000;

	const { data: latestVersion, error: latestError } = await supabase
		.from('onto_document_versions')
		.select('id, number, created_by, created_at, props')
		.eq('document_id', documentId)
		.order('number', { ascending: false })
		.limit(1)
		.maybeSingle();

	if (latestError) {
		throw latestError;
	}

	const latestVersionRow = (latestVersion as VersionRow | null) ?? null;
	const latestProps = safeProps(latestVersionRow?.props ?? null);
	const latestWindowEnd =
		latestProps.window?.ended_at ||
		latestProps.window?.started_at ||
		latestVersionRow?.created_at;
	const latestWindowEndMs = latestWindowEnd ? new Date(latestWindowEnd).getTime() : Number.NaN;
	const withinWindow = !Number.isNaN(latestWindowEndMs)
		? now.getTime() - latestWindowEndMs <= mergeWindowMs
		: false;

	// Merge when same actor within window, unless caller explicitly forces a new version.
	if (
		!forceCreateVersion &&
		!restore &&
		latestVersionRow &&
		!latestProps.restore_of_version &&
		!latestProps.sealed &&
		latestVersionRow.created_by === actorId &&
		withinWindow
	) {
		const updatedProps: DocumentVersionProps = {
			...latestProps,
			snapshot,
			snapshot_hash: snapshotHash,
			previous_snapshot_hash: latestProps.snapshot_hash ?? latestProps.previous_snapshot_hash,
			window: buildWindow(latestProps.window?.started_at, nowIso),
			change_count: (latestProps.change_count ?? 1) + 1,
			change_source: changeSource ?? latestProps.change_source ?? 'api',
			is_merged: true,
			pii_redacted: piiRedacted ?? latestProps.pii_redacted
		};

		const { data: merged, error: mergeError } = await supabase
			.from('onto_document_versions')
			.update({
				props: updatedProps,
				storage_uri: INLINE_STORAGE_URI
			})
			.eq('id', latestVersionRow.id)
			.select('id, number')
			.single();

		if (mergeError || !merged) {
			if ((mergeError as { code?: string } | null)?.code === '55000') {
				return createOrMergeDocumentVersion({ ...params, forceCreateVersion: true });
			}
			throw mergeError || new Error('Failed to merge document version');
		}

		return {
			status: 'merged',
			versionNumber: merged.number,
			versionId: merged.id
		};
	}

	const newProps: DocumentVersionProps = {
		snapshot,
		snapshot_hash: snapshotHash,
		previous_snapshot_hash:
			latestProps.snapshot_hash ??
			latestProps.previous_snapshot_hash ??
			(previousSnapshot ? hashSnapshot(previousSnapshot) : undefined),
		window: buildWindow(undefined, nowIso),
		change_count: 1,
		change_source: changeSource ?? 'api',
		is_merged: false,
		...(restore
			? { restore_of_version: restore.versionNumber, restored_by_user_id: restore.userId }
			: {}),
		pii_redacted: piiRedacted ?? latestProps.pii_redacted
	};

	// Version numbers are derived read-then-write, so two concurrent writers can
	// pick the same number. `onto_document_versions_document_number_key` turns that
	// race into a unique violation instead of a corrupted history; retry by
	// re-reading the current maximum. Bounded — a document under enough contention
	// to exhaust these attempts has a problem retrying will not solve.
	let nextNumber = (latestVersionRow?.number ?? 0) + 1;

	for (let attempt = 0; attempt < MAX_VERSION_NUMBER_ATTEMPTS; attempt += 1) {
		const { data: inserted, error: insertError } = await supabase
			.from('onto_document_versions')
			.insert({
				document_id: documentId,
				number: nextNumber,
				storage_uri: INLINE_STORAGE_URI,
				props: newProps,
				created_by: actorId
			})
			.select('id, number')
			.single();

		if (!insertError && inserted) {
			return { status: 'created', versionNumber: inserted.number, versionId: inserted.id };
		}

		if (!isUniqueViolation(insertError) || attempt === MAX_VERSION_NUMBER_ATTEMPTS - 1) {
			throw insertError || new Error('Failed to create document version');
		}

		const { data: contendedLatest, error: rereadError } = await supabase
			.from('onto_document_versions')
			.select('number')
			.eq('document_id', documentId)
			.order('number', { ascending: false })
			.limit(1)
			.maybeSingle();

		if (rereadError) {
			throw rereadError;
		}

		nextNumber = (contendedLatest?.number ?? nextNumber) + 1;
	}

	// Unreachable: the loop either returns or throws on its final attempt.
	throw new Error('Failed to create document version');
}
