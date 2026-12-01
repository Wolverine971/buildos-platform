// apps/worker/tests/agenticChatContextFinderGlobal.test.ts
import { createHash } from 'node:crypto';
import { REQUEST_TURN_CLARIFICATION_TOOL_DEFINITION } from '@buildos/agentic-chat-runtime/catalog';
import { buildMutationBatchReviewRequest } from '../src/workers/agentic-chat/provider/review/mutation-batch';
import {
	appendIndexedContext,
	groundedMutationReviewIds,
	reviewerReferencesAreGrounded
} from '../src/workers/agentic-chat/provider/review/grounded-ids';
import { describe, expect, it, vi } from 'vitest';
import {
	ChatWorkspaceFinder,
	buildWorkspaceSelectionPayload,
	composeContextFinders,
	loadPreviousFocus
} from '../src/workers/agentic-chat/provider/chat-workspace-finder';
import type {
	AgenticChatTurnProviderRequestV1,
	AgenticChatTurnProviderToolV1
} from '../src/workers/agentic-chat/provider/contracts';

const USER_ID = '10000000-0000-4000-8000-000000000001';
const SESSION_ID = '20000000-0000-4000-8000-000000000002';
const REDLINE = '30000000-0000-4000-8000-000000000003';
const NINETAKES = '30000000-0000-4000-8000-000000000004';
const DISCOVERY = '50000000-0000-4000-8000-000000000005';
const OFFER_TASK = '50000000-0000-4000-8000-000000000006';
const START = '50000000-0000-4000-8000-000000000007';

const SUMMARIES = [
	{
		id: REDLINE,
		name: 'Redline Training Company Website',
		description: "Website for Logan Valcarce's pistol training company.",
		state_key: 'active',
		next_step_short: 'Send Logan the $1,000 offer.',
		updated_at: '2026-09-23T00:00:00Z'
	},
	{
		id: NINETAKES,
		name: '9takes',
		description: 'Enneagram discussion board.',
		state_key: 'active',
		updated_at: '2026-09-22T00:00:00Z'
	}
];

/** Tables by name; `onto_documents` answers both the START HERE body query and title rows. */
function fakeClient(
	options: { failCards?: boolean; lastSelection?: Record<string, unknown> } = {}
) {
	const tables: Record<string, unknown> = {
		onto_actors: { id: 'actor-1' },
		onto_projects: { id: REDLINE, name: 'Redline Training Company Website' },
		onto_documents: [
			{
				id: DISCOVERY,
				project_id: REDLINE,
				title: 'Logan / Redline — Discovery Notes',
				type_key: 'document.knowledge',
				content: '## Scope\n$1,000 covers design, booking and Stripe.'
			},
			{
				id: START,
				project_id: REDLINE,
				title: 'START HERE',
				type_key: 'document.context.project',
				content: '## Current state\nWaiting on the Cody range venue.'
			}
		],
		onto_tasks: [
			{
				id: OFFER_TASK,
				project_id: REDLINE,
				title: 'Send Logan the Redline website offer',
				state_key: 'todo'
			}
		],
		chat_turn_events: options.lastSelection ? [{ payload: options.lastSelection }] : []
	};
	const calls: string[] = [];
	return {
		calls,
		client: {
			from(table: string) {
				calls.push(table);
				const data = tables[table] ?? [];
				const result = { data, error: null };
				const builder: Record<string, unknown> = {};
				for (const method of ['select', 'eq', 'in', 'is', 'order', 'limit', 'abortSignal'])
					builder[method] = () => builder;
				builder.maybeSingle = () => Promise.resolve(result);
				builder.then = (resolve: (value: unknown) => unknown) => resolve(result);
				return builder;
			},
			rpc: () => ({
				abortSignal: () =>
					Promise.resolve(
						options.failCards
							? { data: null, error: { message: 'boom' } }
							: { data: SUMMARIES, error: null }
					)
			})
		} as never
	};
}

const receipt = {
	modelRequested: 'typesafe/jev-1.13',
	modelUsed: 'typesafe/jev-1.13',
	requestId: 'r',
	inputTokens: 100,
	outputTokens: 10,
	costUsd: 0.0004,
	durationMs: 300,
	requestBytes: 1000,
	questionCount: 1,
	attempts: 1
};

/** Hop 1 answers scope + dig + per-project scores; hop 2 scores records by key prefix. */
function fakeDecider(hop1: {
	scope: string;
	dig: number;
	redline: number;
	ninetakes: number;
	/** "Brings new things to save"; left out of the answers when undefined. */
	save?: number;
}) {
	const decide = vi.fn(
		async (request: { state: Record<string, unknown>; questions: Record<string, unknown> }) => {
			const answers: Record<string, unknown> = {};
			if ('scope' in request.questions) {
				answers.scope = {
					type: 'choice',
					choice: hop1.scope,
					probabilities: { [hop1.scope]: 0.9 },
					confidence: 0.9
				};
				answers.dig = { type: 'noul', noul: hop1.dig };
				if (hop1.save !== undefined) answers.save = { type: 'noul', noul: hop1.save };
				const cards = request.state.projects as { ref: string; name: string }[];
				for (const card of cards)
					answers[`p_${card.ref}`] = {
						type: 'noul',
						noul: card.name === '9takes' ? hop1.ninetakes : hop1.redline
					};
			} else
				for (const key of Object.keys(request.questions))
					answers[key] = { type: 'noul', noul: key.startsWith('h_') ? 0.8 : 0.9 };
			return { ok: true as const, answers, receipt };
		}
	);
	return { decide, decider: { decide } as never };
}

function request(
	overrides: Partial<AgenticChatTurnProviderRequestV1> = {}
): AgenticChatTurnProviderRequestV1 {
	return {
		messages: [
			{ role: 'system', content: 'system prompt' },
			{ role: 'user', content: 'Did I save anything about Logan and the pistol site?' }
		],
		tools: [],
		toolChoice: 'auto',
		userId: USER_ID,
		sessionId: SESSION_ID,
		turnRunId: '40000000-0000-4000-8000-000000000004',
		streamRunId: 'stream-1',
		clientTurnId: 'client-turn-1',
		contextType: 'global',
		entityId: null,
		projectId: null,
		queueJobId: 'job-1',
		processingToken: 'token',
		executionGeneration: 1,
		providerRound: 'initial',
		logicalProviderRound: 1,
		signal: new AbortController().signal,
		...overrides
	} as AgenticChatTurnProviderRequestV1;
}

describe('ChatWorkspaceFinder', () => {
	it('only runs for allowlisted users on global turns', async () => {
		const { decide, decider } = fakeDecider({
			scope: 'projects',
			dig: 0.9,
			redline: 0.9,
			ninetakes: 0.1
		});
		const finder = new ChatWorkspaceFinder({
			userIds: [USER_ID],
			client: fakeClient().client,
			decider
		});
		expect(await finder.find(request({ projectId: REDLINE }))).toBeNull();
		expect(await finder.find(request({ contextType: 'calendar' }))).toBeNull();
		expect(await finder.find(request({ userId: SESSION_ID }))).toBeNull();
		expect(decide).not.toHaveBeenCalled();
	});

	it('digs into the focused project and injects its records', async () => {
		const finder = new ChatWorkspaceFinder({
			userIds: [USER_ID],
			client: fakeClient().client,
			decider: fakeDecider({ scope: 'projects', dig: 0.9, redline: 0.94, ninetakes: 0.08 })
				.decider
		});
		const found = (await finder.find(request()))!;
		const payload = found.step.type === 'semantic' ? found.step.eventPayload : null;
		expect(payload).toMatchObject({
			type: 'context_selection',
			status: 'selected',
			visible: true,
			injected: true,
			project_id: null,
			workspace: { scope: 'projects', dig: true, checked: 2 },
			projects: [{ id: REDLINE, name: 'Redline Training Company Website', hop2: 'ran' }]
		});
		const items = (payload as { items: { id: string; project_id: string }[] }).items;
		expect(items.map((item) => item.id)).toContain(DISCOVERY);
		expect(items.every((item) => item.project_id === REDLINE)).toBe(true);
		// The same honest record as project chat: what each chip put in the prompt, and the
		// size and hash of the block.
		expect(
			(items as { given?: string }[]).every((item) =>
				['text', 'card', 'line'].includes(item.given ?? '')
			)
		).toBe(true);
		expect(payload).toMatchObject({
			scope: null,
			snapshot: null,
			notes: null,
			injection: {
				chars: found.injection!.length,
				sha256: createHash('sha256').update(found.injection!, 'utf8').digest('hex')
			}
		});
		expect(JSON.stringify(payload)).not.toContain('$1,000 covers');
		expect(found.injection).toContain('# Project: Redline Training Company Website');
		expect(found.injection).toContain('$1,000 covers design');
		// The ranker knows both homes, but a reviewer can resolve only rendered identities.
		expect(found.homes?.has(NINETAKES)).toBe(true);
		expect(found.injection).not.toContain(NINETAKES);
		const acting = appendIndexedContext(
			request({ loadedEntityIds: [] }),
			found.injection!,
			'finder_record_index',
			found.reviewRecords ?? []
		);
		const review = buildMutationBatchReviewRequest(
			acting,
			[REQUEST_TURN_CLARIFICATION_TOOL_DEFINITION as AgenticChatTurnProviderToolV1],
			{
				version: 1,
				calls: [{ id: 'held', name: 'update_onto_document', canonicalArguments: '{}' }]
			},
			'sha',
			false,
			true
		);
		const reviewerMessage = String(review.messages.at(-1)!.content);
		expect(reviewerMessage).toContain('finder_record_index');
		expect(reviewerMessage).toContain(DISCOVERY);
		expect(reviewerMessage).toContain('Logan / Redline — Discovery Notes');
		expect(reviewerMessage).toContain(REDLINE);
		expect(reviewerMessage).not.toContain(NINETAKES);
		expect(reviewerMessage).not.toContain('$1,000 covers design');
		const ids = groundedMutationReviewIds(acting);
		const candidate = (id: string) => ({ reference_candidates: [{ candidates: [{ id }] }] });
		expect(reviewerReferencesAreGrounded(candidate(DISCOVERY), ids)).toBe(true);
		expect(reviewerReferencesAreGrounded(candidate(NINETAKES), ids)).toBe(false);
	});

	it('gives the project brief without hop 2 when the message only needs the project', async () => {
		const { decide, decider } = fakeDecider({
			scope: 'projects',
			dig: 0.2,
			redline: 0.9,
			ninetakes: 0.1
		});
		const finder = new ChatWorkspaceFinder({
			userIds: [USER_ID],
			client: fakeClient().client,
			decider
		});
		const found = (await finder.find(request()))!;
		expect(decide).toHaveBeenCalledTimes(1);
		expect(found.injection).toContain('Waiting on the Cody range venue.');
		expect(found.injection).toContain(
			`- task ${OFFER_TASK} Send Logan the Redline website offer`
		);
		expect(found.reviewRecords).toContainEqual({
			kind: 'task',
			id: OFFER_TASK,
			title: 'Send Logan the Redline website offer',
			project_id: REDLINE
		});
		expect(found.reviewRecords?.map((record) => record.id)).not.toContain(NINETAKES);
	});

	it('shows nothing and injects nothing when the message needs no saved work', async () => {
		const finder = new ChatWorkspaceFinder({
			userIds: [USER_ID],
			client: fakeClient().client,
			decider: fakeDecider({ scope: 'none', dig: 0.1, redline: 0.8, ninetakes: 0.1 }).decider
		});
		const found = (await finder.find(request()))!;
		const payload = found.step.type === 'semantic' ? found.step.eventPayload : null;
		expect(payload).toMatchObject({ visible: false, injected: false, status: 'empty' });
		expect(found.injection).toBeNull();
	});

	// 2026-11-08: a brain dump that named a project got scope `none`, so the chat had no
	// project context and asked where to file. A capture now gets its likely homes.
	it('picks and shows likely homes for a brain dump the scope calls none', async () => {
		const { decide, decider } = fakeDecider({
			scope: 'none',
			dig: 0.2,
			save: 0.9,
			redline: 0.9,
			ninetakes: 0.1
		});
		const finder = new ChatWorkspaceFinder({
			userIds: [USER_ID],
			client: fakeClient().client,
			decider
		});
		const found = (await finder.find(request()))!;
		// Homes only: no record search inside the project.
		expect(decide).toHaveBeenCalledTimes(1);
		const payload = found.step.type === 'semantic' ? found.step.eventPayload : null;
		expect(payload).toMatchObject({
			visible: true,
			injected: true,
			status: 'selected',
			workspace: { scope: 'projects', dig: false }
		});
		expect((payload as { projects: unknown[] }).projects).toHaveLength(1);
		expect(found.injection).toContain('appears to bring new things to save');
		expect(found.injection).toContain('The project below is the likely home');
		expect(found.injection).toContain('# Project: ');
		expect(found.injection).toContain(
			`- task ${OFFER_TASK} Send Logan the Redline website offer`
		);
	});

	it('fails open when the project cards cannot be loaded', async () => {
		const broken = new ChatWorkspaceFinder({
			userIds: [USER_ID],
			client: fakeClient({ failCards: true }).client,
			decider: fakeDecider({ scope: 'projects', dig: 0.9, redline: 0.9, ninetakes: 0.1 })
				.decider
		});
		const found = (await broken.find(request()))!;
		const payload = found.step.type === 'semantic' ? found.step.eventPayload : null;
		expect(payload).toMatchObject({ status: 'unavailable', failure: 'load_or_rank_failed' });
		expect(found.injection).toBeNull();
	});

	it('still throws when the turn itself is cancelled', async () => {
		const controller = new AbortController();
		controller.abort(new Error('cancelled'));
		const finder = new ChatWorkspaceFinder({
			userIds: [USER_ID],
			client: fakeClient().client,
			decider: fakeDecider({ scope: 'projects', dig: 0.9, redline: 0.9, ninetakes: 0.1 })
				.decider
		});
		await expect(finder.find(request({ signal: controller.signal }))).rejects.toThrow();
	});
});

describe('global finder helpers', () => {
	it("reads the previous turn's focused projects", async () => {
		const { client } = fakeClient({
			lastSelection: { projects: [{ id: NINETAKES }, { id: REDLINE }] }
		});
		expect(await loadPreviousFocus(client, SESSION_ID, new AbortController().signal)).toEqual([
			NINETAKES,
			REDLINE
		]);
		const { client: projectTurn } = fakeClient({ lastSelection: { project_id: REDLINE } });
		expect(
			await loadPreviousFocus(projectTurn, SESSION_ID, new AbortController().signal)
		).toEqual([REDLINE]);
	});

	it('routes project turns and global turns to their own finder', async () => {
		const project = { find: vi.fn(async () => null) };
		const workspace = { find: vi.fn(async () => null) };
		const both = composeContextFinders(project, workspace);
		await both.find(request({ projectId: REDLINE }));
		await both.find(request());
		expect(project.find).toHaveBeenCalledTimes(1);
		expect(workspace.find).toHaveBeenCalledTimes(1);
	});

	it('marks a finder failure as unavailable with no projects', () => {
		expect(
			buildWorkspaceSelectionPayload({
				request: request(),
				context: null,
				injected: false,
				failure: 'deadline',
				elapsedMs: 3_500
			})
		).toMatchObject({ status: 'unavailable', projects: [], items: [], workspace: null });
	});
});
