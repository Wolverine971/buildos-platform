// packages/agentic-chat-runtime/src/loop/context-gathering-ledger.test.ts
import { describe, expect, it } from 'vitest';
import type { ChatToolCall } from '@buildos/shared-types';
import {
	ContextGatheringLedger,
	type ContextGatheringObservation
} from './context-gathering-ledger';
import type { RoundToolPattern } from './round-analysis';
import type { FastToolExecution } from './shared';
import { provideAgenticChatLoopToolCatalog } from './tool-catalog';

provideAgenticChatLoopToolCatalog(() => ({
	ops: {},
	byToolName: {
		get_project_overview: {
			op: 'get_project_overview',
			tool_name: 'get_project_overview',
			kind: 'read'
		},
		search_project: { op: 'search_project', tool_name: 'search_project', kind: 'read' },
		web_search: { op: 'web_search', tool_name: 'web_search', kind: 'read' },
		update_onto_task: { op: 'update_onto_task', tool_name: 'update_onto_task', kind: 'write' }
	}
}));

function readExecution(
	toolName: string,
	args: Record<string, unknown>,
	result: unknown
): FastToolExecution {
	const toolCall: ChatToolCall = {
		id: `${toolName}:${JSON.stringify(args)}`,
		type: 'function',
		function: { name: toolName, arguments: JSON.stringify(args) }
	};
	return { toolCall, result: { tool_call_id: toolCall.id, success: true, result } };
}

const READ_PATTERN: RoundToolPattern = {
	readOps: ['get_project_overview'],
	researchOps: [],
	hasWriteOps: false
};
const MIXED_RESEARCH_PATTERN: RoundToolPattern = {
	readOps: ['get_project_overview'],
	researchOps: ['web_search'],
	hasWriteOps: false
};
const WRITE_PATTERN: RoundToolPattern = { readOps: [], researchOps: [], hasWriteOps: true };
const CONTROL_PATTERN: RoundToolPattern = { readOps: [], researchOps: [], hasWriteOps: false };

/** Drives the ledger the way turn-provider does: `toolRounds` counts read rounds since the last write. */
function driver(maxToolRounds = 12) {
	const ledger = new ContextGatheringLedger();
	let readRounds = 0;
	return {
		observe(
			pattern: RoundToolPattern,
			executions: FastToolExecution[] = [],
			liveContextUsage?: { status: 'ok' | 'near_limit' | 'over_budget' }
		): ContextGatheringObservation {
			if (pattern.hasWriteOps) readRounds = 0;
			else if (pattern.readOps.length > 0) readRounds += 1;
			return ledger.observeToolRound({
				roundExecutions: executions,
				roundPattern: pattern,
				toolRounds: readRounds,
				maxToolRounds,
				modelPayloadChars: 100,
				liveContextUsage: liveContextUsage
					? {
							estimatedTokens: 0,
							tokenBudget: 1,
							usagePercent: 0,
							tokensRemaining: 1,
							...liveContextUsage
						}
					: undefined
			});
		}
	};
}

// Fresh evidence every round keeps the novelty ladder open, so only the
// count floor can move the status.
function freshRead(round: number): FastToolExecution[] {
	return [
		readExecution(
			'get_project_overview',
			{ project_id: `project-${round}` },
			{ project: { id: `project-${round}` } }
		)
	];
}

describe('ContextGatheringLedger', () => {
	it('prompts synthesis after complete search breadth without blocking necessary dependent reads', () => {
		const turn = driver();
		const first = turn.observe(READ_PATTERN, [
			...freshRead(1),
			readExecution(
				'search_project',
				{ project_id: 'project-1', query: 'permit' },
				{
					maybe_more: false,
					results: [{ id: 'task-1', state_key: 'todo' }]
				}
			),
			readExecution(
				'search_project',
				{ project_id: 'project-1', query: 'payment' },
				{
					maybe_more: false,
					results: []
				}
			)
		]);
		expect(first.status.status).toBe('narrowing');
		expect(first.message).toContain('brief status report');
		expect(first.message).toContain('unknown within the checked scope');
		expect(first.message).toContain('an unopened content projection');
		expect(first.forceSynthesis).toBe(false);
		const dependentRead = turn.observe(READ_PATTERN, [
			readExecution(
				'get_onto_task_details',
				{ task_id: 'task-1' },
				{ task: { id: 'task-1' } }
			)
		]);
		expect(dependentRead.forceSynthesis).toBe(false);
		expect(dependentRead.message).toBeNull();
	});

	it.each(['partial', 'unknown', 'failed', 'duplicate', 'truncated'] as const)(
		'does not treat %s search coverage as a completed discovery batch',
		(kind) => {
			const first = readExecution(
				'search_project',
				{ project_id: 'project-1', query: 'permit' },
				{
					maybe_more: false,
					results: [{ id: 'task-1' }]
				}
			);
			const second = readExecution(
				'search_project',
				{
					project_id: 'project-1',
					query: kind === 'duplicate' ? 'permit' : 'payment'
				},
				{
					...(kind === 'unknown' ? {} : { maybe_more: kind === 'partial' }),
					...(kind === 'truncated' ? { content_truncated: true } : {}),
					results: []
				}
			);
			if (kind === 'failed') second.result.success = false;
			const observed = driver().observe(READ_PATTERN, [...freshRead(1), first, second]);
			expect(observed.status.status).toBe('open');
			expect(observed.message).toBeNull();
			expect(observed.forceSynthesis).toBe(false);
		}
	);

	it('escalates on the read-round count floor when every round adds new evidence', () => {
		const turn = driver();
		const statuses: string[] = [];
		const messages: string[] = [];
		for (let round = 1; round <= 9; round += 1) {
			const observation = turn.observe(READ_PATTERN, freshRead(round));
			statuses.push(observation.status.status);
			if (observation.message) messages.push(observation.message);
		}
		expect(statuses).toEqual([
			'open',
			'open',
			'narrowing',
			'narrowing',
			'narrowing',
			'saturated',
			'saturated',
			'must_synthesize',
			'must_synthesize'
		]);
		// One message per level, none repeated, no counters.
		expect(messages).toEqual([
			expect.stringMatching(/^Context gathering: narrowing\./),
			expect.stringMatching(/^Context gathering: saturated\./),
			expect.stringMatching(/^Context gathering: must synthesize\./)
		]);
		for (const message of messages) expect(message).not.toMatch(/\d/);
		expect(messages.at(-1)).toContain('do not gather more context');
	});

	it('takes the higher of the novelty ladder and the count floor', () => {
		const turn = driver();
		const repeat = () => freshRead(1);
		expect(turn.observe(READ_PATTERN, repeat()).status.status).toBe('open');
		expect(turn.observe(READ_PATTERN, repeat()).status.status).toBe('narrowing');
		expect(turn.observe(READ_PATTERN, repeat()).status.status).toBe('saturated');
		const fourth = turn.observe(READ_PATTERN, repeat());
		expect(fourth.status.status).toBe('must_synthesize');
		expect(fourth.forceSynthesis).toBe(true);
	});

	// Audit 2026-10-17 S8: read_document_section takes several anchors per call.
	it('counts a section read with new anchors as new evidence', () => {
		const turn = driver();
		const sectionRead = (anchors: string[]) => [
			readExecution(
				'read_document_section',
				{ document_id: 'doc-1', anchors },
				{ document_id: 'doc-1', content: 'text' }
			)
		];
		expect(turn.observe(READ_PATTERN, sectionRead(['scope'])).status.status).toBe('open');
		expect(turn.observe(READ_PATTERN, sectionRead(['budget', 'risks'])).status.status).toBe(
			'open'
		);
		expect(turn.observe(READ_PATTERN, sectionRead(['budget', 'risks'])).status.status).toBe(
			'narrowing'
		);
	});

	// Tasker 178: a long paste is read part by part, and its result carries no entity id.
	it('counts each new part of a saved text as new evidence, and a repeat as none', () => {
		const savedRead = (args: Record<string, unknown>) => [
			readExecution('read_saved_text', args, {
				found: true,
				ref: 'S1',
				content: 'Field notes, part text.'
			})
		];
		const reading = driver();
		const statuses = [
			{ ref: 'S1' },
			{ ref: 'S1', part: 2 },
			{ ref: 'S1', part: 3 },
			{ ref: 'S1', part: 3, offset: 12_000 },
			{ ref: 'S1', find: 'tide gauge' }
		].map((args) => reading.observe(READ_PATTERN, savedRead(args)).status.status);
		// Only the read-round count floor moves it; the novelty ladder stays quiet.
		expect(statuses).toEqual(['open', 'open', 'narrowing', 'narrowing', 'narrowing']);

		const repeating = driver();
		const same = () => savedRead({ ref: 'S1', part: 2 });
		expect(repeating.observe(READ_PATTERN, same()).status.status).toBe('open');
		expect(repeating.observe(READ_PATTERN, same()).status.status).toBe('narrowing');
		expect(repeating.observe(READ_PATTERN, same()).status.status).toBe('saturated');
		expect(repeating.observe(READ_PATTERN, same()).status.status).toBe('must_synthesize');
	});

	it('never steps the status down between write rounds', () => {
		const turn = driver();
		turn.observe(READ_PATTERN, freshRead(1));
		turn.observe(READ_PATTERN, freshRead(1));
		turn.observe(READ_PATTERN, freshRead(1));
		expect(turn.observe(READ_PATTERN, freshRead(1)).status.status).toBe('must_synthesize');
		// New evidence after the hard stop does not reopen gathering, and the
		// message is not repeated.
		const later = turn.observe(READ_PATTERN, freshRead(2));
		expect(later.status.status).toBe('must_synthesize');
		expect(later.forceSynthesis).toBe(true);
		expect(later.message).toBeNull();
		// A control round leaves it where it is.
		expect(turn.observe(CONTROL_PATTERN).status.status).toBe('must_synthesize');
	});

	it('resets the whole ladder on a write round', () => {
		const turn = driver();
		for (let round = 1; round <= 8; round += 1) turn.observe(READ_PATTERN, freshRead(round));
		expect(turn.observe(WRITE_PATTERN).status.status).toBe('open');
		const afterWrite = turn.observe(READ_PATTERN, freshRead(9));
		expect(afterWrite.status.status).toBe('open');
		expect(afterWrite.forceSynthesis).toBe(false);
		expect(afterWrite.message).toBeNull();
		// The ladder can be climbed, and announced, again.
		turn.observe(READ_PATTERN, freshRead(10));
		expect(turn.observe(READ_PATTERN, freshRead(11)).message).toMatch(
			/^Context gathering: narrowing\./
		);
	});

	it('counts mixed read+research rounds toward the floor without a novelty signal', () => {
		const turn = driver();
		turn.observe(MIXED_RESEARCH_PATTERN, freshRead(1));
		turn.observe(MIXED_RESEARCH_PATTERN, freshRead(1));
		const third = turn.observe(MIXED_RESEARCH_PATTERN, freshRead(1));
		expect(third.status.status).toBe('narrowing');
		expect(third.status.lowNoveltyRounds).toBe(0);
		expect(third.status.reasons).toEqual(['3 read rounds without a write']);
	});

	it('keeps research-only reads open inside the window even with a small internal-read allowance', () => {
		const turn = driver(2);
		expect(
			turn.observe({ ...MIXED_RESEARCH_PATTERN, readOps: [] }, [], { status: 'ok' })
				.forceSynthesis
		).toBe(false);
	});

	it('forces synthesis when the configured round budget runs out', () => {
		const turn = driver(3);
		const first = turn.observe(READ_PATTERN, freshRead(1));
		expect(first.status.status).toBe('must_synthesize');
		expect(first.forceSynthesis).toBe(true);
		expect(first.status.reasons).toContain('2 tool rounds remain');
	});

	it.each([READ_PATTERN, MIXED_RESEARCH_PATTERN, { ...MIXED_RESEARCH_PATTERN, readOps: [] }])(
		'forces synthesis from an over-budget context snapshot on the first evidence round (%j)',
		(pattern) => {
			const turn = driver();
			const first = turn.observe(pattern, freshRead(1), { status: 'over_budget' });
			expect(first.status.status).toBe('must_synthesize');
			expect(first.message).toMatch(/^Context gathering: must synthesize\./);
		}
	);
});
