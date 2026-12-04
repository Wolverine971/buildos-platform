import { describe, expect, it } from 'vitest';
import {
	buildRows,
	buildStructure,
	canMove,
	idsToReveal,
	moveTargets,
	withHome,
	type RowOptions,
	type StructureItem,
	type StructurePayload,
	type StructureRow
} from './structure-model';

const item = (
	kind: StructureItem['kind'],
	id: string,
	title: string,
	extra: Partial<StructureItem> = {}
): StructureItem => ({ kind, id, title, state: 'todo', due: null, ...extra });

// A small Cadre-shaped project: two goals, milestones as dates, plans, loose work.
function payload(): StructurePayload {
	return {
		items: [
			item('goal', 'g1', 'Get shooters active', { state: 'active', due: '2027-03-02' }),
			item('goal', 'g2', 'Fill the 2027 classes', { state: 'active', due: '2028-01-01' }),
			item('milestone', 'm1', 'Soft launch', { state: 'pending', due: '2026-12-16' }),
			item('milestone', 'm0', 'Instructors ready', { state: 'pending', due: '2026-12-01' }),
			item('milestone', 'm2', 'App store', { state: 'pending' }),
			item('plan', 'p1', 'Cadre app launch', { state: 'active' }),
			item('plan', 'p2', 'SEO outreach', { state: 'active' }),
			item('plan', 'p3', 'Speed Hunt film', { state: 'active' }),
			item('plan', 'p4', 'Old plan', { state: 'completed' }),
			item('task', 't1', 'Build QR codes', { due: '2026-12-08' }),
			item('task', 't2', 'Write the email', { state: 'done' }),
			item('task', 't3', 'Group scoring', { state: 'in_progress' }),
			item('task', 't4', 'Google profile', { state: 'blocked' }),
			item('task', 't5', 'Shoot footage'),
			item('task', 't6', 'Loose idea'),
			item('task', 't7', 'Loose done', { state: 'done' }),
			item('task', 't8', 'Teaser', { due: '2026-12-06' }),
			item('task', 't9', 'In a milestone')
		],
		homes: {
			m1: { kind: 'goal', id: 'g1' },
			m0: { kind: 'goal', id: 'g1' },
			m2: { kind: 'goal', id: 'g1' },
			p1: { kind: 'goal', id: 'g1' },
			p2: { kind: 'goal', id: 'g2' },
			p4: { kind: 'goal', id: 'g2' },
			t1: { kind: 'plan', id: 'p1' },
			t2: { kind: 'plan', id: 'p1' },
			t3: { kind: 'plan', id: 'p1' },
			t4: { kind: 'plan', id: 'p2' },
			t5: { kind: 'goal', id: 'g2' },
			t8: { kind: 'plan', id: 'p3' },
			t9: { kind: 'milestone', id: 'm1' }
		},
		aims: { t1: [{ kind: 'milestone', id: 'm1' }] },
		filings: { t6: { outcome: 'suggested', target: null, suggestions: [{ kind: 'plan', id: 'p2' }] } },
		sorter: { available: true, running: false },
		truncated: false
	};
}

const base: RowOptions = { lens: 'all', open: new Set(), closed: new Set(), showDone: false, query: '' };
const titles = (rows: StructureRow[]) =>
	rows.map((row) =>
		row.type === 'item'
			? `${'  '.repeat(row.depth)}${row.item.title}`
			: row.type === 'empty'
				? `(${row.text})`
				: `[${row.title} ${row.count}]`
	);

describe('buildStructure', () => {
	it('reads homes, paths and rollups', () => {
		const s = buildStructure(payload());
		expect(s.path('t1').map((x) => x.title)).toEqual(['Get shooters active', 'Cadre app launch']);
		// A task kept in a milestone reads as living under the goal.
		expect(s.path('t9').map((x) => x.title)).toEqual(['Get shooters active']);
		expect(s.directTasksOf('g1').map((x) => x.id)).toEqual(['t9']);
		expect(s.rollup('g1')).toEqual({ total: 4, done: 1, open: 3 });
		expect(s.rollup('p1')).toEqual({ total: 3, done: 1, open: 2 });
		expect(s.looseTasks.map((x) => x.id)).toEqual(['t6', 't7']);
		expect(s.loosePlans.map((x) => x.id)).toEqual(['p3']);
	});

	it('orders milestones by date and finds the next one', () => {
		const s = buildStructure(payload());
		expect(s.milestonesOf('g1').map((x) => x.id)).toEqual(['m0', 'm1', 'm2']);
		expect(s.nextMilestone('g1', '2026-12-04')?.id).toBe('m1');
	});

	it('shows an aim only when it is not the home', () => {
		const s = buildStructure(payload());
		expect(s.aimOf('t1')?.title).toBe('Soft launch');
		expect(s.aimOf('t3')).toBeNull();
	});

	it('drops homes of the wrong kind and breaks cycles', () => {
		const p = payload();
		p.homes.g1 = { kind: 'plan', id: 'p1' }; // goals have no home in the tree
		p.homes.p1 = { kind: 'plan', id: 'p2' }; // plan under plan is not allowed
		p.homes.p2 = { kind: 'milestone', id: 'm1' };
		p.homes.m1 = { kind: 'goal', id: 'g1' };
		const s = buildStructure(p);
		expect(s.homeOf('g1')).toBeNull();
		expect(s.homeOf('p1')).toBeNull();
		expect(s.path('t4').map((x) => x.id)).toEqual(['g1', 'p2']);
	});
});

describe('buildRows (tree)', () => {
	it('opens goals, closes plans and the loose pile by default; hides done', () => {
		const rows = buildRows(buildStructure(payload()), base);
		expect(titles(rows)).toEqual([
			'Get shooters active',
			'  Cadre app launch',
			'[Right under this goal 1]',
			'  In a milestone',
			'Fill the 2027 classes',
			'  SEO outreach',
			'[Right under this goal 1]',
			'  Shoot footage',
			'[Plans not under a goal 1]',
			'  Speed Hunt film',
			'[Not filed yet 1]'
		]);
	});

	it('lists milestones with no goal in their own section, by date', () => {
		const p = payload();
		delete p.homes.m1;
		delete p.homes.m0;
		const t = titles(buildRows(buildStructure(p), base));
		const at = t.indexOf('[Milestones not under a goal 2]');
		expect(at).toBeGreaterThan(-1);
		expect(t.slice(at + 1, at + 3)).toEqual(['  Instructors ready', '  Soft launch']);
		expect(idsToReveal(buildStructure(p), 'm1')).toEqual(['section:loose-milestones', 'm1']);
		expect(idsToReveal(buildStructure(payload()), 'm1')).toEqual(['g1']);
	});

	it('a milestone with no goal holds its plans and tasks, and its path names it', () => {
		const p = payload();
		delete p.homes.m1; // m1 now has no goal; t9 lives in it
		p.homes.p3 = { kind: 'milestone', id: 'm1' };
		const s = buildStructure(p);
		expect(s.path('t9').map((x) => x.title)).toEqual(['Soft launch']);
		expect(s.path('t8').map((x) => x.title)).toEqual(['Soft launch', 'Speed Hunt film']);
		expect(idsToReveal(s, 't8')).toEqual(['section:loose-milestones', 'm1', 'p3']);
		const closed = titles(buildRows(s, base));
		expect(closed).toContain('  Soft launch');
		expect(closed).not.toContain('    In a milestone');
		const t = titles(buildRows(s, { ...base, open: new Set(['m1', 'p3']) }));
		const at = t.indexOf('  Soft launch');
		expect(t.slice(at + 1, at + 4)).toEqual([
			'    Speed Hunt film',
			'      Teaser',
			'    In a milestone'
		]);
	});

	it('remembers an archived home for an item that looks loose', () => {
		const p = payload();
		p.oldHomes = { t6: { kind: 'plan', title: 'Old plan B' }, t1: { kind: 'plan', title: 'x' } };
		const s = buildStructure(p);
		expect(s.oldHomeOf('t6')).toEqual({ kind: 'plan', title: 'Old plan B' });
		expect(s.oldHomeOf('t1')).toBeNull(); // it has a live home
	});

	it('labels direct tasks only when the goal also has plans', () => {
		const p = payload();
		delete p.homes.p2;
		delete p.homes.p4;
		const rows = buildRows(buildStructure(p), base);
		const t = titles(rows);
		expect(t).toContain('  Shoot footage');
		// g1 has a plan and a direct task (labelled); g2 now has only direct tasks (no label).
		expect(t.filter((x) => x === '[Right under this goal 1]')).toHaveLength(1);
		expect(t[t.indexOf('  Shoot footage') - 1]).toBe('Fill the 2027 classes');
	});

	it('expands a plan and the loose pile when opened', () => {
		const rows = buildRows(buildStructure(payload()), {
			...base,
			open: new Set(['p1', 'section:loose-tasks'])
		});
		const t = titles(rows);
		expect(t.slice(1, 4)).toEqual(['  Cadre app launch', '    Build QR codes', '    Group scoring']);
		expect(t.at(-1)).toBe('  Loose idea');
	});

	it('shows done tasks and closed plans when asked', () => {
		const rows = buildRows(buildStructure(payload()), {
			...base,
			showDone: true,
			open: new Set(['p1', 'section:loose-tasks'])
		});
		const t = titles(rows);
		expect(t).toContain('    Write the email');
		expect(t).toContain('  Old plan');
		expect(t).toContain('  Loose done');
	});

	it('search keeps matches and everything above them, opened', () => {
		const rows = buildRows(buildStructure(payload()), { ...base, query: 'qr' });
		expect(titles(rows)).toEqual(['Get shooters active', '  Cadre app launch', '    Build QR codes']);
	});

	it('with no goals or plans, the tasks show open under a plain Tasks heading', () => {
		const p = payload();
		p.items = p.items.filter((x) => x.kind === 'task');
		p.homes = {};
		const rows = buildRows(buildStructure(p), base);
		expect(rows[0]).toMatchObject({ type: 'section', title: 'Tasks', open: true, plain: true });
		expect(titles(rows)).toContain('  Loose idea');
	});

	it('with no goals, plans are the top level', () => {
		const p = payload();
		p.items = p.items.filter((x) => x.kind !== 'goal' && x.kind !== 'milestone');
		const rows = buildRows(buildStructure(p), base);
		expect(rows[0]).toMatchObject({ type: 'item', depth: 0 });
		expect(titles(rows)).not.toContain('[Plans not under a goal 4]');
	});
});

describe('buildRows (lenses)', () => {
	it('tasks: grouped by status, done hidden', () => {
		const rows = buildRows(buildStructure(payload()), { ...base, lens: 'task' });
		expect(titles(rows)).toEqual([
			'[In progress 1]',
			'Group scoring',
			'[Blocked 1]',
			'Google profile',
			'[To do 5]',
			'Teaser',
			'Build QR codes',
			'In a milestone',
			'Loose idea',
			'Shoot footage'
		]);
	});

	it('milestones by date; empty lens says so', () => {
		expect(titles(buildRows(buildStructure(payload()), { ...base, lens: 'milestone' }))).toEqual([
			'Instructors ready',
			'Soft launch',
			'App store'
		]);
		expect(
			titles(buildRows(buildStructure(payload()), { ...base, lens: 'goal', query: 'zzz' }))
		).toEqual(['(No goals match "zzz")']);
	});
});

describe('moving', () => {
	it('reveals the path, the loose section, and the item itself when it holds things', () => {
		const s = buildStructure(payload());
		expect(idsToReveal(s, 't1')).toEqual(['g1', 'p1']);
		expect(idsToReveal(s, 't6')).toEqual(['section:loose-tasks']);
		expect(idsToReveal(s, 'p3')).toEqual(['section:loose-plans', 'p3']);
		expect(idsToReveal(s, 't9')).toEqual(['g1']);
	});

	it('only allows moves the tree rules permit', () => {
		const s = buildStructure(payload());
		expect(canMove(s, 't6', { kind: 'plan', id: 'p1' })).toBe(true);
		expect(canMove(s, 't1', { kind: 'plan', id: 'p1' })).toBe(false); // already there
		expect(canMove(s, 't1', null)).toBe(true); // unfile
		expect(canMove(s, 't6', null)).toBe(false); // already loose
		expect(canMove(s, 'p1', { kind: 'plan', id: 'p2' })).toBe(false);
		expect(canMove(s, 'p3', { kind: 'goal', id: 'g2' })).toBe(true);
		expect(canMove(s, 'g1', { kind: 'goal', id: 'g2' })).toBe(false);
		const targets = moveTargets(s, 't6').map((x) => x.id);
		expect(targets).toEqual(['p1', 'p2', 'p3', 'g1', 'g2']); // plans first, closed p4 left out
	});

	it('withHome moves locally and clears the item filing', () => {
		const moved = withHome(payload(), 't6', { kind: 'plan', id: 'p2' });
		const s = buildStructure(moved);
		expect(s.homeOf('t6')?.id).toBe('p2');
		expect(s.filingOf('t6')).toBeNull();
		expect(buildStructure(withHome(payload(), 't1', null)).homeOf('t1')).toBeNull();
	});
});
