// apps/web/src/lib/services/agentic-chat-lite/prompt/situational-rules.test.ts
import { describe, expect, it } from 'vitest';
import {
	buildMidTurnSituationalNotice,
	CLARIFICATION_RULE_LINE,
	hasActiveSituation,
	LONG_MESSAGE_SAVED_RULE,
	renderSituationalRulesContent,
	resolveLitePromptTurnSituation,
	WORKER_WRITE_TURN_RULE_LINES,
	WRITE_TURN_RULE_LINES
} from './situational-rules';
import { applyActiveDomainSignalsOverlay, buildLitePromptEnvelope } from './build-lite-prompt';

describe('resolveLitePromptTurnSituation', () => {
	// 2026-09-02 turn executor audit, Finding 9: every project turn mounts
	// write tools, so tool presence rendered the write rules on pure questions.
	it('does not flag writes from mounted write tools alone', () => {
		const situation = resolveLitePromptTurnSituation({
			toolNames: ['get_project_overview', 'update_onto_task'],
			pendingTurnContract: false
		});
		expect(situation.writeIntent).toBe(false);
		expect(situation.webResearch).toBe(false);
		expect(hasActiveSituation(situation)).toBe(false);
	});

	// AGENTS.md "Never classify language with regex" (2026-09-23): the message
	// no longer reaches this function, so its wording cannot select a block.
	// The worker carries the write-argument rules on its write-routing message
	// and appends the research rules when a web tool survives schema selection.
	it('takes no message input, so wording can never select a block', () => {
		const situation = resolveLitePromptTurnSituation({
			toolNames: ['get_project_overview', 'web_search', 'update_onto_task'],
			pendingTurnContract: false,
			workerBound: true
		});
		expect(situation).toEqual({ writeIntent: false, webResearch: false, workerBound: true });
		expect(renderSituationalRulesContent(situation)).toBeNull();
	});

	it('flags writes from a pending contract when no write tool is mounted yet', () => {
		const situation = resolveLitePromptTurnSituation({
			toolNames: ['get_project_overview'],
			pendingTurnContract: true
		});
		expect(situation.writeIntent).toBe(true);
	});

	// AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F01: web_search/web_visit and
	// delegate_task ride every global and project surface since stage S6, so a
	// mount-keyed trigger rendered ~2,050 chars of research and delegation
	// rules on "what is overdue?".
	it('does not flag web research from mounted web tools alone', () => {
		const situation = resolveLitePromptTurnSituation({
			toolNames: ['web_search', 'web_visit', 'delegate_task'],
			pendingTurnContract: false
		});
		expect(situation.webResearch).toBe(false);
		expect(hasActiveSituation(situation)).toBe(false);
		expect(renderSituationalRulesContent(situation)).toBeNull();
	});

	it('carries the worker-bound flag through', () => {
		expect(
			resolveLitePromptTurnSituation({ toolNames: [], workerBound: true }).workerBound
		).toBe(true);
		expect(resolveLitePromptTurnSituation({ toolNames: [] }).workerBound).toBe(false);
	});
});

describe('renderSituationalRulesContent', () => {
	it('renders the web write block with exact-ID, state_key, and skill-pointer rules', () => {
		const content = renderSituationalRulesContent({ writeIntent: true, webResearch: false });
		expect(content).toContain('This turn can write to project data:');
		expect(content).toContain('exact full IDs');
		expect(content).toContain('state_key');
		expect(content).toContain('See the task_management skill');
		expect(content).not.toContain('declare_turn_contract');
		expect(content).not.toContain('web_search');
	});

	// AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F02: the worker-bound block is an
	// ordered recipe that leads with the direct cases write-routing.ts accepts
	// (focused entity, one-hit read of that kind, typed UUID a read loaded) and
	// names no control tool — the opening pass does not mount
	// declare_turn_contract, and "call it first, unless ..." sent every
	// single-target edit through the contract lane. It still cannot call
	// skill_load, so the skill pointer stays out.
	it('renders the worker write block as a direct-first recipe with no control tool and no skill pointers', () => {
		const content = renderSituationalRulesContent({
			writeIntent: true,
			webResearch: false,
			workerBound: true
		});
		expect(content).toContain('This turn can write to project data:');
		expect(content).not.toContain('declare_turn_contract');
		expect(content).not.toContain('given by the user');
		const recipe = (content ?? '').split('\n').find((line) => line.startsWith('- Writing:'));
		expect(recipe).toBeDefined();
		const directCases = [
			'new entity in the focused project',
			'focused entity or project',
			'only entity of its kind that a read this turn returned',
			'full UUID the user typed that a read this turn loaded'
		];
		const positions = directCases.map((phrase) => (recipe ?? '').indexOf(phrase));
		expect(positions.every((position) => position >= 0)).toBe(true);
		// The direct cases come first; the review route is the tail.
		expect(Math.max(...positions)).toBeLessThan(
			(recipe ?? '').indexOf('routed to review by the worker')
		);
		expect(recipe).toContain('you do not choose the route');
		// Exact-ID and state_key rules ride the worker's write-routing message.
		expect(content).not.toContain('exact full IDs');
		expect(content).not.toContain('state_key');
		expect(content).not.toContain('task_management skill');
		expect(content).not.toContain('document_workspace skill');
		expect(content).not.toContain('search the workspace when project scope is unknown');
	});

	// Audit C5: four clarification phrasings collapsed to one sentence.
	it('states the clarification rule exactly once, in one phrasing, on both lanes', () => {
		for (const workerBound of [false, true]) {
			const content = renderSituationalRulesContent({
				writeIntent: true,
				webResearch: false,
				workerBound
			});
			const clarificationMentions = (content ?? '')
				.split('\n')
				.filter((line) => /clarif/i.test(line));
			expect(clarificationMentions).toEqual([CLARIFICATION_RULE_LINE]);
			expect(content).not.toContain('one concise clarification');
			expect(content).not.toContain('one concise question');
			expect(content).not.toContain('Stop for clarification');
		}
		expect(WRITE_TURN_RULE_LINES).toContain(CLARIFICATION_RULE_LINE);
		expect(WORKER_WRITE_TURN_RULE_LINES).toContain(CLARIFICATION_RULE_LINE);
	});

	it('renders the research block with the persistence rule', () => {
		const content = renderSituationalRulesContent({ writeIntent: false, webResearch: true });
		expect(content).toContain('This turn involves web research:');
		expect(content).toContain('Research you do not write down is lost');
		expect(content).toContain('Sources section');
		expect(content).not.toContain('state_key');
	});

	it('leaves worker-bound research rules to the worker', () => {
		// The worker appends WEB_RESEARCH_RULES_INSTRUCTION when a web tool is
		// callable after schema selection; the web prompt renders nothing.
		const content = renderSituationalRulesContent({
			writeIntent: false,
			webResearch: true,
			workerBound: true
		});
		expect(content).toBeNull();
	});

	it('renders both blocks together', () => {
		const content = renderSituationalRulesContent({ writeIntent: true, webResearch: true });
		expect(content).toContain('This turn can write to project data:');
		expect(content).toContain('This turn involves web research:');
	});

	// F01: the delegation block is gone from the per-turn rules; the
	// delegate_task description carries the handoff rule for the one tool it
	// governs, so a mounted delegate_task no longer makes every turn "situational".
	it('never renders a delegation block, however delegate_task is mounted', () => {
		const situation = resolveLitePromptTurnSituation({
			toolNames: ['get_document_tree', 'delegate_task']
		});
		const content = renderSituationalRulesContent(situation);

		expect(content).toBeNull();
		expect(hasActiveSituation(situation)).toBe(false);
		expect(situation).not.toHaveProperty('reviewDelegation');
	});
});

describe('buildMidTurnSituationalNotice', () => {
	it('attaches write rules when write tools materialize mid-turn', () => {
		const notice = buildMidTurnSituationalNotice(['update_onto_task']);
		expect(notice).toContain('Write rules now apply:');
		expect(notice).toContain('exact full IDs');
	});

	it('attaches research rules when web tools materialize mid-turn', () => {
		const notice = buildMidTurnSituationalNotice(['web_search']);
		expect(notice).toContain('Web research rules now apply:');
		expect(notice).toContain('Research you do not write down is lost');
	});

	it('returns null for read-only materializations', () => {
		expect(buildMidTurnSituationalNotice(['get_document_outline'])).toBeNull();
	});
});

describe('situational_rules section wiring', () => {
	it('renders the section via the overlay on a write turn', () => {
		const envelope = buildLitePromptEnvelope({
			contextType: 'project',
			entityId: 'project-1',
			projectId: 'project-1',
			data: { tasks: [] }
		});
		const overlaid = applyActiveDomainSignalsOverlay(envelope, {
			currentUserMessage: 'mark the intro call task done',
			domainSensingResult: null,
			turnSituation: { writeIntent: true, webResearch: false }
		});

		const section = overlaid.sections.find((item) => item.id === 'situational_rules');
		expect(section).toBeDefined();
		expect(section?.content).toContain('This turn can write to project data:');
		expect(overlaid.systemPrompt).toContain('## Rules for This Turn');
		// Re-applying with no situation strips the stale section.
		const stripped = applyActiveDomainSignalsOverlay(overlaid, {
			currentUserMessage: 'thanks!',
			domainSensingResult: null,
			turnSituation: { writeIntent: false, webResearch: false }
		});
		expect(stripped.sections.some((item) => item.id === 'situational_rules')).toBe(false);
	});

	it('renders the worker rules when the situation is worker-bound', () => {
		const envelope = buildLitePromptEnvelope({
			contextType: 'project',
			entityId: 'project-1',
			projectId: 'project-1',
			data: { tasks: [] },
			scaffold: { dynamicSkillTools: false }
		});
		const overlaid = applyActiveDomainSignalsOverlay(envelope, {
			currentUserMessage: 'mark the intro call task done',
			domainSensingResult: null,
			turnSituation: { writeIntent: true, webResearch: false, workerBound: true },
			scaffold: { dynamicSkillTools: false }
		});
		const section = overlaid.sections.find((item) => item.id === 'situational_rules');
		expect(section?.content).toContain('you do not choose the route');
		expect(section?.content).not.toContain('declare_turn_contract');
		expect(section?.content).not.toContain('task_management skill');
	});

	it('is suppressed by the no-situational-rules scaffold flag', () => {
		const envelope = buildLitePromptEnvelope({
			contextType: 'project',
			entityId: 'project-1',
			projectId: 'project-1',
			data: { tasks: [] },
			turnSituation: { writeIntent: true, webResearch: true },
			scaffold: { situationalRules: false }
		});
		expect(envelope.sections.some((item) => item.id === 'situational_rules')).toBe(false);
	});

	it('renders in the seed build when the input carries a live situation', () => {
		const envelope = buildLitePromptEnvelope({
			contextType: 'project',
			entityId: 'project-1',
			projectId: 'project-1',
			data: { tasks: [] },
			turnSituation: { writeIntent: false, webResearch: true }
		});
		const section = envelope.sections.find((item) => item.id === 'situational_rules');
		expect(section?.content).toContain('This turn involves web research:');
	});

	it('never renders for project_create', () => {
		const envelope = buildLitePromptEnvelope({
			contextType: 'project_create',
			entityId: null,
			projectId: null,
			data: null,
			turnSituation: { writeIntent: true, webResearch: true }
		});
		expect(envelope.sections.some((item) => item.id === 'situational_rules')).toBe(false);
	});
});

// Tasker 178: the line on the turn a long message arrives, keyed on a size rule only.
describe('long message saved rule', () => {
	it('uses the exact wording', () => {
		expect(LONG_MESSAGE_SAVED_RULE).toBe(
			'This message is long, so BuildOS keeps it readable for this whole chat. Answer from it now. Do not copy it into a document to remember it. Create a document only if the user asks to save it to the project.'
		);
	});

	it('is present only when the message is a saved-text candidate', () => {
		const on = resolveLitePromptTurnSituation({
			toolNames: [],
			workerBound: true,
			longMessageSaved: true
		});
		expect(hasActiveSituation(on)).toBe(true);
		expect(renderSituationalRulesContent(on)).toBe(LONG_MESSAGE_SAVED_RULE);
		for (const longMessageSaved of [false, null, undefined]) {
			const off = resolveLitePromptTurnSituation({
				toolNames: [],
				workerBound: true,
				longMessageSaved
			});
			// The situation keeps its exact earlier shape.
			expect(off).toStrictEqual({
				writeIntent: false,
				webResearch: false,
				workerBound: true
			});
			expect(renderSituationalRulesContent(off)).toBeNull();
		}
	});

	it('follows the write rules in the same block', () => {
		const content = renderSituationalRulesContent({
			writeIntent: true,
			webResearch: false,
			workerBound: true,
			longMessageSaved: true
		});
		expect(content?.startsWith('This turn can write to project data:')).toBe(true);
		expect(content?.endsWith(LONG_MESSAGE_SAVED_RULE)).toBe(true);
	});

	it('rides the one existing situational_rules section after the user message', () => {
		const envelope = buildLitePromptEnvelope({
			contextType: 'global',
			entityId: null,
			projectId: null,
			data: {},
			scaffold: { dynamicSkillTools: false }
		});
		const overlaid = applyActiveDomainSignalsOverlay(envelope, {
			currentUserMessage: 'a long paste',
			domainSensingResult: null,
			turnSituation: {
				writeIntent: false,
				webResearch: false,
				workerBound: true,
				longMessageSaved: true
			},
			turnRulesPlacement: 'after_user_message',
			scaffold: { dynamicSkillTools: false }
		});
		const sections = overlaid.sections.filter((item) => item.id === 'situational_rules');
		expect(sections).toHaveLength(1);
		expect(sections[0]?.content).toContain(LONG_MESSAGE_SAVED_RULE);
		expect(sections[0]?.slots?.placement).toBe('after_user_message');
		expect(overlaid.systemPrompt).not.toContain(LONG_MESSAGE_SAVED_RULE);
	});
});
