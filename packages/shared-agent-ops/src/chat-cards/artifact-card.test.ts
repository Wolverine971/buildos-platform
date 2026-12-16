// packages/shared-agent-ops/src/chat-cards/artifact-card.test.ts
import { describe, expect, it } from 'vitest';
import {
	ARTIFACT_CARD_SPEC,
	artifactDigest,
	artifactTextHash,
	buildProposalCardEnvelopeV1,
	parseArtifactCardDetails,
	parseArtifactPayload,
	parseProposalCardEnvelope,
	proposalCardKindForTool,
	type ArtifactProposalPayloadV1
} from './proposal-card';

const CARD_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const PROJECT_ID = '33333333-3333-4333-8333-333333333333';
const ARTIFACT_ID = '44444444-4444-4444-8444-444444444444';
const BODY =
	'<section id="top" data-kind="header"><h1>Hi</h1></section><script>Page.ready()</script>';
const DATA = '{"summary":{"total":3}}';

const payload = (
	overrides: Partial<ArtifactProposalPayloadV1> = {}
): ArtifactProposalPayloadV1 => ({
	version: 1,
	project: { id: PROJECT_ID, name: 'Cafe relaunch' },
	title: 'Status page',
	mode: 'new',
	draft_id: CARD_ID,
	artifact_id: null,
	base_version: null,
	base_card_id: null,
	request: 'A status page I can scan in ten seconds.',
	data_source: 'project',
	body_hash: artifactTextHash(BODY),
	data_hash: artifactTextHash(DATA),
	body_chars: BODY.length,
	sections: [{ id: 'top', kind: 'header', heading: 'Hi' }],
	notes: [],
	written_at: '2026-12-16T12:00:00.000Z',
	...overrides
});

describe('artifact card', () => {
	it('is the card of the draft_artifact tool and survives the envelope round trip', () => {
		expect(proposalCardKindForTool('draft_artifact')).toBe('artifact');
		const envelope = buildProposalCardEnvelopeV1({
			kind: 'artifact',
			cardId: CARD_ID,
			sessionId: SESSION_ID,
			proposedAt: '2026-12-16T12:00:00.000Z',
			payload: payload(),
			message: 'Draft ready.'
		});
		const parsed = parseProposalCardEnvelope(JSON.parse(JSON.stringify(envelope)));
		expect(parsed?.client_action.payload).toEqual(payload());
		expect(parsed?.model_view).toMatchObject({ draft_id: CARD_ID, mode: 'new' });
		// The page text never rides in what the model or the stream sees.
		expect(JSON.stringify(envelope)).not.toContain('Page.ready');
	});

	it('refuses a payload whose mode and base disagree', () => {
		expect(parseArtifactPayload(payload({ mode: 'revision' }))).toBeNull();
		expect(parseArtifactPayload(payload({ artifact_id: ARTIFACT_ID }))).toBeNull();
		expect(
			parseArtifactPayload(
				payload({ mode: 'revision', artifact_id: ARTIFACT_ID, base_version: 2 })
			)
		).not.toBeNull();
		expect(parseArtifactPayload({ ...payload(), body_hash: 'nope' })).toBeNull();
	});

	it('hands back the page text only when it is the text the card was made from', () => {
		const details = { version: 1, title: 'Status page', body: BODY, data_json: DATA };
		expect(parseArtifactCardDetails(details, payload())).toEqual(details);
		expect(parseArtifactCardDetails({ ...details, body: BODY + ' ' }, payload())).toBeNull();
		expect(
			parseArtifactCardDetails(
				{ ...details, data_json: '{"summary":{"total":4}}' },
				payload()
			)
		).toBeNull();
		const list = '[1,2]';
		expect(
			parseArtifactCardDetails(
				{ ...details, data_json: list },
				payload({ data_hash: artifactTextHash(list) })
			)
		).toBeNull();
	});

	it('matches the tool arguments to the base the card shows', () => {
		const { argumentsMatch } = ARTIFACT_CARD_SPEC;
		expect(argumentsMatch({ title: 'x', brief: 'y' }, payload())).toBe(true);
		expect(argumentsMatch({ project_id: ARTIFACT_ID }, payload())).toBe(false);
		expect(argumentsMatch({ based_on: CARD_ID }, payload())).toBe(false);
		const fromDraft = payload({ base_card_id: SESSION_ID });
		expect(argumentsMatch({ based_on: SESSION_ID }, fromDraft)).toBe(true);
		expect(argumentsMatch({}, fromDraft)).toBe(false);
		const revision = payload({ mode: 'revision', artifact_id: ARTIFACT_ID, base_version: 1 });
		expect(argumentsMatch({ based_on: ARTIFACT_ID }, revision)).toBe(true);
	});

	it('changes its digest when the page or its destination changes', () => {
		const base = artifactDigest(payload());
		expect(artifactDigest(payload({ title: 'Renamed' }))).toBe(base);
		expect(artifactDigest(payload({ body_hash: artifactTextHash('other') }))).not.toBe(base);
		expect(
			artifactDigest(payload({ mode: 'revision', artifact_id: ARTIFACT_ID, base_version: 1 }))
		).not.toBe(base);
	});

	it('tells the next turn which id to build on', () => {
		const card = buildProposalCardEnvelopeV1({
			kind: 'artifact',
			cardId: CARD_ID,
			sessionId: SESSION_ID,
			proposedAt: '2026-12-16T12:00:00.000Z',
			payload: payload(),
			message: ''
		});
		expect(ARTIFACT_CARD_SPEC.noteMeaning('pending', payload(), card)).toContain(CARD_ID);
		const saved = {
			...card,
			card_resolution: {
				version: 1 as const,
				card_id: CARD_ID,
				kind: 'artifact' as const,
				choice: 'apply',
				outcome: 'applied' as const,
				resolved_at: '2026-12-16T12:05:00.000Z',
				reason_code: null,
				receipt: { project_id: PROJECT_ID, artifact_id: ARTIFACT_ID, version: 1 }
			}
		};
		expect(ARTIFACT_CARD_SPEC.noteMeaning('applied', payload(), saved)).toContain(ARTIFACT_ID);
		expect(ARTIFACT_CARD_SPEC.describeResolution(saved.card_resolution, payload())).toEqual({
			text: 'Saved to Cafe relaunch',
			href: `/artifacts/${ARTIFACT_ID}`
		});
	});
});
