// packages/shared-agent-ops/src/knowledge/tidy-store.test.ts
//
// Applying and undoing a tidy-up batch (tasker 174). The undo functions themselves are proven
// against a real database by supabase/tests/knowledge_merge_undo.check.sql; these pin the order
// of work, what is remembered for Undo, and what happens when a step is refused or the undo
// pieces are not in the database yet.
import { describe, expect, it, vi } from 'vitest';
import {
	TidyStoreError,
	applyTidy,
	readTidyGraphRows,
	readTidyRecordInfo,
	undoTidy,
	type TidyStoreLike
} from './tidy-store';
import type { TidyApplyInput } from './tidy';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USER = id(900);
const USMC = id(1);
const MARINE_CORPS = id(2);
const SOI = id(3);
const SEVENTH = id(4);
const BATTALION = id(5);
const RECON = id(6);
const BATCH = id(700);

interface Query {
	table: string;
	op: 'select' | 'insert' | 'update';
	payload?: any;
	filters: Record<string, any>;
	range?: [number, number];
}
type Answer = { data: any; error: any };

/** A stand-in for the database: every query is answered by `answer`, every function by `rpc`. */
function fakeDb(handlers: {
	answer: (q: Query) => Answer;
	rpc?: (fn: string, args: any) => Answer;
}) {
	const queries: Query[] = [];
	const from = (table: string) => {
		const q: Query = { table, op: 'select', filters: {} };
		queries.push(q);
		const run = () => Promise.resolve(handlers.answer(q));
		const api: any = {
			select: () => api,
			insert: (payload: any) => ((q.op = 'insert'), (q.payload = payload), api),
			update: (payload: any) => ((q.op = 'update'), (q.payload = payload), api),
			eq: (key: string, value: any) => ((q.filters[key] = value), api),
			in: (key: string, value: any) => ((q.filters[key] = value), api),
			gte: () => api,
			is: () => api,
			order: () => api,
			limit: () => api,
			range: (a: number, b: number) => ((q.range = [a, b]), api),
			single: run,
			maybeSingle: run,
			then: (resolve: any, reject: any) => run().then(resolve, reject)
		};
		return api;
	};
	const rpc = vi.fn(async (fn: string, args: any) =>
		handlers.rpc ? handlers.rpc(fn, args) : { data: null, error: { code: 'PGRST202' } }
	);
	return { db: { from, rpc }, queries, rpc };
}

const ENTRIES = [
	{ id: USMC, name: 'USMC', kind: 'org', status: 'active' },
	{ id: MARINE_CORPS, name: 'Marine Corps', kind: 'org', status: 'active' },
	{ id: SOI, name: 'SOI', kind: 'org', status: 'active' },
	{ id: SEVENTH, name: '7th Marines', kind: 'org', status: 'active' },
	{ id: BATTALION, name: 'Battalion', kind: 'org', status: 'active' },
	{ id: RECON, name: 'Recon', kind: 'org', status: 'active' }
];

function world(options: { batches?: boolean; undoable?: boolean; refuseFiling?: string } = {}) {
	const partOf: Array<{
		id: string;
		entity_id: string;
		object_entity_id: string;
		status: string;
	}> = [
		// Recon is already filed under USMC; SOI was filed under USMC once and retracted.
		{ id: id(301), entity_id: RECON, object_entity_id: USMC, status: 'active' },
		{ id: id(302), entity_id: SOI, object_entity_id: USMC, status: 'retracted' }
	];
	const saved: { actions?: any; undone_at?: string } = {};
	const log: string[] = [];
	const { db, queries, rpc } = fakeDb({
		answer(q) {
			if (q.table === 'knowledge_entities')
				return {
					data: ENTRIES.filter((row) => (q.filters.id as string[]).includes(row.id)),
					error: null
				};
			if (q.table === 'knowledge_facts')
				return {
					data: partOf.filter((row) =>
						(q.filters.entity_id as string[]).includes(row.entity_id)
					),
					error: null
				};
			if (q.table === 'knowledge_tidy_batches') {
				if (options.batches === false)
					// What a signed-in client really gets for a missing table: an error with no code.
					return { data: null, error: {} };
				if (q.op === 'insert') return { data: { id: BATCH }, error: null };
				if (q.op === 'update') {
					Object.assign(saved, q.payload);
					return { data: null, error: null };
				}
				return {
					data: {
						id: BATCH,
						actions: saved.actions,
						created_at: '2026-12-03T00:00:00Z',
						undone_at: saved.undone_at ?? null
					},
					error: null
				};
			}
			throw new Error(`unexpected table ${q.table}`);
		},
		rpc(fn, args) {
			log.push(`${fn}:${args.p_merge ?? args.p_undo}`);
			if (fn === 'knowledge_merge_entities_undoable')
				return options.undoable === false
					? { data: null, error: { code: 'PGRST202', message: 'no function' } }
					: {
							data: { kept: args.p_keep, merged: args.p_merge, undo_id: id(800) },
							error: null
						};
			return { data: { ok: true }, error: null };
		}
	});
	const store: TidyStoreLike = {
		record: vi.fn(async (batch) => {
			const fact = batch.facts[0]!;
			log.push(`file:${fact.subject}>${fact.object}`);
			if (fact.subject === options.refuseFiling)
				return { problems: [{ message: 'One of these already sits under the other.' }] };
			const old = partOf.find(
				(row) => row.entity_id === fact.subject && row.object_entity_id === fact.object
			);
			if (old) old.status = 'active';
			else
				partOf.push({
					id: id(400 + partOf.length),
					entity_id: fact.subject,
					object_entity_id: fact.object,
					status: 'active'
				});
			return { problems: [] };
		}),
		merge: vi.fn(async (keep, merge) => (log.push(`plain-merge:${merge}`), { kept: keep })),
		updateEntity: vi.fn(async (entryId, patch, opts) => {
			log.push(
				`rename:${entryId}=${patch.name}${opts?.keepOldName === false ? ' (no alias)' : ''}`
			);
			return { alias_fact_id: opts?.keepOldName === false ? null : id(500) };
		}),
		removeEntries: vi.fn(async (ids) => (log.push(`hide:${ids.join(',')}`), ids)),
		restoreEntries: vi.fn(async (ids) => (log.push(`restore:${ids.join(',')}`), ids)),
		deleteFact: vi.fn(async (factId) => void log.push(`delete-fact:${factId}`)),
		setFactStatus: vi.fn(
			async (factId, status) => void log.push(`fact-status:${factId}=${status}`)
		)
	};
	return { deps: { db, store, userId: USER }, saved, log, queries, rpc, store };
}

const INPUT: TidyApplyInput = {
	entity_id: USMC,
	merges: [{ keep_id: USMC, ids: [MARINE_CORPS], name: 'Marine Corps' }],
	file: [
		{ id: SOI, parent_id: MARINE_CORPS }, // its parent is merged away: it lands under USMC
		{ id: SEVENTH, parent_id: USMC },
		{ id: RECON, parent_id: USMC } // already there
	],
	rename: [{ id: SOI, name: 'School of Infantry (SOI)' }],
	hide: [BATTALION]
};

describe('applyTidy', () => {
	it('merges first, names the merged card, files under the survivor, renames, hides, and remembers it all', async () => {
		const w = world();
		const result = await applyTidy(w.deps, INPUT);
		expect(w.log).toEqual([
			`knowledge_merge_entities_undoable:${MARINE_CORPS}`,
			`rename:${USMC}=Marine Corps`,
			`file:${SOI}>${USMC}`,
			`file:${SEVENTH}>${USMC}`,
			`rename:${SOI}=School of Infantry (SOI)`,
			`hide:${BATTALION}`
		]);
		expect(w.rpc).toHaveBeenCalledWith('knowledge_merge_entities_undoable', {
			p_keep: USMC,
			p_merge: MARINE_CORPS,
			p_viewer: USER,
			p_batch: BATCH
		});
		expect(result).toEqual({
			batch_id: BATCH,
			undoable: true,
			merged: 1,
			filed: 2,
			renamed: 2,
			hidden: 1,
			kept_ids: [USMC],
			merged_ids: [MARINE_CORPS],
			problems: []
		});
		expect(w.saved.actions.merges).toEqual([
			{ keep_id: USMC, merged_id: MARINE_CORPS, undo_id: id(800) }
		]);
		// SOI's old retracted link was brought back, so Undo retracts it again; the 7th Marines
		// link is new, so Undo deletes it.
		expect(w.saved.actions.filings).toEqual([
			{ id: SOI, parent_id: USMC, fact_id: id(302), prior_status: 'retracted' },
			{ id: SEVENTH, parent_id: USMC, fact_id: expect.any(String), prior_status: null }
		]);
		expect(w.saved.actions.renames.map((r: any) => [r.from, r.to, r.alias_fact_id])).toEqual([
			['USMC', 'Marine Corps', id(500)],
			['SOI', 'School of Infantry (SOI)', id(500)]
		]);
		expect(w.saved.actions.hidden).toEqual([BATTALION]);
	});

	it('still applies through the plain merge when the undo pieces are not in the database', async () => {
		for (const options of [{ undoable: false }, { batches: false }]) {
			const w = world(options);
			const result = await applyTidy(w.deps, INPUT);
			expect(w.log).toContain(`plain-merge:${MARINE_CORPS}`);
			expect(result).toMatchObject({
				batch_id: null,
				undoable: false,
				merged: 1,
				filed: 2,
				problems: []
			});
		}
	});

	it('reports a refused filing and carries on with the rest', async () => {
		const w = world({ refuseFiling: SEVENTH });
		const result = await applyTidy(w.deps, INPUT);
		expect(result.filed).toBe(1);
		expect(result.hidden).toBe(1);
		expect(result.problems).toEqual([
			'"7th Marines" was not filed under "USMC": One of these already sits under the other.'
		]);
	});

	it("refuses the whole batch when an entry is not one of the owner's active organizations", async () => {
		const w = world();
		await expect(applyTidy(w.deps, { ...INPUT, hide: [id(999)] })).rejects.toMatchObject({
			code: 'INVALID'
		});
		expect(w.log).toEqual([]);
	});
});

describe('undoTidy', () => {
	it('puts everything back in reverse: hides, names, filings, then merges', async () => {
		const w = world();
		await applyTidy(w.deps, INPUT);
		w.log.length = 0;
		const result = await undoTidy(w.deps, BATCH);
		expect(w.log).toEqual([
			`restore:${BATTALION}`,
			`delete-fact:${id(500)}`,
			`rename:${SOI}=SOI (no alias)`,
			`delete-fact:${id(500)}`,
			`rename:${USMC}=USMC (no alias)`,
			expect.stringMatching(/^delete-fact:/),
			`fact-status:${id(302)}=retracted`,
			`knowledge_undo_merge:${id(800)}`
		]);
		expect(result).toEqual({
			undone: true,
			unmerged: 1,
			unfiled: 2,
			renamed_back: 2,
			restored: 1,
			problems: []
		});
		expect(w.saved.undone_at).toBeTruthy();
		await expect(undoTidy(w.deps, BATCH)).rejects.toMatchObject({ code: 'INVALID' });
	});

	it('says so in plain words when a merge cannot be put back', async () => {
		const w = world();
		await applyTidy(w.deps, INPUT);
		w.rpc.mockImplementation(async () => ({
			data: null,
			error: { code: 'KUNDO', message: 'The entry that was kept has since been hidden.' }
		}));
		const result = await undoTidy(w.deps, BATCH);
		expect(result.unmerged).toBe(0);
		expect(result.problems).toEqual(['The entry that was kept has since been hidden.']);
	});

	it('is not available before the batch table exists', async () => {
		const w = world({ batches: false });
		await expect(undoTidy(w.deps, BATCH)).rejects.toBeInstanceOf(TidyStoreError);
	});
});

describe('readTidyGraphRows', () => {
	it('reads past one page', async () => {
		const page = (from: number) =>
			Array.from({ length: from === 0 ? 1000 : 3 }, (_, i) => ({
				id: id(from + i),
				name: `Org ${from + i}`
			}));
		const { db } = fakeDb({
			answer: (q) => ({
				data: q.table === 'knowledge_entities' ? page(q.range![0]) : [],
				error: null
			})
		});
		const rows = await readTidyGraphRows(db, USER);
		expect(rows.orgs).toHaveLength(1003);
		expect(rows.facts).toEqual([]);
	});
});

describe('readTidyRecordInfo', () => {
	it('names each task, document and project with its project, and skips what it cannot read', async () => {
		const TASK = id(60);
		const DOC = id(61);
		const PROJECT = id(62);
		const GONE = id(63);
		const { db, queries } = fakeDb({
			answer: (q) => {
				if (q.table === 'onto_tasks')
					return {
						data: [
							{
								id: TASK,
								title: 'Shoot footage for every course page',
								project_id: PROJECT
							}
						],
						error: null
					};
				if (q.table === 'onto_documents')
					return {
						data: [{ id: DOC, title: 'Class schedule', project_id: null }],
						error: null
					};
				if (q.table === 'onto_projects')
					return { data: [{ id: PROJECT, name: 'The Cadre' }], error: null };
				return { data: [], error: null };
			}
		});
		const info = await readTidyRecordInfo(db, [
			`task:${TASK}`,
			`document:${DOC}`,
			`task:${GONE}`,
			`chat_session:${id(64)}`
		]);
		expect([...info.entries()]).toEqual([
			[
				`task:${TASK}`,
				{ kind: 'task', title: 'Shoot footage for every course page', project: 'The Cadre' }
			],
			[`document:${DOC}`, { kind: 'document', title: 'Class schedule', project: null }]
		]);
		// No goals asked for, so no goal read; chats are never read.
		expect(queries.map((q) => q.table).sort()).toEqual([
			'onto_documents',
			'onto_projects',
			'onto_tasks'
		]);
	});
});
