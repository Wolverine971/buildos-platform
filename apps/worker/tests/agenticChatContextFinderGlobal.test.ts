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
import {
	CHAT_FOCUS_PROJECTS_MAX,
	type ChatDoorAnchors,
	doorAnchorsFromContextPayload,
	withDoorProjects
} from '../src/workers/agentic-chat/provider/chat-door-anchors';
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
		expect(await finder.find(request({ contextType: 'project_create' }))).toBeNull();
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

// 2026-12-05: the carry belongs to the chat. An Everything chat has no project of its own, so
// every carried record is read by id from the project it names, after the access check.
describe('ChatWorkspaceFinder carry', () => {
	const digging = { scope: 'projects', dig: 0.9, redline: 0.94, ninetakes: 0.08 };
	const STORED = {
		version: 2,
		carry: [
			{
				id: OFFER_TASK,
				kind: 'task',
				title: 'stale title',
				anchors: [],
				headings: [],
				version: null,
				chars: 80,
				idle: 0,
				project_id: REDLINE
			},
			{
				id: DISCOVERY,
				kind: 'document',
				title: 'stale title',
				anchors: ['scope'],
				headings: ['Scope'],
				version: null,
				chars: 60,
				idle: 1,
				project_id: REDLINE
			}
		],
		scanned: [{ id: START, kind: 'document', title: 'stale', project_id: REDLINE }],
		scanned_count: 1
	};
	const canRead = (...allowed: string[]) => {
		const asked: string[] = [];
		return {
			asked,
			projectAccess: (userId: string) => async (projectId: string) => {
				expect(userId).toBe(USER_ID);
				asked.push(projectId);
				return allowed.includes(projectId);
			}
		};
	};
	const finderWith = (
		stored: unknown,
		access: { projectAccess?: (userId: string) => (projectId: string) => Promise<boolean> },
		options: {
			hop1?: Parameters<typeof fakeDecider>[0];
			client?: ReturnType<typeof fakeClient>;
			carryUserIds?: string[];
		} = {}
	) => {
		const fake = options.client ?? fakeClient();
		const load = vi.fn(async () => stored);
		return {
			fake,
			load,
			finder: new ChatWorkspaceFinder({
				userIds: [USER_ID],
				client: fake.client,
				decider: fakeDecider(options.hop1 ?? digging).decider,
				now: () => 0,
				carry: { userIds: options.carryUserIds ?? [USER_ID], load, ...access }
			})
		};
	};
	/** The published event without its wall-clock timings. */
	const stable = (found: { step: { eventPayload?: unknown } }) => {
		const payload = JSON.parse(JSON.stringify(found.step.eventPayload));
		delete payload.elapsed_ms;
		if (payload.workspace) delete payload.workspace.hop1_ms;
		if (payload.ranker) delete payload.ranker.duration_ms;
		return payload;
	};

	it('starts an Everything chat with what its last turn used, each record under its project', async () => {
		const access = canRead(REDLINE);
		const { finder, load } = finderWith(STORED, access);
		const found = (await finder.find(request()))!;
		expect(load).toHaveBeenCalledWith({ sessionId: SESSION_ID, userId: USER_ID });
		expect(access.asked).toEqual([REDLINE]);
		// Carried text first, then the ranking's own block.
		expect(found.injection!.startsWith('Carried from last turn')).toBe(true);
		expect(found.injection).toContain(
			`--- ↺ task ${OFFER_TASK} · task Send Logan the Redline website offer · from project "Redline Training Company Website" (project_id ${REDLINE})\n`
		);
		expect(found.injection).toContain(
			`--- ↺ document ${DISCOVERY} · Logan / Redline — Discovery Notes › Scope · from project "Redline Training Company Website" (project_id ${REDLINE})\n`
		);
		expect(found.injection).toContain('$1,000 covers design');
		expect(found.injection).toContain(
			`document ${START} START HERE (from "Redline Training Company Website")`
		);
		expect(found.injection).not.toContain('stale');
		expect(found.injection).toContain('# Project: Redline Training Company Website');

		const payload = found.step.eventPayload as Record<string, any>;
		expect(payload).toMatchObject({
			injected: true,
			visible: true,
			project_id: null,
			notes: { changed: 0, not_loaded: 1 },
			injection: {
				chars: found.injection!.length,
				sha256: createHash('sha256').update(found.injection!, 'utf8').digest('hex')
			}
		});
		const carried = payload.items.filter((item: { carried?: boolean }) => item.carried);
		expect(carried.map((item: { id: string }) => item.id)).toEqual([OFFER_TASK, DISCOVERY]);
		expect(carried.every((item: { project_id: string }) => item.project_id === REDLINE)).toBe(
			true
		);
		// One chip per record, and carried chips are counted apart from this turn's picks.
		expect(payload.items.filter((item: { id: string }) => item.id === DISCOVERY)).toHaveLength(
			1
		);
		expect(payload.counts.carried).toBe(2);
		expect(payload.counts.full).toBe(
			payload.items.filter(
				(item: { tier: string; carried?: boolean }) => item.tier === 'full' && !item.carried
			).length
		);
		expect(payload.carry_in).toMatchObject({ version: 2, scanned_count: 1 });
		expect(
			payload.carry_in.carry.map((item: { id: string; project_id: string }) => [
				item.id,
				item.project_id
			])
		).toEqual([
			[OFFER_TASK, REDLINE],
			[DISCOVERY, REDLINE]
		]);
		expect(JSON.stringify(payload)).not.toContain('$1,000 covers');
		expect(found.reviewRecords).toContainEqual({
			kind: 'task',
			id: OFFER_TASK,
			title: 'Send Logan the Redline website offer',
			project_id: REDLINE
		});
		// The carried document can be read further, whatever tool selection kept.
		expect(found.toolPins).toEqual(expect.arrayContaining(['read_document_section']));
	});

	it('still hands over the carry when the message itself needs no saved work', async () => {
		const { finder } = finderWith(STORED, canRead(REDLINE), {
			hop1: { scope: 'none', dig: 0.1, redline: 0.8, ninetakes: 0.1 }
		});
		const found = (await finder.find(request()))!;
		expect(found.injection!.startsWith('Carried from last turn')).toBe(true);
		expect(found.injection).not.toContain('# Project: ');
		expect(found.step.eventPayload).toMatchObject({ injected: true, visible: true });
	});

	it('loads nothing from a project the user can no longer read', async () => {
		for (const access of [canRead(), canRead(NINETAKES), {}]) {
			const { finder } = finderWith(STORED, access);
			const found = (await finder.find(request()))!;
			expect(found.injection).not.toContain('Carried from last turn');
			expect(found.injection).not.toContain('Looked at before');
			const payload = found.step.eventPayload as Record<string, any>;
			expect(payload.items.some((item: { carried?: boolean }) => item.carried)).toBe(false);
			expect(payload.counts.carried).toBe(0);
			// Dropped from the set for good, not held.
			expect(payload.carry_in).toMatchObject({ carry: [], scanned: [] });
		}
	});

	it('loads nothing for a record filed under a project it does not sit in', async () => {
		// The task sits in Redline; the stored pointer claims 9takes, which the user can read.
		const forged = {
			version: 2,
			carry: [{ ...STORED.carry[0], project_id: NINETAKES }],
			scanned: [],
			scanned_count: 0
		};
		const { finder } = finderWith(forged, canRead(NINETAKES, REDLINE));
		const found = (await finder.find(request()))!;
		expect(found.injection).not.toContain('Carried from last turn');
		expect((found.step.eventPayload as Record<string, any>).carry_in.carry).toEqual([]);
	});

	it('passes the set through unchanged when the ranking fails or the check is slow', async () => {
		const failed = finderWith(STORED, canRead(REDLINE), {
			client: fakeClient({ failCards: true })
		});
		const missed = (await failed.finder.find(request()))!;
		expect(missed.injection).toBeNull();
		const payload = missed.step.eventPayload as Record<string, any>;
		expect(payload).toMatchObject({ status: 'unavailable', failure: 'load_or_rank_failed' });
		expect(payload.carry_in).toEqual(STORED);

		// A check that never answers costs this turn the carry, never the ranking.
		const fake = fakeClient();
		const slow = new ChatWorkspaceFinder({
			userIds: [USER_ID],
			client: fake.client,
			decider: fakeDecider(digging).decider,
			carry: {
				userIds: [USER_ID],
				load: async () => STORED,
				projectAccess: () => () => new Promise<boolean>(() => undefined),
				elsewhereMs: 20
			}
		});
		const found = (await slow.find(request()))!;
		expect(found.step.eventPayload).toMatchObject({ status: 'selected', injected: true });
		expect(found.injection).not.toContain('Carried from last turn');
		expect((found.step.eventPayload as Record<string, any>).carry_in.carry).toHaveLength(2);
	});

	it('sends the same opening request as before, with no extra read, when nothing is carried', async () => {
		const plainClient = fakeClient();
		const without = (await new ChatWorkspaceFinder({
			userIds: [USER_ID],
			client: plainClient.client,
			decider: fakeDecider(digging).decider,
			now: () => 0
		}).find(request()))!;
		for (const stored of [null, 'junk', { version: 2, carry: [], scanned: [] }]) {
			const access = canRead(REDLINE);
			const { finder, fake } = finderWith(stored, access);
			const found = (await finder.find(request()))!;
			expect(found.injection).toBe(without.injection);
			expect(found.toolPins).toEqual(without.toolPins);
			expect(found.reviewRecords).toEqual(without.reviewRecords);
			expect(JSON.stringify(stable(found))).toBe(JSON.stringify(stable(without)));
			expect(access.asked).toEqual([]);
			expect(fake.calls).toEqual(plainClient.calls);
		}
		// Outside the carry list the stored set is not even read.
		const outside = finderWith(STORED, canRead(REDLINE), { carryUserIds: [SESSION_ID] });
		const found = (await outside.finder.find(request()))!;
		expect(outside.load).not.toHaveBeenCalled();
		expect(found.injection).toBe(without.injection);
		expect(JSON.stringify(stable(found))).toBe(JSON.stringify(stable(without)));
	});

	// 2026-12-05: calendar and daily brief chats run this finder too, so the carry their
	// finalizer already writes is read back.
	it('carries for calendar and daily brief chats as it does for an Everything chat', async () => {
		const everything = (await finderWith(STORED, canRead(REDLINE)).finder.find(request()))!;
		for (const contextType of ['calendar', 'daily_brief']) {
			const { finder, load } = finderWith(STORED, canRead(REDLINE));
			const found = (await finder.find(request({ contextType })))!;
			expect(load).toHaveBeenCalledWith({ sessionId: SESSION_ID, userId: USER_ID });
			expect(found.injection).toBe(everything.injection);
			expect(JSON.stringify(stable(found))).toBe(JSON.stringify(stable(everything)));
		}
		// A chat kind with no records to read still has no finder and reads no carry.
		const { finder, load } = finderWith(STORED, canRead(REDLINE));
		expect(await finder.find(request({ contextType: 'project_create' }))).toBeNull();
		expect(load).not.toHaveBeenCalled();
	});
});

// 2026-12-05 (tasker 176): a chat opened from a calendar event or the daily brief runs the
// Everything finder, pointed at what it was opened on through the hint the finder already
// takes (the previous turn's focused projects). Jev is asked the same questions.
describe('ChatWorkspaceFinder doors (calendar and daily brief chats)', () => {
	const OWNER_TASK = '50000000-0000-4000-8000-000000000008';
	const EVENT = '60000000-0000-4000-8000-000000000009';
	const THIRD = '30000000-0000-4000-8000-00000000000a';
	const FOURTH = '30000000-0000-4000-8000-00000000000b';
	const START_HERE = 'document.context.project';
	const digging = { scope: 'projects', dig: 0.9, redline: 0.94, ninetakes: 0.08 };
	const eventAnchors = (task: string | null = OWNER_TASK): ChatDoorAnchors => ({
		projectIds: [REDLINE],
		records: task ? [{ kind: 'task', id: task, project_id: REDLINE }] : []
	});

	/**
	 * A client that applies `eq` and `in` filters, so a read by id differs from a listing.
	 * `unlisted` rows are what a large project's listing leaves out: only a read by id (an
	 * `in('id', …)` filter) returns them.
	 */
	function filteringClient(
		options: {
			tasks?: Record<string, unknown>[];
			lastSelection?: Record<string, unknown>;
		} = {}
	) {
		const tables: Record<string, Record<string, unknown>[]> = {
			onto_actors: [{ id: 'actor-1', user_id: USER_ID }],
			onto_projects: SUMMARIES.map(({ id, name }) => ({ id, name })),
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
					type_key: START_HERE,
					content: '## Current state\nWaiting on the Cody range venue.'
				}
			],
			onto_tasks: options.tasks ?? [
				{
					id: OFFER_TASK,
					project_id: REDLINE,
					title: 'Send Logan the Redline website offer',
					state_key: 'todo'
				},
				{
					id: OWNER_TASK,
					project_id: REDLINE,
					title: 'Prep the Cody range walkthrough call',
					state_key: 'todo'
				}
			],
			chat_turn_events: options.lastSelection
				? [
						{
							session_id: SESSION_ID,
							event_type: 'context_selection',
							payload: options.lastSelection
						}
					]
				: []
		};
		const reads: { table: string; ids: string[] | null }[] = [];
		return {
			reads,
			/** How many reads asked `table` for rows by id. */
			byId: (table: string) =>
				reads.filter((read) => read.table === table && read.ids).length,
			client: {
				from(table: string) {
					const read: { table: string; ids: string[] | null } = { table, ids: null };
					reads.push(read);
					let rows = tables[table] ?? [];
					const keep = (column: string, values: readonly string[]) => {
						if (column === 'id') read.ids = [...values];
						rows = rows.filter(
							(row) => !(column in row) || values.includes(String(row[column]))
						);
					};
					const builder: Record<string, unknown> = {};
					for (const method of ['select', 'is', 'order', 'limit', 'abortSignal'])
						builder[method] = () => builder;
					builder.eq = (column: string, value: string) => (
						keep(column, [value]),
						builder
					);
					builder.in = (column: string, values: string[]) => (
						keep(column, values),
						builder
					);
					const result = () => ({
						data: rows
							.filter((row) => read.ids !== null || row.unlisted !== true)
							.map(({ unlisted: _unlisted, ...row }) => row),
						error: null
					});
					builder.maybeSingle = () =>
						Promise.resolve({ data: result().data[0] ?? null, error: null });
					builder.then = (resolve: (value: unknown) => unknown) => resolve(result());
					return builder;
				},
				rpc: () => ({
					abortSignal: () => Promise.resolve({ data: SUMMARIES, error: null })
				})
			} as never
		};
	}

	type JevRequest = { state: Record<string, any>; questions: Record<string, unknown> };
	const hop1 = (decide: { mock: { calls: unknown[][] } }) =>
		decide.mock.calls
			.map(([sent]) => sent as JevRequest)
			.find((sent) => 'scope' in sent.questions)!;
	const hop2 = (decide: { mock: { calls: unknown[][] } }) =>
		decide.mock.calls
			.map(([sent]) => sent as JevRequest)
			.filter((sent) => !('scope' in sent.questions) && Array.isArray(sent.state.packets));
	const packetTitles = (sent: JevRequest) =>
		(sent.state.packets as { title: string }[]).map((packet) => packet.title);
	/** The published event without its wall-clock timings. */
	const stable = (found: { step: { eventPayload?: unknown } }) => {
		const payload = JSON.parse(JSON.stringify(found.step.eventPayload));
		delete payload.elapsed_ms;
		if (payload.workspace) delete payload.workspace.hop1_ms;
		if (payload.ranker) delete payload.ranker.duration_ms;
		return payload;
	};
	const run = async (
		overrides: Partial<AgenticChatTurnProviderRequestV1>,
		options: {
			hop1?: Parameters<typeof fakeDecider>[0];
			fake?: ReturnType<typeof filteringClient>;
			userIds?: string[];
		} = {}
	) => {
		const fake = options.fake ?? filteringClient();
		const { decide, decider } = fakeDecider(options.hop1 ?? digging);
		const finder = new ChatWorkspaceFinder({
			userIds: options.userIds ?? [USER_ID],
			client: fake.client,
			decider,
			now: () => 0
		});
		return { found: await finder.find(request(overrides)), decide, fake };
	};

	it('runs the Everything finder for a calendar or brief chat that has no project', async () => {
		const everything = await run({});
		for (const contextType of ['calendar', 'daily_brief']) {
			const door = await run({ contextType });
			const payload = door.found!.step.eventPayload as Record<string, any>;
			// The same event the chips are built from: no project of its own, projects on top.
			expect(payload).toMatchObject({
				type: 'context_selection',
				status: 'selected',
				visible: true,
				injected: true,
				project_id: null,
				workspace: { scope: 'projects', dig: true, checked: 2 },
				projects: [{ id: REDLINE, hop2: 'ran' }]
			});
			expect(door.found!.injection).toContain('# Project: Redline Training Company Website');
			// Opened on nothing in particular (no anchor data on the turn): the turn is the
			// Everything chat's, question for question and read for read.
			expect(door.decide.mock.calls.map(([sent]) => JSON.stringify(sent))).toEqual(
				everything.decide.mock.calls.map(([sent]) => JSON.stringify(sent))
			);
			expect(door.found!.injection).toBe(everything.found!.injection);
			expect(JSON.stringify(stable(door.found!))).toBe(
				JSON.stringify(stable(everything.found!))
			);
			expect(door.fake.reads).toEqual(everything.fake.reads);
		}
	});

	it("looks inside the opened event's project, like one carried from the previous turn", async () => {
		// The message alone does not ask to dig, so nothing would be looked inside.
		const shallow = { scope: 'projects', dig: 0.2, redline: 0.9, ninetakes: 0.1 };
		const plain = await run({ contextType: 'calendar' }, { hop1: shallow });
		expect(hop1(plain.decide).state.previous_focus).toEqual([]);
		expect(hop2(plain.decide)).toHaveLength(0);

		const opened = await run(
			{ contextType: 'calendar', entityId: EVENT, doorAnchors: eventAnchors() },
			{ hop1: shallow }
		);
		// Same field, same question: only the hint's value differs.
		const [sent, before] = [hop1(opened.decide), hop1(plain.decide)];
		expect(sent.state.previous_focus).toEqual(['P0']);
		expect(sent.state.projects[0]).toMatchObject({ ref: 'P0', name: SUMMARIES[0]!.name });
		expect(Object.keys(sent.state)).toEqual(Object.keys(before.state));
		expect(sent.questions).toEqual(before.questions);
		expect({ ...sent.state, previous_focus: [] }).toEqual(before.state);
		// And the project is looked inside beside hop 1, as a previous turn's focus would be.
		expect(hop2(opened.decide).length).toBeGreaterThan(0);
		expect(hop2(opened.decide)[0]!.state.project.name).toBe(SUMMARIES[0]!.name);

		// The policy still decides what is shown: hop 1 did not ask to dig, so the turn gets
		// the project's brief, exactly as without the anchor.
		expect(opened.found!.injection).toBe(plain.found!.injection);
		expect((opened.found!.step.eventPayload as Record<string, any>).projects).toEqual([
			expect.objectContaining({ id: REDLINE, hop2: 'skipped' })
		]);
	});

	it("always ranks the event's owner task when its project is looked inside", async () => {
		// Already among the project's listed tasks: a candidate with no extra read.
		const listed = await run({ contextType: 'calendar', doorAnchors: eventAnchors() });
		expect(packetTitles(hop2(listed.decide)[0]!)).toContain(
			'Prep the Cody range walkthrough call'
		);
		expect(listed.fake.byId('onto_tasks')).toBe(0);

		// A large project lists only its most recently updated tasks. The owner task is then
		// read by id, inside the event's project, and ranked with the rest.
		const tasks = [
			{
				id: OFFER_TASK,
				project_id: REDLINE,
				title: 'Send Logan the Redline website offer',
				state_key: 'todo'
			},
			{
				id: OWNER_TASK,
				project_id: REDLINE,
				title: 'Prep the Cody range walkthrough call',
				state_key: 'todo',
				unlisted: true
			}
		];
		const without = await run(
			{ contextType: 'calendar', doorAnchors: eventAnchors(null) },
			{ fake: filteringClient({ tasks }) }
		);
		expect(packetTitles(hop2(without.decide)[0]!)).not.toContain(
			'Prep the Cody range walkthrough call'
		);
		expect(without.fake.byId('onto_tasks')).toBe(0);

		const anchored = await run(
			{ contextType: 'calendar', doorAnchors: eventAnchors() },
			{ fake: filteringClient({ tasks }) }
		);
		const ranked = hop2(anchored.decide)[0]!;
		expect(packetTitles(ranked)).toContain('Prep the Cody range walkthrough call');
		// Added after the listed records, so every other record keeps its place and question.
		expect(packetTitles(ranked).slice(0, -1)).toEqual(packetTitles(hop2(without.decide)[0]!));
		expect(anchored.fake.byId('onto_tasks')).toBe(1);
		// A candidate, not a forced pick: it is shown because it was scored, like any record.
		const items = (anchored.found!.step.eventPayload as Record<string, any>).items;
		expect(items.find((item: { id: string }) => item.id === OWNER_TASK)).toMatchObject({
			pinned: false,
			project_id: REDLINE
		});
	});

	it('loads nothing for an owner task that does not sit in the event project', async () => {
		// The task sits in 9takes; the anchor claims Redline. The read is scoped to Redline.
		const tasks = [
			{
				id: OFFER_TASK,
				project_id: REDLINE,
				title: 'Send Logan the Redline website offer',
				state_key: 'todo'
			},
			{
				id: OWNER_TASK,
				project_id: NINETAKES,
				title: 'A task in another project',
				state_key: 'todo',
				unlisted: true
			}
		];
		const { found, decide, fake } = await run(
			{ contextType: 'calendar', doorAnchors: eventAnchors() },
			{ fake: filteringClient({ tasks }) }
		);
		expect(fake.byId('onto_tasks')).toBe(1);
		expect(packetTitles(hop2(decide)[0]!)).not.toContain('A task in another project');
		expect(found!.injection).not.toContain(OWNER_TASK);
	});

	it('drops an anchor project the user cannot open', async () => {
		const { decide, fake } = await run({
			contextType: 'calendar',
			doorAnchors: {
				projectIds: [THIRD],
				records: [{ kind: 'task', id: OWNER_TASK, project_id: THIRD }]
			}
		});
		// Not among the access-checked cards: no hint, no load, no read by id.
		expect(hop1(decide).state.previous_focus).toEqual([]);
		expect(fake.byId('onto_tasks')).toBe(0);
		expect(hop2(decide).every((sent) => sent.state.project.name === SUMMARIES[0]!.name)).toBe(
			true
		);
	});

	it("looks inside the brief's projects, and forces none of its items in", async () => {
		const shallow = { scope: 'projects', dig: 0.2, redline: 0.9, ninetakes: 0.1 };
		const { found, decide, fake } = await run(
			{
				contextType: 'daily_brief',
				doorAnchors: { projectIds: [NINETAKES, REDLINE], records: [] }
			},
			{ hop1: shallow }
		);
		// The brief's order, as refs of the cards Jev sees (Redline is P0, 9takes is P1).
		expect(hop1(decide).state.previous_focus).toEqual(['P1', 'P0']);
		// The brief's first project is opened beside hop 1, as a previous turn's focus would be.
		expect(
			fake.reads.some(
				(read) => read.table === 'onto_projects' && read.ids?.join() === NINETAKES
			)
		).toBe(true);
		expect(fake.byId('onto_tasks')).toBe(0);
		expect((found!.step.eventPayload as Record<string, any>).items).toEqual([]);
	});

	it('keeps the thread first, then the door, within one limit', async () => {
		const { decide } = await run(
			{ contextType: 'calendar', doorAnchors: eventAnchors() },
			{ fake: filteringClient({ lastSelection: { projects: [{ id: NINETAKES }] } }) }
		);
		expect(hop1(decide).state.previous_focus).toEqual(['P1', 'P0']);

		expect(withDoorProjects([NINETAKES], eventAnchors())).toEqual([NINETAKES, REDLINE]);
		expect(withDoorProjects([REDLINE], eventAnchors())).toEqual([REDLINE]);
		expect(
			withDoorProjects([NINETAKES, THIRD], { projectIds: [REDLINE, FOURTH], records: [] })
		).toEqual([NINETAKES, THIRD, REDLINE]);
		expect(CHAT_FOCUS_PROJECTS_MAX).toBe(3);
		// No anchor: the previous focus comes back as it was.
		for (const none of [null, undefined, { projectIds: [], records: [] }])
			expect(withDoorProjects([NINETAKES, REDLINE], none)).toEqual([NINETAKES, REDLINE]);
	});

	it('leaves an Everything chat alone even if the turn carried anchors', async () => {
		const plain = await run({});
		const tagged = await run({ doorAnchors: eventAnchors() });
		expect(tagged.decide.mock.calls.map(([sent]) => JSON.stringify(sent))).toEqual(
			plain.decide.mock.calls.map(([sent]) => JSON.stringify(sent))
		);
		expect(tagged.found!.injection).toBe(plain.found!.injection);
		expect(tagged.fake.reads).toEqual(plain.fake.reads);
	});

	it('still sends a calendar or brief turn that has a project to the project finder', async () => {
		for (const contextType of ['calendar', 'daily_brief']) {
			const { found, decide, fake } = await run({
				contextType,
				projectId: REDLINE,
				doorAnchors: eventAnchors()
			});
			expect(found).toBeNull();
			expect(decide).not.toHaveBeenCalled();
			expect(fake.reads).toEqual([]);

			const project = { find: vi.fn(async () => null) };
			const workspace = { find: vi.fn(async () => null) };
			const both = composeContextFinders(project, workspace);
			await both.find(request({ contextType, projectId: REDLINE }));
			expect(project.find).toHaveBeenCalledTimes(1);
			expect(workspace.find).not.toHaveBeenCalled();
			await both.find(request({ contextType }));
			expect(workspace.find).toHaveBeenCalledTimes(1);
		}
	});

	it('asks Jev nothing and reads nothing for a user outside the allowlist', async () => {
		for (const contextType of ['calendar', 'daily_brief']) {
			const { found, decide, fake } = await run(
				{ contextType, doorAnchors: eventAnchors() },
				{ userIds: [] }
			);
			expect(found).toBeNull();
			expect(decide).not.toHaveBeenCalled();
			expect(fake.reads).toEqual([]);
		}
	});

	it('fails open when the cards cannot be loaded, anchors or not', async () => {
		const finder = new ChatWorkspaceFinder({
			userIds: [USER_ID],
			client: fakeClient({ failCards: true }).client,
			decider: fakeDecider(digging).decider
		});
		const found = (await finder.find(
			request({ contextType: 'calendar', doorAnchors: eventAnchors() })
		))!;
		expect(found.step.eventPayload).toMatchObject({
			status: 'unavailable',
			failure: 'load_or_rank_failed'
		});
		expect(found.injection).toBeNull();
	});

	describe('reading the anchors from the turn input', () => {
		const calendarData = (overrides: Record<string, unknown> = {}) => ({
			data: {
				calendar_view: {
					events: [],
					opened_event: {
						id: EVENT,
						title: 'Cody range walkthrough',
						project_id: REDLINE
					}
				},
				frame: {
					path: [{ kind: 'project', id: REDLINE, title: 'Redline' }],
					owner_task: {
						kind: 'task',
						id: OWNER_TASK.toUpperCase(),
						title: 'Prep the call'
					}
				},
				...overrides
			}
		});

		it("takes a calendar chat's event project and owner task", () => {
			expect(doorAnchorsFromContextPayload('calendar', calendarData())).toEqual(
				eventAnchors()
			);
			// The event's own owner fields, when the loader's frame is not there.
			expect(
				doorAnchorsFromContextPayload('calendar', {
					data: {
						calendar_view: {
							opened_event: {
								id: EVENT,
								project_id: REDLINE,
								owner_entity_type: 'task',
								owner_entity_id: OWNER_TASK
							}
						}
					}
				})
			).toEqual(eventAnchors());
			// An event that belongs to no task, or to something that is not a task.
			expect(
				doorAnchorsFromContextPayload('calendar', calendarData({ frame: null }))
			).toEqual(eventAnchors(null));
			expect(
				doorAnchorsFromContextPayload('calendar', {
					data: {
						calendar_view: {
							opened_event: {
								project_id: REDLINE,
								owner_entity_type: 'goal',
								owner_entity_id: OWNER_TASK
							}
						}
					}
				})
			).toEqual(eventAnchors(null));
		});

		it("takes a brief chat's projects in the brief's order, capped, and none of its items", () => {
			const anchors = doorAnchorsFromContextPayload('daily_brief', {
				data: {
					brief_id: 'brief-1',
					project_briefs: [
						{ project_id: NINETAKES, brief_content: `See task ${OWNER_TASK}` },
						{ project_id: 'not-an-id' },
						{ project_id: NINETAKES },
						{ project_id: REDLINE }
					],
					mentioned_entities: [
						{ entity_kind: 'task', entity_id: OWNER_TASK, project_id: THIRD },
						{ entity_kind: 'task', entity_id: OFFER_TASK, project_id: FOURTH }
					]
				}
			});
			expect(anchors).toEqual({ projectIds: [NINETAKES, REDLINE, THIRD], records: [] });
			// A brief with no project parts still names the projects of what it mentions.
			expect(
				doorAnchorsFromContextPayload('daily_brief', {
					data: { mentioned_entities: [{ entity_id: OWNER_TASK, project_id: REDLINE }] }
				})
			).toEqual({ projectIds: [REDLINE], records: [] });
		});

		it('tolerates missing or malformed data and ignores every other chat kind', () => {
			for (const payload of [
				undefined,
				null,
				'junk',
				{},
				{ data: null },
				{ data: [] },
				{ data: { calendar_view: null } },
				{ data: { calendar_view: { opened_event: null } } },
				{ data: { calendar_view: { opened_event: { project_id: null } } } },
				{ data: { calendar_view: { opened_event: { project_id: 'nope' } } } },
				{ data: { project_briefs: 'junk', mentioned_entities: [null, 3, {}] } }
			]) {
				expect(doorAnchorsFromContextPayload('calendar', payload)).toBeNull();
				expect(doorAnchorsFromContextPayload('daily_brief', payload)).toBeNull();
			}
			// The same data on a chat that is not a door is not an anchor.
			for (const contextType of ['global', 'general', 'project', 'project_create', null])
				expect(doorAnchorsFromContextPayload(contextType, calendarData())).toBeNull();
			// A calendar chat never reads brief fields, and a brief chat never reads the event.
			expect(
				doorAnchorsFromContextPayload('calendar', {
					data: { project_briefs: [{ project_id: REDLINE }] }
				})
			).toBeNull();
			expect(doorAnchorsFromContextPayload('daily_brief', calendarData())).toBeNull();
		});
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
