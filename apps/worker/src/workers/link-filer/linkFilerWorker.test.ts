// apps/worker/src/workers/link-filer/linkFilerWorker.test.ts
// The filer files only unplaced new work, never overrides a placement, waits for the chat, and
// tells the chat what it filed. In-memory database and a scripted model: free.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JevDecider } from '@buildos/smart-llm';

vi.mock('../../lib/supabase', () => ({ supabase: {} }));

type Row = Record<string, any>;
const state: { tables: Record<string, Row[]>; edgeSeq: number } = { tables: {}, edgeSeq: 0 };

vi.mock('@buildos/shared-agent-ops/ontology/auto-organizer.service', () => ({
	prepareRelationshipMutationPlan: vi.fn(async (request: any) => ({
		entity: request.entity,
		parent: request.connections[0],
		entityContainment: { expectedEdges: [] }
	})),
	applyRelationshipMutationPlan: vi.fn(async ({ plan, projectId }: any) => {
		const relByKind: Record<string, string> = {
			plan: 'has_task',
			milestone: 'has_task',
			goal: 'has_task'
		};
		state.tables.onto_edges!.push({
			id: `edge-${++state.edgeSeq}`,
			project_id: projectId,
			src_kind: plan.parent.kind,
			src_id: plan.parent.id,
			rel:
				plan.entity.kind === 'task'
					? relByKind[plan.parent.kind]
					: `has_${plan.entity.kind}`,
			dst_kind: plan.entity.kind,
			dst_id: plan.entity.id
		});
	})
}));

import { processLinkFilerJob } from './linkFilerWorker';

const OWNER = 'user-owner';
const PROJECT = 'proj-1';
const NOW = new Date('2026-12-03T18:00:00.000Z');
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();

function matches(row: Row, filters: Array<(row: Row) => boolean>) {
	return filters.every((f) => f(row));
}

function fakeDb() {
	const db = {
		from(table: string) {
			const filters: Array<(row: Row) => boolean> = [];
			let limit = Infinity;
			const rows = () => (state.tables[table] ?? []).filter((row) => matches(row, filters));
			const node: any = {
				select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
					if (opts?.head) node.headCount = true;
					return node;
				},
				eq: (col: string, value: unknown) => (filters.push((r) => r[col] === value), node),
				in: (col: string, values: unknown[]) => (
					filters.push((r) => values.includes(r[col])),
					node
				),
				is: (col: string, value: unknown) => (
					filters.push((r) => (r[col] ?? null) === value),
					node
				),
				not: (col: string, _op: string, value: unknown) => (
					filters.push((r) => (r[col] ?? null) !== value),
					node
				),
				gte: (col: string, value: string) => (filters.push((r) => r[col] >= value), node),
				gt: (col: string, value: string) => (filters.push((r) => r[col] > value), node),
				or: (expr: string) => {
					const ids = [...expr.matchAll(/(src_id|dst_id)\.eq\.([\w-]+)/g)];
					filters.push((r) => ids.some(([, col, id]) => r[col!] === id));
					return node;
				},
				order: () => node,
				limit: (n: number) => ((limit = n), node),
				maybeSingle: () => Promise.resolve({ data: rows()[0] ?? null, error: null }),
				then: (resolve: (value: unknown) => unknown) =>
					Promise.resolve(
						node.headCount
							? { data: null, count: rows().length, error: null }
							: { data: rows().slice(0, limit), error: null }
					).then(resolve),
				insert: (row: Row) => {
					(state.tables[table] ??= []).push(row);
					return Promise.resolve({ error: null });
				},
				upsert: (row: Row, opts?: { onConflict?: string }) => {
					const list = (state.tables[table] ??= []);
					const keys = (opts?.onConflict ?? 'id').split(',');
					const at = list.findIndex((r) => keys.every((k) => r[k] === row[k]));
					if (at >= 0) list[at] = { ...list[at], ...row };
					else list.push(row);
					return Promise.resolve({ error: null });
				}
			};
			return node;
		},
		rpc: vi.fn(async (name: string, args: any) => {
			if (name === 'link_filer_enabled_for') {
				const row = (state.tables.feature_flags ?? []).find(
					(f) => f.user_id === args.p_user_id && f.feature_name === 'link_filer'
				);
				return { data: row ? row.enabled !== false : true, error: null };
			}
			return { error: null };
		})
	};
	return db;
}

/** Scripted model: each item's home question puts `p` on the option whose id it names. */
function fakeJev(pick: Record<string, { homeId: string | null; p: number }>) {
	const seen: any[] = [];
	return {
		seen,
		decide: vi.fn(async (body: any, _opts?: Parameters<JevDecider['decide']>[1]) => {
			seen.push(body);
			const answers: Record<string, unknown> = {};
			for (const [name, question] of Object.entries<any>(body.questions)) {
				if (!name.startsWith('home_')) continue;
				const itemKey = name.slice('home_'.length);
				const item = body.state.items.find((i: any) => i.key === itemKey);
				const want = pick[item.title] ?? { homeId: null, p: 0.9 };
				const keys = Object.keys(question.criteria);
				const target = want.homeId
					? keys.find((k) => body.__options?.[name]?.[k]?.id === want.homeId)
					: 'none';
				const probabilities: Record<string, number> = {};
				for (const k of keys)
					probabilities[k] = (1 - want.p) / Math.max(keys.length - 1, 1);
				probabilities[target ?? 'none'] = want.p;
				answers[name] = { type: 'choice', probabilities };
			}
			return { ok: true, answers, receipt: { costUsd: 0.0001 } };
		})
	};
}

function job(extra: Record<string, unknown> = {}) {
	return {
		id: 'job-1',
		userId: OWNER,
		data: { userId: OWNER, projectId: PROJECT, ...extra },
		signal: new AbortController().signal,
		log: vi.fn(async () => undefined)
	} as any;
}

beforeEach(() => {
	state.edgeSeq = 0;
	state.tables = {
		feature_flags: [{ user_id: OWNER, feature_name: 'link_filer', enabled: true }],
		onto_projects: [
			{
				id: PROJECT,
				name: 'The Cadre',
				description: 'Rifle school',
				kind: 'project',
				created_by: 'actor-1'
			}
		],
		onto_actors: [{ id: 'actor-1', user_id: OWNER }],
		queue_jobs: [],
		onto_goals: [
			{
				id: 'goal-1',
				project_id: PROJECT,
				name: 'Fill the 2027 classes',
				created_at: minutesAgo(5000)
			}
		],
		onto_milestones: [],
		onto_plans: [
			{
				id: 'plan-launch',
				project_id: PROJECT,
				name: 'Cadre app launch',
				created_at: minutesAgo(4000)
			},
			{
				id: 'plan-seo',
				project_id: PROJECT,
				name: 'SEO outreach',
				created_at: minutesAgo(4000)
			}
		],
		onto_tasks: [
			{
				id: 'task-new',
				project_id: PROJECT,
				title: 'Write the Dec 15 email',
				created_at: minutesAgo(3)
			},
			{
				id: 'task-placed',
				project_id: PROJECT,
				title: 'Already filed',
				created_at: minutesAgo(3)
			},
			{
				id: 'task-old',
				project_id: PROJECT,
				title: 'Old loose task',
				created_at: minutesAgo(60 * 24 * 30)
			}
		],
		onto_edges: [
			{
				id: 'e1',
				project_id: PROJECT,
				src_kind: 'goal',
				src_id: 'goal-1',
				rel: 'has_plan',
				dst_kind: 'plan',
				dst_id: 'plan-seo'
			},
			{
				id: 'e0',
				project_id: PROJECT,
				src_kind: 'goal',
				src_id: 'goal-1',
				rel: 'has_plan',
				dst_kind: 'plan',
				dst_id: 'plan-launch'
			},
			{
				id: 'e2',
				project_id: PROJECT,
				src_kind: 'plan',
				src_id: 'plan-seo',
				rel: 'has_task',
				dst_kind: 'task',
				dst_id: 'task-placed'
			}
		],
		link_filing_decisions: [],
		onto_project_logs: [
			{
				project_id: PROJECT,
				entity_id: 'task-new',
				action: 'created',
				chat_session_id: 'chat-1'
			}
		],
		chat_messages: [
			{
				session_id: 'chat-1',
				role: 'user',
				content: 'Add a task to write the Dec 15 email for the app launch',
				created_at: minutesAgo(4)
			}
		],
		chat_sessions: [{ id: 'chat-1', user_id: OWNER }],
		chat_turn_runs: [],
		// The backlog pass already ran here; the backfill tests clear this.
		link_filer_projects: [
			{ project_id: PROJECT, backfilled_at: minutesAgo(60), backfill_asked: 0 }
		]
	};
});

/** The fake model maps option keys to fixture ids through the homes listed in state. */
async function run(pick: Parameters<typeof fakeJev>[0], extraJob: Record<string, unknown> = {}) {
	const jev = fakeJev(pick);
	const result = await processLinkFilerJob(job(extraJob), {
		supabase: fakeDb(),
		now: () => NOW,
		jev: {
			decide: (body: any, opts: any) =>
				jev.decide({ ...body, __options: optionsFromState(body) }, opts)
		} as any
	});
	return { result, jev };
}

/** Map option keys to ids using the homes listed in state (key -> title -> fixture id). */
function optionsFromState(body: any) {
	const idByTitle = new Map<string, string>();
	for (const table of ['onto_goals', 'onto_plans', 'onto_milestones']) {
		for (const row of state.tables[table] ?? []) idByTitle.set(row.name ?? row.title, row.id);
	}
	const byKey = new Map<string, string>(
		body.state.homes.map((home: any) => [home.key, idByTitle.get(home.title)])
	);
	const out: Record<string, Record<string, { id: string } | null>> = {};
	for (const name of Object.keys(body.questions)) {
		out[name] = {};
		for (const key of Object.keys(body.questions[name].criteria)) {
			out[name]![key] = key === 'none' ? null : { id: byKey.get(key)! };
		}
	}
	return out;
}

describe('link filer job', () => {
	it('files a confident new task, records it, logs it and tells the chat that made it', async () => {
		const { result, jev } = await run({
			'Write the Dec 15 email': { homeId: 'plan-launch', p: 0.93 }
		});
		expect(result).toMatchObject({ outcome: 'filed', filed: 1, asked: 1 });

		// Only the new, unplaced task was asked; the chat request came along as the clue.
		const asked = jev.seen[0].state.items;
		expect(asked.map((i: any) => i.title)).toEqual(['Write the Dec 15 email']);
		expect(asked[0].requested_by_user).toContain('Dec 15 email');

		expect(state.tables.onto_edges).toContainEqual(
			expect.objectContaining({ src_id: 'plan-launch', dst_id: 'task-new' })
		);
		const decision = state.tables.link_filing_decisions![0]!;
		expect(decision).toMatchObject({
			item_id: 'task-new',
			outcome: 'filed',
			target_id: 'plan-launch',
			chat_session_id: 'chat-1'
		});
		expect(decision.edges_written).toHaveLength(1);
		expect(state.tables.onto_project_logs).toContainEqual(
			expect.objectContaining({ entity_id: 'task-new', change_source: 'link_filer' })
		);
		const note = state.tables.chat_messages!.find((m) => m.role === 'assistant')!;
		expect(note.content).toContain('Cadre app launch');
		expect(note.metadata).toMatchObject({ source: 'link_filer' });
	});

	it('suggests instead of filing when unsure, and never asks a filed item again', async () => {
		const first = await run({ 'Write the Dec 15 email': { homeId: 'plan-launch', p: 0.6 } });
		expect(first.result).toMatchObject({ suggested: 1, filed: 0 });
		expect(state.tables.onto_edges!.some((e) => e.dst_id === 'task-new')).toBe(false);

		// No newer home since: not asked again (no model call).
		const second = await run({});
		expect(second.result.outcome).toBe('nothing_to_file');
		expect(second.jev.decide).not.toHaveBeenCalled();

		// A new plan appears: asked again, and filed this time.
		state.tables.onto_plans!.push({
			id: 'plan-email',
			project_id: PROJECT,
			name: 'Email launch',
			created_at: NOW.toISOString()
		});
		state.tables.onto_edges!.push({
			id: 'e5',
			project_id: PROJECT,
			src_kind: 'goal',
			src_id: 'goal-1',
			rel: 'has_plan',
			dst_kind: 'plan',
			dst_id: 'plan-email'
		});
		state.tables.link_filing_decisions![0]!.updated_at = minutesAgo(1);
		const third = await run({ 'Write the Dec 15 email': { homeId: 'plan-email', p: 0.95 } });
		expect(third.result).toMatchObject({ filed: 1 });
		expect(state.tables.link_filing_decisions![0]).toMatchObject({
			outcome: 'filed',
			attempts: 2
		});
	});

	it('does not file over a placement made while the model was deciding', async () => {
		const jev = fakeJev({ 'Write the Dec 15 email': { homeId: 'plan-launch', p: 0.95 } });
		const result = await processLinkFilerJob(job(), {
			supabase: fakeDb(),
			now: () => NOW,
			jev: {
				decide: async (body: any, opts: any) => {
					// The person files it under SEO outreach meanwhile.
					state.tables.onto_edges!.push({
						id: 'e9',
						project_id: PROJECT,
						src_kind: 'plan',
						src_id: 'plan-seo',
						rel: 'has_task',
						dst_kind: 'task',
						dst_id: 'task-new'
					});
					return jev.decide({ ...body, __options: optionsFromState(body) }, opts);
				}
			} as any
		});
		expect(result.filed).toBe(0);
		expect(state.tables.onto_edges!.filter((e) => e.dst_id === 'task-new')).toHaveLength(1);
		expect(state.tables.link_filing_decisions).toHaveLength(0);
	});

	it('queues a follow-up when an item lands while the model is deciding', async () => {
		const jev = fakeJev({ 'Write the Dec 15 email': { homeId: 'plan-launch', p: 0.93 } });
		const db = fakeDb();
		await processLinkFilerJob(job(), {
			supabase: db,
			now: () => NOW,
			jev: {
				decide: async (body: any, opts: any) => {
					state.tables.onto_tasks!.push({
						id: 'task-mid',
						project_id: PROJECT,
						title: 'Made mid-run',
						created_at: new Date(NOW.getTime() + 1000).toISOString()
					});
					return jev.decide({ ...body, __options: optionsFromState(body) }, opts);
				}
			} as any
		});
		expect(db.rpc).toHaveBeenCalledWith(
			'add_queue_job',
			expect.objectContaining({ p_dedup_key: `link_filer:${PROJECT}:after:job-1` })
		);
	});

	it('records a filing before writing it, and marks it left if the write is refused', async () => {
		const organizer = await import('@buildos/shared-agent-ops/ontology/auto-organizer.service');
		const apply = vi.mocked(organizer.applyRelationshipMutationPlan);
		apply.mockImplementationOnce(async () => {
			// At write time the decision row already says filed.
			expect(state.tables.link_filing_decisions![0]).toMatchObject({
				outcome: 'filed',
				item_id: 'task-new'
			});
			throw new Error('Relationship containment changed; retry the request');
		});
		const { result } = await run({
			'Write the Dec 15 email': { homeId: 'plan-launch', p: 0.93 }
		});
		expect(result).toMatchObject({ filed: 0, left: 1 });
		expect(state.tables.link_filing_decisions![0]).toMatchObject({ outcome: 'left' });
		expect(state.tables.chat_messages!.some((m) => m.role === 'assistant')).toBe(false);
	});

	it('skips the write unless it is guarded by "this item has no home"', async () => {
		const organizer = await import('@buildos/shared-agent-ops/ontology/auto-organizer.service');
		vi.mocked(organizer.prepareRelationshipMutationPlan).mockImplementationOnce(
			async (request: any) =>
				({
					entity: request.entity,
					parent: request.connections[0],
					// A person placed it between the two reads: merge re-sends their link as expected.
					entityContainment: {
						expectedEdges: [
							{
								src_kind: 'goal',
								src_id: 'goal-1',
								rel: 'has_task',
								dst_kind: 'task',
								dst_id: 'task-new'
							}
						]
					}
				}) as any
		);
		const { result } = await run({
			'Write the Dec 15 email': { homeId: 'plan-launch', p: 0.93 }
		});
		expect(result.filed).toBe(0);
		expect(state.tables.onto_edges!.some((e) => e.dst_id === 'task-new')).toBe(false);
	});

	it('clears the backlog once: older loose items too, no note into the old chat', async () => {
		state.tables.link_filer_projects = [];
		state.tables.onto_project_logs!.push({
			project_id: PROJECT,
			entity_id: 'task-old',
			action: 'created',
			chat_session_id: 'chat-1'
		});
		const { result, jev } = await run({
			'Write the Dec 15 email': { homeId: 'plan-launch', p: 0.93 },
			'Old loose task': { homeId: 'plan-seo', p: 0.95 }
		});
		expect(result).toMatchObject({ backfill: true, filed: 2, remaining: 0 });
		expect(jev.seen[0].state.items.map((i: any) => i.title).sort()).toEqual([
			'Old loose task',
			'Write the Dec 15 email'
		]);
		const note = state.tables.chat_messages!.find((m) => m.role === 'assistant')!;
		expect(note.content).toContain('Write the Dec 15 email');
		expect(note.content).not.toContain('Old loose task');
		expect(state.tables.link_filer_projects![0]).toMatchObject({
			project_id: PROJECT,
			backfill_asked: 2
		});
		expect(state.tables.link_filer_projects![0]!.backfilled_at).toBeTruthy();

		// Done once: the next run is back to recent items only.
		state.tables.onto_tasks!.push({
			id: 'task-older',
			project_id: PROJECT,
			title: 'Another old one',
			created_at: minutesAgo(60 * 24 * 40)
		});
		const next = await run({});
		expect(next.result.outcome).toBe('nothing_to_file');
		expect(next.jev.decide).not.toHaveBeenCalled();
	});

	it('"Sort these for me" (sweep) asks older loose items even after the backlog pass', async () => {
		const { result, jev } = await run(
			{
				'Write the Dec 15 email': { homeId: 'plan-launch', p: 0.93 },
				'Old loose task': { homeId: 'plan-seo', p: 0.95 }
			},
			{ sweep: true }
		);
		expect(jev.seen[0].state.items.map((i: any) => i.title).sort()).toEqual([
			'Old loose task',
			'Write the Dec 15 email'
		]);
		expect(result).toMatchObject({ filed: 2, remaining: 0 });
		// The backlog state is the backfill's own; a sweep leaves it alone.
		expect(state.tables.link_filer_projects![0]!.backfill_asked).toBe(0);
	});

	it('a sweep that runs long keeps sweeping in its next batch', async () => {
		for (let i = 0; i < 70; i += 1) {
			state.tables.onto_tasks!.push({
				id: `bulk-${i}`,
				project_id: PROJECT,
				title: `Bulk ${i}`,
				created_at: minutesAgo(60 * 24 * (20 + i))
			});
		}
		const db = fakeDb();
		const jev = fakeJev({});
		await processLinkFilerJob(job({ sweep: true }), {
			supabase: db,
			now: () => NOW,
			jev: {
				decide: (body: any, opts: any) =>
					jev.decide({ ...body, __options: optionsFromState(body) }, opts)
			} as any
		});
		expect(db.rpc).toHaveBeenCalledWith(
			'add_queue_job',
			expect.objectContaining({
				p_metadata: expect.objectContaining({ sweep: true }),
				p_dedup_key: `link_filer:${PROJECT}:after:job-1`
			})
		);
	});

	it('a big backlog goes in batches: the next one is queued and the pass is not marked done', async () => {
		state.tables.link_filer_projects = [];
		for (let i = 0; i < 70; i += 1) {
			state.tables.onto_tasks!.push({
				id: `bulk-${i}`,
				project_id: PROJECT,
				title: `Bulk ${i}`,
				created_at: minutesAgo(60 * 24 * (20 + i))
			});
		}
		const db = fakeDb();
		const jev = fakeJev({});
		const result = await processLinkFilerJob(job(), {
			supabase: db,
			now: () => NOW,
			jev: {
				decide: (body: any, opts: any) =>
					jev.decide({ ...body, __options: optionsFromState(body) }, opts)
			} as any
		});
		expect(result).toMatchObject({ backfill: true, asked: 60, remaining: 12 });
		expect(db.rpc).toHaveBeenCalledWith(
			'add_queue_job',
			expect.objectContaining({ p_dedup_key: `link_filer:${PROJECT}:after:job-1` })
		);
		expect(state.tables.link_filer_projects).toHaveLength(0);
	});

	it('waits while the chat that made the item is still running', async () => {
		state.tables.chat_turn_runs!.push({
			id: 'turn-1',
			session_id: 'chat-1',
			status: 'running'
		});
		const db = fakeDb();
		const result = await processLinkFilerJob(job(), {
			supabase: db,
			now: () => NOW,
			jev: fakeJev({}) as any
		});
		expect(result.outcome).toBe('deferred');
		expect(db.rpc).toHaveBeenCalledWith(
			'add_queue_job',
			expect.objectContaining({
				p_job_type: 'link_filer',
				// Not the running job's own key: the queue would swallow it.
				p_dedup_key: `link_filer:${PROJECT}:after:job-1`
			})
		);
	});

	it('is on for an owner with no flag row at all (on for everyone)', async () => {
		state.tables.feature_flags = [];
		const { result } = await run({
			'Write the Dec 15 email': { homeId: 'plan-launch', p: 0.93 }
		});
		expect(result).toMatchObject({ outcome: 'filed', filed: 1 });
	});

	it('never touches a public example project', async () => {
		state.tables.onto_projects![0]!.is_public = true;
		const jev = fakeJev({});
		const result = await processLinkFilerJob(job(), {
			supabase: fakeDb(),
			now: () => NOW,
			jev: jev as any
		});
		expect(result).toMatchObject({ outcome: 'skipped', reason: 'public example' });
		expect(jev.decide).not.toHaveBeenCalled();
	});

	it('does nothing when the owner switched it off', async () => {
		state.tables.feature_flags![0]!.enabled = false;
		const jev = fakeJev({});
		const result = await processLinkFilerJob(job(), {
			supabase: fakeDb(),
			now: () => NOW,
			jev: jev as any
		});
		expect(result).toMatchObject({ outcome: 'skipped', reason: 'switched off' });
		expect(jev.decide).not.toHaveBeenCalled();
	});

	it('leaves a task loose when the model says nothing fits', async () => {
		const { result } = await run({ 'Write the Dec 15 email': { homeId: null, p: 0.85 } });
		expect(result).toMatchObject({ left: 1, filed: 0 });
		expect(state.tables.link_filing_decisions![0]).toMatchObject({ outcome: 'left' });
		expect(state.tables.chat_messages!.some((m) => m.role === 'assistant')).toBe(false);
	});
});
