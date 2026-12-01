// apps/worker/tests/agenticChatRepairPolicy.test.ts
//
// Direct unit cover for the bounded repairs in `provider/repair-policy.ts`.
// The turn-provider suite drives these through whole turns, which mostly
// reaches the `opening` guidance. The phase machine can also land a surface
// repair on a declared read-only turn; that guidance is pinned here so the
// repair cannot silently hand a phase the wrong instruction.
import { describe, expect, it } from 'vitest';
import { REQUEST_TURN_CLARIFICATION_TOOL_NAME } from '@buildos/agentic-chat-runtime/catalog';
import type { WriteLedgerEntry } from '@buildos/agentic-chat-runtime/loop';
import type {
	AgenticChatTurnProviderRequestV1,
	AgenticChatTurnProviderToolV1
} from '../src/workers/agentic-chat/provider/contracts';
import {
	buildEmptyReplyRepairRequest,
	renderOutputBudgetFailure,
	buildProviderPassBudgetSynthesisInstruction,
	buildReviewerMimicryRepairRequest,
	buildUnavailableSurfaceToolRepairRequest
} from '../src/workers/agentic-chat/provider/repair-policy';
import type { CompletedProviderToolCall } from '../src/workers/agentic-chat/provider/stream-tool-calls';

describe('empty reply repair', () => {
	it('re-asks once after an empty completion and never twice', () => {
		const original = request([tool(MUTATION_TOOL_NAME)]);
		const repair = buildEmptyReplyRepairRequest(original);
		expect(repair).not.toBeNull();
		expect(repair!.tools).toBe(original.tools);
		expect(repair!.passRole).toBe('repair');
		expect(repair!.repairReason).toEqual({ kind: 'empty_reply' });
		expect(repair!.emptyReplyRepairAttempted).toBe(true);
		expect(repair!.reasoningEffort).toBe('none');
		expect(repair!.logicalProviderRound).toBe(original.logicalProviderRound + 1);
		expect(lastInstruction(repair!)).toContain('Never replay successful writes');
		expect(buildEmptyReplyRepairRequest(repair!)).toBeNull();
	});
});

const READ_TOOL_NAME = 'get_project_overview';
const MUTATION_TOOL_NAME = 'create_onto_task';
const SECOND_MUTATION_TOOL_NAME = 'update_onto_task';

function tool(name: string): AgenticChatTurnProviderToolV1 {
	return {
		type: 'function',
		function: { name, description: `${name} description`, parameters: { type: 'object' } }
	};
}

function call(name: string): CompletedProviderToolCall {
	return {
		id: `call_${name}`,
		name,
		arguments: {},
		canonicalArguments: '{}',
		canonicalProviderArguments: '{}'
	};
}

function request(
	tools: readonly AgenticChatTurnProviderToolV1[],
	overrides: Partial<AgenticChatTurnProviderRequestV1> = {}
): AgenticChatTurnProviderRequestV1 {
	return {
		messages: [{ role: 'user', content: 'do the thing' }],
		tools,
		toolChoice: 'auto',
		userId: 'user_1',
		sessionId: 'session_1',
		turnRunId: 'turn_1',
		streamRunId: 'stream_1',
		clientTurnId: 'client_1',
		contextType: 'project',
		entityId: null,
		projectId: null,
		queueJobId: 'job_1',
		processingToken: 'token_1',
		executionGeneration: 1,
		providerRound: 'initial',
		logicalProviderRound: 1,
		signal: new AbortController().signal,
		...overrides
	};
}

function lastInstruction(result: AgenticChatTurnProviderRequestV1 | null): string {
	expect(result).not.toBeNull();
	return String(result?.messages.at(-1)?.content ?? '');
}

describe('agentic chat surface repair guidance', () => {
	it('tells a declared read-only turn plainly that no write tool is callable', () => {
		const admitted = [
			tool(READ_TOOL_NAME),
			tool(REQUEST_TURN_CLARIFICATION_TOOL_NAME),
			tool(MUTATION_TOOL_NAME)
		];
		const repair = buildUnavailableSurfaceToolRepairRequest(
			request([tool(READ_TOOL_NAME)]),
			[call(MUTATION_TOOL_NAME)],
			admitted,
			{ phase: 'read_only_declared' }
		);
		const instruction = lastInstruction(repair);
		expect(instruction).toContain('This turn was declared read-only');
		expect(repair?.tools.map((entry) => entry.function.name)).toEqual([
			READ_TOOL_NAME,
			REQUEST_TURN_CLARIFICATION_TOOL_NAME
		]);
	});

	it('restores the admitted surface after a write and names every rejected tool once', () => {
		const admitted = [
			tool(READ_TOOL_NAME),
			tool(MUTATION_TOOL_NAME),
			tool(SECOND_MUTATION_TOOL_NAME)
		];
		const repair = buildUnavailableSurfaceToolRepairRequest(
			request([tool(READ_TOOL_NAME)]),
			[call(MUTATION_TOOL_NAME), call(SECOND_MUTATION_TOOL_NAME), call(MUTATION_TOOL_NAME)],
			admitted,
			{ phase: 'mutating' }
		);
		const instruction = lastInstruction(repair);
		expect(instruction).toContain('Call the needed tool now if it is on this surface.');
		expect(instruction).not.toContain('Do not call');
		expect(repair?.tools.map((entry) => entry.function.name)).toEqual([
			READ_TOOL_NAME,
			MUTATION_TOOL_NAME,
			SECOND_MUTATION_TOOL_NAME
		]);
		// The usage log can say which tools the surface was missing.
		expect(repair?.repairReason).toEqual({
			kind: 'tool_not_on_surface',
			tools: [MUTATION_TOOL_NAME, SECOND_MUTATION_TOOL_NAME]
		});
		// Plural rejection phrasing, de-duplicated and sorted.
		expect(instruction).toContain(
			`${MUTATION_TOOL_NAME}, ${SECOND_MUTATION_TOOL_NAME} were unavailable on the previous pass. Those calls did not execute.`
		);
	});

	it('declines the repair when the phase owns no callable tool', () => {
		expect(
			buildUnavailableSurfaceToolRepairRequest(
				request([tool(READ_TOOL_NAME)]),
				[call(MUTATION_TOOL_NAME)],
				[tool(MUTATION_TOOL_NAME)],
				{ phase: 'read_only_declared' }
			)
		).toBeNull();
	});
});

describe('agentic chat reviewer mimicry repair', () => {
	// Stored transcripts still carry `approve_mutation_batch_review` calls from
	// the retired batch-review lane, so the acting model can still imitate the
	// whole reviewer vocabulary in one pass. Both names are rejected together
	// and named back to it as reviewer-only controls.
	it('rejects a whole imitated reviewer vocabulary in one bounded repair', () => {
		const admitted = [tool(READ_TOOL_NAME), tool(MUTATION_TOOL_NAME)];
		const repair = buildReviewerMimicryRepairRequest(request(admitted), [
			call('approve_turn_contract_review'),
			call('approve_mutation_batch_review')
		]);
		const instruction = lastInstruction(repair);
		expect(instruction).toContain(
			'approve_mutation_batch_review, approve_turn_contract_review are reviewer-only controls and were rejected without execution'
		);
		expect(repair?.passRole).toBe('repair');
		expect(repair?.unavailableSkillRepairAttempted).toBe(true);
		// The acting surface is untouched; only the guidance changes.
		expect(repair?.tools).toEqual(admitted);
	});
});

describe('agentic chat receipt-grounded closing passes', () => {
	it('states plainly that nothing was recorded and which outcomes were not made', () => {
		const instruction = buildProviderPassBudgetSynthesisInstruction(
			[],
			['  ', 'move six tasks into the new plan']
		);
		expect(instruction).toContain('No durable change was recorded in this turn.');
		expect(instruction).toContain(
			'Commissioned outcomes with no successful effect: move six tasks into the new plan.'
		);
	});

	it('labels each receipt by outcome and falls back through the target identity', () => {
		const ledger: WriteLedgerEntry[] = [
			{ toolName: 'create_onto_task', status: 'success', title: 'Draft the brief' },
			{ toolName: 'update_onto_task', status: 'failure', entityId: 'task_9' },
			{ toolName: 'create_onto_goal', status: 'success', entityKind: 'goal' },
			{ toolName: 'tag_onto_entity', status: 'failure' }
		];
		const instruction = buildProviderPassBudgetSynthesisInstruction(ledger, []);
		expect(instruction).toContain(
			'Durable effects actually recorded this turn: succeeded: create_onto_task (Draft the brief); failed: update_onto_task (task_9); succeeded: create_onto_goal (goal); failed: tag_onto_entity.'
		);
		expect(instruction).not.toContain('Commissioned outcomes with no successful effect');
	});
});

describe('output budget failure receipts', () => {
	it('distinguishes no attempted writes from unconfirmed writes', () => {
		expect(renderOutputBudgetFailure([], [])).toContain('Nothing was saved.');
		const text = renderOutputBudgetFailure(
			[
				{
					toolName: 'update_onto_task',
					status: 'failure',
					entityKind: 'task',
					entityId: 'task-1'
				}
			],
			['Archive remaining tasks']
		);
		expect(text).toContain('No saved changes are confirmed.');
		expect(text).not.toContain('Nothing was saved.');
	});
	it('names saved and outstanding effects after an interrupted later stage', () => {
		const text = renderOutputBudgetFailure(
			[
				{
					toolName: 'update_onto_task',
					status: 'success',
					action: 'update',
					entityKind: 'task',
					entityId: 'task-1',
					title: 'Rod follow-up'
				}
			],
			['Archive remaining documents']
		);
		expect(text).toContain('Updated task: Rod follow-up');
		expect(text).toContain('Archive remaining documents');
		expect(text).toContain('No further work is running.');
	});
});
