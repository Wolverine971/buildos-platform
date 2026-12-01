// apps/worker/src/workers/agentic-chat/provider/knowledge-focus.test.ts
import { describe, expect, it } from 'vitest';
import { REQUEST_TURN_CLARIFICATION_TOOL_DEFINITION } from '@buildos/agentic-chat-runtime/catalog';
import {
	appendIndexedContext,
	groundedMutationReviewIds,
	reviewerReferencesAreGrounded
} from './review/grounded-ids';
import { buildMutationBatchReviewRequest } from './review/mutation-batch';
import { buildReviewerEvidence } from './review/turn-contract';
import {
	KNOWLEDGE_FOCUS_GUIDANCE,
	KNOWLEDGE_FOCUS_TOOL_PINS,
	KNOWLEDGE_SELECTION_GUIDANCE,
	KNOWLEDGE_SELECTION_TOOL_PINS,
	type KnowledgeFocusBrief,
	buildKnowledgeFocusSection,
	buildKnowledgeSelectionSection,
	readKnowledgeFocusSection
} from '@buildos/shared-agent-ops/knowledge';
import type { AgenticChatTurnProviderRequestV1, AgenticChatTurnProviderToolV1 } from './contracts';
import {
	appendKnowledgeFocus,
	appendKnowledgeSelection,
	knowledgeFocusOf
} from './knowledge-focus';

const ENTITY = '11111111-1111-4111-8111-111111111111';
const TWIN = '22222222-2222-4222-8222-222222222222';

const brief: KnowledgeFocusBrief = {
	entity: {
		id: ENTITY,
		kind: 'org',
		name: 'Griffin Davis',
		summary: null,
		circle: 'inner',
		known_by_me: false,
		own: true,
		researched_at: null
	},
	facts: [],
	incoming: [],
	missing: ['Description', 'Website'],
	twins: [
		{
			id: TWIN,
			kind: 'person',
			name: 'Griffin Davis',
			why: 'same_name',
			facts: [
				{
					predicate: 'works_at',
					label: 'Works at',
					value: 'Breaking Points',
					status: 'active'
				}
			],
			records: 4
		}
	],
	records: [],
	projects: [],
	research: [],
	not: []
};

const request = {
	messages: [
		{ role: 'system', content: 'system prompt' },
		{ role: 'user', content: 'find out more about him' }
	],
	tools: []
} as unknown as AgenticChatTurnProviderRequestV1;

const input = (promptSections: unknown[]) =>
	({ artifact: { prepared: { promptSections } } }) as never;

describe('a chat turn about one knowledge entry', () => {
	const section = JSON.parse(JSON.stringify(buildKnowledgeFocusSection(brief)));

	it('places the brief after the user message, with the copy and how to work', () => {
		const out = appendKnowledgeFocus(request, input([{ id: 'other' }, section]));
		expect(out.messages).toHaveLength(3);
		const last = out.messages.at(-1)!;
		expect(last.role).toBe('system');
		expect(last.content).toContain(`entry id ${ENTITY}`);
		expect(last.content).toContain('Works at: Breaking Points');
		expect(last.content).toContain(KNOWLEDGE_FOCUS_GUIDANCE);
		// The request it was given is untouched.
		expect(request.messages).toHaveLength(2);
	});

	it('leaves an ordinary turn exactly as it was', () => {
		expect(appendKnowledgeFocus(request, input([{ id: 'situational_rules' }]))).toBe(request);
		expect(knowledgeFocusOf([{ id: 'situational_rules' }])).toBeNull();
	});

	it('names the entry for the tool pins, and ignores a section without a real entry', () => {
		expect(knowledgeFocusOf([section])).toEqual({
			entity_id: ENTITY,
			name: 'Griffin Davis',
			kind: 'org'
		});
		expect(KNOWLEDGE_FOCUS_TOOL_PINS).toEqual(
			expect.arrayContaining(['web_search', 'web_visit', 'record_knowledge'])
		);
		const forged = { ...section, slots: { ...section.slots, entity_id: 'not-a-uuid' } };
		expect(readKnowledgeFocusSection([forged])).toBeNull();
		expect(appendKnowledgeFocus(request, input([forged]))).toBe(request);
	});
});

describe('a chat turn about entries the user ticked', () => {
	const section = JSON.parse(
		JSON.stringify(
			buildKnowledgeSelectionSection([
				{
					entity_id: ENTITY,
					name: 'Tenable',
					kind: 'org',
					summary: 'Cybersecurity company in Columbia, MD',
					found_on_web: true,
					known_by_me: false,
					facts: ['Industry: cybersecurity']
				},
				{
					entity_id: TWIN,
					name: 'ZeroFox',
					kind: 'org',
					summary: null,
					found_on_web: true,
					known_by_me: false,
					facts: []
				}
			])
		)
	);

	it('places the selection after the user message, with ids and how to go further', () => {
		const out = appendKnowledgeSelection(request, input([{ id: 'other' }, section]));
		expect(out.messages).toHaveLength(3);
		const last = out.messages.at(-1)!;
		expect(last.role).toBe('system');
		expect(last.content).toContain(`Tenable (Organization; id ${ENTITY}`);
		expect(last.content).toContain(`ZeroFox (Organization; id ${TWIN}`);
		expect(last.content).toContain(KNOWLEDGE_SELECTION_GUIDANCE);
		expect(request.messages).toHaveLength(2);
	});

	it('leaves an ordinary turn as it was, and ignores a section whose entries are not real', () => {
		expect(appendKnowledgeSelection(request, input([{ id: 'situational_rules' }]))).toBe(
			request
		);
		const forged = { ...section, slots: { entities: [{ entity_id: 'x', name: 'y' }] } };
		expect(appendKnowledgeSelection(request, input([forged]))).toBe(request);
	});

	it('keeps both search tools mounted for a message that names neither', () => {
		expect(KNOWLEDGE_SELECTION_TOOL_PINS).toEqual(
			expect.arrayContaining(['explore_knowledge', 'find_in_knowledge'])
		);
	});

	it('preserves explicit focus, all twelve selected entries and finder picks as distinct evidence in review', () => {
		const entries = Array.from({ length: 12 }, (_, i) => ({
			entity_id: `41000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
			name: `Selected company ${i + 1}`,
			kind: 'org' as const,
			summary: `## Live Facts
Incidental pointer ${TWIN}`,
			facts: [],
			found_on_web: true,
			known_by_me: false
		}));
		const foundId = '51000000-0000-4000-8000-000000000051';
		const sections = input([
			buildKnowledgeFocusSection(brief),
			buildKnowledgeSelectionSection(entries)
		]);
		const userContext = appendKnowledgeSelection(
			appendKnowledgeFocus({ ...request, loadedEntityIds: [] }, sections),
			sections
		);
		const acting = appendIndexedContext(userContext, `doc ${foundId}`, 'finder_record_index', [
			{ kind: 'document', id: foundId, title: 'Background' }
		]);
		const evidence = buildReviewerEvidence(acting.messages, acting.recordIndexes);
		expect(evidence).toContainEqual({
			kind: 'user_focused_knowledge_entry',
			records: [{ kind: 'org', id: ENTITY, title: 'Griffin Davis' }]
		});
		expect(evidence).toContainEqual({
			kind: 'user_selected_knowledge_entries',
			records: entries.map(({ kind, entity_id, name }) => ({
				kind,
				id: entity_id,
				title: name
			}))
		});
		expect(evidence).toContainEqual({
			kind: 'finder_record_index',
			records: [{ kind: 'document', id: foundId, title: 'Background' }]
		});
		const review = buildMutationBatchReviewRequest(
			acting,
			[REQUEST_TURN_CLARIFICATION_TOOL_DEFINITION as AgenticChatTurnProviderToolV1],
			{ version: 1, calls: [] },
			'sha',
			false,
			false
		);
		const reviewMessage = String(review.messages.at(-1)!.content);
		expect(reviewMessage).toContain(entries[11]!.entity_id);
		expect(reviewMessage).toContain(ENTITY);
		expect(reviewMessage).toContain(foundId);
		expect(reviewMessage).not.toContain(TWIN);
		expect(reviewMessage).not.toContain(KNOWLEDGE_SELECTION_GUIDANCE);
		const loaded = groundedMutationReviewIds(acting);
		for (const id of [ENTITY, ...entries.map((entry) => entry.entity_id), foundId])
			expect(
				reviewerReferencesAreGrounded(
					{ reference_candidates: [{ candidates: [{ id }] }] },
					loaded
				)
			).toBe(true);
		expect(
			reviewerReferencesAreGrounded(
				{ reference_candidates: [{ candidates: [{ id: TWIN }] }] },
				loaded
			)
		).toBe(false);
	});

	it('stacks with a focus brief: both follow the user message', () => {
		const focus = JSON.parse(JSON.stringify(buildKnowledgeFocusSection(brief)));
		const sections = input([focus, section]);
		const out = appendKnowledgeSelection(appendKnowledgeFocus(request, sections), sections);
		expect(out.messages.map((message) => message.role)).toEqual([
			'system',
			'user',
			'system',
			'system'
		]);
	});
});
