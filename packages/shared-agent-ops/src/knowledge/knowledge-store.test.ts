// packages/shared-agent-ops/src/knowledge/knowledge-store.test.ts
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseContactFile, planContactImport, planContactImportWithRefs } from './contacts-import';
import {
	KNOWLEDGE_FOCUS_GUIDANCE,
	loadKnowledgeFocusBrief,
	renderKnowledgeFocusBlock,
	renderKnowledgeFocusBrief
} from './focus-brief';
import { KnowledgeStore } from './knowledge-store';
import { foldOrgName, normalizeKnowledgeName } from './normalize';

// ---------------------------------------------------------------------------
// A small in-memory stand-in for the PostgREST client: enough of the query builder for
// KnowledgeStore, with the generated columns and unique indexes the store relies on. It
// behaves like the service-role client (no RLS), so the store's own filtering is what's tested.

type Row = Record<string, any>;

const UNIQUE: Record<string, (row: Row) => string | null> = {
	knowledge_name_mentions: (r) =>
		[r.owner_user_id, r.record_kind, r.record_id, r.kind, r.normalized_name].join('|'),
	knowledge_facts: (r) => `${r.dedupe_key}|${r.scope}|${r.owner_user_id}`,
	knowledge_entity_keys: (r) => `${r.key_type}|${r.key_value}|${r.scope}|${r.owner_user_id}`,
	knowledge_entities: (r) => (r.is_self ? `self|${r.owner_user_id}` : r.id),
	knowledge_fact_sources: (r) => `${r.fact_id}|${r.source_id}`,
	knowledge_record_links: (r) =>
		`${r.entity_id}|${r.owner_user_id}|${r.record_kind}|${r.record_id}`,
	knowledge_merge_candidates: (r) =>
		`${r.owner_user_id}|${[r.entity_a, r.entity_b].sort().join('|')}`
};

function withGenerated(table: string, row: Row): Row {
	const now = new Date().toISOString();
	const out: Row = { id: randomUUID(), created_at: now, updated_at: now, ...row };
	if (table === 'knowledge_entities') {
		out.status ??= 'active';
		out.is_self ??= false;
		out.summary ??= null;
		out.image_url ??= null;
		out.merged_into_id ??= null;
		out.owner_user_id ??= null;
		out.normalized_name = normalizeKnowledgeName(out.name);
		out.normalized_org_name = out.kind === 'org' ? foldOrgName(out.name) : null;
		out.run_id ??= null;
	}
	if (table === 'knowledge_facts') {
		out.status ??= 'active';
		out.qualifiers ??= {};
		out.confidence ??= 0.8;
		out.observed_at ??= now;
		out.object_entity_id ??= null;
		out.value_text ??= null;
		out.run_id ??= null;
		out.dedupe_key = `${out.entity_id}|${out.predicate}|${out.object_entity_id ?? String(out.value_text).trim().toLowerCase()}`;
	}
	if (table === 'knowledge_sources') out.captured_at ??= now;
	if (table === 'knowledge_merge_candidates' || table === 'knowledge_name_mentions')
		out.status ??= 'pending';
	return out;
}

/**
 * The database's "part of" loop guard (20261203020100_knowledge_org_tree.sql), enough of it for
 * the store's handling: a link whose parent already sits under its child is refused.
 */
function closesPartOfLoop(facts: Row[], row: Row): boolean {
	if (row.predicate !== 'part_of' || !row.object_entity_id) return false;
	const live = (f: Row) =>
		f.predicate === 'part_of' &&
		f.id !== row.id &&
		['active', 'suggested', 'disputed'].includes(f.status ?? 'active');
	const seen = new Set<string>();
	const frontier: string[] = [row.object_entity_id];
	while (frontier.length) {
		const at = frontier.pop()!;
		if (at === row.entity_id) return true;
		if (seen.has(at)) continue;
		seen.add(at);
		for (const f of facts) if (live(f) && f.entity_id === at) frontier.push(f.object_entity_id);
	}
	return false;
}

class FakeDb {
	tables = new Map<string, Row[]>();
	/**
	 * PostgreSQL may return rows that tie on the sort keys in a different order on every query.
	 * When set, each ordered read flips its tied rows, so paging on a non-unique key shows up.
	 */
	unstableTies = false;
	reads = 0;
	rows(table: string): Row[] {
		if (!this.tables.has(table)) this.tables.set(table, []);
		return this.tables.get(table)!;
	}
	from(table: string) {
		return new FakeQuery(this, table);
	}
	async rpc(fn: string, args: Row) {
		if (fn === 'knowledge_reject_merge') {
			const candidate = this.rows('knowledge_merge_candidates').find(
				(c) => c.id === args.p_candidate
			);
			const ids: string[] = (
				candidate ? [candidate.entity_a, candidate.entity_b] : args.p_ids
			)
				.slice()
				.sort();
			for (const [i, a] of ids.entries())
				for (const b of ids.slice(i + 1)) {
					const row = this.rows('knowledge_merge_candidates').find(
						(c) =>
							c.entity_a === a &&
							c.entity_b === b &&
							c.owner_user_id === args.p_viewer
					);
					if (row) row.status = 'rejected';
					else
						await this.from('knowledge_merge_candidates').insert({
							entity_a: a,
							entity_b: b,
							owner_user_id: args.p_viewer,
							status: 'rejected'
						});
				}
			return { data: null, error: null };
		}
		if (fn === 'knowledge_search') {
			const viewer = args.p_viewer;
			const term = normalizeKnowledgeName(args.p_query);
			const visible = (r: Row) => r.scope === 'public' || r.owner_user_id === viewer;
			const hits = new Map<string, number>();
			for (const e of this.rows('knowledge_entities')) {
				if (visible(e) && e.status === 'active' && e.normalized_name.includes(term)) {
					hits.set(e.id, e.normalized_name === term ? 1 : 0.7);
				}
			}
			for (const f of this.rows('knowledge_facts')) {
				if (
					visible(f) &&
					['alias', 'email'].includes(f.predicate) &&
					String(f.value_text).toLowerCase().includes(term)
				) {
					hits.set(f.entity_id, Math.max(hits.get(f.entity_id) ?? 0, 0.7));
				}
			}
			const data = [...hits]
				.map(([id, score]) => ({
					e: this.rows('knowledge_entities').find((x) => x.id === id)!,
					score
				}))
				.filter(
					({ e }) => e && visible(e) && (!args.p_kinds || args.p_kinds.includes(e.kind))
				)
				.sort((a, b) => b.score - a.score)
				.map(({ e, score }) => ({
					entity_id: e.id,
					kind: e.kind,
					name: e.name,
					summary: e.summary,
					scope: e.scope,
					is_self: e.is_self,
					matched_on: 'name',
					score
				}));
			return { data, error: null };
		}
		if (fn === 'knowledge_merge_entities') {
			// The parts of public.knowledge_merge_entities these tests read.
			if (args.p_keep === args.p_merge)
				return {
					data: null,
					error: { code: '22023', message: 'Expected two different entities' }
				};
			const merge = this.rows('knowledge_entities').find(
				(e) =>
					e.id === args.p_merge &&
					e.owner_user_id === args.p_viewer &&
					e.scope === 'private' &&
					e.status !== 'merged'
			);
			if (!merge || merge.is_self)
				return {
					data: null,
					error: { code: '42501', message: 'You can only merge away your own entities' }
				};
			const keep = this.rows('knowledge_entities').find(
				(e) =>
					e.id === args.p_keep &&
					e.status === 'active' &&
					(e.scope === 'public' || e.owner_user_id === args.p_viewer)
			);
			if (!keep)
				return {
					data: null,
					error: { code: '42501', message: 'Entity to keep not found' }
				};
			if (keep.kind !== merge.kind)
				return {
					data: null,
					error: { code: '22023', message: 'Only entities of the same kind can merge' }
				};
			for (const table of ['knowledge_record_links', 'knowledge_mentions', 'knowledge_facts'])
				for (const r of this.rows(table))
					if (r.entity_id === args.p_merge) r.entity_id = args.p_keep;
			merge.status = 'merged';
			merge.merged_into_id = args.p_keep;
			return { data: { kept: args.p_keep, merged: args.p_merge }, error: null };
		}
		if (fn === 'knowledge_list') {
			// Mirrors public.knowledge_list (20261117010000).
			const viewer = args.p_viewer;
			const live = (s: string) => ['active', 'suggested', 'disputed'].includes(s);
			const self = this.rows('knowledge_entities').find(
				(e) => e.owner_user_id === viewer && e.is_self
			);
			const objects = (predicate: string) =>
				new Set(
					this.rows('knowledge_facts')
						.filter(
							(f) =>
								self &&
								f.entity_id === self.id &&
								f.predicate === predicate &&
								f.owner_user_id === viewer &&
								live(f.status)
						)
						.map((f) => f.object_entity_id)
				);
			const known = objects('knows');
			const owned = objects('owns');
			const touched = new Set(
				this.rows('knowledge_facts')
					.filter((f) => f.owner_user_id === viewer)
					.flatMap((f) => [f.entity_id, f.object_entity_id].filter(Boolean))
			);
			let matched: Set<string> | null = null;
			if (args.p_query) {
				const hits = await this.rpc('knowledge_search', {
					p_query: args.p_query,
					p_viewer: viewer
				});
				matched = new Set((hits.data as Row[]).map((h) => h.entity_id));
			}
			const pool = this.rows('knowledge_entities').filter(
				(e) =>
					e.status === 'active' &&
					!e.is_self &&
					(e.owner_user_id === viewer || (e.scope === 'public' && touched.has(e.id))) &&
					(args.p_filter !== 'known' || known.has(e.id)) &&
					(args.p_filter !== 'owned' || owned.has(e.id)) &&
					(!matched || matched.has(e.id))
			);
			const filtered = pool.filter((e) => !args.p_kinds || args.p_kinds.includes(e.kind));
			const counts: Record<string, number> = {};
			for (const e of pool) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
			return {
				data: {
					entities: filtered
						.slice(args.p_offset, args.p_offset + args.p_limit)
						.map((e) => ({
							id: e.id,
							kind: e.kind,
							name: e.name,
							summary: e.summary,
							scope: e.scope,
							is_self: false,
							image_url: e.image_url,
							updated_at: e.updated_at
						})),
					total: filtered.length,
					counts,
					known_count: [...known].filter((id) =>
						this.rows('knowledge_entities').some(
							(e) => e.id === id && e.status === 'active'
						)
					).length
				},
				error: null
			};
		}
		return { data: null, error: { message: `rpc ${fn} not faked` } };
	}
}

class FakeQuery implements PromiseLike<{ data: any; error: any }> {
	private op: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select';
	private filters: Array<(r: Row) => boolean> = [];
	private payload: Row[] = [];
	private patch: Row = {};
	private mode: 'many' | 'single' | 'maybe' = 'many';
	private orderBy: Array<{ col: string; asc: boolean }> = [];
	private from_ = 0;
	private to_ = Infinity;
	private ignoreDuplicates = false;
	private embedSource = false;

	constructor(
		private db: FakeDb,
		private table: string
	) {}

	select(cols?: string) {
		if (this.op === 'select') this.op = 'select';
		if (cols?.includes('source:knowledge_sources')) this.embedSource = true;
		return this;
	}
	insert(rows: Row | Row[]) {
		this.op = 'insert';
		this.payload = Array.isArray(rows) ? rows : [rows];
		return this;
	}
	upsert(rows: Row | Row[], opts?: { ignoreDuplicates?: boolean }) {
		this.op = 'upsert';
		this.payload = Array.isArray(rows) ? rows : [rows];
		this.ignoreDuplicates = Boolean(opts?.ignoreDuplicates);
		return this;
	}
	update(patch: Row) {
		this.op = 'update';
		this.patch = patch;
		return this;
	}
	delete() {
		this.op = 'delete';
		return this;
	}
	eq(col: string, value: unknown) {
		this.filters.push((r) => r[col] === value);
		return this;
	}
	neq(col: string, value: unknown) {
		this.filters.push((r) => r[col] !== value);
		return this;
	}
	in(col: string, values: unknown[]) {
		this.filters.push((r) => values.includes(r[col]));
		return this;
	}
	is(col: string, value: unknown) {
		this.filters.push((r) => (r[col] ?? null) === value);
		return this;
	}
	/** `like` with a trailing % only (a prefix match), which is all the store uses. */
	like(col: string, pattern: string) {
		const prefix = pattern.replace(/%$/, '');
		this.filters.push((r) => String(r[col] ?? '').startsWith(prefix));
		return this;
	}
	/** `.not(col, 'is', null)` only. */
	not(col: string, _op: 'is', value: null) {
		this.filters.push((r) => (r[col] ?? null) !== value);
		return this;
	}
	or(expr: string) {
		// `col.eq.value` pairs, or `col.ilike."%phrase%"` (a quoted, case-insensitive contains).
		const tests = expr.split(/,(?=[a-z_]+\.(?:eq|ilike)\.)/).map((part) => {
			const like = /^([a-z_]+)\.ilike\."%(.*)%"$/.exec(part);
			if (like) {
				const needle = like[2]!.toLowerCase();
				return (r: Row) =>
					String(r[like[1]!] ?? '')
						.toLowerCase()
						.includes(needle);
			}
			const [col, value] = part.split('.eq.');
			return (r: Row) => String(r[col!]) === value;
		});
		this.filters.push((r) => tests.some((test) => test(r)));
		return this;
	}
	order(col: string, opts?: { ascending?: boolean }) {
		this.orderBy.push({ col, asc: opts?.ascending ?? true });
		return this;
	}
	range(from: number, to: number) {
		this.from_ = from;
		this.to_ = to;
		return this;
	}
	limit(n: number) {
		this.to_ = this.from_ + n - 1;
		return this;
	}
	single() {
		this.mode = 'single';
		return this;
	}
	maybeSingle() {
		this.mode = 'maybe';
		return this;
	}

	then<A, B>(
		ok?: ((v: { data: any; error: any }) => A) | null,
		fail?: ((e: unknown) => B) | null
	) {
		return Promise.resolve(this.run()).then(ok, fail);
	}

	private run(): { data: any; error: any } {
		const all = this.db.rows(this.table);
		const match = (r: Row) => this.filters.every((f) => f(r));
		if (this.op === 'insert' || this.op === 'upsert') {
			const key = UNIQUE[this.table];
			const prepared = this.payload.map((r) => withGenerated(this.table, r));
			const taken = new Set(all.map((r) => key?.(r)).filter(Boolean));
			const accepted: Row[] = [];
			for (const row of prepared) {
				const k = key?.(row);
				if (k && taken.has(k)) {
					if (this.op === 'upsert' && this.ignoreDuplicates) continue;
					if (this.op === 'upsert') {
						// ON CONFLICT DO UPDATE: the given columns win, the rest stay.
						const existing = all.find((r) => key?.(r) === k)!;
						const given = (Array.isArray(this.payload) ? this.payload : [this.payload])[
							prepared.indexOf(row)
						]!;
						Object.assign(existing, given);
						accepted.push(existing);
						continue;
					}
					return { data: null, error: { code: '23505', message: 'duplicate key' } };
				}
				if (
					this.table === 'knowledge_facts' &&
					closesPartOfLoop([...all, ...accepted], row)
				)
					return {
						data: null,
						error: { code: 'KLOOP', message: 'That would make an entry part of itself' }
					};
				if (k) taken.add(k);
				accepted.push(row);
			}
			all.push(...accepted);
			return this.shape(accepted);
		}
		if (this.op === 'update') {
			const hit = all.filter(match);
			for (const r of hit) {
				Object.assign(r, this.patch);
				if (this.table === 'knowledge_entities' && this.patch.name) {
					r.normalized_name = normalizeKnowledgeName(r.name);
					r.normalized_org_name = r.kind === 'org' ? foldOrgName(r.name) : null;
				}
			}
			return this.shape(hit);
		}
		if (this.op === 'delete') {
			const hit = all.filter(match);
			this.db.tables.set(
				this.table,
				all.filter((r) => !hit.includes(r))
			);
			return this.shape(hit);
		}
		let rows = all.filter(match);
		if (this.orderBy.length) {
			const compare = (a: Row, b: Row) => {
				for (const { col, asc } of this.orderBy) {
					const order = (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (asc ? 1 : -1);
					if (order) return order;
				}
				return 0;
			};
			// Every other read sees tied rows the other way round.
			const flip = this.db.unstableTies && this.db.reads++ % 2 === 1;
			rows = (flip ? [...rows].reverse() : [...rows]).sort(compare);
		}
		rows = rows.slice(this.from_, this.to_ === Infinity ? undefined : this.to_ + 1);
		if (this.embedSource) {
			rows = rows.map((r) => ({
				...r,
				source: this.db.rows('knowledge_sources').find((s) => s.id === r.source_id) ?? null
			}));
		}
		return this.shape(rows.map((r) => ({ ...r })));
	}

	private shape(rows: Row[]) {
		if (this.mode === 'single') {
			return rows.length === 1
				? { data: rows[0], error: null }
				: { data: null, error: { code: 'PGRST116', message: 'not single' } };
		}
		if (this.mode === 'maybe') return { data: rows[0] ?? null, error: null };
		return { data: rows, error: null };
	}
}

// ---------------------------------------------------------------------------

const LINKEDIN = `First Name,Last Name,URL,Email Address,Company,Position,Connected On
Maya,Chen,https://www.linkedin.com/in/maya-chen,,Palantir,Deployment Strategist,03 Feb 2025
Sam,Rivera,https://www.linkedin.com/in/sam-rivera,sam@palantir.example,Palantir,Engineer,16 Nov 2026
Craig,,https://www.linkedin.com/in/craig-x,,Craig's Equipment,Owner,01 Jan 2024
`;

function setup() {
	const db = new FakeDb();
	const alice = randomUUID();
	const bob = randomUUID();
	db.rows('users').push({ id: alice, name: 'Alice Wayne' }, { id: bob, name: 'Bob' });
	return {
		db,
		alice,
		bob,
		store: new KnowledgeStore(db, alice),
		bobStore: new KnowledgeStore(db, bob)
	};
}

async function importLinkedIn(store: KnowledgeStore) {
	const parsed = parseContactFile('Connections.csv', LINKEDIN)!;
	const batch = planContactImport(parsed.contacts, { format: parsed.format, sourceRef: 'file' });
	batch.sources = [{ ref: 'file', type: 'import', title: 'Connections.csv' }];
	return store.record(batch, { via: 'import' });
}

describe('KnowledgeStore.record', () => {
	it('imports contacts as private people the user knows, with one org per company', async () => {
		const { db, alice, store } = setup();
		const receipt = await importLinkedIn(store);
		expect(receipt.problems).toEqual([]);
		const entities = db.rows('knowledge_entities');
		expect(entities.every((e) => e.scope === 'private' && e.owner_user_id === alice)).toBe(
			true
		);
		expect(entities.find((e) => e.is_self)?.name).toBe('Alice Wayne');
		expect(
			entities
				.filter((e) => e.kind === 'org')
				.map((e) => e.name)
				.sort()
		).toEqual(["Craig's Equipment", 'Palantir']);
		const knows = db.rows('knowledge_facts').filter((f) => f.predicate === 'knows');
		expect(knows).toHaveLength(3);
		expect(db.rows('knowledge_fact_sources').length).toBeGreaterThan(0);
		// LinkedIn and email identify people; an email value also became a key.
		const keyTypes = db
			.rows('knowledge_entity_keys')
			.map((k) => `${k.key_type}:${k.key_value}`);
		expect(keyTypes).toContain('linkedin:in/sam-rivera');
		expect(keyTypes).toContain('email:sam@palantir.example');
		expect(entities.find((e) => e.name === 'Sam Rivera')?.summary).toBe('Engineer at Palantir');
	});

	it('lands a re-import on the same people and facts', async () => {
		const { db, store } = setup();
		await importLinkedIn(store);
		const before = db.rows('knowledge_entities').length;
		const factsBefore = db.rows('knowledge_facts').length;
		const receipt = await importLinkedIn(store);
		expect(db.rows('knowledge_entities').length).toBe(before);
		expect(db.rows('knowledge_facts').length).toBe(factsBefore);
		expect(receipt.facts.added).toBe(0);
		expect(
			receipt.entities.filter((e) => e.ref !== 'self').every((e) => e.matched !== 'created')
		).toBe(true);
	});

	it('reuses a full-name person but only suggests a merge for a single-word name', async () => {
		const { db, store } = setup();
		await importLinkedIn(store);
		const receipt = await store.record(
			{
				entities: [
					{ ref: 'sam', kind: 'person', name: 'sam rivera' },
					{ ref: 'craig', kind: 'person', name: 'Craig' }
				],
				facts: [{ subject: 'sam', predicate: 'phone', value: '410-555-0101' }]
			},
			{ via: 'chat' }
		);
		expect(receipt.entities.find((e) => e.ref === 'sam')?.matched).toBe('name');
		expect(receipt.entities.find((e) => e.ref === 'craig')?.matched).toBe('created');
		expect(receipt.merge_candidates).toBe(1);
		expect(
			db.rows('knowledge_entities').filter((e) => e.normalized_name === 'craig')
		).toHaveLength(2);
		const phone = db.rows('knowledge_facts').find((f) => f.predicate === 'phone');
		expect(phone?.value_text).toBe('+14105550101');
		expect(phone?.identity_keys).toContainEqual({ type: 'phone', value: '+14105550101' });
	});

	it('never lets enrichment overwrite a single-valued fact the user recorded', async () => {
		const { db, store } = setup();
		const first = await store.record(
			{
				entities: [{ ref: 'acme', kind: 'org', name: 'Acme' }],
				facts: [{ subject: 'acme', predicate: 'homepage', value: 'acme.example' }]
			},
			{ via: 'manual' }
		);
		const acmeId = first.entities[0]!.id;
		const enriched = await store.record(
			{
				entities: [],
				facts: [
					{ subject: acmeId, predicate: 'homepage', value: 'https://acme-corp.example' }
				]
			},
			{ via: 'enrichment' }
		);
		expect(enriched.facts.suggested).toBe(1);
		const homepages = db.rows('knowledge_facts').filter((f) => f.predicate === 'homepage');
		expect(homepages.map((f) => [f.value_text, f.status]).sort()).toEqual([
			['https://acme-corp.example', 'suggested'],
			['https://acme.example', 'active']
		]);
		// A user correction does replace it.
		const corrected = await store.record(
			{
				entities: [],
				facts: [{ subject: acmeId, predicate: 'homepage', value: 'https://acme.co' }]
			},
			{ via: 'manual' }
		);
		expect(corrected.facts.superseded).toBe(1);
	});

	it('keeps one current value when a batch brings several for a single-valued detail', async () => {
		const { db, store } = setup();
		await store.record(
			{
				entities: [{ ref: 'tim', kind: 'person', name: 'Tim Ferriss' }],
				facts: [
					{
						subject: 'tim',
						predicate: 'headline',
						value: 'Angel Investor',
						confidence: 0.6
					},
					{
						subject: 'tim',
						predicate: 'headline',
						value: 'Author and podcaster',
						confidence: 0.9
					},
					{
						subject: 'tim',
						predicate: 'headline',
						value: 'Author of The 4-Hour Workweek'
					}
				]
			},
			{ via: 'enrichment' }
		);
		const headlines = db.rows('knowledge_facts').filter((f) => f.predicate === 'headline');
		expect(headlines.map((f) => [f.value_text, f.status]).sort()).toEqual([
			['Angel Investor', 'suggested'],
			['Author and podcaster', 'active'],
			['Author of The 4-Hour Workweek', 'suggested']
		]);
	});

	it('keeps one current value when an old value is restated (A, then B, then A)', async () => {
		const { db, store } = setup();
		const say = (value: string, subject: string | { ref: string }) =>
			store.record(
				{
					entities:
						typeof subject === 'string'
							? []
							: [{ ...subject, kind: 'person', name: 'Ana' }],
					facts: [
						{
							subject: typeof subject === 'string' ? subject : subject.ref,
							predicate: 'headline',
							value
						}
					]
				},
				{ via: 'manual' }
			);
		const first = await say('Teacher', { ref: 'ana' });
		const ana = first.entities[0]!.id;
		await say('Principal', ana);
		await say('Teacher', ana);
		const headlines = db.rows('knowledge_facts').filter((f) => f.predicate === 'headline');
		expect(headlines.map((f) => [f.value_text, f.status]).sort()).toEqual([
			['Principal', 'superseded'],
			['Teacher', 'active']
		]);
		expect(db.rows('knowledge_entities').find((e) => e.id === ana)!.summary).toBe('Teacher');
	});

	it('creates one entry when two writes name the same new person at once', async () => {
		const { db, store, alice } = setup();
		const other = new KnowledgeStore(db, alice);
		const batch = (task: string) => ({
			entities: [{ ref: 'louis', kind: 'person' as const, name: 'Louis Arnette' }],
			facts: [{ subject: 'louis', predicate: 'headline', value: `Mentioned in ${task}` }]
		});
		await Promise.all([
			store.record(batch('task 1'), { via: 'task' }),
			other.record(batch('task 2'), { via: 'task' })
		]);
		const louis = db.rows('knowledge_entities').filter((e) => e.name === 'Louis Arnette');
		expect(louis).toHaveLength(1);
	});

	it('keeps the current value when its replacement fails to save', async () => {
		const { db, store } = setup();
		const first = await store.record(
			{
				entities: [{ ref: 'ana', kind: 'person', name: 'Ana' }],
				facts: [{ subject: 'ana', predicate: 'headline', value: 'Teacher' }]
			},
			{ via: 'manual' }
		);
		const ana = first.entities[0]!.id;
		const from = db.from.bind(db);
		db.from = (table: string) => {
			const query = from(table);
			if (table !== 'knowledge_facts') return query;
			const insert = query.insert.bind(query);
			query.insert = (payload: unknown) => {
				insert(payload);
				return {
					select: () => ({
						then: (ok: any) =>
							ok({ data: null, error: { code: '22001', message: 'too long' } }),
						single: () => ({
							then: (ok: any) =>
								ok({ data: null, error: { code: '22001', message: 'too long' } })
						})
					})
				} as any;
			};
			return query;
		};
		const receipt = await store.record(
			{ entities: [], facts: [{ subject: ana, predicate: 'headline', value: 'Principal' }] },
			{ via: 'manual' }
		);
		db.from = from;
		expect(receipt.problems).toHaveLength(1);
		expect(receipt.facts.superseded).toBe(0);
		const headlines = db.rows('knowledge_facts').filter((f) => f.predicate === 'headline');
		expect(headlines.map((f) => [f.value_text, f.status])).toEqual([['Teacher', 'active']]);
	});

	it('rejects facts that do not fit the vocabulary', async () => {
		const { store } = setup();
		const receipt = await store.record(
			{
				entities: [
					{ ref: 'p', kind: 'person', name: 'Pat Example' },
					{ ref: 'q', kind: 'person', name: 'Quinn Example' }
				],
				facts: [
					{ subject: 'p', predicate: 'works_at', object: 'q' },
					{ subject: 'p', predicate: 'email', value: 'nope' },
					{ subject: 'p', predicate: 'invented', value: 'x' }
				]
			},
			{ via: 'mcp' }
		);
		expect(receipt.facts.added).toBe(0);
		expect(receipt.problems.map((p) => p.message)).toEqual([
			'works_at cannot point at a person.',
			'"nope" is not a valid email for email.',
			'Unknown predicate "invented".'
		]);
	});
});

describe('filing one organization under another', () => {
	it('saves the link, and refuses the one that would close a loop in plain words', async () => {
		const { db, store } = setup();
		const first = await store.record(
			{
				entities: [
					{ ref: 'mc', kind: 'org', name: 'Marine Corps' },
					{ ref: 'recon', kind: 'org', name: 'Recon' },
					{ ref: 'brc', kind: 'org', name: 'BRC' }
				],
				facts: [
					{ subject: 'recon', predicate: 'part_of', object: 'mc' },
					{ subject: 'brc', predicate: 'part_of', object: 'recon' }
				]
			},
			{ via: 'manual' }
		);
		expect(first.problems).toEqual([]);
		expect(first.facts.added).toBe(2);
		const [mc, , brc] = first.entities.map((e) => e.id);
		const loop = await store.record(
			{
				entities: [],
				facts: [
					{ subject: mc!, predicate: 'part_of', object: brc! },
					{ subject: mc!, predicate: 'alias', value: 'USMC' }
				]
			},
			{ via: 'manual' }
		);
		// The loop is the caller's to fix; the other detail in the same save still lands.
		expect(loop.problems).toEqual([
			{
				fact: 0,
				message:
					'"BRC" already sits under "Marine Corps", so "Marine Corps" can\'t be filed under it.'
			}
		]);
		expect(loop.facts.added).toBe(1);
		expect(db.rows('knowledge_facts').filter((f) => f.predicate === 'part_of')).toHaveLength(2);
	});

	it('"Was part of" ties a person to a unit without touching their employer', async () => {
		const { db, store } = setup();
		const receipt = await store.record(
			{
				entities: [
					{ ref: 'steve', kind: 'person', name: 'Steve Holland' },
					{ ref: 'cadre', kind: 'org', name: 'The Cadre' },
					{ ref: 'force', kind: 'org', name: '1st Force Recon' }
				],
				facts: [
					{ subject: 'steve', predicate: 'works_at', object: 'cadre' },
					{ subject: 'steve', predicate: 'member_of', object: 'force' },
					{ subject: 'force', predicate: 'member_of', object: 'cadre' }
				]
			},
			{ via: 'manual' }
		);
		// An organization cannot be "part of" another this way: that is what "Part of" is for.
		expect(receipt.problems).toHaveLength(1);
		expect(receipt.problems[0]!.fact).toBe(2);
		expect(
			db
				.rows('knowledge_facts')
				.map((f) => f.predicate)
				.sort()
		).toEqual(['member_of', 'works_at']);
	});
});

describe('KnowledgeStore privacy', () => {
	it("keeps one user's private entities, facts and search out of another user's view", async () => {
		const { db, store, bobStore } = setup();
		await importLinkedIn(store);
		const sam = db.rows('knowledge_entities').find((e) => e.name === 'Sam Rivera')!;
		expect(await bobStore.getEntity(sam.id)).toBeNull();
		expect(await bobStore.search('sam')).toEqual([]);
		expect((await bobStore.loadEntities([sam.id])).size).toBe(0);
		expect((await bobStore.list()).total).toBe(0);
		// Bob cannot attach facts to Alice's entity by id.
		const receipt = await bobStore.record(
			{ entities: [], facts: [{ subject: sam.id, predicate: 'note', value: 'hi' }] },
			{ via: 'chat' }
		);
		expect(receipt.facts.added).toBe(0);
		expect(receipt.problems[0]!.message).toContain('Unknown subject');
	});

	it('shows a public entity to everyone but private facts about it only to their owner', async () => {
		const { db, alice, store, bobStore } = setup();
		const karp = {
			id: randomUUID(),
			kind: 'org',
			name: 'Palantir Public',
			scope: 'public',
			owner_user_id: null
		};
		db.rows('knowledge_entities').push({
			...karp,
			status: 'active',
			is_self: false,
			summary: null,
			image_url: null,
			merged_into_id: null,
			normalized_name: 'palantir public'
		});
		await store.record(
			{
				entities: [],
				facts: [{ subject: karp.id, predicate: 'phone', value: '+1 410 555 0100' }]
			},
			{ via: 'manual' }
		);
		const fact = db.rows('knowledge_facts').find((f) => f.predicate === 'phone')!;
		expect(fact).toMatchObject({ scope: 'private', owner_user_id: alice });
		expect((await store.getEntity(karp.id))!.facts).toHaveLength(1);
		expect((await bobStore.getEntity(karp.id))!.facts).toHaveLength(0);
	});
});

describe('KnowledgeStore reads', () => {
	it('answers "who do I know at Palantir" with paths and coverage', async () => {
		const { store } = setup();
		await importLinkedIn(store);
		const result = await store.query({
			start: { search: 'Palantir', kinds: ['org'] },
			follow: [{ predicate: 'works_at', direction: 'in', kinds: ['person'] }],
			where: { known_by_me: true },
			fields: ['email', 'profile_url']
		});
		expect(result.start_count).toBe(1);
		expect(result.rows.map((r) => r.entity.name).sort()).toEqual(['Maya Chen', 'Sam Rivera']);
		const maya = result.rows.find((r) => r.entity.name === 'Maya Chen')!;
		expect(maya.path[0]).toMatchObject({
			predicate: 'works_at',
			direction: 'in',
			qualifiers: { title: 'Deployment Strategist' }
		});
		expect(result.coverage.email).toEqual({ known: 1, missing: 1 });
		expect(result.coverage.profile_url).toEqual({ known: 2, missing: 0 });
	});

	it('loads an org card with the people who work there and the import as their source', async () => {
		const { db, store } = setup();
		await importLinkedIn(store);
		const palantir = db.rows('knowledge_entities').find((e) => e.name === 'Palantir')!;
		const detail = (await store.getEntity(palantir.id))!;
		expect(detail.incoming.map((f) => [f.label, f.entity?.name]).sort()).toEqual([
			['People', 'Maya Chen'],
			['People', 'Sam Rivera']
		]);
		const sam = db.rows('knowledge_entities').find((e) => e.name === 'Sam Rivera')!;
		const samDetail = (await store.getEntity(sam.id))!;
		expect(samDetail.known_by_me).toBe(true);
		expect(samDetail.facts.find((f) => f.predicate === 'works_at')?.sources[0]).toMatchObject({
			type: 'import',
			title: 'Connections.csv'
		});
	});

	it('lists people I know with per-kind counts', async () => {
		const { store } = setup();
		await importLinkedIn(store);
		const known = await store.list({ filter: 'known' });
		expect(known.total).toBe(3);
		expect(known.counts).toEqual({ person: 3 });
		expect(known.known_count).toBe(3);
		const all = await store.list();
		expect(all.counts).toEqual({ person: 3, org: 2 });
	});
});

// Regressions from the 2026-11-17 adversarial review.
async function importFile(store: KnowledgeStore, name: string, text: string) {
	const parsed = parseContactFile(name, text)!;
	const batch = planContactImport(parsed.contacts, { format: parsed.format, sourceRef: 'file' });
	batch.sources = [{ ref: 'file', type: 'import', title: name }];
	return store.record(batch, { via: 'import' });
}
const people = (db: FakeDb, owner: string) =>
	db
		.rows('knowledge_entities')
		.filter((e) => e.kind === 'person' && !e.is_self && e.owner_user_id === owner)
		.map((e) => e.name)
		.sort();

describe('KnowledgeStore identity', () => {
	const SHARED_LINE = [
		'BEGIN:VCARD\nVERSION:3.0\nFN:Jane Smith\nTEL;TYPE=HOME:(410) 555-0100\nBDAY:1960-01-01\nEND:VCARD',
		'BEGIN:VCARD\nVERSION:3.0\nFN:John Smith\nTEL;TYPE=HOME:(410) 555-0100\nBDAY:1958-12-25\nEND:VCARD'
	].join('\n');

	it('keeps two people who share a home phone apart, across re-imports', async () => {
		const { db, alice, store } = setup();
		await importFile(store, 'a.vcf', SHARED_LINE);
		await importFile(store, 'a.vcf', SHARED_LINE);
		expect(people(db, alice)).toEqual(['Jane Smith', 'John Smith']);
		const birthdays = db
			.rows('knowledge_facts')
			.filter((f) => f.predicate === 'birthday' && f.status === 'active');
		expect(birthdays).toHaveLength(2);
	});

	it('treats the same contact twice in one file as one person', async () => {
		const { db, alice, store } = setup();
		await importFile(
			store,
			'b.vcf',
			'BEGIN:VCARD\nVERSION:3.0\nFN:Pat Lee\nEMAIL:pat@x.com\nEND:VCARD\nBEGIN:VCARD\nVERSION:3.0\nFN:Pat Lee\nEMAIL:pat@x.com\nTEL:+1 410 555 0199\nEND:VCARD'
		);
		expect(people(db, alice)).toEqual(['Pat Lee']);
	});

	it('re-imports a one-word contact onto the same entry', async () => {
		const { db, alice, store } = setup();
		const card = 'BEGIN:VCARD\nVERSION:3.0\nFN:Plumber\nTEL:555-0123\nEND:VCARD';
		for (let i = 0; i < 3; i++) await importFile(store, 'c.vcf', card);
		expect(people(db, alice)).toEqual(['Plumber']);
		expect(db.rows('knowledge_merge_candidates')).toHaveLength(0);
	});

	it('files a one-word name from a doc re-read under the same entry every time', async () => {
		const { db, alice, store } = setup();
		const craig = {
			entities: [{ ref: 'c', kind: 'person' as const, name: 'Craig' }],
			facts: []
		};
		await store.record(craig, { via: 'backfill' });
		// The document re-reader runs on every edit (tasker 167); it used to add a Craig each time.
		for (let i = 0; i < 3; i++) await store.record(craig, { via: 'system' });
		expect(people(db, alice)).toEqual(['Craig']);
	});

	it('never adds another copy when several same-name entries already exist', async () => {
		const { db, alice, store } = setup();
		const craig = {
			entities: [{ ref: 'c', kind: 'person' as const, name: 'Craig' }],
			facts: []
		};
		await store.record(craig, { via: 'backfill' });
		await store.record(craig, { via: 'chat' });
		const before = people(db, alice).length;
		const receipt = await store.record(craig, { via: 'system' });
		expect(people(db, alice)).toHaveLength(before);
		expect(receipt.entities).toEqual([]);
		expect(receipt.unresolved_ids).toHaveLength(2);
	});

	describe('merging by hand', () => {
		const person = (name: string) => ({
			entities: [{ ref: 'p', kind: 'person' as const, name }],
			facts: []
		});
		async function twoCraigs(store: KnowledgeStore) {
			const a = (await store.record(person('Craig'), { via: 'backfill' })).entities[0]!.id;
			// A chat naming "Craig" doesn't reuse a one-word name: a second Craig.
			const b = (await store.record(person('Craig'), { via: 'chat' })).entities[0]!.id;
			return { a, b };
		}

		it('offers same-name entries as one group, until you say they are different', async () => {
			const { db, alice, store } = setup();
			const { a, b } = await twoCraigs(store);
			await store.record(person('Dana Lee'), { via: 'chat' });
			// Oldest first; these two can share a millisecond, and then the order is by id.
			const twins = await store.listNameTwins();
			expect(twins.map((t) => ({ ...t, ids: [...t.ids].sort() }))).toEqual([
				{ kind: 'person', name: 'Craig', ids: [a, b].sort() }
			]);
			const pair = db
				.rows('knowledge_merge_candidates')
				.find((c) => c.owner_user_id === alice)!;
			await store.resolveMergeCandidate(pair.id, 'rejected');
			expect(await store.listNameTwins()).toEqual([]);
		});

		it('"Different people" on a same-name group keeps it from coming back', async () => {
			const { store } = setup();
			const { a, b } = await twoCraigs(store);
			const c = (await store.record(person('Craig'), { via: 'chat' })).entities[0]!.id;
			await store.markDifferent([a, b, c]);
			expect(await store.listNameTwins()).toEqual([]);
			// The pending "same person?" questions for those pairs are answered too.
			expect(await store.listMergeCandidates()).toEqual([]);
		});

		it('reviews a first name shared by two full names and uses a corroborated number on a separate task', async () => {
			const { db, store } = setup();
			const a = (await store.record(person('Craig West'), { via: 'manual' })).entities[0]!.id;
			await store.record(person('Craig East'), { via: 'manual' });
			await store.record(
				{
					entities: [],
					facts: [{ subject: a, predicate: 'phone', value: '+14105550123' }]
				},
				{ via: 'manual' }
			);
			const task = (id: string, withPhone: boolean) => ({
				...person('Craig'),
				facts: withPhone
					? [{ subject: 'p', predicate: 'phone', value: '+14105550123' }]
					: [],
				links: [
					{
						entity: 'p',
						record_kind: 'task' as const,
						record_id: id,
						quote: 'Meet Craig'
					}
				]
			});
			expect(
				(await store.record(task(randomUUID(), false), { via: 'task' })).unresolved_ids
			).toHaveLength(2);
			expect(
				(await store.record(task(randomUUID(), true), { via: 'task' })).entities[0]?.id
			).toBe(a);
			expect(db.rows('knowledge_name_mentions')).toHaveLength(1);
		});

		it('never offers or starts a group containing a pair marked different', async () => {
			const { store } = setup();
			const { a, b } = await twoCraigs(store);
			const c = (await store.record(person('Craig'), { via: 'chat' })).entities[0]!.id;
			await store.markDifferent([a, b]);
			const twins = await store.listNameTwins();
			expect(twins.map((t) => t.ids.sort().join('|')).sort()).toEqual(
				[
					[a, c],
					[b, c]
				]
					.map((p) => p.sort().join('|'))
					.sort()
			);
			await expect(store.mergeMany(c, [a, b])).rejects.toThrow('marked as different');
		});

		it('queues one quoted name per record, remembers dismissal and applies a choice only there', async () => {
			const { db, store } = setup();
			const { a, b } = await twoCraigs(store);
			const task = randomUUID(),
				doc = randomUUID();
			const batch = (kind: 'task' | 'document', id: string) => ({
				...person('Craig'),
				facts: [{ subject: 'p', predicate: 'phone', value: '+14105550123' }],
				links: [{ entity: 'p', record_kind: kind, record_id: id, quote: 'Call Craig' }]
			});
			for (let i = 0; i < 2; i++) await store.record(batch('task', task), { via: 'task' });
			await store.record(batch('document', doc), { via: 'system', dryRun: true });
			expect(db.rows('knowledge_name_mentions')).toHaveLength(1);
			await store.record(batch('document', doc), { via: 'system' });
			const [t, d] = db.rows('knowledge_name_mentions');
			expect(t!.candidate_ids.sort()).toEqual([a, b].sort());
			expect(t!.quote).toBe('Call Craig');
			expect(db.rows('knowledge_record_links')).toHaveLength(0);
			expect(db.rows('knowledge_facts')).toHaveLength(0);
			Object.assign(t!, { status: 'resolved', resolved_entity_id: b });
			d!.status = 'dismissed';
			expect((await store.record(batch('task', task), { via: 'task' })).entities[0]?.id).toBe(
				b
			);
			expect(
				(await store.record(batch('document', doc), { via: 'system' })).entities
			).toEqual([]);
			expect(db.rows('knowledge_record_links').map((l) => l.entity_id)).toEqual([b]);
		});

		it('does not call one entry a pair when hundreds were created in the same instant', async () => {
			const { db, alice, store } = setup();
			// One import transaction: every row has the same creation time, and more rows than
			// one page holds.
			const at = '2026-11-22T19:25:31.000Z';
			await db.from('knowledge_entities').insert(
				Array.from({ length: 1201 }, (_, i) => ({
					kind: 'org',
					name: `Company ${i}`,
					scope: 'private',
					owner_user_id: alice,
					created_via: 'import',
					created_at: at
				}))
			);
			db.unstableTies = true;
			expect(await store.listNameTwins()).toEqual([]);
			// A real pair among them is still found, once, with two different entries.
			const { a, b } = await twoCraigs(store);
			for (const row of db.rows('knowledge_entities'))
				if (row.id === a || row.id === b) row.created_at = at;
			const twins = await store.listNameTwins();
			expect(twins.map((t) => [t.name, [...t.ids].sort()])).toEqual([
				['Craig', [a, b].sort()]
			]);
		});

		it('says what tells two same-name entries apart', async () => {
			const { db, alice, store } = setup();
			const first = await store.record(
				{
					entities: [
						{ ref: 'p', kind: 'person', name: 'Dana Lee' },
						{ ref: 'o', kind: 'org', name: 'Northwind' },
						{ ref: 'old', kind: 'org', name: 'OldCo' }
					],
					facts: [
						{
							subject: 'p',
							predicate: 'works_at',
							object: 'old',
							qualifiers: { title: 'Intern', current: false }
						},
						{
							subject: 'p',
							predicate: 'works_at',
							object: 'o',
							qualifiers: { title: 'Head of Sales', current: true }
						},
						{
							subject: 'p',
							predicate: 'profile_url',
							value: 'https://www.linkedin.com/in/dana-lee/',
							qualifiers: { platform: 'linkedin' }
						},
						{ subject: 'p', predicate: 'headline', value: 'Head of Sales at Northwind' }
					]
				},
				{ via: 'import' }
			);
			expect(first.problems).toEqual([]);
			const linkedIn = first.entities.find((e) => e.ref === 'p')!.id;
			const phone = await store.createEntry({
				kind: 'person',
				name: 'Dana Lee',
				via: 'import'
			});
			await store.record(
				{
					entities: [{ ref: 'p', id: phone }],
					facts: [
						{ subject: 'p', predicate: 'phone', value: '+14105550144' },
						{ subject: 'p', predicate: 'email', value: 'dana@example.com' }
					]
				},
				{ via: 'import' }
			);
			db.rows('knowledge_record_links').push({
				entity_id: phone,
				owner_user_id: alice,
				record_kind: 'task',
				record_id: randomUUID()
			});

			const about = await store.describeForReview([linkedIn, phone]);
			expect(about[linkedIn]).toMatchObject({
				summary: 'Head of Sales at Northwind',
				created_via: 'import',
				links: 0,
				// The job is the summary already, so it isn't repeated; the profile loses its scheme.
				details: ['linkedin.com/in/dana-lee']
			});
			// Without a summary the current job leads, not the past one.
			for (const row of db.rows('knowledge_entities'))
				if (row.id === linkedIn) row.summary = null;
			expect((await store.describeForReview([linkedIn]))[linkedIn]!.details).toEqual([
				'Head of Sales at Northwind',
				'linkedin.com/in/dana-lee'
			]);
			expect(about[phone]).toMatchObject({
				links: 1,
				details: ['+14105550144', 'dana@example.com']
			});
			// The merge dialog's entries carry the same lines.
			const preview = await store.mergePreview([linkedIn, phone]);
			expect(preview.entries.map((e) => e.details)).toEqual([
				['Head of Sales at Northwind', 'linkedin.com/in/dana-lee'],
				['+14105550144', 'dana@example.com']
			]);
		});

		it('describes only what the asker can see', async () => {
			const { store, bobStore } = setup();
			const { a } = await twoCraigs(store);
			expect(await bobStore.describeForReview([a])).toEqual({});
		});

		it('never shows another user their own twins', async () => {
			const { store, bobStore } = setup();
			await twoCraigs(store);
			expect(await bobStore.listNameTwins()).toEqual([]);
		});

		it('suggests keeping the entry with the most attached, and counts what moves', async () => {
			const { db, alice, store } = setup();
			const { a, b } = await twoCraigs(store);
			for (let i = 0; i < 3; i++)
				db.rows('knowledge_record_links').push({
					entity_id: b,
					owner_user_id: alice,
					record_kind: 'task',
					record_id: randomUUID()
				});
			db.rows('knowledge_mentions').push({ entity_id: a, owner_user_id: alice });
			const preview = await store.mergePreview([a, b]);
			expect(preview.suggested_keep).toBe(b);
			expect(preview.entries.map((e) => [e.id, e.links, e.mentions, e.mergeable])).toEqual([
				[a, 0, 1, true],
				[b, 3, 0, true]
			]);
		});

		it("can't preview someone else's entries", async () => {
			const { store, bobStore } = setup();
			const { a } = await twoCraigs(store);
			expect((await bobStore.mergePreview([a])).entries).toEqual([]);
		});

		it('folds several into one and reports the ones it could not', async () => {
			const { db, alice, store, bobStore } = setup();
			const { a, b } = await twoCraigs(store);
			const c = (await store.record(person('Craig'), { via: 'chat' })).entities[0]!.id;
			const bobs = (await bobStore.record(person('Craig Bob'), { via: 'chat' })).entities[0]!
				.id;
			const result = await store.mergeMany(a, [b, c, bobs, a]);
			expect(result.merged).toEqual([b, c]);
			expect(result.failed.map((f) => f.id)).toEqual([bobs]);
			const active = db
				.rows('knowledge_entities')
				.filter(
					(e) => e.owner_user_id === alice && e.kind === 'person' && e.status === 'active'
				);
			expect(active.map((e) => e.id)).toEqual([a]);
			expect(await store.listNameTwins()).toEqual([]);
		});

		it('says why a merge was refused, in words you can act on', async () => {
			const { store, bobStore } = setup();
			const { a, b } = await twoCraigs(store);
			const c = (await store.record(person('Craig'), { via: 'chat' })).entities[0]!.id;
			const org = (
				await store.record(
					{ entities: [{ ref: 'o', kind: 'org', name: 'Craig Supply' }], facts: [] },
					{ via: 'chat' }
				)
			).entities[0]!.id;
			const bobs = (await bobStore.record(person('Craig Bob'), { via: 'chat' })).entities[0]!
				.id;
			await store.merge(a, b);

			// Asked twice (a stale list): it already happened.
			await expect(store.merge(a, b)).rejects.toThrow('"Craig" is already part of "Craig".');
			// Folded into something else since the list was loaded.
			await expect(store.merge(c, b)).rejects.toThrow(
				'"Craig" was already merged into "Craig".'
			);
			// The one to keep is the one that went away.
			await expect(store.merge(b, c)).rejects.toThrow('Merge into that one instead.');
			await expect(store.merge(org, c)).rejects.toThrow(
				'"Craig" is a person and "Craig Supply" is an organization. Change the type on one of them so they match, then merge.'
			);
			// Someone else's entry is invisible, so it reads as gone.
			await expect(store.merge(a, bobs)).rejects.toThrow('One of these no longer exists');
			await expect(store.merge(a, a)).rejects.toThrow('nothing to merge');

			// Several at once: each failure carries its own reason.
			const result = await store.mergeMany(a, [c, bobs, org]);
			expect(result.merged).toEqual([c]);
			expect(result.failed).toEqual([
				{ id: bobs, error: expect.stringContaining('no longer exists') },
				{
					id: org,
					error: expect.stringContaining('is an organization and "Craig" is a person')
				}
			]);
		});

		it('refuses to merge an entry with one it sits under, and says to file it instead', async () => {
			const { db, store } = setup();
			const { a, b } = await twoCraigs(store);
			const rpc = db.rpc.bind(db);
			db.rpc = async (fn: string, args: Row) =>
				fn === 'knowledge_merge_entities'
					? {
							data: null,
							error: {
								code: 'KLOOP',
								message: 'That would make an entry part of itself'
							}
						}
					: rpc(fn, args);
			const failure = await store.merge(a, b).catch((error) => error);
			expect(failure).toMatchObject({ code: 'INVALID' });
			expect(failure.message).toContain("can't be merged: one sits under the other");
			expect(failure.message).toContain('File one under the other');
		});

		it('reports a failure the entries do not explain as a database error, not a refusal', async () => {
			const { db, store } = setup();
			const { a, b } = await twoCraigs(store);
			const rpc = db.rpc.bind(db);
			db.rpc = async (fn: string, args: Row) =>
				fn === 'knowledge_merge_entities'
					? {
							data: null,
							error: { message: 'canceling statement due to statement timeout' }
						}
					: rpc(fn, args);
			const failure = await store.merge(a, b).catch((error) => error);
			expect(failure).toMatchObject({ code: 'DB' });
			expect(failure.message).toContain('statement timeout');
			expect(failure.message).not.toContain('refused');
		});

		it('can keep "you", but never folds you into someone else', async () => {
			const { db, alice, store } = setup();
			const card = await store.createEntry({
				kind: 'person',
				name: 'Alice W',
				via: 'import'
			});
			const me = randomUUID();
			db.rows('knowledge_entities').push({
				id: me,
				kind: 'person',
				name: 'Alice Wayne',
				summary: null,
				scope: 'private',
				is_self: true,
				image_url: null,
				status: 'active',
				merged_into_id: null,
				owner_user_id: alice,
				created_at: new Date().toISOString(),
				created_via: 'system'
			});
			await expect(store.merge(card, me)).rejects.toThrow(
				'"Alice Wayne" is you, so it can only be the one you keep.'
			);
			await expect(store.merge(me, card)).resolves.toMatchObject({ kept: me });
		});

		it('says what look-alikes share and where they differ', async () => {
			const { db, alice, store } = setup();
			const make = async (
				name: string,
				facts: Array<{ predicate: string; value?: string; org?: string }>
			) => {
				const id = await store.createEntry({ kind: 'person', name, via: 'import' });
				for (const fact of facts) {
					const org = fact.org
						? (
								await store.record(
									{
										entities: [{ ref: 'o', kind: 'org', name: fact.org }],
										facts: []
									},
									{ via: 'import' }
								)
							).entities[0]!.id
						: null;
					db.rows('knowledge_facts').push({
						id: randomUUID(),
						entity_id: id,
						predicate: fact.predicate,
						object_entity_id: org,
						value_text: fact.value ?? null,
						qualifiers: {},
						scope: 'private',
						owner_user_id: alice,
						status: 'active'
					});
				}
				return id;
			};
			const linkedIn = await make('Dana Lee', [
				{ predicate: 'email', value: 'Dana@Example.com' },
				{ predicate: 'profile_url', value: 'https://www.linkedin.com/in/dana-lee/' },
				{ predicate: 'works_at', org: 'Northwind' }
			]);
			const phone = await make('Dana Lee', [
				{ predicate: 'email', value: 'dana@example.com' },
				{ predicate: 'phone', value: '+1 (410) 555-0144' },
				// A profile on another site is not a different LinkedIn profile.
				{ predicate: 'profile_url', value: 'https://facebook.com/dana.lee.31' },
				{ predicate: 'works_at', org: 'Northwind' }
			]);
			const other = await make('Dana Lee', [
				{ predicate: 'profile_url', value: 'https://linkedin.com/in/dana-lee-2' },
				{ predicate: 'phone', value: '4435550100' },
				{ predicate: 'works_at', org: 'Globex' }
			]);
			const task = randomUUID();
			for (const id of [linkedIn, phone])
				db.rows('knowledge_record_links').push({
					entity_id: id,
					owner_user_id: alice,
					record_kind: 'task',
					record_id: task
				});

			// Same person twice: the phone sits on one side only, so it says nothing either way.
			expect((await store.mergePreview([linkedIn, phone])).evidence).toEqual({
				same: ['email Dana@Example.com', 'employer Northwind', 'a task or doc'],
				different: []
			});
			// Two people who share a name.
			expect((await store.mergePreview([linkedIn, other])).evidence).toEqual({
				same: [],
				different: ['LinkedIn profiles', 'employers (Northwind vs Globex)']
			});
			expect((await store.mergePreview([phone, other])).evidence).toEqual({
				same: [],
				different: ['phone numbers', 'employers (Northwind vs Globex)']
			});

			// The review list carries the same lines for the whole same-name group.
			const review = await store.reviewList();
			expect(review.twins).toHaveLength(1);
			expect(review.twins[0]!.evidence.different).toContain('LinkedIn profiles');
			expect(Object.keys(review.about).sort()).toEqual([linkedIn, phone, other].sort());
		});

		it('keeps the fuller name when a "same one?" question is answered Same', async () => {
			const { db, alice, store } = setup();
			const short = await store.createEntry({ kind: 'person', name: 'Laura', via: 'task' });
			const full = await store.createEntry({
				kind: 'person',
				name: 'Laura Svehla',
				via: 'import'
			});
			// The short name is the busier entry; the full name is still the better label.
			for (let i = 0; i < 3; i++)
				db.rows('knowledge_record_links').push({
					entity_id: short,
					owner_user_id: alice,
					record_kind: 'task',
					record_id: randomUUID()
				});
			await store.addMergeCandidate(short, full, {
				reason: 'One-word name in the same project as Laura Svehla'
			});
			const review = await store.reviewList();
			expect(review.candidates).toHaveLength(1);
			expect(review.candidates[0]).toMatchObject({
				keep_id: full,
				reason: 'One-word name in the same project as Laura Svehla',
				evidence: { same: [], different: [] }
			});

			// Names of the same length: the one on more tasks and docs stays.
			const busy = await store.createEntry({
				kind: 'person',
				name: 'Jon Smyth',
				via: 'task'
			});
			const quiet = await store.createEntry({
				kind: 'person',
				name: 'John Smith',
				via: 'import'
			});
			db.rows('knowledge_record_links').push({
				entity_id: busy,
				owner_user_id: alice,
				record_kind: 'task',
				record_id: randomUUID()
			});
			await store.addMergeCandidate(quiet, busy, { reason: 'Similar spelling' });
			const again = await store.reviewList();
			expect(again.candidates.find((c) => [c.a.id, c.b.id].includes(busy))!.keep_id).toBe(
				busy
			);
		});

		it('says where each detail came from', async () => {
			const { db, alice, store } = setup();
			const run = randomUUID();
			db.rows('knowledge_runs').push({
				id: run,
				owner_user_id: alice,
				title: 'Imported LinkedIn connections'
			});
			const base = { run_id: null, sources: [] };
			const origins = await store.factOrigins([
				{ ...base, id: 'from-run', run_id: run, created_via: 'import' },
				{
					...base,
					id: 'from-task',
					created_via: 'backfill',
					sources: [
						{
							id: randomUUID(),
							type: 'task',
							url: null,
							title: 'Call Dana about the lease',
							quote: null,
							captured_at: new Date().toISOString(),
							scope: 'private'
						}
					]
				},
				{ ...base, id: 'by-hand', created_via: 'manual' },
				// A run that is gone (or someone else's) falls back to how the detail got in.
				{ ...base, id: 'lost-run', run_id: randomUUID(), created_via: 'import' }
			]);
			expect(origins).toEqual({
				'from-run': 'Imported LinkedIn connections',
				'from-task': 'Task: Call Dana about the lease',
				'by-hand': 'Added by you',
				'lost-run': 'A contact import'
			});
		});
	});

	it('recovers an imported row if a retry follows entity creation before its keys were saved', async () => {
		const { db, store } = setup();
		const batch = {
			entities: [
				{
					ref: 'p',
					kind: 'person' as const,
					name: 'Craig',
					keys: [{ type: 'external' as const, value: 'contact-row:vcard:row' }]
				}
			],
			facts: []
		};
		const first = await store.record(batch, { via: 'import' });
		db.tables.set('knowledge_entity_keys', []);
		const retry = await store.record(batch, { via: 'import' });
		expect(retry.entities[0]?.id).toBe(first.entities[0]!.id);
		expect(db.rows('knowledge_entities')).toHaveLength(1);
		expect(db.rows('knowledge_entity_keys')).toHaveLength(1);
	});

	it('retains conflicting identifier owners, independent of key order, and replays the disputed row', async () => {
		const { db, store } = setup();
		const input = (
			ref: string,
			keys: Array<{ type: 'email' | 'linkedin' | 'external'; value: string }>
		) => ({ entities: [{ ref, kind: 'person' as const, name: 'Alex Kim', keys }], facts: [] });
		const mail = { type: 'email' as const, value: 'shared@example.org' },
			profile = { type: 'linkedin' as const, value: 'in/alex-two' };
		const a = (await store.record(input('a', [mail]), { via: 'import' })).entities[0]!.id;
		const b = (await store.record(input('b', [profile]), { via: 'import' })).entities[0]!.id;
		const replay = { type: 'external' as const, value: 'contact-row:vcard:stable' };
		const c = (await store.record(input('c', [mail, profile, replay]), { via: 'import' }))
			.entities[0]!.id;
		expect(new Set([a, b, c]).size).toBe(3);
		expect(
			(await store.record(input('c', [profile, mail, replay]), { via: 'import' }))
				.entities[0]!.id
		).toBe(c);
		const pairs = db
			.rows('knowledge_merge_candidates')
			.map((r) => [r.entity_a, r.entity_b].sort().join('|'));
		for (const id of [a, b]) expect(pairs).toContain([id, c].sort().join('|'));
	});

	it('never folds two LinkedIn profiles with the same name into one person', async () => {
		const { db, alice, store } = setup();
		// Already mentioned in a task, without a profile.
		await store.record(
			{ entities: [{ ref: 'a', kind: 'person', name: 'John Smith' }], facts: [] },
			{ via: 'task' }
		);
		const csv = `First Name,Last Name,URL,Email Address,Company,Position,Connected On
John,Smith,https://www.linkedin.com/in/john-smith-1,,Acme,CEO,01 Jan 2024
John,Smith,https://www.linkedin.com/in/john-smith-2,,Globex,Intern,01 Jan 2024
Ann,Bee,https://www.linkedin.com/in/ann-100%-bee,,Acme,CTO,01 Jan 2024
`;
		await importFile(store, 'Connections.csv', csv);
		await importFile(store, 'Connections.csv', csv);
		expect(people(db, alice)).toEqual(['Ann Bee', 'John Smith', 'John Smith', 'John Smith']);
		expect(db.rows('knowledge_merge_candidates').length).toBeGreaterThan(0);
	});
});

// ---------------------------------------------------------------------------
// Tasker 164, part A: know first, "Not this one", identity questions, circles.

describe('know first: anchors, circles, identity questions, Not this one', () => {
	async function codyWithWrongResearch() {
		const { db, alice, store } = setup();
		const taskId = randomUUID();
		db.rows('onto_tasks').push({
			id: taskId,
			title: 'Cody Shooting Complex site refresh',
			description:
				'Update codyshootingcomplex.org events page for the Cody Shooting Complex. Questions: range@codyshootingcomplex.org or 307-555-0142.'
		});
		const runId = randomUUID();
		const receipt = await store.record(
			{
				entities: [
					{ ref: 'cody', kind: 'org', name: 'Cody Shooting Complex' },
					{ ref: 'iowa', kind: 'place', name: 'Long Grove, IA' }
				],
				facts: [],
				links: [
					{
						entity: 'cody',
						record_kind: 'task',
						record_id: taskId,
						quote: 'Cody Shooting Complex site refresh'
					}
				]
			},
			{ via: 'task' }
		);
		const cody = receipt.entities.find((e) => e.ref === 'cody')!.id;
		// A research run that found the Iowa range.
		await store.record(
			{
				entities: [
					{ ref: 'cody', id: cody, kind: 'org', name: 'Cody Shooting Complex' },
					{ ref: 'town', kind: 'place', name: 'Long Grove, Iowa' }
				],
				sources: [
					{
						ref: 'p1',
						type: 'web',
						url: 'https://www.iowadnr.gov/places-to-go/cody',
						title: 'Cody Shooting Complex | Iowa DNR'
					}
				],
				facts: [
					{
						subject: 'cody',
						predicate: 'located_in',
						object: 'town',
						sources: ['p1'],
						quote: 'located near Long Grove, Iowa'
					},
					{
						subject: 'cody',
						predicate: 'industry',
						value: 'Shooting range',
						sources: ['p1'],
						quote: 'public shooting range'
					}
				]
			},
			{ via: 'enrichment', runId }
		);
		return { db, alice, store, cody, runId, taskId };
	}

	it('gathers anchors from the graph and linked work, blanking contact details', async () => {
		const { db, store, cody } = await codyWithWrongResearch();
		const { gatherKnowledgeAnchors } = await import('./anchors');
		const detail = (await store.getEntity(cody))!;
		const anchors = await gatherKnowledgeAnchors(store, db, detail, { circle: 'inner' });
		expect(anchors.domains).toEqual(['codyshootingcomplex.org']);
		expect(anchors.mentions[0]!.text).toContain('Cody Shooting Complex');
		expect(JSON.stringify(anchors)).not.toMatch(/307-555|range@/);
		expect(anchors.circle).toBe('inner');
	});

	it('"Not this one" retracts the run, hides what it alone created, and remembers the hint', async () => {
		const { db, store, cody, runId } = await codyWithWrongResearch();
		const result = await store.rejectResearchRun(cody, runId);
		expect(result.retracted).toBe(2);
		expect(result.hidden).toBe(1); // "Long Grove, Iowa" was only used by that run
		expect(result.hint).toMatchObject({
			label: 'not the Cody Shooting Complex in Long Grove, Iowa',
			domains: [],
			urls: ['https://www.iowadnr.gov/places-to-go/cody']
		});
		const facts = db.rows('knowledge_facts').filter((f) => f.entity_id === cody);
		expect(facts.every((f) => f.status === 'retracted')).toBe(true);
		expect((await store.listResearchHints(cody)).map((h) => h.label)).toEqual([
			'not the Cody Shooting Complex in Long Grove, Iowa'
		]);
		// The next research sees it as an anchor.
		const { gatherKnowledgeAnchors } = await import('./anchors');
		const anchors = await gatherKnowledgeAnchors(store, db, (await store.getEntity(cody))!);
		expect(anchors.not[0]!.urls).toContain('https://www.iowadnr.gov/places-to-go/cody');
	});

	it('"Not this one" brings back the headline and summary the wrong research replaced', async () => {
		const { db, store } = setup();
		const first = await store.record(
			{
				entities: [{ ref: 'sam', kind: 'person', name: 'Sam Rivera' }],
				facts: [{ subject: 'sam', predicate: 'headline', value: 'Chef in Baltimore' }]
			},
			{ via: 'task' }
		);
		const sam = first.entities[0]!.id;
		db.rows('knowledge_facts').find((f) => f.predicate === 'headline')!.created_at =
			'2026-01-01T00:00:00.000Z';
		const runId = randomUUID();
		await store.record(
			{
				entities: [],
				facts: [{ subject: sam, predicate: 'headline', value: 'Engineer at Palantir' }]
			},
			{ via: 'enrichment', runId }
		);
		const card = () => db.rows('knowledge_entities').find((e) => e.id === sam)!;
		expect(card().summary).toBe('Engineer at Palantir');

		await store.rejectResearchRun(sam, runId);
		const headlines = db.rows('knowledge_facts').filter((f) => f.predicate === 'headline');
		expect(headlines.map((f) => [f.value_text, f.status]).sort()).toEqual([
			['Chef in Baltimore', 'active'],
			['Engineer at Palantir', 'retracted']
		]);
		expect(card().summary).toBe('Chef in Baltimore');
	});

	it("never touches another user's research", async () => {
		const { db, cody, runId } = await codyWithWrongResearch();
		const bob = new KnowledgeStore(db, randomUUID());
		await expect(bob.rejectResearchRun(cody, runId)).rejects.toThrow('Entry not found');
	});

	it('files an identity question as a "same one?" pair, keeping the original on top', async () => {
		const { store, cody } = await codyWithWrongResearch();
		const { recordIdentityQuestion } = await import('./identity');
		const { otherEntityId, created } = await recordIdentityQuestion(store, {
			entityId: cody,
			kind: 'org',
			question:
				'Is Cody Shooting Complex, from your work, the same organization as the one in Long Grove, IA?',
			reason: 'Doesn’t fit what you know',
			candidate: {
				name: 'Cody Shooting Complex',
				facts: [{ predicate: 'description', value: 'Public range in Iowa' }]
			},
			via: 'chat'
		});
		expect(created).toBe(true);
		const [pair] = await store.listMergeCandidates();
		expect(pair).toMatchObject({ origin: 'identity', keep_id: cody });
		expect(pair!.question).toContain('Long Grove, IA');
		const other = (await store.getEntity(otherEntityId))!;
		expect(other.facts.map((f) => [f.predicate, f.status])).toEqual([
			['description', 'suggested']
		]);
	});

	it('resolves circles from signals and saves them, leaving ambiguous names unknown without a model', async () => {
		const { db, alice, store, cody } = await codyWithWrongResearch();
		await importLinkedIn(store);
		const sam = db.rows('knowledge_entities').find((e) => e.name === 'Sam Rivera')!.id;
		const { resolveCircles } = await import('./circles');
		const result = await resolveCircles(db, alice, [cody, sam], { decider: null });
		const byId = new Map(result.decisions.map((d) => [d.entityId, d]));
		expect(byId.get(sam)).toMatchObject({ circle: 'inner', source: 'signals' });
		expect(byId.get(cody)).toMatchObject({ circle: 'unknown', reason: 'model_unsure' });
		expect(result.ambiguous).toBe(1);
		expect(db.rows('knowledge_entities').find((e) => e.id === sam)).toMatchObject({
			circle: 'inner',
			circle_source: 'signals'
		});
		// "unknown" from a missing model is not stored, so the next run can still decide it.
		expect(
			db.rows('knowledge_entities').find((e) => e.id === cody)?.circle_source
		).toBeUndefined();
	});
});

describe('changing what an entry is', () => {
	// The Griffin case: a person read out of a list of companies and filed as an organization.
	async function griffinAsOrg(store: KnowledgeStore) {
		const receipt = await store.record(
			{
				entities: [
					{ ref: 'g', kind: 'org', name: 'Griffin Davis' },
					{ ref: 'k', kind: 'person', name: 'Krystal Ball' }
				],
				facts: [
					{ subject: 'g', predicate: 'founded', value: '2021' },
					{ subject: 'g', predicate: 'description', value: 'A warm follow-up' },
					{ subject: 'k', predicate: 'works_at', object: 'g' }
				]
			},
			{ via: 'chat' }
		);
		return receipt.entities.find((e) => e.name === 'Griffin Davis')!.id;
	}
	const statusOf = (db: FakeDb, predicate: string) =>
		db.rows('knowledge_facts').find((f) => f.predicate === predicate)!.status;

	it('makes an organization a person and retracts only what no longer fits', async () => {
		const { db, store } = setup();
		const id = await griffinAsOrg(store);
		db.rows('knowledge_entities').find((e) => e.id === id)!.enriched_at =
			'2026-11-22T01:46:30Z';

		const change = await store.changeEntityKind(id, 'person');

		expect(change).toMatchObject({ kind: 'person', previous_kind: 'org', retracted: 2 });
		const row = db.rows('knowledge_entities').find((e) => e.id === id)!;
		expect(row.kind).toBe('person');
		// Researched as a company: it counts as not researched once it is a person.
		expect(row.enriched_at).toBeNull();
		expect(statusOf(db, 'founded')).toBe('retracted'); // a person has no founding year
		expect(statusOf(db, 'works_at')).toBe('retracted'); // nobody works at a person
		expect(statusOf(db, 'description')).toBe('active');
		// A change the owner made by hand: an import's Undo keeps this entry.
		expect(row.edited_at).toEqual(expect.any(String));
	});

	it('marks a rename or summary the owner typed, but not one a background job made', async () => {
		const { db, store } = setup();
		const id = await griffinAsOrg(store);
		const row = () => db.rows('knowledge_entities').find((e) => e.id === id)!;

		await store.updateEntity(id, { name: 'Griffin D.' });
		expect(row().name).toBe('Griffin D.');
		expect(row().edited_at ?? null).toBeNull();

		await store.updateEntity(id, { circle: 'inner' }, { byOwner: true });
		expect(row().edited_at ?? null).toBeNull();

		await store.updateEntity(id, { summary: 'Met at the expo' }, { byOwner: true });
		expect(row().edited_at).toEqual(expect.any(String));
	});

	describe('renaming keeps the old name findable', () => {
		const aliases = (db: FakeDb, id: string) =>
			db.rows('knowledge_facts').filter((f) => f.entity_id === id && f.predicate === 'alias');

		it('saves the old name as a private "Also known as" and says which detail it added', async () => {
			const { db, alice, store } = setup();
			const id = await griffinAsOrg(store);

			const result = await store.updateEntity(id, { name: 'GD Holdings' });

			expect(db.rows('knowledge_entities').find((e) => e.id === id)!.name).toBe(
				'GD Holdings'
			);
			expect(aliases(db, id)).toEqual([
				expect.objectContaining({
					id: result.alias_fact_id,
					value_text: 'Griffin Davis',
					scope: 'private',
					owner_user_id: alice,
					created_via: 'manual',
					status: 'active'
				})
			]);
			// Searching the old name still finds the entry.
			const found = await store.search('Griffin Davis');
			expect(found.map((hit) => hit.id)).toContain(id);
			// An Undo deletes that detail and puts the name back without leaving the new one behind.
			await store.deleteFact(result.alias_fact_id!);
			expect(
				await store.updateEntity(id, { name: 'Griffin Davis' }, { keepOldName: false })
			).toEqual({ alias_fact_id: null });
			expect(aliases(db, id)).toEqual([]);
		});

		it('saves nothing when only the capitals or spacing change, or the name is not part of the edit', async () => {
			const { db, store } = setup();
			const id = await griffinAsOrg(store);

			expect(await store.updateEntity(id, { name: '  griffin   DAVIS ' })).toEqual({
				alias_fact_id: null
			});
			expect(db.rows('knowledge_entities').find((e) => e.id === id)!.name).toBe(
				'griffin   DAVIS'
			);
			expect(await store.updateEntity(id, { summary: 'Met at the expo' })).toEqual({
				alias_fact_id: null
			});
			expect(await store.updateEntity(id, {})).toEqual({ alias_fact_id: null });
			expect(aliases(db, id)).toEqual([]);
		});

		it('never adds an old name twice, and leaves an alias that matches the new name alone', async () => {
			const { db, store } = setup();
			const id = await griffinAsOrg(store);
			await store.record(
				{ facts: [{ subject: id, predicate: 'alias', value: 'griffin davis' }] },
				{ via: 'import' }
			);
			const [imported] = aliases(db, id);

			// The old name is already an alias (written in another case): nothing new is added.
			expect(await store.updateEntity(id, { name: 'GD Holdings' })).toEqual({
				alias_fact_id: null
			});
			expect(aliases(db, id)).toEqual([imported]);

			// Renaming back to a name that is an alias keeps that alias and adds the other name.
			const back = await store.updateEntity(id, { name: 'Griffin Davis' });
			expect(aliases(db, id).map((f) => f.value_text)).toEqual([
				'griffin davis',
				'GD Holdings'
			]);
			expect(back.alias_fact_id).toBe(aliases(db, id)[1]!.id);

			// A later import that names the same alias lands on the saved row.
			const receipt = await store.record(
				{ facts: [{ subject: id, predicate: 'alias', value: 'GD Holdings' }] },
				{ via: 'import' }
			);
			expect(receipt.facts).toMatchObject({ added: 0, existing: 1 });
			expect(aliases(db, id)).toHaveLength(2);
		});

		it('still renames when the old name cannot be read or saved', async () => {
			const { db, store } = setup();
			const id = await griffinAsOrg(store);
			const from = db.from.bind(db);
			let failing: 'save' | 'read' = 'save';
			db.from = (table: string) => {
				const query = from(table);
				if (failing === 'save' && table === 'knowledge_facts')
					query.insert = () => {
						throw new Error('connection reset');
					};
				if (failing === 'read' && table === 'knowledge_entities') {
					const select = query.select.bind(query);
					query.select = (cols?: string) => {
						if (cols === 'name') throw new Error('connection reset');
						return select(cols);
					};
				}
				return query;
			};

			expect(await store.updateEntity(id, { name: 'Griffin D.' })).toEqual({
				alias_fact_id: null
			});
			expect(db.rows('knowledge_entities').find((e) => e.id === id)!.name).toBe('Griffin D.');

			failing = 'read';
			expect(await store.updateEntity(id, { name: 'Griffin Holdings' })).toEqual({
				alias_fact_id: null
			});
			expect(db.rows('knowledge_entities').find((e) => e.id === id)!.name).toBe(
				'Griffin Holdings'
			);
			expect(aliases(db, id)).toEqual([]);
		});

		it("refuses to rename someone else's entry and saves no alias on it", async () => {
			const { db, store, bobStore } = setup();
			const id = await griffinAsOrg(store);
			await expect(bobStore.updateEntity(id, { name: 'Taken' })).rejects.toMatchObject({
				code: 'NOT_FOUND'
			});
			expect(db.rows('knowledge_entities').find((e) => e.id === id)!.name).toBe(
				'Griffin Davis'
			);
			expect(aliases(db, id)).toEqual([]);
		});
	});

	it('names the same-name entry of the new kind and asks whether they are the same', async () => {
		const { db, alice, store } = setup();
		const id = await griffinAsOrg(store);
		const person = (
			await store.record(
				{ entities: [{ ref: 'p', kind: 'person', name: 'Griffin Davis' }], facts: [] },
				{ via: 'backfill' }
			)
		).entities[0]!.id;
		expect(person).not.toBe(id);

		const change = await store.changeEntityKind(id, 'person');

		expect(change.same_name).toEqual([{ id: person, name: 'Griffin Davis' }]);
		const question = db
			.rows('knowledge_merge_candidates')
			.find((c) => c.owner_user_id === alice && [c.entity_a, c.entity_b].includes(id));
		expect([question?.entity_a, question?.entity_b].sort()).toEqual([id, person].sort());
	});

	it('does nothing when the kind is already right', async () => {
		const { db, store } = setup();
		const id = await griffinAsOrg(store);
		const change = await store.changeEntityKind(id, 'org');
		expect(change).toMatchObject({ retracted: 0, same_name: [] });
		expect(statusOf(db, 'founded')).toBe('active');
	});

	it("refuses someone else's entry, the user's own entry, and unknown kinds", async () => {
		const { db, store, bobStore } = setup();
		const id = await griffinAsOrg(store);
		await expect(bobStore.changeEntityKind(id, 'person')).rejects.toMatchObject({
			code: 'NOT_FOUND'
		});
		expect(db.rows('knowledge_entities').find((e) => e.id === id)!.kind).toBe('org');
		const self = await store.ensureSelf();
		await expect(store.changeEntityKind(self, 'org')).rejects.toMatchObject({
			code: 'INVALID'
		});
		await expect(store.changeEntityKind(id, 'company' as never)).rejects.toMatchObject({
			code: 'INVALID'
		});
	});
});

describe('focus brief: everything known about one entry, before the chat starts', () => {
	// What production looked like on 2026-11-21: "Griffin Davis" filed as an organization from one
	// line in a context doc, while a separate person entry held the employer and the real work.
	async function griffinWorld() {
		const world = setup();
		const { db, alice, store } = world;
		const project = randomUUID();
		db.rows('onto_projects').push({ id: project, name: 'Wayne Strategies', deleted_at: null });
		const doc = (title: string, content: string) => {
			const id = randomUUID();
			db.rows('onto_documents').push({
				id,
				title,
				content,
				project_id: project,
				deleted_at: null,
				updated_at: '2026-11-20T00:00:00Z'
			});
			return id;
		};
		const contextDoc = doc(
			'Wayne Strategies Context',
			'Sequence: Murtech → Oceanetics → Cutlass; Griffin is a warm follow-up.'
		);
		const pitchDoc = doc(
			'Pitch Desk',
			'Griffin Davis produces Breaking Points. Reach him at griffin@breakingpoints.com about the story page.'
		);
		const unlinkedDoc = doc(
			'Email drafts',
			'Draft for Griffin Davis: following up on the Breaking Points story page sketch.'
		);
		const task = randomUUID();
		db.rows('onto_tasks').push({
			id: task,
			title: 'Follow up with Griffin Davis',
			description: 'Breaking Points story page',
			project_id: project,
			deleted_at: null,
			updated_at: '2026-11-19T00:00:00Z'
		});

		const org = (
			await store.record(
				{ entities: [{ ref: 'g', kind: 'org', name: 'Griffin Davis' }], facts: [] },
				{ via: 'chat' }
			)
		).entities[0]!.id;
		const saved = await store.record(
			{
				entities: [
					{ ref: 'p', kind: 'person', name: 'Griffin Davis' },
					{ ref: 'bp', kind: 'org', name: 'Breaking Points' }
				],
				facts: [{ subject: 'p', predicate: 'works_at', object: 'bp' }]
			},
			{ via: 'backfill' }
		);
		const person = saved.entities.find((e) => e.kind === 'person')!.id;
		expect(person).not.toBe(org);
		const link = (entity_id: string, record_kind: string, record_id: string, quote?: string) =>
			db.rows('knowledge_record_links').push({
				id: randomUUID(),
				entity_id,
				owner_user_id: alice,
				record_kind,
				record_id,
				quote: quote ?? null,
				created_via: 'system',
				created_at: '2026-11-18T00:00:00Z'
			});
		link(org, 'document', contextDoc, '…Cutlass; Griffin is a warm follow-up…');
		link(person, 'document', pitchDoc);
		link(person, 'task', task);
		return { ...world, org, person, contextDoc, pitchDoc, unlinkedDoc, task };
	}

	it('pulls in the same-name copy, its employer and its linked work', async () => {
		const { db, alice, store, org, person, pitchDoc, task } = await griffinWorld();
		const brief = (await loadKnowledgeFocusBrief(store, db, alice, org))!;

		expect(brief.entity).toMatchObject({ id: org, kind: 'org', name: 'Griffin Davis' });
		expect(brief.twins).toHaveLength(1);
		expect(brief.twins[0]).toMatchObject({ id: person, kind: 'person', why: 'same_name' });
		// The lead research never had: the copy says where he works.
		expect(brief.twins[0]!.facts).toEqual([
			expect.objectContaining({ predicate: 'works_at', value: 'Breaking Points' })
		]);
		expect(brief.records.map((r) => [r.id, r.via])).toEqual([
			[expect.any(String), 'linked'],
			[pitchDoc, 'twin'],
			[task, 'twin']
		]);
		expect(brief.projects).toEqual([
			expect.objectContaining({ name: 'Wayne Strategies', records: 3 })
		]);
	});

	it('never puts an email address or phone number from a record into the brief', async () => {
		const { db, alice, store, org } = await griffinWorld();
		const text = renderKnowledgeFocusBlock(
			(await loadKnowledgeFocusBrief(store, db, alice, org))!
		);
		expect(text).toContain('Griffin Davis produces Breaking Points');
		expect(text).not.toContain('griffin@breakingpoints.com');
		expect(text).toContain('[email]');
	});

	it('finds unlinked records by full name only when the client is user-scoped', async () => {
		const { db, alice, store, org, unlinkedDoc } = await griffinWorld();
		const without = (await loadKnowledgeFocusBrief(store, db, alice, org))!;
		expect(without.records.some((r) => r.id === unlinkedDoc)).toBe(false);

		const withText = (await loadKnowledgeFocusBrief(store, db, alice, org, {
			textSearch: true
		}))!;
		const found = withText.records.find((r) => r.id === unlinkedDoc)!;
		expect(found).toMatchObject({ via: 'text', title: 'Email drafts' });
		// Already-listed records are not repeated as text matches.
		expect(new Set(withText.records.map((r) => r.id)).size).toBe(withText.records.length);
	});

	it('renders the entry id, the copy, what is missing and how to work, within the budget', async () => {
		const { db, alice, store, org, person } = await griffinWorld();
		const text = renderKnowledgeFocusBlock(
			(await loadKnowledgeFocusBrief(store, db, alice, org, { textSearch: true }))!
		);
		expect(text).toContain(`entry id ${org}`);
		expect(text).toContain(`entry id ${person}`);
		expect(text).toContain('Probably the same one, saved separately');
		expect(text).toContain('Works at: Breaking Points');
		expect(text).toContain('Still missing:');
		expect(text).toContain('never researched');
		expect(text.endsWith(KNOWLEDGE_FOCUS_GUIDANCE)).toBe(true);
		expect(text.length).toBeLessThan(9_000 + KNOWLEDGE_FOCUS_GUIDANCE.length + 10);
	});

	it('opens by saying what the entry is, and gives a research model the leads without ids or chat wording', async () => {
		const { db, alice, store, org, person } = await griffinWorld();
		const brief = (await loadKnowledgeFocusBrief(store, db, alice, org, { textSearch: true }))!;
		const chat = renderKnowledgeFocusBlock(brief);
		expect(
			chat.startsWith("## This chat is about one entry in the user's knowledge graph")
		).toBe(true);
		expect(chat.indexOf('## In focus:')).toBeLessThan(chat.indexOf('## Your job in this chat'));

		const research = renderKnowledgeFocusBrief(brief, { audience: 'research' });
		expect(research.startsWith('Entry: Griffin Davis · filed as organization')).toBe(true);
		expect(research).toContain('Works at: Breaking Points');
		expect(research).toContain('Their details are leads about this entry');
		for (const noise of [org, person, 'entry id', 'opened this chat', 'tell the user'])
			expect(research).not.toContain(noise);
	});

	it("is empty for another user's entry and for ids that are not entries", async () => {
		const { db, bob, bobStore, org } = await griffinWorld();
		expect(await loadKnowledgeFocusBrief(bobStore, db, bob, org)).toBeNull();
		expect(await loadKnowledgeFocusBrief(bobStore, db, bob, 'not-an-id')).toBeNull();
	});
});

describe('a phone import after a LinkedIn import', () => {
	const LINKEDIN_FIRST = `First Name,Last Name,URL,Email Address,Company,Position,Connected On
Maya,Chen,https://www.linkedin.com/in/maya-chen,maya@example.org,The Cadre,Deployment Strategist,03 Feb 2025
Michael,Smith,https://www.linkedin.com/in/michael-smith,,Palantir,Engineer,16 Nov 2026
`;
	const PHONE = [
		// Same full name as the LinkedIn person, with an older job on the card.
		'BEGIN:VCARD\nVERSION:3.0\nN:Chen;Maya;;;\nFN:Maya Chen\nEMAIL:maya@example.org\nORG:OldCo;\nTITLE:Analyst\nTEL;type=CELL:(410) 555-0101\nEND:VCARD',
		// A nickname of the other LinkedIn person: a new card (the endpoint asks "same person?").
		'BEGIN:VCARD\nVERSION:3.0\nN:Smith;Mike;;;\nFN:Mike Smith\nTEL;type=CELL:(410) 555-0102\nEND:VCARD',
		// Someone new, at the LinkedIn company written without "The".
		'BEGIN:VCARD\nVERSION:3.0\nN:Park;Jin;;;\nFN:Jin Park\nORG:Cadre;\nTEL;type=CELL:(410) 555-0103\nEND:VCARD',
		'BEGIN:VCARD\nVERSION:3.0\nN:;;;;\nFN:Corner Dental\nORG:Corner Dental;\nTEL;type=WORK:(410) 555-0144\nX-ABShowAs:COMPANY\nEND:VCARD'
	].join('\n');

	async function linkedInThenPhone(options: Parameters<KnowledgeStore['record']>[1]) {
		const ctx = setup();
		const li = parseContactFile('Connections.csv', LINKEDIN_FIRST)!;
		const first = planContactImport(li.contacts, { format: li.format, sourceRef: 'file' });
		first.sources = [{ ref: 'file', type: 'import', title: 'Connections.csv' }];
		await ctx.store.record(first, { via: 'import' });
		const before = JSON.stringify([
			ctx.db.rows('knowledge_entities'),
			ctx.db.rows('knowledge_facts'),
			ctx.db.rows('knowledge_entity_keys'),
			ctx.db.rows('knowledge_merge_candidates'),
			ctx.db.rows('knowledge_sources')
		]);
		const phone = parseContactFile('contacts.vcf', PHONE)!;
		const { batch } = planContactImportWithRefs(phone.contacts, {
			format: phone.format,
			sourceRef: 'file'
		});
		batch.sources = [{ ref: 'file', type: 'import', title: 'contacts.vcf' }];
		const receipt = await ctx.store.record(batch, options);
		const after = JSON.stringify([
			ctx.db.rows('knowledge_entities'),
			ctx.db.rows('knowledge_facts'),
			ctx.db.rows('knowledge_entity_keys'),
			ctx.db.rows('knowledge_merge_candidates'),
			ctx.db.rows('knowledge_sources')
		]);
		return { ...ctx, receipt, changed: before !== after };
	}
	const entity = (db: FakeDb, name: string) =>
		db.rows('knowledge_entities').filter((e) => e.name === name);
	const factsOf = (db: FakeDb, id: string, predicate: string) =>
		db
			.rows('knowledge_facts')
			.filter((f) => f.entity_id === id && f.predicate === predicate)
			.map((f) => [
				f.value_text ?? null,
				f.status,
				f.object_entity_id
					? db.rows('knowledge_entities').find((e) => e.id === f.object_entity_id)?.name
					: null
			]);

	it('lands a contact with the same email and full name on the LinkedIn person and keeps the newer job current', async () => {
		const { db, alice } = await linkedInThenPhone({ via: 'import', fillOnly: true });
		expect(people(db, alice)).toEqual(['Jin Park', 'Maya Chen', 'Michael Smith', 'Mike Smith']);
		const maya = entity(db, 'Maya Chen')[0]!;
		expect(factsOf(db, maya.id, 'phone').map((f) => f[0])).toEqual(['+14105550101']);
		// LinkedIn's job stays; the phone's older one is a suggestion beside it.
		expect(
			factsOf(db, maya.id, 'headline')
				.map((f) => `${f[0]}: ${f[1]}`)
				.sort()
		).toEqual(['Analyst at OldCo: suggested', 'Deployment Strategist at The Cadre: active']);
		expect(
			factsOf(db, maya.id, 'works_at')
				.map((f) => `${f[2]}: ${f[1]}`)
				.sort()
		).toEqual(['OldCo: suggested', 'The Cadre: active']);
		expect(maya.summary).toBe('Deployment Strategist at The Cadre');
		// How she was met is not rewritten to "phone".
		const me = db
			.rows('knowledge_entities')
			.find((e) => e.is_self && e.owner_user_id === alice)!;
		const knows = db
			.rows('knowledge_facts')
			.find((f) => f.entity_id === me.id && f.object_entity_id === maya.id)!;
		expect(knows.qualifiers.via).toBe('linkedin');
	});

	it('still protects a headline that sits past the first page of existing details', async () => {
		const ctx = setup();
		await importLinkedIn(ctx.store);
		const maya = entity(ctx.db, 'Maya Chen')[0]!;
		// A long-lived card: more details than one page of the "what is already here" read, with
		// the LinkedIn headline last in id order.
		await ctx.db.from('knowledge_facts').insert(
			Array.from({ length: 620 }, (_, i) => ({
				entity_id: maya.id,
				predicate: 'alias',
				value_text: `alias ${i}`,
				scope: 'private',
				owner_user_id: ctx.alice,
				created_via: 'manual'
			}))
		);
		const headline = ctx.db
			.rows('knowledge_facts')
			.find((f) => f.entity_id === maya.id && f.predicate === 'headline')!;
		headline.id = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
		await ctx.store.record(
			{
				entities: [{ ref: 'p', id: maya.id }],
				facts: [{ subject: 'p', predicate: 'headline', value: 'Analyst at OldCo' }]
			},
			{ via: 'import', fillOnly: true }
		);
		expect(
			factsOf(ctx.db, maya.id, 'headline')
				.map((f) => `${f[0]}: ${f[1]}`)
				.sort()
		).toEqual(['Analyst at OldCo: suggested', 'Deployment Strategist at Palantir: active']);
	});

	it('without fillOnly the phone would replace the LinkedIn job (the guard is what protects it)', async () => {
		const { db } = await linkedInThenPhone({ via: 'import' });
		const maya = entity(db, 'Maya Chen')[0]!;
		expect(
			factsOf(db, maya.id, 'headline')
				.map((f) => `${f[0]}: ${f[1]}`)
				.sort()
		).toEqual(['Analyst at OldCo: active', 'Deployment Strategist at The Cadre: superseded']);
	});

	it('reuses a company whose name differs only by "The" or punctuation', async () => {
		const { db } = await linkedInThenPhone({ via: 'import', fillOnly: true });
		const orgs = db
			.rows('knowledge_entities')
			.filter((e) => e.kind === 'org')
			.map((e) => e.name)
			.sort();
		expect(orgs).toEqual(['Corner Dental', 'OldCo', 'Palantir', 'The Cadre']);
		const jin = entity(db, 'Jin Park')[0]!;
		expect(factsOf(db, jin.id, 'works_at').map((f) => f[2])).toEqual(['The Cadre']);
	});

	it('saves a business card as an organization, not someone the user knows', async () => {
		const { db } = await linkedInThenPhone({ via: 'import', fillOnly: true });
		const dental = entity(db, 'Corner Dental');
		expect(dental.map((e) => e.kind)).toEqual(['org']);
		expect(factsOf(db, dental[0]!.id, 'phone').map((f) => f[0])).toEqual(['+14105550144']);
		expect(
			db.rows('knowledge_facts').filter((f) => f.object_entity_id === dental[0]!.id)
		).toEqual([]);
	});

	it('a dry run reports the same outcome and saves nothing', async () => {
		const { receipt, changed } = await linkedInThenPhone({
			via: 'import',
			fillOnly: true,
			dryRun: true
		});
		expect(changed).toBe(false);
		const outcome = Object.fromEntries(
			receipt.entities.filter((e) => e.ref !== 'self').map((e) => [e.name, e.matched])
		);
		expect(outcome).toEqual({
			'Maya Chen': 'key',
			'Mike Smith': 'created',
			'Jin Park': 'created',
			OldCo: 'created',
			'The Cadre': 'name',
			'Corner Dental': 'created'
		});
	});

	it('stamps what an import creates with its run, and nothing that was already there', async () => {
		const run = randomUUID();
		const { db } = await linkedInThenPhone({
			via: 'import',
			fillOnly: true,
			runId: run,
			trackRun: true
		});
		expect(
			db
				.rows('knowledge_entities')
				.filter((e) => e.run_id === run)
				.map((e) => e.name)
				.sort()
		).toEqual(['Corner Dental', 'Jin Park', 'Mike Smith', 'OldCo']);
		const maya = entity(db, 'Maya Chen')[0]!;
		expect(
			db
				.rows('knowledge_entity_keys')
				.filter((k) => k.entity_id === maya.id)
				.map((k) => [k.key_type, k.run_id === run])
				.sort()
		).toEqual([
			['email', false],
			['external', false],
			['external', true],
			['linkedin', false],
			['phone', true]
		]);
	});
});

describe('"Don\'t save" on a web search\'s find', () => {
	const entry = (db: FakeDb, owner: string, extra: Row): string => {
		const id = randomUUID();
		db.rows('knowledge_entities').push({
			id,
			kind: 'person',
			name: 'Someone',
			normalized_name: 'someone',
			scope: 'private',
			owner_user_id: owner,
			is_self: false,
			status: 'active',
			merged_into_id: null,
			...extra
		});
		return id;
	};
	const has = (db: FakeDb, id: string) =>
		db.rows('knowledge_entities').some((row) => row.id === id);

	it("removes an entry research created that is still outside the user's world", async () => {
		const { db, store, alice } = setup();
		const found = entry(db, alice, { created_via: 'enrichment', circle: 'public' });
		await store.discardFoundEntry(found);
		expect(has(db, found)).toBe(false);
	});

	it('refuses anything the user already had or has since said they know', async () => {
		const { db, store, alice, bob } = setup();
		// A client the user typed in, which a search happened to match by name.
		const own = entry(db, alice, { created_via: 'manual', circle: 'inner' });
		// A web find the user clicked "I know them" on; a reloaded chat still shows "Don't save".
		const adopted = entry(db, alice, { created_via: 'enrichment', circle: 'inner' });
		// Someone else's entry.
		const theirs = entry(db, bob, { created_via: 'enrichment', circle: 'public' });
		for (const id of [own, adopted, theirs]) {
			await expect(store.discardFoundEntry(id)).rejects.toThrow(/part of your knowledge/);
			expect(has(db, id)).toBe(true);
		}
	});

	it("takes research's own facts about the find with it", async () => {
		const { db, store, alice } = setup();
		const asked = entry(db, alice, { created_via: 'manual', circle: 'inner' });
		const org = entry(db, alice, { kind: 'org', created_via: 'enrichment', circle: 'public' });
		db.rows('knowledge_facts').push({
			id: randomUUID(),
			entity_id: asked,
			predicate: 'works_at',
			object_entity_id: org,
			value_text: null,
			scope: 'private',
			owner_user_id: alice,
			status: 'active',
			created_via: 'enrichment'
		});
		await store.discardFoundEntry(org);
		expect(has(db, org)).toBe(false);
	});

	it('keeps a find that an import, a link or a tag has since attached to', async () => {
		const { db, store, alice } = setup();
		const fact = (subject: string, object: string, via: string) =>
			db.rows('knowledge_facts').push({
				id: randomUUID(),
				entity_id: subject,
				predicate: 'works_at',
				object_entity_id: object,
				value_text: null,
				scope: 'private',
				owner_user_id: alice,
				status: 'active',
				created_via: via
			});
		// A LinkedIn import matched a connection's company to the org a search found.
		const imported = entry(db, alice, { created_via: 'import', circle: 'inner' });
		const org = entry(db, alice, { kind: 'org', created_via: 'enrichment', circle: 'public' });
		fact(imported, org, 'import');
		// A task links to another find; a third is tagged in a document.
		const linked = entry(db, alice, { created_via: 'enrichment', circle: 'public' });
		db.rows('knowledge_record_links').push({
			id: randomUUID(),
			entity_id: linked,
			owner_user_id: alice,
			record_kind: 'task',
			record_id: randomUUID(),
			created_via: 'task'
		});
		const tagged = entry(db, alice, { created_via: 'enrichment', circle: 'public' });
		db.rows('knowledge_mentions').push({
			id: randomUUID(),
			entity_id: tagged,
			owner_user_id: alice,
			record_kind: 'document',
			record_id: randomUUID()
		});
		for (const id of [org, linked, tagged]) {
			await expect(store.discardFoundEntry(id)).rejects.toThrow(/was kept/);
			expect(has(db, id)).toBe(true);
		}
		expect(db.rows('knowledge_facts').filter((f) => f.object_entity_id === org)).toHaveLength(
			1
		);
	});
});

describe('clean up: removed names stay removed, and the queue shows the likeliest junk first', () => {
	const orgNames = (db: FakeDb, owner: string, status = 'active') =>
		db
			.rows('knowledge_entities')
			.filter((e) => e.owner_user_id === owner && e.kind === 'org' && e.status === status)
			.map((e) => e.name)
			.sort();

	/** An organization read out of `tasks` tasks, as the task reader files it. */
	async function fromTasks(store: KnowledgeStore, name: string, tasks = 1) {
		const receipt = await store.record(
			{
				entities: [{ ref: 'o', kind: 'org', name }],
				facts: [],
				links: Array.from({ length: tasks }, () => ({
					entity: 'o',
					record_kind: 'task' as const,
					record_id: randomUUID(),
					quote: `Something about ${name} here.`
				}))
			},
			{ via: 'task' }
		);
		return receipt.entities[0]?.id ?? null;
	}

	it('does not file a removed name again when a task, a doc or a chat reads it', async () => {
		const { db, alice, store } = setup();
		const desk = (await fromTasks(store, 'Desk'))!;
		expect(await store.removeEntries([desk])).toEqual([desk]);
		expect(orgNames(db, alice)).toEqual([]);

		for (const via of ['task', 'backfill', 'system', 'chat', 'enrichment'] as const) {
			const again = await store.record(
				{ entities: [{ ref: 'o', kind: 'org', name: 'desk' }], facts: [] },
				{ via }
			);
			expect(again.entities).toEqual([]);
			expect(again.problems[0]?.message).toContain('was removed from your knowledge');
		}
		// The same company name written another way is the same removed name.
		expect(await fromTasks(store, 'The Desk')).toBeNull();
		expect(orgNames(db, alice)).toEqual([]);
		// A person called Desk is a different thing and still files.
		await store.record(
			{ entities: [{ ref: 'p', kind: 'person', name: 'Desk' }], facts: [] },
			{ via: 'task' }
		);
		expect(db.rows('knowledge_entities').filter((e) => e.kind === 'person')).toHaveLength(1);
	});

	it('still lets the user type a removed name back in, and Undo brings the entry back', async () => {
		const { db, alice, store } = setup();
		const desk = (await fromTasks(store, 'Desk'))!;
		await store.removeEntries([desk]);
		const typed = await store.record(
			{ entities: [{ ref: 'o', kind: 'org', name: 'Desk' }], facts: [] },
			{ via: 'manual' }
		);
		expect(typed.entities[0]?.matched).toBe('created');

		const { db: db2, alice: alice2, store: store2 } = setup();
		const email = (await fromTasks(store2, 'Email'))!;
		await store2.removeEntries([email]);
		expect(await store2.restoreEntries([email])).toEqual([email]);
		expect(orgNames(db2, alice2)).toEqual(['Email']);
		// Back in the list, so the next read lands on it instead of being refused.
		expect(await fromTasks(store2, 'Email')).toBe(email);
		expect(orgNames(db, alice)).toEqual(['Desk']);
	});

	it("removes and restores only the caller's own entries, never their own entry", async () => {
		const { store, bobStore } = setup();
		const desk = (await fromTasks(store, 'Desk'))!;
		const self = await store.ensureSelf();
		expect(await bobStore.removeEntries([desk])).toEqual([]);
		expect(await store.removeEntries([desk, self, 'not-an-id'])).toEqual([desk]);
		expect(await bobStore.restoreEntries([desk])).toEqual([]);
		// Entries the sorter dropped as "not a name" are not an Undo's to bring back.
		const { db, store: other } = setup();
		const gpu = (await fromTasks(other, 'GPU'))!;
		Object.assign(db.rows('knowledge_entities').find((e) => e.id === gpu)!, {
			status: 'hidden',
			hidden_reason: 'not_a_name'
		});
		expect(await other.restoreEntries([gpu])).toEqual([]);
	});

	it('takes a removed company off the cards of the people tied to it', async () => {
		const { store } = setup();
		const receipt = await store.record(
			{
				entities: [
					{ ref: 'p', kind: 'person', name: 'Sam Rivera' },
					{ ref: 'o', kind: 'org', name: 'Desk' }
				],
				facts: [{ subject: 'p', predicate: 'works_at', object: 'o' }]
			},
			{ via: 'task' }
		);
		const sam = receipt.entities.find((e) => e.ref === 'p')!.id;
		const desk = receipt.entities.find((e) => e.ref === 'o')!.id;
		const employers = async () =>
			(await store.getEntity(sam))!.facts
				.filter((f) => f.predicate === 'works_at')
				.map((f) => f.entity?.name);
		expect(await employers()).toEqual(['Desk']);
		await store.removeEntries([desk]);
		expect(await employers()).toEqual([]);
		await store.restoreEntries([desk]);
		expect(await employers()).toEqual(['Desk']);
	});

	async function seedQueue() {
		const ctx = setup();
		const { db, alice, store } = ctx;
		const murtech = (await fromTasks(store, 'Murtech', 3))!;
		const murtechInc = (await fromTasks(store, 'Murtech, Inc'))!;
		const desk = (await fromTasks(store, 'Desk'))!;
		const anduril = (await fromTasks(store, 'Anduril Industries', 5))!;
		// Someone works at Murtech.
		await store.record(
			{
				entities: [{ ref: 'p', kind: 'person', name: 'Sam Rivera' }],
				facts: [{ subject: 'p', predicate: 'works_at', object: murtech }]
			},
			{ via: 'manual' }
		);
		// A LinkedIn company: made by the import, carrying LinkedIn's company key, one person.
		const linked = await store.record(
			{
				entities: [
					{ ref: 'o', kind: 'org', name: 'Palantir Technologies' },
					{ ref: 'p', kind: 'person', name: 'Maya Chen' }
				],
				facts: [{ subject: 'p', predicate: 'works_at', object: 'o' }]
			},
			{ via: 'import' }
		);
		const palantir = linked.entities.find((e) => e.ref === 'o')!.id;
		db.rows('knowledge_entity_keys').push({
			id: randomUUID(),
			entity_id: palantir,
			key_type: 'external',
			key_value: 'linkedin-company:abc',
			scope: 'private',
			owner_user_id: alice
		});
		return { ...ctx, murtech, murtechInc, desk, anduril, palantir };
	}

	it('orders the queue by how likely each entry is junk or a duplicate, with the reasons', async () => {
		const { store, murtech, murtechInc, palantir } = await seedQueue();
		const queue = await store.cleanupQueue();
		// The thin half of a likely pair, then the one-word name one task uses and nobody is
		// attached to, then the pair's fuller half, LinkedIn's company with its one person,
		// and last the name five tasks use.
		expect(queue.entries.map((e) => e.name)).toEqual([
			'Murtech, Inc',
			'Desk',
			'Murtech',
			'Palantir Technologies',
			'Anduril Industries'
		]);
		expect(queue.remaining).toBe(5);
		expect(queue.by_source).toEqual({ work: 4, linkedin: 1 });

		const [inc, desk] = queue.entries;
		expect(inc).toMatchObject({ id: murtechInc, sources: ['work'], tasks: 1, people: 0 });
		expect(inc!.reasons).toEqual(['Named in one task', 'No people attached']);
		expect(inc!.similar).toEqual([
			expect.objectContaining({
				id: murtech,
				name: 'Murtech',
				rule: 'ending',
				records: 3,
				people: 1
			})
		]);
		expect(desk!.reasons).toEqual(['Named in one task', 'No people attached']);

		const linkedin = queue.entries.find((e) => e.id === palantir)!;
		expect(linkedin).toMatchObject({
			sources: ['linkedin'],
			people: 1,
			people_names: ['Maya Chen']
		});
		expect(queue.entries.find((e) => e.id === murtech)).toMatchObject({
			tasks: 3,
			people: 1,
			people_names: ['Sam Rivera']
		});
	});

	it('filters by source, leaves out skipped and answered entries, and pairs said to be different', async () => {
		const { store, murtech, murtechInc, desk, palantir } = await seedQueue();
		const linkedin = await store.cleanupQueue({ source: 'linkedin' });
		expect(linkedin.entries.map((e) => e.id)).toEqual([palantir]);
		expect(linkedin.remaining).toBe(1);
		// The per-source numbers don't shrink while one source is picked.
		expect(linkedin.by_source).toEqual({ work: 4, linkedin: 1 });

		// "Keep" is the user's answer: it never comes back. A removed one is gone too.
		await store.updateEntity(desk, { circle: 'inner' });
		await store.removeEntries([palantir]);
		const after = await store.cleanupQueue({ skip: [murtech] });
		expect(after.entries.map((e) => e.name)).toEqual(['Murtech, Inc', 'Anduril Industries']);
		expect(after.by_source).toEqual({ work: 2 });

		await store.markDifferent([murtech, murtechInc]);
		const asked = await store.cleanupQueue();
		expect(asked.entries.find((e) => e.id === murtechInc)!.similar).toEqual([]);
	});

	it("never shows another account's organizations", async () => {
		const { bobStore } = await seedQueue();
		expect(await bobStore.cleanupQueue()).toEqual({ entries: [], remaining: 0, by_source: {} });
	});
});
