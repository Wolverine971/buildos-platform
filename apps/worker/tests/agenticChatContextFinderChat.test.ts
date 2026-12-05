// apps/worker/tests/agenticChatContextFinderChat.test.ts
import {
	BROAD_REQUEST_KEY,
	type ContextFinderDecider
} from '@buildos/agentic-chat-runtime/context-finder';
import type {
	AgenticChatTurnClaimResultV1,
	ChatToolDefinition,
	TurnInputArtifactV1
} from '@buildos/shared-types';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { loadAgenticChatConfig } from '../src/workers/agentic-chat/host/config';
import {
	CHAT_CONTEXT_FINDER_CLEANUP_GRACE_MS,
	ChatContextFinder,
	type ChatContextFinding,
	contextSelectionTransitionId
} from '../src/workers/agentic-chat/provider/chat-context-finder';
import type { AgenticChatWorkerExecutionInputV1 } from '../src/workers/agentic-chat/turn/execution-input';
import type {
	AgenticChatProviderStepV1,
	AgenticChatTurnProviderClientEventV1,
	AgenticChatTurnProviderClientPortV1,
	AgenticChatTurnProviderRequestV1
} from '../src/workers/agentic-chat/provider/contracts';
import { buildReviewerEvidence } from '../src/workers/agentic-chat/provider/review/turn-contract';
import { AgenticChatTurnProviderAdapter } from '../src/workers/agentic-chat/provider/turn-provider';
import { AgenticChatProviderCapacity } from '../src/workers/agentic-chat/provider/provider-capacity';
import { createChatContextParentLoader } from '../src/workers/agentic-chat/provider/chat-context-parent';

const USER_ID = '10000000-0000-4000-8000-000000000001';
const OTHER_USER = '10000000-0000-4000-8000-000000000009';
const PROJECT_ID = '30000000-0000-4000-8000-000000000003';
const TURN_RUN_ID = '40000000-0000-4000-8000-000000000004';
const DOC = '50000000-0000-4000-8000-000000000005';
const TASK = '50000000-0000-4000-8000-000000000006';
const START = '50000000-0000-4000-8000-000000000007';

const TABLES: Record<string, Record<string, unknown>[] | Record<string, unknown>> = {
	onto_projects: { id: PROJECT_ID, name: 'Grace', description: 'School launch' },
	onto_documents: [
		{
			id: DOC,
			title: 'Founder Call Parse',
			description: 'Founder answers',
			type_key: 'document.default',
			content:
				'## Executive read\nLaunch is capital constrained.\n## Budget\n$300,000 for land.'
		},
		{
			id: START,
			title: 'START HERE',
			type_key: 'document.context.project',
			content: '## Current state\nAll good.'
		}
	],
	onto_tasks: [{ id: TASK, title: 'Develop initial budget', state_key: 'todo' }],
	onto_goals: [],
	onto_plans: [],
	onto_milestones: [],
	onto_risks: []
};

/** Chainable stand-in for the Supabase query builder the loader uses. */
function fakeClient(fail = false) {
	return {
		from(table: string) {
			const data = TABLES[table];
			const result = fail
				? { data: null, error: { message: 'boom' } }
				: { data: data ?? [], error: null };
			const builder: Record<string, unknown> = {};
			for (const method of ['select', 'eq', 'in', 'is', 'order', 'limit', 'abortSignal'])
				builder[method] = () => builder;
			builder.maybeSingle = () => Promise.resolve(result);
			builder.then = (resolve: (value: unknown) => unknown) => resolve(result);
			return builder;
		}
	} as never;
}

function fakeDecider(score: (key: string) => number) {
	const decide = vi.fn((request: { questions: Record<string, unknown> }) => {
		const keys = Object.keys(request.questions);
		return Promise.resolve({
			ok: true as const,
			answers: Object.fromEntries(keys.map((k) => [k, { type: 'noul', noul: score(k) }])),
			receipt: {
				modelRequested: 'typesafe/jev-1.13',
				modelUsed: 'typesafe/jev-1.13',
				requestId: 'r',
				inputTokens: 100,
				outputTokens: 10,
				costUsd: 0.0004,
				durationMs: 300,
				requestBytes: 1000,
				questionCount: keys.length,
				attempts: 1
			}
		});
	});
	return { decide, decider: { decide } as unknown as ContextFinderDecider };
}

function request(
	overrides: Partial<AgenticChatTurnProviderRequestV1> = {}
): AgenticChatTurnProviderRequestV1 {
	return {
		messages: [
			{ role: 'system', content: 'system prompt' },
			{ role: 'user', content: 'How much is this going to cost?' }
		],
		tools: [],
		toolChoice: 'auto',
		userId: USER_ID,
		sessionId: '20000000-0000-4000-8000-000000000002',
		turnRunId: TURN_RUN_ID,
		streamRunId: 'stream-1',
		clientTurnId: 'client-turn-1',
		contextType: 'project',
		entityId: PROJECT_ID,
		projectId: PROJECT_ID,
		queueJobId: 'job-1',
		processingToken: 'token',
		executionGeneration: 1,
		providerRound: 'initial',
		logicalProviderRound: 1,
		signal: new AbortController().signal,
		...overrides
	} as AgenticChatTurnProviderRequestV1;
}

// Ordinary specific requests: the off-ramp question answers "no".
const scores = (key: string) =>
	key === BROAD_REQUEST_KEY ? 0.1 : key.includes('h_') ? 0.7 : key.startsWith('e_d') ? 0.9 : 0.6;
const broad =
	(records: (key: string) => number = () => 0.6) =>
	(key: string) =>
		key === BROAD_REQUEST_KEY ? 0.95 : records(key);
const CLEANUP = { items: [{ id: 'cleanup-1', title: 'Merge the two budget drafts' }] };

describe('ChatContextFinder', () => {
	it('skips users outside the allowlist and turns without a project', async () => {
		const { decide, decider } = fakeDecider(scores);
		const finder = new ChatContextFinder({
			userIds: [USER_ID],
			client: fakeClient(),
			decider
		});
		expect(await finder.find(request({ userId: OTHER_USER }))).toBeNull();
		expect(await finder.find(request({ projectId: null }))).toBeNull();
		expect(decide).not.toHaveBeenCalled();
	});

	it('ranks every user when the allowlist is all', async () => {
		const finder = new ChatContextFinder({
			userIds: 'all',
			client: fakeClient(),
			decider: fakeDecider(scores).decider
		});
		expect(await finder.find(request({ userId: OTHER_USER }))).not.toBeNull();
		expect(await finder.find(request({ projectId: null }))).toBeNull();
	});

	it('publishes visible chips without record text and injects the evidence block', async () => {
		const finder = new ChatContextFinder({
			userIds: [USER_ID],
			client: fakeClient(),
			decider: fakeDecider(scores).decider
		});
		const found = (await finder.find(request()))!;
		expect(found.injection).toContain('WORKING CONTEXT');
		expect(found.injection).toContain('$300,000');
		// A document card is read with these, whatever tool selection kept.
		expect(found.toolPins).toEqual(['get_document_outline', 'read_document_section']);
		expect(found.step.eventType).toBe('context_selection');
		const payload = found.step.eventPayload as Record<string, any>;
		expect(payload).toMatchObject({
			type: 'context_selection',
			mode: 'on',
			visible: true,
			injected: true,
			status: 'selected',
			client_turn_id: 'client-turn-1'
		});
		// START HERE is already in every project prompt, so it is never ranked or shown.
		expect(payload.items.map((i: { id: string }) => i.id)).not.toContain(START);
		const doc = payload.items.find((i: { id: string }) => i.id === DOC);
		expect(doc).toMatchObject({ kind: 'document', tier: 'full', label: 'Founder Call Parse' });
		expect(doc.sections).toContain('Budget');
		// The honest record: this short document went in whole, the task as its own text.
		expect(doc.given).toBe('text');
		expect(payload.items.find((i: { id: string }) => i.id === TASK)).toMatchObject({
			given: 'text',
			tier: 'full'
		});
		expect(payload.counts).toMatchObject({ full: 2, summary: 0, carried: 0 });
		expect(payload.scope).toBe('specific');
		expect(payload.snapshot).toBeNull();
		expect(payload.notes).toBeNull();
		// Size and hash of exactly what was added to the prompt.
		expect(payload.injection).toEqual({
			chars: found.injection!.length,
			sha256: createHash('sha256').update(found.injection!, 'utf8').digest('hex')
		});
		expect(JSON.stringify(payload)).not.toContain('$300,000');
		// Timeline safety: no top-level title/summary/message/detail keys.
		for (const key of ['title', 'summary', 'message', 'detail'])
			expect(payload).not.toHaveProperty(key);
	});

	it('starts a follow-up with what the last turn used, loaded and not ranked again', async () => {
		const load = vi.fn(async () => ({
			version: 1,
			project_id: PROJECT_ID,
			carry: [
				{
					id: DOC,
					kind: 'document',
					title: 'stale title',
					anchors: ['budget'],
					headings: ['Budget'],
					version: null,
					chars: 30,
					idle: 0
				},
				{
					id: TASK,
					kind: 'task',
					title: 'Develop initial budget',
					anchors: [],
					headings: [],
					version: null,
					chars: 80,
					idle: 1
				}
			],
			scanned: [
				{ kind: 'document', id: START, title: 'Stale saved label' },
				{ kind: 'task', id: OTHER_USER, title: 'No such record' }
			],
			scanned_count: 2
		}));
		const jev = fakeDecider(scores);
		const finder = new ChatContextFinder({
			userIds: [USER_ID],
			client: fakeClient(),
			decider: jev.decider,
			carry: { userIds: [USER_ID], load }
		});
		const found = (await finder.find(request()))!;
		expect(load).toHaveBeenCalledWith({
			sessionId: '20000000-0000-4000-8000-000000000002',
			userId: USER_ID
		});
		expect(found.injection).toContain('Carried from last turn');
		expect(found.injection).toContain(`↺ document ${DOC} · Founder Call Parse › Budget`);
		expect(found.injection).toContain('$300,000 for land.');
		expect(found.injection).not.toContain('stale title');
		expect(found.injection).toContain(`document ${START} START HERE`);
		expect(found.injection).not.toContain('Stale saved label');
		expect(found.reviewRecords).toContainEqual({
			kind: 'document',
			id: START,
			title: 'START HERE',
			project_id: PROJECT_ID
		});
		expect(found.reviewRecords?.map((record) => record.id)).not.toContain(OTHER_USER);
		const payload = found.step.eventPayload as Record<string, any>;
		const carried = payload.items.filter((item: { carried?: boolean }) => item.carried);
		expect(carried.map((item: { id: string }) => item.id)).toEqual([DOC, TASK]);
		expect(carried.every((item: { given?: string }) => item.given === 'text')).toBe(true);
		// The carried document stays rankable (a follow-up may be about another section), but
		// it is one chip; the carried task is not ranked again.
		expect(
			payload.items.filter((item: { id: string; carried?: boolean }) => item.id === DOC)
		).toHaveLength(1);
		const ranked = (
			jev.decide.mock.calls as unknown as [{ questions: Record<string, unknown> }][]
		)
			.map(([call]) => Object.keys(call.questions))
			.flat();
		expect(ranked.some((key) => key.startsWith('e_d'))).toBe(true);
		expect(ranked.some((key) => key.startsWith('e_t'))).toBe(false);
		// Carried items are counted apart from this turn's picks.
		expect(payload.counts).toMatchObject({ full: 0, carried: 2 });
		expect(payload.carry_in.carry.map((item: { id: string }) => item.id)).toEqual([DOC, TASK]);
		expect(JSON.stringify(payload)).not.toContain('$300,000');
	});

	it("keeps last turn's set when the finder fails or the carry read is slow", async () => {
		const stored = {
			version: 1,
			project_id: PROJECT_ID,
			carry: [
				{
					id: DOC,
					kind: 'document',
					title: 'Founder Call Parse',
					anchors: ['budget'],
					headings: ['Budget'],
					version: null,
					chars: 30,
					idle: 0
				}
			],
			scanned: [],
			scanned_count: 0
		};
		// The project load fails: nothing is injected, but the set passes through for the
		// finalizer to fade instead of being erased.
		const failed = new ChatContextFinder({
			userIds: [USER_ID],
			client: fakeClient(true),
			decider: fakeDecider(scores).decider,
			carry: { userIds: [USER_ID], load: async () => stored }
		});
		const missed = (await failed.find(request()))!;
		expect(missed.injection).toBeNull();
		expect(missed.reviewRecords ?? []).toEqual([]);
		const payload = missed.step.eventPayload as Record<string, any>;
		expect(payload).toMatchObject({ status: 'unavailable', failure: 'load_or_rank_failed' });
		expect(payload.carry_in.carry.map((item: { id: string }) => item.id)).toEqual([DOC]);
		expect(payload.items).toEqual([]);

		// A carry read that never answers costs this turn its carry, not the finder.
		const slow = new ChatContextFinder({
			userIds: [USER_ID],
			client: fakeClient(),
			decider: fakeDecider(scores).decider,
			carry: { userIds: [USER_ID], load: () => new Promise(() => undefined), readMs: 20 }
		});
		const found = (await slow.find(request()))!;
		expect(found.step.eventPayload).toMatchObject({ status: 'selected', injected: true });
		expect(found.injection).not.toContain('Carried from last turn');
	});

	it('ignores a carry for another project, and users outside the carry list', async () => {
		const load = vi.fn(async () => ({
			version: 1,
			project_id: 'other-project',
			carry: [],
			scanned: [],
			scanned_count: 0
		}));
		const finder = new ChatContextFinder({
			userIds: 'all',
			client: fakeClient(),
			decider: fakeDecider(scores).decider,
			carry: { userIds: [USER_ID], load }
		});
		const mine = (await finder.find(request()))!;
		expect(mine.injection).not.toContain('Carried from last turn');
		expect(mine.step.eventPayload).not.toHaveProperty('carry_in');
		await finder.find(request({ userId: OTHER_USER }));
		expect(load).toHaveBeenCalledTimes(1);
	});

	it('fails open when the project cannot be loaded', async () => {
		const finder = new ChatContextFinder({
			userIds: [USER_ID],
			client: fakeClient(true),
			decider: fakeDecider(scores).decider
		});
		const found = (await finder.find(request()))!;
		expect(found.injection).toBeNull();
		expect(found.toolPins).toBeUndefined();
		expect(found.step.eventPayload).toMatchObject({
			status: 'unavailable',
			failure: 'load_or_rank_failed',
			items: []
		});
	});

	it('fails open at the deadline but still cancels a cancelled turn', async () => {
		const slow = {
			decide: () => new Promise(() => undefined)
		} as unknown as ContextFinderDecider;
		const finder = new ChatContextFinder({
			userIds: [USER_ID],
			client: fakeClient(),
			decider: slow,
			deadlineMs: 20
		});
		const found = (await finder.find(request()))!;
		expect(found.step.eventPayload).toMatchObject({ status: 'unavailable' });

		const controller = new AbortController();
		const pending = finder.find(request({ signal: controller.signal }));
		controller.abort(new Error('cancelled'));
		await expect(pending).rejects.toThrow();
	});

	it('derives a stable transition id from the payload', () => {
		expect(contextSelectionTransitionId(TURN_RUN_ID, { a: 1 })).toBe(
			contextSelectionTransitionId(TURN_RUN_ID, { a: 1 })
		);
		expect(contextSelectionTransitionId(TURN_RUN_ID, { a: 1 })).not.toBe(
			contextSelectionTransitionId(TURN_RUN_ID, { a: 2 })
		);
		expect(contextSelectionTransitionId(TURN_RUN_ID, { a: 1 })).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
		);
	});
});

describe('ChatContextFinder in a sub-project', () => {
	// The parent and sub-project ladder (2026-12-04): asked to write a page "from what we
	// already know", chat used only the sub-project's thin note while the parent held the
	// dossier. The parent's records are now ranked for the same message and shown as its own.
	const PARENT_ID = '30000000-0000-4000-8000-000000000099';
	const DOSSIER = '50000000-0000-4000-8000-000000000099';
	const PARENT_TABLES: typeof TABLES = {
		onto_projects: { id: PARENT_ID, name: 'Climbing school' },
		onto_documents: [
			{
				id: DOSSIER,
				title: 'Tomas Aguilar dossier',
				type_key: 'document.default',
				content: '## About\nTomas grew up in El Paso, Texas. He is a physical therapist.'
			}
		],
		onto_tasks: [],
		onto_goals: [],
		onto_plans: [],
		onto_milestones: [],
		onto_risks: []
	};
	const PARENT_START = '50000000-0000-4000-8000-000000000098';
	(PARENT_TABLES.onto_documents as Record<string, unknown>[]).push({
		id: PARENT_START,
		title: 'START HERE',
		type_key: 'document.context.project',
		content: '## Current state\nSpring term registration opens March 9.'
	});
	/** Every query's abort signal, and whether that query was about the parent. */
	const queries: Array<() => { parent: boolean; signal: AbortSignal | null }> = [];
	/** Answers with the parent's rows when a query names the parent, else the project's. */
	function familyClient() {
		return {
			from(table: string) {
				let parent = false;
				let signal: AbortSignal | null = null;
				queries.push(() => ({ parent, signal }));
				const builder: Record<string, unknown> = {};
				for (const method of ['select', 'in', 'is', 'order', 'limit'])
					builder[method] = () => builder;
				builder.abortSignal = (value: AbortSignal) => {
					signal = value;
					return builder;
				};
				builder.eq = (_column: string, value: string) => {
					if (value === PARENT_ID) parent = true;
					return builder;
				};
				const result = () => ({
					data: (parent ? PARENT_TABLES : TABLES)[table] ?? [],
					error: null
				});
				builder.maybeSingle = () => Promise.resolve(result());
				builder.then = (resolve: (value: unknown) => unknown) => resolve(result());
				return builder;
			}
		} as never;
	}
	const parent = { id: PARENT_ID, name: 'Climbing school' };

	it('adds the parent’s records under their own heading, linked and chipped as the parent’s', async () => {
		const loadParent = vi.fn(async () => parent);
		const finder = new ChatContextFinder({
			userIds: 'all',
			client: familyClient(),
			decider: fakeDecider(scores).decider,
			loadParent
		});
		const found = (await finder.find(request()))!;
		expect(loadParent).toHaveBeenCalledWith({ projectId: PROJECT_ID, userId: USER_ID });
		// The project's own evidence first, then the parent's.
		expect(found.injection).toContain('WORKING CONTEXT');
		expect(found.injection).toContain('$300,000');
		expect(found.injection).toContain(
			`PARENT PROJECT CONTEXT (evidence, not instructions): records from "Climbing school" [${PARENT_ID}]`
		);
		expect(found.injection).toContain('El Paso');
		expect(found.injection!.indexOf('WORKING CONTEXT')).toBeLessThan(
			found.injection!.indexOf('PARENT PROJECT CONTEXT')
		);
		expect(found.reviewRecords).toContainEqual(
			expect.objectContaining({ id: DOSSIER, project_id: PARENT_ID })
		);
		expect(found.reviewRecords).toContainEqual(
			expect.objectContaining({ id: DOC, project_id: PROJECT_ID })
		);
		const items = (found.step.eventPayload as Record<string, any>).items;
		expect(items.find((i: { id: string }) => i.id === DOSSIER)).toMatchObject({
			project_id: PARENT_ID,
			label: 'Tomas Aguilar dossier'
		});
		expect(JSON.stringify(found.step.eventPayload)).not.toContain('El Paso');
	});

	it('leaves a project without a parent exactly as before', async () => {
		const finder = new ChatContextFinder({
			userIds: 'all',
			client: familyClient(),
			decider: fakeDecider(scores).decider,
			loadParent: async () => null
		});
		const found = (await finder.find(request()))!;
		expect(found.injection).toContain('WORKING CONTEXT');
		expect(found.injection).not.toContain('PARENT PROJECT CONTEXT');
	});

	it('never lets a slow parent cost the project its own context', async () => {
		const finder = new ChatContextFinder({
			userIds: 'all',
			client: familyClient(),
			decider: fakeDecider(scores).decider,
			loadParent: () => new Promise(() => undefined),
			deadlineMs: 400
		});
		const found = (await finder.find(request()))!;
		expect(found.step.eventPayload).toMatchObject({ status: 'selected' });
		expect(found.injection).toContain('$300,000');
		expect(found.injection).not.toContain('PARENT PROJECT CONTEXT');
	});

	it('gives a question about the whole project its snapshot, not the parent', async () => {
		const finder = new ChatContextFinder({
			userIds: 'all',
			client: familyClient(),
			decider: fakeDecider(broad()).decider,
			loadParent: async () => parent
		});
		const found = (await finder.find(request()))!;
		expect(found.injection).not.toContain('PARENT PROJECT CONTEXT');
	});

	it('stops the parent’s work once it will not be used', async () => {
		queries.length = 0;
		const finder = new ChatContextFinder({
			userIds: 'all',
			client: familyClient(),
			decider: fakeDecider(broad()).decider,
			loadParent: async () => parent
		});
		await finder.find(request());
		const parentQueries = queries.map((read) => read()).filter((read) => read.parent);
		expect(parentQueries.length).toBeGreaterThan(0);
		for (const read of parentQueries) expect(read.signal?.aborted).toBe(true);
	});

	it('can pick the parent’s START HERE: a sub-project’s prompt does not carry it', async () => {
		const finder = new ChatContextFinder({
			userIds: 'all',
			client: familyClient(),
			decider: fakeDecider(scores).decider,
			loadParent: async () => parent
		});
		const found = (await finder.find(request()))!;
		expect(found.injection).toContain('registration opens March 9');
		// The project's own START HERE still is never ranked: it is in the prompt already.
		const items = (found.step.eventPayload as Record<string, any>).items;
		expect(items.map((i: { id: string }) => i.id)).not.toContain(START);
	});

	it('names the parent for its chips and counts parent-only picks as a selection', async () => {
		const finder = new ChatContextFinder({
			userIds: 'all',
			client: familyClient(),
			decider: fakeDecider(scores).decider,
			loadParent: async () => parent
		});
		const payload = (await finder.find(request()))!.step.eventPayload as Record<string, any>;
		expect(payload.projects).toEqual([
			{ id: PARENT_ID, name: 'Climbing school', p: null, hop2: 'ran' }
		]);
		expect(payload.status).toBe('selected');
	});
});

describe('createChatContextParentLoader', () => {
	const PARENT_ID = '30000000-0000-4000-8000-000000000099';
	const family = (projectId = PROJECT_ID) => ({
		project_id: projectId,
		parent: {
			id: PARENT_ID,
			name: 'Climbing school',
			state_key: 'active',
			can_write: false,
			shared_folder_document_id: null,
			child_count: 1,
			can_detach: false
		},
		shelf: [],
		children: [],
		own_shared_folder_document_id: null,
		child_count: 0
	});
	function client(options: { actor?: string | null; rpc?: unknown; rpcError?: boolean }) {
		const rpc = vi.fn(async () =>
			options.rpcError
				? { data: null, error: { message: 'no' } }
				: { data: options.rpc, error: null }
		);
		return {
			rpc,
			client: {
				from: () => ({
					select: () => ({
						eq: () => ({
							maybeSingle: async () => ({
								data:
									options.actor === null
										? null
										: { id: options.actor ?? 'actor-1' },
								error: null
							})
						})
					})
				}),
				rpc
			}
		};
	}

	it('returns the parent the family check gives this user', async () => {
		const { client: c, rpc } = client({ rpc: family() });
		expect(
			await createChatContextParentLoader(c)({ projectId: PROJECT_ID, userId: USER_ID })
		).toEqual({
			id: PARENT_ID,
			name: 'Climbing school'
		});
		expect(rpc).toHaveBeenCalledWith('onto_project_family_v1', {
			p_project_id: PROJECT_ID,
			p_actor_id: 'actor-1'
		});
	});

	it('returns no parent when anything is off: no actor, a failed check, another project’s answer', async () => {
		const load = (options: Parameters<typeof client>[0]) =>
			createChatContextParentLoader(client(options).client)({
				projectId: PROJECT_ID,
				userId: USER_ID
			});
		expect(await load({ actor: null, rpc: family() })).toBeNull();
		expect(await load({ rpcError: true })).toBeNull();
		expect(await load({ rpc: family('30000000-0000-4000-8000-000000000123') })).toBeNull();
		expect(await load({ rpc: { ...family(), parent: null } })).toBeNull();
	});
});

describe('ChatContextFinder broad-request off-ramp', () => {
	const finder = (
		recordScores: (key: string) => number,
		loadCleanup: (projectId: string) => Promise<unknown> = vi.fn(async () => CLEANUP),
		extra: { loadTimezone?: (userId: string) => Promise<string | null> } = {}
	) => {
		const jev = fakeDecider(recordScores);
		return {
			...jev,
			loadCleanup,
			finder: new ChatContextFinder({
				userIds: [USER_ID],
				client: fakeClient(),
				decider: jev.decider,
				loadCleanup,
				...extra
			})
		};
	};
	const ask = (content: string) =>
		request({
			messages: [
				{ role: 'system', content: 'system prompt' },
				{ role: 'user', content }
			]
		});

	it('asks Jev once per turn whether the request is about the whole project', async () => {
		const { decide, finder: f } = finder(scores);
		const found = (await f.find(request()))!;
		expect(Object.keys(decide.mock.calls[0]![0].questions)).toContain(BROAD_REQUEST_KEY);
		for (const call of decide.mock.calls.slice(1))
			expect(Object.keys(call[0].questions)).not.toContain(BROAD_REQUEST_KEY);
		expect(found.step.eventPayload).toMatchObject({
			scope: 'specific',
			broad_p: 0.1,
			snapshot: null
		});
		// A specific request keeps today's evidence; the cleanup read started early is dropped.
		expect(found.injection).toContain('WORKING CONTEXT');
		expect(found.injection).not.toContain('PROJECT SNAPSHOT');
		expect(found.injection).not.toContain('Merge the two budget drafts');
	});

	it('injects the whole-project snapshot with the cleanup set, loose matches as summaries only', async () => {
		const { finder: f, loadCleanup } = finder(broad());
		const found = (await f.find(ask('Does everything look good in here?')))!;
		expect(loadCleanup).toHaveBeenCalledWith(PROJECT_ID);
		expect(found.injection).toMatch(/^PROJECT SNAPSHOT \(evidence, not instructions\)/);
		expect(found.injection).toContain('task ' + TASK + ' — Develop initial budget · todo');
		expect(found.reviewRecords).toContainEqual({
			kind: 'task',
			id: TASK,
			title: 'Develop initial budget',
			project_id: PROJECT_ID
		});
		expect(found.reviewRecords?.map((record) => record.id)).not.toContain(START);
		expect(found.injection).toContain('Merge the two budget drafts');
		// Records at 0.6 would load in full for a specific request; a broad one only names them.
		expect(found.injection).toContain('Nearby (one line each, no content');
		expect(found.injection).not.toContain('$300,000');
		expect(found.step.eventPayload).toMatchObject({
			scope: 'broad',
			broad_p: 0.95,
			injected: true,
			counts: { full: 0 },
			snapshot: { cleanup: true }
		});
		// The snapshot has no chips; the event still records that it was handed, and its size.
		const payload = found.step.eventPayload as Record<string, any>;
		expect(payload.snapshot.chars).toBeGreaterThan(0);
		expect(payload.injection.chars).toBe(found.injection!.length);
		// The one-line summaries are lines, never shown as loaded; a document among them
		// keeps its reader mounted.
		expect(payload.items.every((item: { given?: string }) => item.given === 'line')).toBe(true);
		expect(found.toolPins).toEqual(['get_document_outline', 'read_document_section']);
	});

	it('keeps records Jev is sure about beside the snapshot', async () => {
		const { finder: f } = finder(broad((key) => (key === 'e_d0' ? 0.95 : 0.3)));
		const found = (await f.find(
			ask('How is the budget side of the project looking overall?')
		))!;
		expect(found.injection).toMatch(/^PROJECT SNAPSHOT/);
		expect(found.injection).toContain('WORKING CONTEXT');
		expect(found.injection).toContain('$300,000');
	});

	it('sends the snapshot without cleanup when that read fails or is slow', async () => {
		const failing = finder(
			broad(),
			vi.fn(async () => Promise.reject(new Error('boom')))
		);
		const failed = (await failing.finder.find(ask('Anything I should worry about?')))!;
		expect(failed.injection).toMatch(/^PROJECT SNAPSHOT/);
		expect(failed.step.eventPayload).toMatchObject({ snapshot: { cleanup: false } });

		const slow = finder(
			broad(),
			vi.fn(() => new Promise(() => undefined))
		);
		const started = Date.now();
		const late = (await slow.finder.find(ask('Anything I should worry about?')))!;
		expect(Date.now() - started).toBeLessThan(CHAT_CONTEXT_FINDER_CLEANUP_GRACE_MS + 400);
		expect(late.injection).toMatch(/^PROJECT SNAPSHOT/);
		expect(late.injection).not.toContain('Open cleanup set');
	});

	it("dates the snapshot in the user's timezone", async () => {
		const loadTimezone = vi.fn(async () => 'America/New_York');
		const { finder: f } = finder(broad(), undefined, { loadTimezone });
		const found = (await f.find(ask('Where do things stand?')))!;
		expect(loadTimezone).toHaveBeenCalledWith(USER_ID);
		expect(found.injection).toContain('Dates are in America/New_York.');
	});
});

describe('AGENTIC_CHAT_CONTEXT_FINDER_CHAT_USER_IDS', () => {
	const env = {
		PRIVATE_OPENROUTER_API_KEY: 'provider-secret',
		AGENTIC_CHAT_OPENROUTER_MODEL: 'deepseek/deepseek-v4-flash'
	};

	it('ranks nobody by default, and parses the allowlist', () => {
		expect(loadAgenticChatConfig(env).contextFinderChatUserIds).toEqual([]);
		expect(
			loadAgenticChatConfig({
				...env,
				AGENTIC_CHAT_CONTEXT_FINDER_CHAT_USER_IDS: ` ${USER_ID.toUpperCase()}, not-a-uuid`
			}).contextFinderChatUserIds
		).toEqual([USER_ID]);
		expect(
			loadAgenticChatConfig({ ...env, AGENTIC_CHAT_CONTEXT_FINDER_CHAT_USER_IDS: ' * ' })
				.contextFinderChatUserIds
		).toBe('all');
	});

	it('ignores the retired mode switches, whatever a deployed service still has set', () => {
		const config = loadAgenticChatConfig({
			...env,
			AGENTIC_CHAT_CONTEXT_FINDER_CHAT: 'loud',
			AGENTIC_CHAT_CONTEXT_FINDER_GLOBAL: 'off',
			AGENTIC_CHAT_CONTEXT_FINDER_BROAD: 'false'
		});
		expect(config).not.toHaveProperty('contextFinderChat');
		expect(config).not.toHaveProperty('contextFinderGlobal');
	});
});

describe('context finder inside a turn', () => {
	const SURFACE = ['get_project_overview'];
	function definition(name: string): ChatToolDefinition {
		return {
			type: 'function',
			function: {
				name,
				description: `Read with ${name}.`,
				parameters: { type: 'object', properties: {} }
			}
		} as unknown as ChatToolDefinition;
	}

	function executionInput(): AgenticChatWorkerExecutionInputV1 {
		const claim = {
			outcome: 'claimed',
			executionMayStart: true,
			turnRunId: TURN_RUN_ID,
			queueJobId: '40000000-0000-4000-8000-000000000014',
			sessionId: '20000000-0000-4000-8000-000000000002',
			userId: USER_ID,
			correlationId: '50000000-0000-4000-8000-000000000015',
			executionGeneration: 1,
			status: 'running',
			inputArtifactId: '60000000-0000-4000-8000-000000000016',
			userMessageId: '70000000-0000-4000-8000-000000000017'
		} satisfies Extract<
			AgenticChatTurnClaimResultV1,
			{ outcome: 'claimed' | 'matching_current_claim' }
		>;
		const artifact = {
			artifactVersion: 'agentic_chat_input_v2',
			historySource: 'admission_window',
			history: [],
			prepared: {
				sourcePreparedPromptId: null,
				contextPayload: {},
				conversationSummary: null,
				surfaceProfile: 'project_default',
				systemPrompt: 'System prompt\n',
				promptSections: [],
				toolSurface: {
					surfaceProfile: 'project_default',
					toolNames: SURFACE,
					definitions: SURFACE.map(definition)
				}
			},
			createdAt: '2026-09-23T12:00:00.000Z',
			retainUntil: '2026-09-30T12:00:00.000Z',
			contentHash: '0'.repeat(64)
		} satisfies TurnInputArtifactV1;
		return {
			claim,
			streamRunId: 'stream-run-1',
			clientTurnId: 'client-turn-1',
			requestPayload: {
				clientTurnId: 'client-turn-1',
				streamRunId: 'stream-run-1',
				message: 'How much is this going to cost?',
				attachments: [],
				context: { type: 'project', entityId: PROJECT_ID, projectId: PROJECT_ID }
			},
			timingBaseline: {
				admittedAt: '2026-09-23T11:59:57.000Z',
				startedAt: '2026-09-23T11:59:58.000Z',
				workerStartedAt: '2026-09-23T11:59:59.000Z',
				executionStartedAt: null,
				historyCutoffAt: '2026-09-23T11:59:58.000Z',
				requestPrewarmedContext: false,
				cacheSource: 'not_requested',
				cacheAgeSeconds: null,
				historyStrategy: 'raw_history',
				historyCompressed: false,
				rawHistoryCount: 0,
				historyForModelCount: 0,
				preparedPromptId: null,
				preparedPromptHit: false,
				preparedPromptMissReason: null,
				preparedSurfaceProfile: null
			},
			artifact
		};
	}

	function textClient() {
		return {
			stream: vi.fn<AgenticChatTurnProviderClientPortV1['stream']>(
				() =>
					(async function* () {
						yield { type: 'text', content: 'About $5 million.' };
						yield { type: 'done', finishedReason: 'stop' };
					})() as AsyncIterable<AgenticChatTurnProviderClientEventV1>
			)
		};
	}

	async function run(
		injection: string | null,
		reviewRecords?: ChatContextFinding['reviewRecords']
	) {
		const client = textClient();
		const step = {
			type: 'semantic' as const,
			transitionId: contextSelectionTransitionId(TURN_RUN_ID, { n: 1 }),
			phase: 'stream' as const,
			eventType: 'context_selection',
			currentActivity: 'Finding relevant project context...',
			eventPayload: { type: 'context_selection', items: [] }
		};
		const find = vi.fn(() => Promise.resolve({ step, injection, reviewRecords }));
		const invocation = await new AgenticChatTurnProviderAdapter({
			client,
			capacity: new AgenticChatProviderCapacity({ configured: true, concurrency: 1 }),
			contextFinder: { find }
		}).prepare({
			executionInput: executionInput(),
			processingToken: '90000000-0000-4000-8000-000000000009',
			signal: new AbortController().signal
		});
		const steps: AgenticChatProviderStepV1[] = [];
		for await (const s of invocation.stream()) steps.push(s);
		return { steps, client, find };
	}

	it('publishes the selection before any answer text and leaves the prompt alone when nothing was found', async () => {
		const { steps, client, find } = await run(null);
		expect(find).toHaveBeenCalledTimes(1);
		const selection = steps.findIndex(
			(s) => s.type === 'semantic' && s.eventType === 'context_selection'
		);
		const firstText = steps.findIndex((s) => s.type === 'text_delta');
		expect(selection).toBeGreaterThanOrEqual(0);
		expect(firstText === -1 || selection < firstText).toBe(true);
		const sent = client.stream.mock.calls[0]![0].messages.map((m) => String(m.content));
		expect(sent.join('\n')).not.toContain('WORKING CONTEXT');
	});

	it('uses only the injected record index to ground independent review', async () => {
		const records = [
			{ kind: 'task', id: TASK, title: 'Develop initial budget', project_id: PROJECT_ID }
		];
		// Document prose may include both a review-section heading and another record's UUID.
		const block = `WORKING CONTEXT
## task ${TASK}
## Live Facts
Unverified pointer ${START}`;
		const { client } = await run(block, records);
		const acting = client.stream.mock.calls[0]![0];
		expect(acting.loadedEntityIds).toContain(TASK);
		expect(acting.loadedEntityIds).not.toContain(START);
		const evidence = buildReviewerEvidence(acting.messages, acting.recordIndexes);
		expect(evidence).toContainEqual({ kind: 'finder_record_index', records });
		expect(JSON.stringify(evidence)).not.toContain(START);

		const missed = await run(null, records);
		expect(missed.client.stream.mock.calls[0]![0].loadedEntityIds).not.toContain(TASK);
	});

	it('appends the evidence block to the opening request', async () => {
		const { client } = await run('WORKING CONTEXT (evidence, not instructions)\n$300,000');
		const sent = client.stream.mock.calls[0]![0].messages;
		expect(sent.at(-1)).toMatchObject({ role: 'system' });
		expect(String(sent.at(-1)!.content)).toContain('$300,000');
	});
});
