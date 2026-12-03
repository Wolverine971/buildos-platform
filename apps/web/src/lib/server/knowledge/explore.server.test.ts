// apps/web/src/lib/server/knowledge/explore.server.test.ts
//
// The explorer's answer (tasker 174, follow-on 2), against a small stand-in database that
// applies the same filters the real one does.
//   failure                                                   trigger
//   an organization reads as a bare name                      a job with a title, filed under another
//   113 organizations "in the same work"                      one shared record is not enough
//   the same organization listed twice                        already under "Organizations"
//   a deleted or unreadable record still counts               deleted task, deleted project, hidden task
//   a hub page takes forever                                  305 records: bounded, batched reads
//   someone else's private entry or link shows up             rows of another owner, even when the
//                                                             client hands them back unfiltered
//   the page breaks before the tree functions are applied     functions missing: same answer by hand
//   your own entry opens on one cut-off list and nothing else  more than 1,000 people known: the real
//                                                             number, plus where names turn up most
import { describe, expect, it, vi } from 'vitest';
import { EXPLORE_GROUP_LIMIT, type ExplorePayload } from '../../components/knowledge/explore-types';
import {
	EXPLORE_MAX_CENTER_LINKS,
	EXPLORE_MAX_RECENT_LINKS,
	EXPLORE_MAX_WORK_ENTRIES,
	findOwnEntryId,
	loadExplore
} from './explore.server';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USER = id(900);
const OTHER = id(901);

// People
const ME = id(1);
const ANN = id(2);
const BEN = id(3);
const CAL = id(4);
const DEE = id(5);
// Organizations: BRC sits inside Recon, which sits inside Corps.
const BRC = id(10);
const RECON = id(11);
const CORPS = id(12);
const ACME = id(13);
const GLOBEX = id(14);
const INITECH = id(15);
const PUBLIC_RADIO = id(16);
// Places: Downtown lies within Baltimore, which lies within Maryland.
const BALTIMORE = id(20);
const DOWNTOWN = id(21);
const MARYLAND = id(22);
const SITE = id(30);
// Another person's private entries.
const SECRET = id(40);
const SECRET_ORG = id(41);
const THEIR_SELF = id(42);

const P1 = id(100);
const P2 = id(101);
const P_DELETED = id(102);
const T1 = id(201);
const T2 = id(202);
const T3 = id(203);
const T_DELETED = id(204);
const T_IN_DELETED_PROJECT = id(205);
const T_HIDDEN = id(206);
const D1 = id(301);
const D2 = id(302);
const D_LOOSE = id(303);

type Row = Record<string, any>;

interface FakeOptions {
	/** The client hands back other owners' rows as if no owner filter had been sent. */
	leaky?: boolean;
	/** The organization tree functions are not in the database yet. */
	noTreeFunctions?: boolean;
	/** Tasks, documents or projects row security hides from this caller. */
	cannotRead?: string[];
	/** A count-only request comes back as an error. */
	failCount?: boolean;
}

/** A stand-in database: rows in memory, filtered and ordered the way the real client would. */
function fakeDb(tables: Record<string, Row[]>, options: FakeOptions = {}) {
	const queries: Array<{
		table: string;
		filters: string[];
		largestList: number;
		countOnly: boolean;
	}> = [];
	const hidden = new Set(options.cannotRead ?? []);
	const mine = (row: Row, viewer: string) =>
		options.leaky || row.owner_user_id === viewer || row.scope === 'public';

	const from = (table: string) => {
		const tests: Array<(row: Row) => boolean> = [];
		const orders: Array<[string, boolean]> = [];
		let window: [number, number] | null = null;
		let max: number | null = null;
		const log = { table, filters: [] as string[], largestList: 0, countOnly: false };
		queries.push(log);
		const add = (label: string, test: (row: Row) => boolean, aboutOwner = false) => {
			log.filters.push(label);
			if (!(aboutOwner && options.leaky)) tests.push(test);
		};
		const matching = (): Row[] =>
			(tables[table] ?? []).filter(
				(row) =>
					tests.every((test) => test(row)) &&
					!(table.startsWith('onto_') && hidden.has(row.id))
			);
		const run = (): Row[] => {
			let rows = matching();
			for (const [column, ascending] of [...orders].reverse())
				rows = [...rows].sort(
					(a, b) =>
						String(a[column]).localeCompare(String(b[column])) * (ascending ? 1 : -1)
				);
			if (window) rows = rows.slice(window[0], window[1] + 1);
			if (max !== null) rows = rows.slice(0, max);
			// The real database never hands back more than 1,000 rows at once.
			return rows.slice(0, 1000);
		};
		const api: any = {
			select: (_columns?: string, opts?: { count?: string; head?: boolean }) => (
				(log.countOnly = opts?.head === true && opts?.count === 'exact'),
				api
			),
			eq: (key: string, value: any) => (
				add(`${key}=eq`, (row) => row[key] === value, key === 'owner_user_id'),
				api
			),
			neq: (key: string, value: any) => (add(`${key}=neq`, (row) => row[key] !== value), api),
			in: (key: string, values: any[]) => {
				log.largestList = Math.max(log.largestList, values.length);
				add(`${key}=in`, (row) => values.includes(row[key]));
				return api;
			},
			is: (key: string, value: any) => (
				add(`${key}=is`, (row) => (row[key] ?? null) === value),
				api
			),
			not: (key: string, _op: string, value: any) => (
				add(`${key}=not`, (row) => (row[key] ?? null) !== value),
				api
			),
			or: (expression: string) => {
				const parts = expression.split(',').map((part) => part.split('.eq.'));
				add(
					`or(${expression})`,
					(row) => parts.some(([key, value]) => String(row[key as string]) === value),
					true
				);
				return api;
			},
			order: (key: string, opts?: { ascending?: boolean }) => (
				orders.push([key, opts?.ascending !== false]),
				api
			),
			limit: (n: number) => ((max = n), api),
			range: (a: number, b: number) => ((window = [a, b]), api),
			maybeSingle: () => Promise.resolve({ data: run()[0] ?? null, error: null }),
			then: (resolve: any, reject: any) =>
				Promise.resolve(
					!log.countOnly
						? { data: run(), error: null }
						: options.failCount
							? { data: null, count: null, error: { message: 'no count today' } }
							: { data: null, count: matching().length, error: null }
				).then(resolve, reject)
		};
		return api;
	};

	const rpc = vi.fn(async (fn: string, args: any) => {
		if (options.noTreeFunctions) return { data: null, error: { code: 'PGRST202' } };
		const entities = tables.knowledge_entities ?? [];
		const facts = tables.knowledge_facts ?? [];
		const viewer = args.p_viewer as string;
		const entry = (entityId: string, kind: string) =>
			entities.find(
				(row) =>
					row.id === entityId &&
					row.kind === kind &&
					row.status === 'active' &&
					mine(row, viewer)
			);
		if (fn === 'knowledge_org_tree') {
			const up = args.p_up === true;
			const out: Row[] = [];
			for (const root of args.p_roots as string[]) {
				if (!entry(root, 'org')) continue;
				out.push({ root_id: root, org_id: root, parent_id: null, depth: 0 });
				const seen = new Set([root]);
				let frontier = [root];
				for (let depth = 1; frontier.length; depth++) {
					const next: string[] = [];
					for (const at of frontier)
						for (const fact of facts) {
							if (fact.predicate !== 'part_of' || fact.status !== 'active') continue;
							if (!mine(fact, viewer)) continue;
							const near = up ? fact.entity_id : fact.object_entity_id;
							const far = up ? fact.object_entity_id : fact.entity_id;
							if (near !== at || seen.has(far) || !entry(far, 'org')) continue;
							seen.add(far);
							out.push({ root_id: root, org_id: far, parent_id: at, depth });
							next.push(far);
						}
					frontier = next;
				}
			}
			return { data: out, error: null };
		}
		if (fn === 'knowledge_org_people') {
			const orgIds = args.p_org_ids as string[];
			return {
				data: facts
					.filter(
						(fact) =>
							['works_at', 'member_of', 'educated_at'].includes(fact.predicate) &&
							orgIds.includes(fact.object_entity_id) &&
							['active', 'suggested', 'disputed'].includes(fact.status) &&
							mine(fact, viewer) &&
							entry(fact.entity_id, 'person') &&
							!entry(fact.entity_id, 'person')?.is_self
					)
					.map((fact) => ({
						person_id: fact.entity_id,
						org_id: fact.object_entity_id,
						predicate: fact.predicate,
						is_current:
							!fact.valid_to &&
							fact.qualifiers?.current !== false &&
							!('end' in (fact.qualifiers ?? {})),
						title: fact.qualifiers?.title ?? fact.qualifiers?.role ?? null
					})),
				error: null
			};
		}
		return { data: null, error: { code: 'PGRST202' } };
	});
	return { db: { from, rpc }, queries, rpc };
}

// --- The world ------------------------------------------------------------------------------

let clock = 0;
const stamp = () => new Date(Date.UTC(2026, 0, 1) + ++clock * 60_000).toISOString();

const entity = (entityId: string, kind: string, name: string, extra: Row = {}): Row => ({
	id: entityId,
	kind,
	name,
	is_self: false,
	status: 'active',
	scope: 'private',
	owner_user_id: USER,
	merged_into_id: null,
	...extra
});

const fact = (subject: string, predicate: string, object: string, extra: Row = {}): Row => ({
	id: id(5000 + ++clock),
	entity_id: subject,
	predicate,
	object_entity_id: object,
	qualifiers: {},
	valid_to: null,
	status: 'active',
	scope: 'private',
	owner_user_id: USER,
	observed_at: stamp(),
	...extra
});

/** `entry` is named in `record`. Later calls are newer. */
const named = (entry: string, record: string, owner = USER): Row => ({
	id: id(7000 + ++clock),
	entity_id: entry,
	record_kind: [D1, D2, D_LOOSE].includes(record) ? 'document' : 'task',
	record_id: record,
	owner_user_id: owner,
	created_at: stamp()
});

const task = (taskId: string, title: string, projectId: string | null, extra: Row = {}): Row => ({
	id: taskId,
	title,
	project_id: projectId,
	state_key: 'todo',
	deleted_at: null,
	created_at: stamp(),
	...extra
});

function world(): Record<string, Row[]> {
	return {
		knowledge_entities: [
			entity(ME, 'person', 'Me Myself', { is_self: true }),
			entity(ANN, 'person', 'Ann Reyes'),
			entity(BEN, 'person', 'Ben Stone'),
			entity(CAL, 'person', 'Cal Ford'),
			entity(DEE, 'person', 'Dee Hale'),
			entity(BRC, 'org', 'BRC'),
			entity(RECON, 'org', 'Recon'),
			entity(CORPS, 'org', 'Corps'),
			entity(ACME, 'org', 'Acme'),
			entity(GLOBEX, 'org', 'Globex'),
			entity(INITECH, 'org', 'Initech'),
			entity(PUBLIC_RADIO, 'org', 'Public Radio', { scope: 'public', owner_user_id: null }),
			entity(BALTIMORE, 'place', 'Baltimore'),
			entity(DOWNTOWN, 'place', 'Downtown'),
			entity(MARYLAND, 'place', 'Maryland'),
			entity(SITE, 'website', 'annreyes.example'),
			entity(SECRET, 'person', 'Secret Person', { owner_user_id: OTHER }),
			entity(SECRET_ORG, 'org', 'Secret Org', { owner_user_id: OTHER }),
			entity(THEIR_SELF, 'person', 'Somebody Else', { owner_user_id: OTHER, is_self: true })
		],
		knowledge_facts: [
			fact(ANN, 'works_at', BRC, { qualifiers: { title: 'Instructor', current: true } }),
			fact(ANN, 'works_at', ACME, { qualifiers: { current: false } }),
			fact(ANN, 'educated_at', CORPS),
			fact(ANN, 'located_in', BALTIMORE),
			fact(ANN, 'owns', SITE),
			fact(ME, 'knows', CAL),
			fact(ME, 'knows', BEN),
			fact(ME, 'knows', ANN),
			fact(BEN, 'knows', ANN),
			fact(BRC, 'part_of', RECON),
			fact(RECON, 'part_of', CORPS),
			fact(BEN, 'member_of', BRC, { qualifiers: { role: 'Student' } }),
			fact(CAL, 'works_at', RECON),
			fact(DEE, 'works_at', CORPS, { qualifiers: { title: 'Colonel' } }),
			fact(DOWNTOWN, 'part_of', BALTIMORE),
			fact(BALTIMORE, 'part_of', MARYLAND),
			fact(CAL, 'located_in', DOWNTOWN),
			fact(ACME, 'located_in', BALTIMORE),
			// The signed-in person's own link to an entry they cannot see.
			fact(ANN, 'works_at', SECRET_ORG),
			// Another person's private links.
			fact(SECRET, 'works_at', BRC, { owner_user_id: OTHER }),
			fact(ANN, 'member_of', SECRET_ORG, { owner_user_id: OTHER }),
			fact(SECRET_ORG, 'part_of', RECON, { owner_user_id: OTHER }),
			fact(THEIR_SELF, 'knows', ANN, { owner_user_id: OTHER })
		],
		knowledge_record_links: [
			named(ANN, T1),
			named(ANN, T2),
			named(ANN, T3),
			named(ANN, D1),
			named(ANN, D2),
			named(ANN, D_LOOSE),
			named(ANN, T_DELETED),
			named(ANN, T_IN_DELETED_PROJECT),
			named(ANN, T_HIDDEN),
			named(BEN, T1),
			named(BEN, T2),
			named(BEN, D1),
			named(CAL, T1),
			named(ME, T1),
			named(ME, T2),
			named(BRC, T1),
			named(BRC, D1),
			named(GLOBEX, T1),
			named(GLOBEX, T3),
			named(GLOBEX, T_DELETED),
			named(INITECH, T1),
			named(INITECH, T_HIDDEN),
			named(PUBLIC_RADIO, T2),
			named(PUBLIC_RADIO, D2),
			named(PUBLIC_RADIO, D_LOOSE),
			named(RECON, T1),
			named(RECON, T2),
			named(SECRET_ORG, T1),
			named(SECRET_ORG, T2),
			// Another person's links, to their own entry and to one of ours.
			named(SECRET, T1, OTHER),
			named(DEE, T1, OTHER),
			named(DEE, T2, OTHER)
		],
		onto_projects: [
			{ id: P1, name: 'Launch', deleted_at: null },
			{ id: P2, name: 'Ops', deleted_at: null },
			{ id: P_DELETED, name: 'Old plan', deleted_at: '2026-01-01T00:00:00Z' }
		],
		onto_tasks: [
			task(T1, 'Call Ann', P1, { state_key: 'done' }),
			task(T2, 'Book the range', P1),
			task(T3, 'Renew the lease', P2),
			task(T_DELETED, 'Thrown away', P1, { deleted_at: '2026-01-02T00:00:00Z' }),
			task(T_IN_DELETED_PROJECT, 'Left behind', P_DELETED),
			task(T_HIDDEN, 'Not yours', P1)
		],
		onto_documents: [
			task(D1, 'Launch brief', P1),
			task(D2, 'Ops notes', P2),
			task(D_LOOSE, 'Loose page', null)
		]
	};
}

const HIDDEN = { cannotRead: [T_HIDDEN] };

async function explore(
	param: 'e' | 'project' | 'task' | 'doc',
	targetId: string,
	options: FakeOptions = HIDDEN,
	tables = world()
) {
	const fake = fakeDb(tables, options);
	const payload = await loadExplore({
		db: fake.db,
		userId: USER,
		target: { param, id: targetId }
	});
	return { payload, ...fake };
}

const group = (payload: ExplorePayload | null, key: string) =>
	payload?.groups.find((candidate) => candidate.key === key);
const ids = (payload: ExplorePayload | null, key: string) =>
	group(payload, key)?.items.map((item) => item.id);
const item = (payload: ExplorePayload | null, key: string, itemId: string) =>
	group(payload, key)?.items.find((candidate) => candidate.id === itemId);

// --- A person in the middle -----------------------------------------------------------------

describe('a person in the middle', () => {
	it('names the middle and where it opens', async () => {
		const { payload } = await explore('e', ANN);
		expect(payload?.center).toEqual({
			kind: 'person',
			id: ANN,
			name: 'Ann Reyes',
			kind_label: 'Person',
			href: `/knowledge?e=${ANN}`,
			open_label: 'Open card'
		});
	});

	it('lists organizations with the relation, the title, and what each sits inside', async () => {
		const { payload } = await explore('e', ANN);
		// Current ties first; the past job last.
		expect(group(payload, 'orgs')?.items).toEqual([
			{ kind: 'org', id: BRC, name: 'BRC', note: 'Works at · Instructor · inside Recon' },
			{ kind: 'org', id: CORPS, name: 'Corps', note: 'Studied at' },
			{ kind: 'org', id: ACME, name: 'Acme', note: 'Worked at' }
		]);
		expect(group(payload, 'orgs')).toMatchObject({
			side: 'left',
			label: 'Organizations',
			total: 3
		});
	});

	it('counts people named in the same tasks and documents, strongest first', async () => {
		const { payload } = await explore('e', ANN);
		expect(group(payload, 'with')?.label).toBe('People named with them');
		expect(group(payload, 'with')?.items).toEqual([
			{
				kind: 'person',
				id: BEN,
				name: 'Ben Stone',
				count: 3,
				count_label: 'Named in 3 of the same tasks and documents'
			},
			{
				kind: 'person',
				id: ME,
				name: 'Me Myself',
				count: 2,
				count_label: 'Named in 2 of the same tasks and documents'
			},
			{
				kind: 'person',
				id: CAL,
				name: 'Cal Ford',
				count: 1,
				count_label: 'Named in 1 of the same tasks and documents'
			}
		]);
	});

	it('shows an organization "in the same work" only from two shared records, and never twice', async () => {
		const { payload } = await explore('e', ANN);
		// Initech shares one openable record (its second is hidden); BRC is already listed.
		expect(group(payload, 'orgwith')).toMatchObject({
			label: 'Organizations in the same work',
			total: 3
		});
		expect(group(payload, 'orgwith')?.items.map((entry) => [entry.id, entry.count])).toEqual([
			[PUBLIC_RADIO, 3],
			[GLOBEX, 2],
			[RECON, 2]
		]);
	});

	it('shows places and the remaining links, with incoming ones marked', async () => {
		const { payload } = await explore('e', ANN);
		expect(group(payload, 'places')?.items).toEqual([
			{ kind: 'place', id: BALTIMORE, name: 'Baltimore', note: 'Based in' }
		]);
		// "Knows" from the signed-in person's own entry is left out; Ben's is not.
		expect(group(payload, 'rest')?.items).toEqual([
			{ kind: 'other', id: SITE, name: 'annreyes.example', note: 'Owns' },
			{ kind: 'person', id: BEN, name: 'Ben Stone', note: 'Knows (from them)' }
		]);
		expect(group(payload, 'know')).toBeUndefined();
	});

	it('groups the work by project, biggest first, tasks before documents, no project last', async () => {
		const { payload } = await explore('e', ANN);
		const right = payload?.groups.filter((candidate) => candidate.side === 'right');
		expect(
			right?.map((candidate) => [candidate.key, candidate.label, candidate.total])
		).toEqual([
			[`project:${P1}`, 'Launch', 3],
			[`project:${P2}`, 'Ops', 2],
			['project:none', 'No project', 1]
		]);
		expect(right?.[0]?.head).toEqual({ kind: 'project', id: P1, name: 'Launch' });
		expect(right?.[2]?.head).toBeUndefined();
		// The newest task first, then the document, though the document link is newer than T1.
		expect(right?.[0]?.items).toEqual([
			{ kind: 'task', id: T2, name: 'Book the range' },
			{ kind: 'task', id: T1, name: 'Call Ann', done: true },
			{ kind: 'document', id: D1, name: 'Launch brief' }
		]);
		expect(right?.[2]?.items).toEqual([{ kind: 'document', id: D_LOOSE, name: 'Loose page' }]);
	});

	it('drops a deleted task, work in a deleted project, and a task the client cannot read', async () => {
		const { payload } = await explore('e', ANN);
		const shown = payload?.groups.flatMap((candidate) =>
			candidate.items.map((entry) => entry.id)
		);
		for (const gone of [T_DELETED, T_IN_DELETED_PROJECT, T_HIDDEN])
			expect(shown).not.toContain(gone);
		expect(payload?.groups.some((candidate) => candidate.head?.id === P_DELETED)).toBe(false);
	});

	it('counts distinct things by kind, project headings included', async () => {
		const { payload } = await explore('e', ANN);
		expect(payload?.totals).toEqual({
			person: 3,
			org: 6,
			place: 1,
			other: 1,
			project: 2,
			task: 3,
			document: 3
		});
		expect(payload?.notes).toEqual([]);
	});

	it('sends at most the limit per group and still says how many there are', async () => {
		const tables = world();
		const HUB_TASK = id(250);
		tables.onto_tasks!.push(task(HUB_TASK, 'All hands', P1));
		tables.knowledge_record_links!.push(named(DEE, HUB_TASK));
		for (let n = 0; n < EXPLORE_GROUP_LIMIT + 5; n++) {
			tables.knowledge_entities!.push(
				entity(id(600 + n), 'person', `Guest ${String(n).padStart(2, '0')}`)
			);
			tables.knowledge_record_links!.push(named(id(600 + n), HUB_TASK));
		}
		const { payload } = await explore('e', DEE, HIDDEN, tables);
		expect(group(payload, 'with')?.items).toHaveLength(EXPLORE_GROUP_LIMIT);
		expect(group(payload, 'with')?.total).toBe(EXPLORE_GROUP_LIMIT + 5);
		expect(payload?.totals.person).toBe(EXPLORE_GROUP_LIMIT + 5);
	});

	it('reads only the newest 300 records for a hub, says so, and stays in a few batched reads', async () => {
		const tables = world();
		const count = EXPLORE_MAX_CENTER_LINKS + 5;
		for (let n = 0; n < count; n++) {
			tables.onto_tasks!.push(task(id(10_000 + n), `Step ${n}`, P2));
			tables.knowledge_record_links!.push(named(DEE, id(10_000 + n)));
			if (n % 2) tables.knowledge_record_links!.push(named(CAL, id(10_000 + n)));
		}
		const { payload, queries } = await explore('e', DEE, HIDDEN, tables);
		expect(payload?.notes).toEqual([
			'Only the newest 300 tasks and documents that name this were read.'
		]);
		expect(group(payload, `project:${P2}`)?.total).toBe(EXPLORE_MAX_CENTER_LINKS);
		expect(group(payload, `project:${P2}`)?.items).toHaveLength(EXPLORE_GROUP_LIMIT);
		// The five oldest fell outside the 300: Cal shares every second one of the rest.
		expect(item(payload, 'with', CAL)?.count).toBe(150);
		// 300 records in batches of 100, never one read per record.
		expect(queries.length).toBeLessThan(20);
		expect(Math.max(...queries.map((query) => query.largestList))).toBeLessThanOrEqual(150);
		expect(
			queries
				.filter((query) => query.table === 'onto_tasks')
				.map((query) => query.largestList)
		).toEqual([100, 100, 100]);
	});

	it('follows a merged entry to the one that was kept', async () => {
		const tables = world();
		const OLD = id(50);
		tables.knowledge_entities!.push(
			entity(OLD, 'person', 'Ann R.', { status: 'merged', merged_into_id: ANN })
		);
		const { payload } = await explore('e', OLD, HIDDEN, tables);
		expect(payload?.center.id).toBe(ANN);
	});
});

// --- Their own entry ------------------------------------------------------------------------

describe("the signed-in person's own entry", () => {
	it('lists people they know, the most-named first', async () => {
		const { payload } = await explore('e', ME);
		expect(payload?.center.is_self).toBe(true);
		expect(group(payload, 'know')).toMatchObject({ label: 'People you know', total: 3 });
		expect(group(payload, 'know')?.items).toEqual([
			{
				kind: 'person',
				id: ANN,
				name: 'Ann Reyes',
				count: 9,
				count_label: 'Named in 9 tasks and documents'
			},
			{
				kind: 'person',
				id: BEN,
				name: 'Ben Stone',
				count: 3,
				count_label: 'Named in 3 tasks and documents'
			},
			{
				kind: 'person',
				id: CAL,
				name: 'Cal Ford',
				count: 1,
				count_label: 'Named in 1 task or document'
			}
		]);
		// The same people are not repeated under "Other links".
		expect(group(payload, 'rest')).toBeUndefined();
	});

	it('leads with people who come up in the work, and still counts everyone', async () => {
		const tables = world();
		const QUIET = id(51);
		tables.knowledge_entities!.push(entity(QUIET, 'person', '#DATA - Data Used'));
		tables.knowledge_facts!.push(fact(ME, 'knows', QUIET));
		const { payload } = await explore('e', ME, HIDDEN, tables);
		// Someone from an imported address book who is named nowhere is not shown...
		expect(group(payload, 'know')?.items.map((item) => item.id)).toEqual([ANN, BEN, CAL]);
		// ...but the total is everyone the person knows.
		expect(group(payload, 'know')?.total).toBe(4);
	});

	it('has no "People you know" for anyone else', async () => {
		for (const person of [ANN, BEN]) {
			const { payload } = await explore('e', person);
			expect(payload?.center.is_self).toBeUndefined();
			expect(group(payload, 'know')).toBeUndefined();
		}
		// Ben's own "knows" link is an ordinary link.
		const { payload } = await explore('e', BEN);
		expect(item(payload, 'rest', ANN)?.note).toBe('Knows');
	});

	it('finds their own entry, and only theirs', async () => {
		expect(await findOwnEntryId(fakeDb(world()).db, USER)).toBe(ME);
		expect(await findOwnEntryId(fakeDb(world()).db, OTHER)).toBe(THEIR_SELF);
		expect(await findOwnEntryId(fakeDb(world(), { leaky: true }).db, USER)).toBe(ME);
		expect(await findOwnEntryId(fakeDb(world()).db, id(999))).toBeNull();
	});
});

// --- Their own entry as the starting point --------------------------------------------------

describe('their own entry as the place to start', () => {
	/** The world, plus ties of the owner's own: a job, a place, a website. */
	function ownWorld() {
		const tables = world();
		tables.knowledge_facts!.push(
			fact(ME, 'works_at', BRC, { qualifiers: { title: 'Founder' } }),
			fact(ME, 'located_in', BALTIMORE),
			fact(ME, 'owns', SITE)
		);
		// Acme is named once: not enough for "in your work".
		tables.knowledge_record_links!.push(named(ACME, T3));
		return tables;
	}

	it('orders the left side: own ties, people known, organizations in the work, places, the rest', async () => {
		const { payload } = await explore('e', ME, HIDDEN, ownWorld());
		expect(
			payload?.groups.filter((g) => g.side === 'left').map((g) => [g.key, g.label])
		).toEqual([
			['orgs', 'Organizations'],
			['know', 'People you know'],
			['orgwork', 'Organizations in your work'],
			['with', 'People named with you'],
			['places', 'Places'],
			['rest', 'Other links']
		]);
		expect(group(payload, 'orgwith')).toBeUndefined();
	});

	it('lists organizations named at least twice across the work, not the ones already listed', async () => {
		const { payload } = await explore('e', ME, HIDDEN, ownWorld());
		// BRC (named twice) is under "Organizations"; Acme is named once.
		expect(ids(payload, 'orgs')).toEqual([BRC]);
		expect(group(payload, 'orgwork')?.total).toBe(4);
		expect(group(payload, 'orgwork')?.items).toEqual([
			{
				kind: 'org',
				id: GLOBEX,
				name: 'Globex',
				count: 3,
				count_label: 'Named in 3 tasks and documents'
			},
			{
				kind: 'org',
				id: PUBLIC_RADIO,
				name: 'Public Radio',
				count: 3,
				count_label: 'Named in 3 tasks and documents'
			},
			{
				kind: 'org',
				id: INITECH,
				name: 'Initech',
				count: 2,
				count_label: 'Named in 2 tasks and documents'
			},
			{
				kind: 'org',
				id: RECON,
				name: 'Recon',
				count: 2,
				count_label: 'Named in 2 tasks and documents'
			}
		]);
		// Without a tie of their own, BRC belongs with the rest.
		expect(ids((await explore('e', ME)).payload, 'orgwork')).toContain(BRC);
	});

	it('lists the projects whose tasks and documents name people, the busiest first', async () => {
		const { payload } = await explore('e', ME);
		const projects = group(payload, 'projects');
		expect(projects).toMatchObject({
			side: 'right',
			label: 'Projects that name people',
			total: 2
		});
		expect(projects?.head).toBeUndefined();
		// The deleted task, the hidden task, the deleted project and the loose page drop out.
		expect(projects?.items).toEqual([
			{
				kind: 'project',
				id: P1,
				name: 'Launch',
				count: 3,
				count_label: '3 tasks and documents here name someone'
			},
			{
				kind: 'project',
				id: P2,
				name: 'Ops',
				count: 2,
				count_label: '2 tasks and documents here name someone'
			}
		]);
		// It comes after the work that names the owner.
		expect(payload?.groups.filter((g) => g.side === 'right').map((g) => g.key)).toEqual([
			`project:${P1}`,
			'projects'
		]);
		expect(payload?.totals.project).toBe(2);
		expect(payload?.notes).toEqual([]);
	});

	it('drops a project the client cannot read, with its work', async () => {
		const { payload } = await explore('e', ME, { cannotRead: [T_HIDDEN, P2] });
		expect(ids(payload, 'projects')).toEqual([P1]);
		const shown = JSON.stringify(payload);
		for (const gone of [P2, T3, D2, P_DELETED]) expect(shown).not.toContain(gone);
	});

	it('shows neither group for anyone who is not the own entry', async () => {
		for (const [param, target] of [
			['e', ANN],
			['e', BEN],
			['e', RECON],
			['e', BALTIMORE],
			['e', SITE],
			['project', P1],
			['task', T1]
		] as const) {
			const { payload } = await explore(param, target, HIDDEN, ownWorld());
			expect(group(payload, 'orgwork')).toBeUndefined();
			expect(group(payload, 'projects')).toBeUndefined();
		}
	});

	/** The owner knows `count` more people than the world holds, newer than the first three. */
	function crowded(count: number) {
		const tables = world();
		for (let n = 0; n < count; n++) {
			tables.knowledge_entities!.push(
				entity(id(20_000 + n), 'person', `Contact ${String(n).padStart(4, '0')}`)
			);
			tables.knowledge_facts!.push(fact(ME, 'knows', id(20_000 + n)));
		}
		return tables;
	}

	it('says how many people are really known when the list is longer than one read', async () => {
		const { payload, queries } = await explore('e', ME, HIDDEN, crowded(1005));
		expect(group(payload, 'know')?.total).toBe(1008);
		expect(group(payload, 'know')?.items).toHaveLength(EXPLORE_GROUP_LIMIT);
		expect(payload?.notes).toEqual([]);
		expect(payload?.totals.person).toBeGreaterThanOrEqual(1008);
		// One count, with the same owner filter as the read it stands in for.
		const counts = queries.filter((query) => query.countOnly);
		expect(counts).toHaveLength(1);
		expect(counts[0]?.table).toBe('knowledge_facts');
		expect(counts[0]?.filters).toEqual(
			expect.arrayContaining([
				'entity_id=eq',
				'predicate=eq',
				`or(scope.eq.public,owner_user_id.eq.${USER})`,
				'status=in',
				'object_entity_id=not'
			])
		);
	});

	it('falls back to what it read, and says so, when the count cannot be had', async () => {
		const { payload } = await explore('e', ME, { ...HIDDEN, failCount: true }, crowded(1005));
		expect(group(payload, 'know')?.total).toBe(1000);
		expect(payload?.notes).toEqual(['Only the newest 1,000 people you know were read.']);
	});

	it('does not ask for a count when everyone known was read', async () => {
		const { payload, queries } = await explore('e', ME, HIDDEN, crowded(20));
		expect(group(payload, 'know')?.total).toBe(23);
		expect(queries.some((query) => query.countOnly)).toBe(false);
	});

	it('stays bounded on a crowded account, and says what the ceilings cut', async () => {
		const tables = crowded(1005);
		// 5,200 tasks across 40 projects, each naming two of 700 organizations.
		for (let n = 0; n < 40; n++)
			tables.onto_projects!.push({
				id: id(30_000 + n),
				name: `Project ${n}`,
				deleted_at: null
			});
		for (let n = 0; n < 700; n++)
			tables.knowledge_entities!.push(entity(id(40_000 + n), 'org', `Org ${n}`));
		for (let n = 0; n < 2600; n++) {
			tables.onto_tasks!.push(task(id(50_000 + n), `Step ${n}`, id(30_000 + (n % 40))));
			tables.knowledge_record_links!.push(named(id(40_000 + (n % 700)), id(50_000 + n)));
			tables.knowledge_record_links!.push(
				named(id(40_000 + ((n + 1) % 700)), id(50_000 + n))
			);
		}
		const { payload, queries } = await explore('e', ME, HIDDEN, tables);

		expect(group(payload, 'know')?.total).toBe(1008);
		expect(group(payload, 'orgwork')?.items).toHaveLength(EXPLORE_GROUP_LIMIT);
		expect(group(payload, 'orgwork')?.total).toBeLessThanOrEqual(EXPLORE_MAX_WORK_ENTRIES);
		expect(group(payload, 'projects')?.total).toBe(40);
		// The newest 600 links are the newest 300 tasks, named twice each.
		expect(
			group(payload, 'projects')?.items.reduce((sum, entry) => sum + (entry.count ?? 0), 0)
		).toBe(EXPLORE_MAX_RECENT_LINKS / 2);
		expect(payload?.notes).toEqual([
			'Counts next to names come from the newest 5,000 times a name appears in your tasks and documents.',
			`Only the ${EXPLORE_MAX_WORK_ENTRIES} most-named entries were checked for organizations in your work.`,
			`Projects are ranked from the ${EXPLORE_MAX_RECENT_LINKS} most recent names in your tasks and documents.`
		]);
		expect(Math.max(...queries.map((query) => query.largestList))).toBeLessThanOrEqual(150);
		// 29 today: the entry, 10 for its links and the owner-wide read (6 pages), 1 count,
		// 1 for names shared with the owner, 5 for titles and projects, 11 for names.
		expect(queries.length).toBeLessThanOrEqual(30);
	});
});

// --- An organization or place in the middle -------------------------------------------------

describe('an organization in the middle', () => {
	it('shows the chain it sits inside', async () => {
		const { payload } = await explore('e', BRC);
		expect(payload?.center.kind_label).toBe('Organization');
		expect(group(payload, 'up')).toMatchObject({ label: 'Sits inside', side: 'left' });
		expect(group(payload, 'up')?.items).toEqual([
			{ kind: 'org', id: RECON, name: 'Recon', note: 'directly' },
			{ kind: 'org', id: CORPS, name: 'Corps', note: 'further up' }
		]);
		expect(group(payload, 'down')).toBeUndefined();
	});

	it('shows its parts, and everyone tied to it or to a part, saying which part', async () => {
		const { payload } = await explore('e', RECON);
		expect(group(payload, 'down')?.items).toEqual([
			{
				kind: 'org',
				id: BRC,
				name: 'BRC',
				count: 2,
				count_label: 'Named in 2 tasks and documents'
			}
		]);
		// The most-named first. Dee works at Corps, which is above Recon, so she is not here.
		expect(group(payload, 'people')?.label).toBe('People');
		expect(group(payload, 'people')?.items).toEqual([
			{ kind: 'person', id: ANN, name: 'Ann Reyes', note: 'Works at BRC · Instructor' },
			{ kind: 'person', id: BEN, name: 'Ben Stone', note: 'Was part of BRC · Student' },
			{ kind: 'person', id: CAL, name: 'Cal Ford', note: 'Works at' }
		]);
	});

	it('lists people named with it, leaving out the ones already under People', async () => {
		const { payload } = await explore('e', RECON);
		expect(group(payload, 'with')?.label).toBe('People named with it');
		expect(ids(payload, 'with')).toEqual([ME]);
		expect(item(payload, 'with', ME)?.count).toBe(2);
		expect(group(payload, `project:${P1}`)?.items.map((entry) => entry.id)).toEqual([T2, T1]);
	});

	it('gives the same answer when the tree functions are not in the database yet', async () => {
		for (const org of [BRC, RECON, CORPS]) {
			const withFunctions = await explore('e', org);
			const without = await explore('e', org, { ...HIDDEN, noTreeFunctions: true });
			expect(withFunctions.rpc).toHaveBeenCalled();
			expect(without.payload).toEqual(withFunctions.payload);
		}
	});

	it('for a place: what it lies within, its parts, who and what is based there', async () => {
		const { payload, rpc } = await explore('e', BALTIMORE);
		expect(payload?.center.kind_label).toBe('Place');
		expect(group(payload, 'up')?.items).toEqual([
			{ kind: 'place', id: MARYLAND, name: 'Maryland', note: 'directly' }
		]);
		expect(ids(payload, 'down')).toEqual([DOWNTOWN]);
		expect(group(payload, 'people')?.label).toBe('People based here');
		expect(group(payload, 'people')?.items).toEqual([
			{ kind: 'person', id: ANN, name: 'Ann Reyes', note: 'Based in' },
			{ kind: 'person', id: CAL, name: 'Cal Ford', note: 'Based in Downtown' }
		]);
		expect(group(payload, 'based')).toMatchObject({ label: 'Organizations based here' });
		expect(ids(payload, 'based')).toEqual([ACME]);
		// The organization tree functions only know organizations.
		expect(rpc).not.toHaveBeenCalled();
	});

	it('for another saved kind: its links, with the vocabulary label for the kind', async () => {
		const { payload } = await explore('e', SITE);
		expect(payload?.center).toMatchObject({ kind: 'other', kind_label: 'Website' });
		expect(group(payload, 'rest')?.items).toEqual([
			{ kind: 'person', id: ANN, name: 'Ann Reyes', note: 'Owns (from them)' }
		]);
	});
});

// --- A project in the middle ----------------------------------------------------------------

describe('a project in the middle', () => {
	it('lists everyone and everything named in its tasks and documents', async () => {
		const { payload } = await explore('project', P1);
		expect(payload?.center).toEqual({
			kind: 'project',
			id: P1,
			name: 'Launch',
			kind_label: 'Project',
			href: `/projects/${P1}`,
			open_label: 'Open project'
		});
		expect(group(payload, 'people')?.label).toBe('People named in it');
		expect(group(payload, 'people')?.items.map((entry) => [entry.id, entry.count])).toEqual([
			[ANN, 3],
			[BEN, 3],
			[ME, 2],
			[CAL, 1]
		]);
		expect(item(payload, 'people', ANN)?.count_label).toBe(
			'Named in 3 tasks and documents here'
		);
		expect(group(payload, 'orgs')?.label).toBe('Organizations named in it');
		expect(group(payload, 'orgs')?.items.map((entry) => [entry.id, entry.count])).toEqual([
			[BRC, 2],
			[RECON, 2],
			[GLOBEX, 1],
			[INITECH, 1],
			[PUBLIC_RADIO, 1]
		]);
	});

	it('lists the tasks and documents that name someone, most names first', async () => {
		const { payload } = await explore('project', P1);
		expect(group(payload, 'tasks')).toMatchObject({
			side: 'right',
			label: 'Tasks that name someone'
		});
		expect(group(payload, 'tasks')?.items).toEqual([
			{
				kind: 'task',
				id: T1,
				name: 'Call Ann',
				done: true,
				count: 8,
				count_label: 'Names 8 saved entries'
			},
			{
				kind: 'task',
				id: T2,
				name: 'Book the range',
				count: 5,
				count_label: 'Names 5 saved entries'
			}
		]);
		expect(group(payload, 'documents')?.label).toBe('Documents that name someone');
		expect(group(payload, 'documents')?.items.map((entry) => [entry.id, entry.count])).toEqual([
			[D1, 3]
		]);
		expect(payload?.totals).toEqual({ person: 4, org: 5, task: 2, document: 1 });
	});

	it('is nothing when the project does not come back', async () => {
		expect((await explore('project', P_DELETED)).payload).toBeNull();
		expect((await explore('project', id(999))).payload).toBeNull();
		expect((await explore('project', P1, { cannotRead: [P1] })).payload).toBeNull();
	});
});

// --- A task or document in the middle -------------------------------------------------------

describe('a task or document in the middle', () => {
	it('lists who and what is named, with how often each is named overall', async () => {
		const { payload } = await explore('task', T2);
		expect(payload?.center).toEqual({
			kind: 'task',
			id: T2,
			name: 'Book the range',
			kind_label: 'Task',
			href: `/projects/${P1}/tasks/${T2}`,
			open_label: 'Open task'
		});
		expect(group(payload, 'people')?.label).toBe('People named here');
		expect(group(payload, 'people')?.items.map((entry) => [entry.id, entry.count])).toEqual([
			[ANN, 9],
			[BEN, 3],
			[ME, 2]
		]);
		expect(group(payload, 'orgs')?.label).toBe('Organizations named here');
		expect(group(payload, 'orgs')?.items.map((entry) => [entry.id, entry.count])).toEqual([
			[PUBLIC_RADIO, 3],
			[RECON, 2]
		]);
	});

	it('shows its project and the work that shares the most names', async () => {
		const { payload } = await explore('task', T2);
		expect(group(payload, 'project')).toMatchObject({ side: 'right', label: 'Project' });
		expect(group(payload, 'project')?.items).toEqual([
			{ kind: 'project', id: P1, name: 'Launch' }
		]);
		expect(group(payload, 'near')?.label).toBe('Work naming the same people');
		expect(group(payload, 'near')?.items).toEqual([
			{
				kind: 'task',
				id: T1,
				name: 'Call Ann',
				done: true,
				count: 4,
				count_label: 'Shares 4 names with this one'
			},
			{
				kind: 'document',
				id: D1,
				name: 'Launch brief',
				count: 2,
				count_label: 'Shares 2 names with this one'
			},
			{
				kind: 'document',
				id: D_LOOSE,
				name: 'Loose page',
				count: 2,
				count_label: 'Shares 2 names with this one'
			},
			{
				kind: 'document',
				id: D2,
				name: 'Ops notes',
				count: 2,
				count_label: 'Shares 2 names with this one'
			},
			{
				kind: 'task',
				id: T3,
				name: 'Renew the lease',
				count: 1,
				count_label: 'Shares 1 name with this one'
			}
		]);
	});

	it('marks a finished task, and opens a document at its own page', async () => {
		expect((await explore('task', T1)).payload?.center.done).toBe(true);
		const { payload } = await explore('doc', D1);
		expect(payload?.center).toMatchObject({
			kind: 'document',
			kind_label: 'Document',
			href: `/projects/${P1}/documents/${D1}`,
			open_label: 'Open document'
		});
		expect(payload?.center.done).toBeUndefined();
		expect(ids(payload, 'people')).toEqual([ANN, BEN]);
	});

	it('is nothing when the task or document does not come back', async () => {
		expect((await explore('task', T_HIDDEN)).payload).toBeNull();
		expect((await explore('task', T_DELETED)).payload).toBeNull();
		expect((await explore('task', T_IN_DELETED_PROJECT)).payload).toBeNull();
		expect((await explore('doc', id(999))).payload).toBeNull();
		// A task id is not a document id.
		expect((await explore('doc', T1)).payload).toBeNull();
	});
});

// --- Other people's things ------------------------------------------------------------------

describe("another owner's private entries and links", () => {
	const middles: Array<['e' | 'project' | 'task' | 'doc', string]> = [
		['e', ANN],
		['e', ME],
		['e', BRC],
		['e', RECON],
		['e', CORPS],
		['e', BALTIMORE],
		['project', P1],
		['task', T1],
		['task', T2],
		['doc', D1]
	];

	it.each(middles)('never appear around %s %s', async (param, targetId) => {
		const { payload } = await explore(param, targetId);
		const text = JSON.stringify(payload);
		for (const theirs of [SECRET, SECRET_ORG, THEIR_SELF]) expect(text).not.toContain(theirs);
		expect(text).not.toContain('Secret');
	});

	it.each(middles)(
		'are filtered again on the way back, for a client that hands them over (%s %s)',
		async (param, targetId) => {
			const honest = await explore(param, targetId);
			const leaky = await explore(param, targetId, { ...HIDDEN, leaky: true });
			expect(leaky.payload).toEqual(honest.payload);
			expect(JSON.stringify(leaky.payload)).not.toContain(SECRET);
		}
	);

	it("does not count another person's link to one of your entries", async () => {
		// Dee is named in T1 and T2 only by someone else's links.
		for (const options of [HIDDEN, { ...HIDDEN, leaky: true }]) {
			expect(item((await explore('e', ANN, options)).payload, 'with', DEE)).toBeUndefined();
			expect(
				item((await explore('project', P1, options)).payload, 'people', DEE)
			).toBeUndefined();
			expect(
				item((await explore('task', T1, options)).payload, 'people', DEE)
			).toBeUndefined();
		}
	});

	it('cannot be put in the middle', async () => {
		for (const options of [HIDDEN, { ...HIDDEN, leaky: true }]) {
			expect((await explore('e', SECRET, options)).payload).toBeNull();
			expect((await explore('e', SECRET_ORG, options)).payload).toBeNull();
		}
	});

	it('sends the owner with every read of a knowledge table', async () => {
		for (const [param, targetId] of middles) {
			const { queries } = await explore(param, targetId);
			for (const query of queries.filter((q) => q.table.startsWith('knowledge_')))
				expect(
					query.filters.some(
						(filter) =>
							filter === 'owner_user_id=eq' ||
							filter === `or(scope.eq.public,owner_user_id.eq.${USER})`
					),
					`${query.table} read without an owner filter (${query.filters.join(', ')})`
				).toBe(true);
		}
	});

	it('lets a public entry through, and nothing without plain ids', async () => {
		expect((await explore('e', PUBLIC_RADIO)).payload?.center.name).toBe('Public Radio');
		const fake = fakeDb(world());
		expect(
			await loadExplore({ db: fake.db, userId: 'not-an-id', target: { param: 'e', id: ANN } })
		).toBeNull();
		expect(
			await loadExplore({ db: fake.db, userId: USER, target: { param: 'e', id: 'x' } })
		).toBeNull();
		expect(fake.queries).toHaveLength(0);
	});
});
