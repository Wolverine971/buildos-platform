// apps/web/src/lib/server/proposal-cards/artifact.handler.test.ts
//
// The artifact card through the resolver (2026-12-16): Save writes the page the card showed,
// once, as the signed-in person; a page whose stored text was changed is refused; a draft
// built on a draft that was saved in the meantime becomes the next version instead of a
// second copy; Discard saves nothing; Undo takes the save back.
import { describe, expect, it, vi } from 'vitest';
import {
	artifactTextHash,
	buildProposalCardEnvelopeV1,
	type ArtifactProposalPayloadV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import {
	readProposalCardDetails,
	resolveProposalCard,
	undoProposalCard,
	type ProposalCardDeps
} from './proposal-card.service';
import { IDS, NOW, PROPOSED_AT, cardRow, fakeDb, id, turnRow } from './proposal-card.test-helpers';

const PROJECT = id(60);
const ARTIFACT = id(61);
const BASE_CARD = id(62);
const GRAND_CARD = id(63);

const BODY =
	'<section id="top" data-kind="header"><h1 id="n"></h1></section>\n<script>(function(){ document.getElementById("n").textContent = Page.data.project.name; Page.ready(); })();</script>';
const DATA_JSON = '{"zeta":1,"project":{"name":"Cafe relaunch"}}';

function payload(overrides: Partial<ArtifactProposalPayloadV1> = {}): ArtifactProposalPayloadV1 {
	return {
		version: 1,
		project: { id: PROJECT, name: 'Cafe relaunch' },
		title: 'Relaunch status',
		mode: 'new',
		draft_id: IDS.CARD,
		artifact_id: null,
		base_version: null,
		base_card_id: null,
		request: 'A status page.',
		data_source: 'project',
		body_hash: artifactTextHash(BODY),
		data_hash: artifactTextHash(DATA_JSON),
		body_chars: BODY.length,
		sections: [{ id: 'top', kind: 'header', heading: '' }],
		notes: [],
		written_at: PROPOSED_AT,
		...overrides
	};
}

const details = (body = BODY) => ({
	card_details: { version: 1, title: 'Relaunch status', body, data_json: DATA_JSON }
});

/** An earlier draft card of the same chat, as the worker stored it. */
function earlierCard(cardId: string, baseCardId: string | null) {
	return {
		id: cardId,
		session_id: IDS.SESSION,
		tool_name: 'draft_artifact',
		result: buildProposalCardEnvelopeV1({
			kind: 'artifact',
			cardId,
			sessionId: IDS.SESSION,
			proposedAt: PROPOSED_AT,
			payload: payload({ draft_id: cardId, base_card_id: baseCardId }),
			message: ''
		})
	};
}

function fixture(
	options: {
		payload?: Partial<ArtifactProposalPayloadV1>;
		arguments?: Record<string, unknown>;
		body?: string;
		project?: Record<string, unknown> | null;
		rpc?: (name: string, args: Record<string, unknown>) => unknown;
		earlier?: ReturnType<typeof earlierCard>[];
		savedVersions?: Array<Record<string, unknown>>;
		canEdit?: boolean;
	} = {}
) {
	const admin = fakeDb({
		chat_tool_executions: [
			cardRow({
				kind: 'artifact',
				toolName: 'draft_artifact',
				payload: payload(options.payload),
				arguments: options.arguments ?? {
					title: 'Relaunch status',
					brief: 'A status page.'
				},
				extra: details(options.body)
			}),
			...(options.earlier ?? [])
		],
		chat_turn_runs: [turnRow()],
		chat_turn_effects: []
	});
	const userDb = fakeDb({
		onto_projects:
			options.project === null
				? []
				: [
						{
							id: PROJECT,
							archived_at: null,
							deleted_at: null,
							merged_into_project_id: null,
							...options.project
						}
					],
		onto_artifact_versions: options.savedVersions ?? []
	});
	const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
		if (name === 'current_actor_has_project_access')
			return { data: options.canEdit ?? true, error: null };
		const data = options.rpc
			? options.rpc(name, args)
			: name === 'onto_artifact_save_version'
				? { status: 'saved', artifact_id: ARTIFACT, version: 1 }
				: { status: 'undone', artifact_id: ARTIFACT, version: 1, removed: 'artifact' };
		return data instanceof Error
			? { data: null, error: { message: data.message, code: '23514' } }
			: { data, error: null };
	});
	const deps: Partial<ProposalCardDeps> = { sleep: vi.fn(async () => {}), now: () => NOW };
	return {
		rpc,
		base: {
			cardId: IDS.CARD,
			sessionId: IDS.SESSION,
			userId: IDS.USER,
			userClient: { ...userDb.client, rpc } as any,
			admin: admin.client,
			deps
		},
		effects: () => admin.tables.chat_turn_effects!
	};
}

/** The save calls only: the handler also asks whether the person may edit the project. */
const saveCalls = (f: { rpc: ReturnType<typeof vi.fn> }) =>
	f.rpc.mock.calls.filter((call) => call[0] === 'onto_artifact_save_version');

describe('Artifact card: Save', () => {
	it('saves the page the card showed, once, as the person', async () => {
		const f = fixture();
		const result = await resolveProposalCard({ ...f.base, choice: 'apply', seenDigest: null });
		expect(result).toMatchObject({
			ok: true,
			resolution: {
				outcome: 'applied',
				receipt: { project_id: PROJECT, artifact_id: ARTIFACT, version: 1 }
			},
			description: { text: 'Saved to Cafe relaunch', href: `/artifacts/${ARTIFACT}` }
		});
		expect(saveCalls(f)).toHaveLength(1);
		expect(f.rpc).toHaveBeenCalledWith('onto_artifact_save_version', {
			p_card_id: IDS.CARD,
			p_project_id: PROJECT,
			p_artifact_id: null,
			p_base_version: null,
			p_title: 'Relaunch status',
			p_body: BODY,
			p_body_hash: artifactTextHash(BODY),
			p_data: { zeta: 1, project: { name: 'Cafe relaunch' } },
			p_data_source: 'project',
			p_request: 'A status page.',
			p_shell_version: 1
		});
		// A second click finds it already done and does not save again.
		const again = await resolveProposalCard({ ...f.base, choice: 'apply', seenDigest: null });
		expect(again).toMatchObject({ ok: true, alreadyResolved: true });
		expect(saveCalls(f)).toHaveLength(1);
	});

	it('refuses a page whose stored text is not the text the card was made from', async () => {
		const swapped = BODY.replace(
			'Page.ready();',
			"fetch('https://example.com'); Page.ready();"
		);
		const f = fixture({ body: swapped });
		const result = await resolveProposalCard({ ...f.base, choice: 'apply', seenDigest: null });
		expect(result).toMatchObject({ ok: false, status: 409, code: 'CARD_INCOMPLETE' });
		expect(f.rpc).not.toHaveBeenCalled();
		expect(f.effects()).toHaveLength(0);
		// The page is not handed to the browser either.
		expect(await readProposalCardDetails(f.base)).toMatchObject({
			ok: false,
			code: 'CARD_INCOMPLETE'
		});
	});

	it('refuses a page that fails the page checks even when its fingerprint matches', async () => {
		const bad = BODY.replace('Page.ready();', "fetch('/api/me'); Page.ready();");
		const f = fixture({
			body: bad,
			payload: { body_hash: artifactTextHash(bad), body_chars: bad.length }
		});
		const result = await resolveProposalCard({ ...f.base, choice: 'apply', seenDigest: null });
		expect(result).toMatchObject({ ok: false, code: 'CARD_INCOMPLETE' });
		expect(f.rpc).not.toHaveBeenCalled();
	});

	it('hands the page to the browser only with a matching fingerprint', async () => {
		const f = fixture();
		expect(await readProposalCardDetails(f.base)).toEqual({
			ok: true,
			details: { version: 1, title: 'Relaunch status', body: BODY, data_json: DATA_JSON }
		});
		const noProject = fixture({ project: null });
		expect(await readProposalCardDetails(noProject.base)).toMatchObject({
			ok: false,
			code: 'ACCESS_REQUIRED'
		});
	});

	it('adds a version when the card changes a saved artifact', async () => {
		const f = fixture({
			payload: { mode: 'revision', artifact_id: ARTIFACT, base_version: 2 },
			arguments: { based_on: ARTIFACT, change: 'Rename a heading.' },
			rpc: () => ({ status: 'saved', artifact_id: ARTIFACT, version: 3 })
		});
		const result = await resolveProposalCard({ ...f.base, choice: 'apply', seenDigest: null });
		expect(result).toMatchObject({
			ok: true,
			resolution: { receipt: { artifact_id: ARTIFACT, version: 3 } },
			description: { text: 'Saved as version 3 in Cafe relaunch' }
		});
		expect(saveCalls(f)[0]![1]).toMatchObject({
			p_artifact_id: ARTIFACT,
			p_base_version: 2
		});
	});

	it('follows a chain of drafts to the one that was saved, so no second copy is made', async () => {
		// This card was built on BASE_CARD, which was built on GRAND_CARD, which was saved.
		const f = fixture({
			payload: { base_card_id: BASE_CARD },
			arguments: { based_on: BASE_CARD, change: 'Shorter intro.' },
			earlier: [earlierCard(BASE_CARD, GRAND_CARD), earlierCard(GRAND_CARD, null)],
			savedVersions: [{ source_card_id: GRAND_CARD, artifact_id: ARTIFACT, number: 1 }],
			rpc: () => ({ status: 'saved', artifact_id: ARTIFACT, version: 2 })
		});
		const result = await resolveProposalCard({ ...f.base, choice: 'apply', seenDigest: null });
		expect(result).toMatchObject({ ok: true, resolution: { receipt: { version: 2 } } });
		expect(saveCalls(f)[0]![1]).toMatchObject({
			p_artifact_id: ARTIFACT,
			p_base_version: 1
		});
	});

	it('saves a new page when nothing in the chain was saved', async () => {
		const f = fixture({
			payload: { base_card_id: BASE_CARD },
			arguments: { based_on: BASE_CARD, change: 'Shorter intro.' },
			earlier: [earlierCard(BASE_CARD, null)]
		});
		await resolveProposalCard({ ...f.base, choice: 'apply', seenDigest: null });
		expect(saveCalls(f)[0]![1]).toMatchObject({
			p_artifact_id: null,
			p_base_version: null
		});
	});

	it('settles as not saved when the project is archived or the artifact is gone', async () => {
		const archived = fixture({ project: { archived_at: '2026-12-01T00:00:00Z' } });
		expect(
			await resolveProposalCard({ ...archived.base, choice: 'apply', seenDigest: null })
		).toMatchObject({
			ok: true,
			resolution: { outcome: 'stale', reason_code: 'project_unavailable' }
		});
		expect(archived.rpc).not.toHaveBeenCalled();

		const gone = fixture({ rpc: () => ({ status: 'artifact_gone' }) });
		expect(
			await resolveProposalCard({ ...gone.base, choice: 'apply', seenDigest: null })
		).toMatchObject({
			ok: true,
			resolution: { outcome: 'stale', reason_code: 'artifact_gone' }
		});
	});

	it('leaves the card usable when the person cannot edit the project or the save fails', async () => {
		const reader = fixture({ rpc: () => ({ status: 'project_unavailable' }) });
		expect(
			await resolveProposalCard({ ...reader.base, choice: 'apply', seenDigest: null })
		).toMatchObject({ ok: false, status: 403, code: 'ACCESS_REQUIRED' });
		const hidden = fixture({ project: null });
		expect(
			await resolveProposalCard({ ...hidden.base, choice: 'apply', seenDigest: null })
		).toMatchObject({ ok: false, status: 403, code: 'ACCESS_REQUIRED' });
		expect(hidden.rpc).not.toHaveBeenCalled();
		// Someone who can only read the project is told so before anything is claimed, so
		// the card is left exactly as it was.
		const readOnly = fixture({ canEdit: false });
		expect(
			await resolveProposalCard({ ...readOnly.base, choice: 'apply', seenDigest: null })
		).toMatchObject({ ok: false, status: 403, code: 'ACCESS_REQUIRED' });
		expect(saveCalls(readOnly)).toHaveLength(0);
		expect(readOnly.effects()).toHaveLength(0);
		const failed = fixture({ rpc: () => new Error('check violation') });
		expect(
			await resolveProposalCard({ ...failed.base, choice: 'apply', seenDigest: null })
		).toMatchObject({ ok: false, status: 500 });
	});

	it('Discard saves nothing', async () => {
		const f = fixture();
		const result = await resolveProposalCard({ ...f.base, choice: 'cancel', seenDigest: null });
		expect(result).toMatchObject({
			ok: true,
			resolution: { outcome: 'cancelled' },
			description: { text: 'Discarded. Nothing was saved.' }
		});
		expect(f.rpc).not.toHaveBeenCalled();
	});
});

describe('Artifact card: Undo', () => {
	it('takes the save back', async () => {
		const f = fixture();
		await resolveProposalCard({ ...f.base, choice: 'apply', seenDigest: null });
		expect(await undoProposalCard({ ...f.base })).toMatchObject({
			ok: true,
			undo: {
				outcome: 'undone',
				receipt: { artifact_id: ARTIFACT, version: 1, removed: 'artifact' }
			},
			description: { text: 'Removed from Cafe relaunch.' }
		});
		expect(f.rpc).toHaveBeenLastCalledWith('onto_artifact_undo_save', { p_card_id: IDS.CARD });
	});

	it('changes nothing when a newer version was saved since', async () => {
		const f = fixture({
			rpc: (name) =>
				name === 'onto_artifact_save_version'
					? { status: 'saved', artifact_id: ARTIFACT, version: 1 }
					: { status: 'not_newest', artifact_id: ARTIFACT, version: 1 }
		});
		await resolveProposalCard({ ...f.base, choice: 'apply', seenDigest: null });
		expect(await undoProposalCard({ ...f.base })).toMatchObject({
			ok: true,
			undo: { outcome: 'stale', reason_code: 'newer_version_saved' }
		});
	});
});
