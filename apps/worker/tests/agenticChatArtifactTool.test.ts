// apps/worker/tests/agenticChatArtifactTool.test.ts
//
// The worker half of artifacts (2026-12-16): `draft_artifact` asks a writer model for an
// interactive page and returns it on a card. Checked here with a fake writer (no model): the
// tool runner hands the writer in, the card is "needs your choice" under its own ledger row
// id, the page text is stored beside the card, a repeat call is never answered from the
// read cache, the tool counts as a read no outside connector can reach, and without a
// writer the tool says so instead of failing the reply.
import { describe, expect, it, vi } from 'vitest';
import {
	getAgenticChatLoopToolCatalog,
	isLikelyWriteToolName,
	isPureReadToolName
} from '@buildos/agentic-chat-runtime/loop';
import {
	AgenticChatToolAccessDeniedError,
	isAgenticChatProposalToolNameV1,
	type AgenticChatToolAccessPortV1
} from '@buildos/agentic-chat-runtime/tools';
import { ARTIFACT_END_MARKER } from '@buildos/shared-agent-ops/artifacts';
import {
	parseArtifactCardDetails,
	parseProposalCardEnvelope,
	parseProposalCardNonCardResult,
	type ArtifactProposalPayloadV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import { EXTERNAL_OP_HANDLERS } from '@buildos/shared-agent-ops/gateway/op-execution-gateway';
import type {
	AgenticChatTurnClaimResultV1,
	JsonObject,
	TurnInputArtifactV1
} from '@buildos/shared-types';
import { READ_MEMO_ELIGIBLE_TOOL_NAMES } from '../src/workers/agentic-chat/provider/feedback';
import { workerReadOpForToolName } from '../src/workers/agentic-chat/provider/tool-surface';
import { AGENTIC_CHAT_ARTIFACT_WRITER_MODELS } from '../src/workers/agentic-chat/tools/artifact-writer-port';
import { AgenticChatToolExecutionAdapter } from '../src/workers/agentic-chat/tools/execution-adapter';
import type { AgenticChatWorkerExecutionInputV1 } from '../src/workers/agentic-chat/turn/execution-input';

const USER_ID = '10000000-0000-4000-8000-000000000001';
const SESSION_ID = '20000000-0000-4000-8000-000000000002';
const TURN_RUN_ID = '30000000-0000-4000-8000-000000000003';
const ACTOR_ID = '90000000-0000-4000-8000-000000000009';
const TOOL_EXECUTION_ID = 'a0000000-0000-4000-8000-00000000000a';
const PROJECT = '40000000-0000-4000-8000-000000000004';

const BODY = `<section id="top" data-kind="header">
	<h1 id="name"></h1>
</section>

<script>
(function () {
	document.getElementById('name').textContent = Page.data.project.name;
	Page.ready();
})();
</script>`;
const REPLY = `<page title="Status">\n${BODY}\n</page>\n${ARTIFACT_END_MARKER}\n`;

function executionInput(): AgenticChatWorkerExecutionInputV1 {
	const claim = {
		outcome: 'claimed',
		executionMayStart: true,
		turnRunId: TURN_RUN_ID,
		queueJobId: '50000000-0000-4000-8000-000000000005',
		sessionId: SESSION_ID,
		userId: USER_ID,
		correlationId: '60000000-0000-4000-8000-000000000006',
		executionGeneration: 1,
		status: 'running',
		inputArtifactId: '70000000-0000-4000-8000-000000000007',
		userMessageId: '80000000-0000-4000-8000-000000000008'
	} satisfies Extract<
		AgenticChatTurnClaimResultV1,
		{ outcome: 'claimed' | 'matching_current_claim' }
	>;
	return {
		claim,
		streamRunId: 'stream-run-1',
		clientTurnId: 'client-turn-1',
		requestPayload: {
			clientTurnId: 'client-turn-1',
			streamRunId: 'stream-run-1',
			message: 'Make me a status page',
			attachments: [],
			context: { type: 'project', projectId: PROJECT }
		},
		timingBaseline: {} as never,
		artifact: {
			artifactVersion: 'agentic_chat_input_v2',
			historySource: 'admission_window',
			history: [],
			prepared: {
				sourcePreparedPromptId: null,
				contextPayload: {},
				conversationSummary: null,
				surfaceProfile: 'project',
				systemPrompt: 'System prompt\n',
				promptSections: [],
				toolSurface: {}
			},
			createdAt: '2026-12-16T12:00:00.000Z',
			retainUntil: '2026-12-23T12:00:00.000Z',
			contentHash: '0'.repeat(64)
		} satisfies TurnInputArtifactV1
	} as AgenticChatWorkerExecutionInputV1;
}

function fakeClient() {
	const tables: Record<string, JsonObject[]> = {
		onto_projects: [
			{
				id: PROJECT,
				name: 'Cafe relaunch',
				description: null,
				state_key: 'active',
				archived_at: null,
				deleted_at: null,
				merged_into_project_id: null
			}
		],
		onto_tasks: [
			{
				id: 'b0000000-0000-4000-8000-00000000000b',
				project_id: PROJECT,
				title: 'Write the menu page',
				state_key: 'todo',
				priority: null,
				due_at: null,
				due_date: '2026-12-01',
				start_at: null,
				start_date: null,
				completed_at: null,
				deleted_at: null,
				archived_at: null
			}
		]
	};
	const from = vi.fn((table: string) => {
		const filters: Array<(row: JsonObject) => boolean> = [];
		const query: Record<string, unknown> = {};
		for (const method of ['select', 'order', 'limit', 'abortSignal'])
			query[method] = () => query;
		query.eq = (key: string, value: unknown) => (
			filters.push((row) => row[key] === value),
			query
		);
		query.in = (key: string, values: unknown[]) => (
			filters.push((row) => values.includes(row[key])),
			query
		);
		query.is = (key: string, value: unknown) => (
			filters.push((row) => (row[key] ?? null) === value),
			query
		);
		query.maybeSingle = async () => ({ data: null, error: null });
		query.then = (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
			Promise.resolve({
				data: (tables[table] ?? []).filter((row) => filters.every((f) => f(row))),
				error: null
			}).then(resolve, reject);
		return query;
	});
	return { from, rpc: vi.fn(async () => ({ data: null, error: null })) };
}

function access(): AgenticChatToolAccessPortV1 {
	return {
		getActorId: vi.fn(async () => ACTOR_ID),
		resolveProjectSummaries: vi.fn(async () => []),
		assertProjectAccess: vi.fn(async (projectId: string) => {
			if (projectId !== PROJECT) throw new AgenticChatToolAccessDeniedError();
		}),
		assertEntityAccess: vi.fn(async () => {})
	};
}

const ARGS = { title: 'Status', brief: 'A status page the owner can scan in ten seconds.' };

function run(artifactWriter: unknown) {
	const instance = new AgenticChatToolExecutionAdapter(fakeClient() as never, {
		createAccessAdapter: () => access(),
		artifactWriter: artifactWriter as never,
		documentDrafter: null,
		embeddings: undefined
	});
	return instance.execute({
		toolName: 'draft_artifact',
		arguments: ARGS,
		providerToolCallId: 'call-1',
		toolExecutionId: TOOL_EXECUTION_ID,
		executionInput: executionInput(),
		signal: new AbortController().signal
	});
}

describe('draft_artifact on the worker', () => {
	it('writes the page with the turn’s writer and returns it on a card under its ledger row id', async () => {
		const usage = vi.fn();
		const writer = vi.fn(async () => ({ text: REPLY, model: 'fake' }));
		const execution = await run((turn: unknown) => (usage(turn), writer));
		// The writer is made for this turn, so its model spend is logged against it.
		expect(usage).toHaveBeenCalledWith({
			userId: USER_ID,
			sessionId: SESSION_ID,
			turnRunId: TURN_RUN_ID,
			projectId: PROJECT
		});
		expect(writer).toHaveBeenCalledTimes(1);
		const card = parseProposalCardEnvelope(execution.result);
		expect(card?.kind).toBe('artifact');
		expect(card?.card_id).toBe(TOOL_EXECUTION_ID);
		expect(card?.client_action.session_id).toBe(SESSION_ID);
		const payload = card!.client_action.payload as ArtifactProposalPayloadV1;
		expect(payload).toMatchObject({ mode: 'new', project: { id: PROJECT }, title: 'Status' });
		expect(execution.requiresUserAction).toBe(true);
		expect(execution.toolCategory).toBe('read');
		// The page text is stored beside the card, matching the card's fingerprints.
		const details = parseArtifactCardDetails(
			(execution.result as Record<string, unknown>).card_details,
			payload
		);
		expect(details?.body).toBe(BODY);
		expect(JSON.parse(details!.data_json).summary).toMatchObject({
			total_tasks: 1,
			overdue: 1
		});
	});

	it('says pages are unavailable, without failing the reply, when there is no writer', async () => {
		const execution = await run(null);
		expect(parseProposalCardNonCardResult(execution.result)).toMatchObject({
			status: 'blocked',
			reason_code: 'writer_unavailable'
		});
		expect(execution.requiresUserAction).not.toBe(true);
	});
});

describe('draft_artifact around the turn', () => {
	it('is a card tool: never answered from the read cache, saved before its event', () => {
		expect(isAgenticChatProposalToolNameV1('draft_artifact')).toBe(true);
		expect(READ_MEMO_ELIGIBLE_TOOL_NAMES.has('draft_artifact')).toBe(false);
	});

	it('counts as a read, with the op the catalog gives it', () => {
		expect(getAgenticChatLoopToolCatalog().byToolName.draft_artifact).toMatchObject({
			op: 'onto.artifact.propose',
			kind: 'read'
		});
		expect(workerReadOpForToolName('draft_artifact')).toBe('onto.artifact.propose');
		expect(isLikelyWriteToolName('draft_artifact')).toBe(false);
		expect(isPureReadToolName('draft_artifact')).toBe(true);
	});

	it('cannot be reached by an outside connector', () => {
		expect(
			(EXTERNAL_OP_HANDLERS as Record<string, unknown>)['onto.artifact.propose']
		).toBeUndefined();
	});

	it('tries the measured model first', () => {
		expect(AGENTIC_CHAT_ARTIFACT_WRITER_MODELS[0]).toBe('deepseek/deepseek-v4.1-flash-1214');
	});
});
