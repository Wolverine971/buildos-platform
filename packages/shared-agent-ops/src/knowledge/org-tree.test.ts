// packages/shared-agent-ops/src/knowledge/org-tree.test.ts
//
// What sits around one entry (tasker 174). The database functions are proven against real
// rows by supabase/tests/knowledge_org_tree.check.sql; these cover what is composed around
// them, by the failure each catches:
//   - the card and the "connected to" filter count different people (one total, any page);
//   - a person tied straight to the card is buried under people from further down;
//   - "Recon" offers "Reconcile Ltd" or someone already tied in;
//   - code that ships before the database change breaks the card (it must say "unavailable");
//   - an entry the reader may not see answers anything at all.
import { describe, expect, it, vi } from 'vitest';
import { readOrgContext } from './org-tree';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USER = id(1);
const CORPS = id(10);
const RECON = id(11);
const BRC = id(12);
const ANN = id(20);
const BEN = id(21);
const CY = id(22);
const MALONE = id(23);
const RECONCILE = id(24);
const MISSING = { code: 'PGRST202', message: 'Could not find the function' };

type Row = Record<string, unknown>;

const org = (rowId: string, name: string): Row => ({ id: rowId, kind: 'org', name, summary: null });
const person = (rowId: string, name: string, via = 'manual'): Row => ({
	id: rowId,
	kind: 'person',
	name,
	summary: null,
	owner_user_id: USER,
	is_self: false,
	created_via: via
});
const filed = (child: string, parent: string): Row => ({
	entity_id: child,
	object_entity_id: parent,
	predicate: 'part_of',
	status: 'active'
});

const ENTITIES = [
	org(CORPS, 'Corps'),
	org(RECON, 'Recon'),
	org(BRC, 'BRC'),
	person(ANN, 'Ann Reyes'),
	person(BEN, 'Ben Stone'),
	person(CY, 'Cy Ford', 'import'),
	person(MALONE, 'Recon Malone', 'import'),
	person(RECONCILE, 'Reconcile Partners', 'import')
].map((row) => ({ status: 'active', ...row }));
const FACTS = [filed(RECON, CORPS), filed(BRC, RECON)];

/** Rows of one table, narrowed by the filters the reader chained. */
function table(all: Row[]) {
	let found = all;
	const query: Record<string, unknown> = {};
	const pass = () => query;
	Object.assign(query, {
		select: pass,
		or: pass,
		not: pass,
		order: pass,
		limit: pass,
		eq: (column: string, value: unknown) => {
			found = found.filter((row) => !(column in row) || row[column] === value);
			return query;
		},
		in: (column: string, values: unknown[]) => {
			found = found.filter((row) => values.includes(row[column]));
			return query;
		},
		ilike: (column: string, pattern: string) => {
			const want = pattern.replaceAll('%', '').toLowerCase();
			found = found.filter((row) => String(row[column]).toLowerCase().includes(want));
			return query;
		},
		then: (resolve: (value: unknown) => unknown) => resolve({ data: found, error: null })
	});
	return query;
}

function database(functions: Record<string, (args: Row) => unknown>, facts: Row[] = FACTS) {
	return {
		from: vi.fn((name: string) => table(name === 'knowledge_entities' ? ENTITIES : facts)),
		rpc: vi.fn(async (fn: string, args: Row) =>
			fn in functions
				? { data: functions[fn]!(args), error: null }
				: { data: null, error: MISSING }
		)
	};
}

const node = (root: string, at: string, parent: string | null, depth: number) => ({
	root_id: root,
	org_id: at,
	parent_id: parent,
	depth
});
const link = (who: string, at: string, predicate: string, current = true, title?: string) => ({
	person_id: who,
	org_id: at,
	predicate,
	is_current: current,
	title: title ?? null
});

/** Corps > Recon > BRC, read from Recon: Ann works at Corps, the others sit at or under Recon. */
const RECON_FUNCTIONS = {
	knowledge_org_tree: (args: Row) =>
		args.p_up
			? [node(RECON, RECON, null, 0), node(RECON, CORPS, RECON, 1)]
			: [node(RECON, RECON, null, 0), node(RECON, BRC, RECON, 1)],
	knowledge_org_people: () => [
		link(BEN, BRC, 'member_of', false, 'Student'),
		link(CY, RECON, 'educated_at'),
		link(CY, BRC, 'member_of')
	]
};

describe('readOrgContext for an organization', () => {
	it('answers the way up, everyone under it with the reason, and a count per organization', async () => {
		const db = database(RECON_FUNCTIONS);
		const context = await readOrgContext(db, USER, RECON);
		expect(context?.unavailable).toBeUndefined();
		expect(context?.center).toEqual({ id: RECON, kind: 'org', name: 'Recon' });
		expect(context?.paths).toEqual([[{ id: CORPS, name: 'Corps' }]]);
		expect(context?.links).toEqual(
			expect.arrayContaining([
				{ child_id: RECON, parent_id: CORPS },
				{ child_id: BRC, parent_id: RECON }
			])
		);
		// People are asked for at this organization and below, never above it.
		expect(db.rpc).toHaveBeenCalledWith('knowledge_org_people', {
			p_org_ids: [RECON, BRC],
			p_viewer: USER
		});
		expect(context?.people_total).toBe(2);
		// Tied straight to this card first; their nearest tie leads.
		expect(context?.people).toEqual([
			{
				id: CY,
				name: 'Cy Ford',
				direct: true,
				ties: [
					{ how: 'educated_at', org_id: RECON, org: 'Recon', current: true },
					{ how: 'member_of', org_id: BRC, org: 'BRC', current: true }
				]
			},
			{
				id: BEN,
				name: 'Ben Stone',
				direct: false,
				ties: [
					{ how: 'member_of', org_id: BRC, org: 'BRC', current: false, title: 'Student' }
				]
			}
		]);
		expect(Object.fromEntries(context!.orgs.map((o) => [o.name, o.people]))).toEqual({
			Recon: 1,
			BRC: 2,
			Corps: 0
		});
	});

	it('offers saved contacts carrying the name as whole words, never one already tied in', async () => {
		const context = await readOrgContext(database(RECON_FUNCTIONS), USER, RECON);
		// "Recon Malone" yes; "Reconcile Partners" is another word; Cy is already under People.
		expect(context?.suggestions.map((s) => s.id)).toEqual([MALONE]);
	});

	it('pages the people without changing the total, and suggests only on the first page', async () => {
		const context = await readOrgContext(database(RECON_FUNCTIONS), USER, RECON, {
			limit: 1,
			offset: 1
		});
		expect(context?.people.map((p) => p.name)).toEqual(['Ben Stone']);
		expect(context?.people_total).toBe(2);
		expect(context?.suggestions).toEqual([]);
	});

	it('says "unavailable" and still names the entry while the database has no tree yet', async () => {
		const context = await readOrgContext(database({}), USER, RECON);
		expect(context).toMatchObject({
			center: { id: RECON, name: 'Recon' },
			unavailable: true,
			people: [],
			paths: []
		});
	});
});

describe('readOrgContext for a person', () => {
	it('answers the organizations they are tied to and what those sit inside', async () => {
		const db = database(
			{
				knowledge_org_tree: () => [
					node(BRC, BRC, null, 0),
					node(BRC, RECON, BRC, 1),
					node(BRC, CORPS, RECON, 2)
				]
			},
			[
				...FACTS,
				{
					entity_id: BEN,
					object_entity_id: BRC,
					predicate: 'member_of',
					status: 'active',
					qualifiers: { role: 'Student', end: '2015' },
					valid_to: null
				}
			]
		);
		const context = await readOrgContext(db, USER, BEN);
		expect(db.rpc).toHaveBeenCalledWith('knowledge_org_tree', {
			p_roots: [BRC],
			p_viewer: USER,
			p_up: true
		});
		expect(context?.ties).toEqual([
			{ how: 'member_of', org_id: BRC, org: 'BRC', current: false, title: 'Student' }
		]);
		expect(context?.orgs.map((o) => o.name).sort()).toEqual(['BRC', 'Corps', 'Recon']);
		expect(context?.people).toEqual([]);
	});

	it('asks for no tree when the person is tied to nothing', async () => {
		const db = database({});
		const context = await readOrgContext(db, USER, ANN);
		expect(context).toMatchObject({ center: { id: ANN }, ties: [], orgs: [] });
		expect(context?.unavailable).toBeUndefined();
		expect(db.rpc).not.toHaveBeenCalled();
	});
});

describe('readOrgContext refuses', () => {
	it('an entry the reader cannot see', async () => {
		expect(await readOrgContext(database(RECON_FUNCTIONS), USER, id(99))).toBeNull();
	});

	it('an id that is not one, before any read', async () => {
		const db = database(RECON_FUNCTIONS);
		expect(await readOrgContext(db, USER, "x'; DROP TABLE")).toBeNull();
		expect(db.from).not.toHaveBeenCalled();
		expect(db.rpc).not.toHaveBeenCalled();
	});
});
