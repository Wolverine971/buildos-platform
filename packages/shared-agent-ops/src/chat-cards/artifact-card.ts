// packages/shared-agent-ops/src/chat-cards/artifact-card.ts
//
// The artifact card (2026-12-16). Chat asks for an interactive page (`draft_artifact`); a
// separate writer model writes it; the card shows it live in a locked frame. Nothing is in
// the project until the person clicks Save: the page is a draft that lives on the card.
//
// Why a card and not a write: the worker never writes on this rail, and a page the person
// has not looked at should not land in their project. Saving runs on the web under the
// person's own session (apps/web/src/lib/server/proposal-cards/artifact.handler.ts).
//
// The card itself carries no page text. The body and the data it reads are kept beside the
// card (`card_details` on the stored tool result, never streamed) and the card holds their
// fingerprints, so what is shown and what Save writes are provably the text the card was
// made from.
//
// An artifact has versions. A draft is either a new artifact or a change to a saved one:
// saving the first makes the artifact at version 1, saving the second adds a version.
// Client-safe: no Node imports. Structured fields only.
import { sha256 } from 'js-sha256';
import type {
	ProposalCardEnvelopeV1,
	ProposalCardKindSpecV1,
	ProposalCardResolutionV1,
	ProposalCardState,
	ProposalCardUndoV1
} from './proposal-card';
import {
	codes,
	count,
	digestOf,
	isRecord,
	parseProjectRef,
	PROPOSAL_CARD_UNDO_TTL_MS,
	text,
	timestamp,
	uuid,
	type ProjectRefV1
} from './card-fields';
import { ARTIFACT_LIMITS, type ArtifactSectionOutline } from '../artifacts/parse';

export const ARTIFACT_TOOL_NAME = 'draft_artifact' as const;
export const ARTIFACT_CHOICES = ['apply', 'cancel'] as const;
export type ArtifactChoice = (typeof ARTIFACT_CHOICES)[number];
/** A draft can be saved for 30 days. It stays readable on its card after that. */
export const ARTIFACT_CARD_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const ARTIFACT_CARD_DETAILS_FIELD = 'card_details' as const;
export const ARTIFACT_REQUEST_MAX = 2_000;
export const ARTIFACT_DATA_SOURCES = ['project', 'none'] as const;
export type ArtifactDataSource = (typeof ARTIFACT_DATA_SOURCES)[number];

export type ArtifactProposalPayloadV1 = {
	version: 1;
	project: ProjectRefV1;
	title: string;
	/** new: not in the project yet. revision: a change to a saved artifact. */
	mode: 'new' | 'revision';
	/** This draft's own id (the card id). A later change names it as `based_on`. */
	draft_id: string;
	/** The saved artifact this changes; null for a new one. */
	artifact_id: string | null;
	/** The version the change was made from. */
	base_version: number | null;
	/** The earlier draft card this was made from, when it came from one. */
	base_card_id: string | null;
	/** What was asked for: the brief of a new page, or the change. */
	request: string;
	data_source: ArtifactDataSource;
	/** sha256 of the body and of the data JSON text kept beside the card. */
	body_hash: string;
	data_hash: string;
	body_chars: number;
	sections: ArtifactSectionOutline[];
	/** Style slips the checks saw that did not stop the page (machine codes). */
	notes: string[];
	written_at: string;
};

/** The page text kept beside the card. Never streamed; fetched by card id. */
export type ArtifactCardDetailsV1 = {
	version: 1;
	title: string;
	body: string;
	/** The data as JSON text, kept as text so its fingerprint survives storage. */
	data_json: string;
};

export type ArtifactReceiptV1 = {
	project_id: string;
	artifact_id: string;
	version: number;
};

export type ArtifactUndoReceiptV1 = {
	artifact_id: string;
	version: number;
	/** artifact: the whole artifact was removed. version: only this version. */
	removed: 'artifact' | 'version';
};

export function artifactTextHash(value: string): string {
	return sha256(value);
}

const HASH_PATTERN = /^[0-9a-f]{64}$/;
const hash = (value: unknown): string | null =>
	typeof value === 'string' && HASH_PATTERN.test(value) ? value : null;

function parseSections(value: unknown): ArtifactSectionOutline[] | null {
	if (!Array.isArray(value) || value.length > ARTIFACT_LIMITS.sections) return null;
	const sections: ArtifactSectionOutline[] = [];
	for (const entry of value) {
		if (!isRecord(entry)) return null;
		const id = text(entry.id);
		const kind = text(entry.kind);
		const heading = text(entry.heading);
		if (id === null || kind === null || heading === null) return null;
		sections.push({ id, kind, heading });
	}
	return sections;
}

export function parseArtifactPayload(value: unknown): ArtifactProposalPayloadV1 | null {
	if (!isRecord(value) || value.version !== 1) return null;
	const project = parseProjectRef(value.project);
	const title = text(value.title);
	const mode = value.mode === 'new' || value.mode === 'revision' ? value.mode : null;
	const draftId = uuid(value.draft_id);
	const artifactId = value.artifact_id === null ? null : uuid(value.artifact_id);
	const baseVersion = value.base_version === null ? null : count(value.base_version);
	const baseCardId = value.base_card_id === null ? null : uuid(value.base_card_id);
	const request = text(value.request);
	const dataSource = (ARTIFACT_DATA_SOURCES as readonly string[]).includes(
		String(value.data_source)
	)
		? (value.data_source as ArtifactDataSource)
		: null;
	const bodyHash = hash(value.body_hash);
	const dataHash = hash(value.data_hash);
	const bodyChars = count(value.body_chars);
	const sections = parseSections(value.sections);
	const notes = codes(value.notes);
	const writtenAt = timestamp(value.written_at);
	if (
		!project ||
		!title ||
		!mode ||
		!draftId ||
		request === null ||
		!dataSource ||
		!bodyHash ||
		!dataHash ||
		bodyChars === null ||
		!sections ||
		!notes ||
		!writtenAt
	)
		return null;
	if (value.artifact_id !== null && !artifactId) return null;
	if (value.base_card_id !== null && !baseCardId) return null;
	// A revision names the artifact and the version it started from; a new page names neither.
	if (mode === 'revision' && (!artifactId || !baseVersion)) return null;
	if (mode === 'new' && (artifactId || baseVersion !== null)) return null;
	return {
		version: 1,
		project,
		title,
		mode,
		draft_id: draftId,
		artifact_id: artifactId,
		base_version: baseVersion,
		base_card_id: baseCardId,
		request,
		data_source: dataSource,
		body_hash: bodyHash,
		data_hash: dataHash,
		body_chars: bodyChars,
		sections,
		notes,
		written_at: writtenAt
	};
}

/**
 * The page text beside a card, only when it is the text the card was made from: both
 * fingerprints must match, and the data must be a JSON object.
 */
export function parseArtifactCardDetails(
	value: unknown,
	payload: Pick<ArtifactProposalPayloadV1, 'body_hash' | 'data_hash'>
): ArtifactCardDetailsV1 | null {
	if (!isRecord(value) || value.version !== 1) return null;
	const title = text(value.title);
	const body = text(value.body);
	const dataJson = text(value.data_json);
	if (title === null || !body || dataJson === null) return null;
	if (body.length > ARTIFACT_LIMITS.bodyChars || dataJson.length > ARTIFACT_LIMITS.dataChars)
		return null;
	if (artifactTextHash(body) !== payload.body_hash) return null;
	if (artifactTextHash(dataJson) !== payload.data_hash) return null;
	try {
		if (!isRecord(JSON.parse(dataJson))) return null;
	} catch {
		return null;
	}
	return { version: 1, title, body, data_json: dataJson };
}

/** visibleDigest: which page this is and where it would be saved (ids and hashes only). */
export function artifactDigest(payload: ArtifactProposalPayloadV1): string {
	return digestOf({
		kind: 'artifact',
		project: payload.project.id,
		mode: payload.mode,
		artifact_id: payload.artifact_id,
		base_version: payload.base_version,
		body_hash: payload.body_hash,
		data_hash: payload.data_hash
	});
}

/** The tool's own arguments name the project and the base this card shows. */
function argumentsMatch(args: unknown, payload: ArtifactProposalPayloadV1): boolean {
	if (!isRecord(args)) return false;
	if (
		args.project_id !== undefined &&
		args.project_id !== null &&
		uuid(args.project_id) !== payload.project.id
	)
		return false;
	const basedOn = args.based_on;
	if (basedOn === undefined || basedOn === null || basedOn === '') {
		return payload.mode === 'new' && payload.base_card_id === null;
	}
	const base = uuid(basedOn);
	if (!base) return false;
	return base === payload.base_card_id || base === payload.artifact_id;
}

function parseReceipt(value: unknown): ArtifactReceiptV1 | null {
	if (!isRecord(value)) return null;
	const projectId = uuid(value.project_id);
	const artifactId = uuid(value.artifact_id);
	const version = count(value.version);
	if (!projectId || !artifactId || !version) return null;
	return { project_id: projectId, artifact_id: artifactId, version };
}

function parseUndoReceipt(value: unknown): ArtifactUndoReceiptV1 | null {
	if (!isRecord(value)) return null;
	const artifactId = uuid(value.artifact_id);
	const version = count(value.version);
	const removed =
		value.removed === 'artifact' || value.removed === 'version' ? value.removed : null;
	if (!artifactId || !version || !removed) return null;
	return { artifact_id: artifactId, version, removed };
}

// ---------------------------------------------------------------------------
// Wording. Fixed sentences built from structured fields.

export function artifactHref(artifactId: string): string {
	return `/artifacts/${artifactId}`;
}

function describeResolution(
	resolution: ProposalCardResolutionV1<ArtifactReceiptV1>,
	payload: ArtifactProposalPayloadV1
) {
	const receipt = resolution.receipt;
	switch (resolution.outcome) {
		case 'applied':
			return {
				text:
					receipt && receipt.version > 1
						? `Saved as version ${receipt.version} in ${payload.project.name}`
						: `Saved to ${payload.project.name}`,
				href: receipt ? artifactHref(receipt.artifact_id) : null
			};
		case 'cancelled':
			return { text: 'Discarded. Nothing was saved.', href: null };
		case 'stale':
			return {
				text:
					resolution.reason_code === 'artifact_gone'
						? 'The artifact this changes was deleted, so nothing was saved.'
						: resolution.reason_code === 'project_unavailable'
							? `${payload.project.name} is archived or gone, so nothing was saved.`
							: 'Something changed since this card, so nothing was saved. Ask again.',
				href: null
			};
		case 'unknown':
			return {
				text: `BuildOS couldn’t confirm whether this saved. Open ${payload.project.name} to check.`,
				href: `/projects/${payload.project.id}`
			};
	}
}

function describeUndo(
	undo: ProposalCardUndoV1<ArtifactUndoReceiptV1>,
	payload: ArtifactProposalPayloadV1
) {
	switch (undo.outcome) {
		case 'undone':
			return undo.receipt?.removed === 'version'
				? {
						text: `Version ${undo.receipt.version} removed. The artifact is back to the version before it.`,
						href: artifactHref(undo.receipt.artifact_id)
					}
				: { text: `Removed from ${payload.project.name}.`, href: null };
		case 'stale':
			return {
				text: 'Couldn’t undo: a newer version was saved since, or it is already gone. Nothing changed.',
				href: payload.artifact_id ? artifactHref(payload.artifact_id) : null
			};
		case 'unknown':
			return {
				text: `BuildOS couldn’t confirm whether the undo saved. Open ${payload.project.name} to check.`,
				href: `/projects/${payload.project.id}`
			};
	}
}

function noteMeaning(
	state: ProposalCardState,
	payload: ArtifactProposalPayloadV1,
	card: ProposalCardEnvelopeV1<ArtifactProposalPayloadV1>
): string {
	const receipt = parseReceipt(card.card_resolution?.receipt);
	switch (state) {
		case 'pending':
			return `The page is a draft on its card and is not in the project yet; only the user's click saves it. To change it, call draft_artifact with based_on "${payload.draft_id}" and the change. Do not write it again from scratch.`;
		case 'applied':
			return receipt
				? `The user saved it: artifact ${receipt.artifact_id}, version ${receipt.version}. To change it, call draft_artifact with based_on "${receipt.artifact_id}" and the change.`
				: 'The user saved it to the project.';
		case 'cancelled':
			return 'The user discarded this draft. Nothing was saved. Do not bring it up again unless the user asks.';
		case 'stale':
			return 'Nothing was saved: the artifact or the project changed before the user chose. Ask before drafting it again.';
		case 'unknown':
			return 'BuildOS could not confirm whether the page saved. Ask the user to check the project before trying again.';
		case 'undone':
			return 'The user saved this and then undid it. It is not in the project.';
	}
}

export const ARTIFACT_CARD_SPEC: ProposalCardKindSpecV1<
	ArtifactProposalPayloadV1,
	ArtifactReceiptV1,
	ArtifactUndoReceiptV1
> = {
	kind: 'artifact',
	toolName: ARTIFACT_TOOL_NAME,
	ttlMs: ARTIFACT_CARD_TTL_MS,
	undoTtlMs: PROPOSAL_CARD_UNDO_TTL_MS,
	choices: ARTIFACT_CHOICES,
	hasPreview: false,
	hasUndoPreview: false,
	parsePayload: parseArtifactPayload,
	parseReceipt,
	parseUndoReceipt,
	argumentsMatch,
	digest: artifactDigest,
	modelView: (payload) => ({
		project: payload.project,
		title: payload.title,
		mode: payload.mode,
		draft_id: payload.draft_id,
		artifact_id: payload.artifact_id,
		base_version: payload.base_version,
		sections: payload.sections.map((section) => ({
			id: section.id,
			kind: section.kind,
			heading: section.heading
		}))
	}),
	subjects: (payload) => [{ role: 'project', ...payload.project }],
	describeResolution,
	describeUndo,
	noteMeaning
};
