// apps/web/src/lib/components/knowledge/explore-layout.test.ts
import { describe, expect, it } from 'vitest';
import type { ExploreGroup, ExploreItem, ExploreKind } from './explore-types';
import {
	EXPLORE_BOX_HEIGHT,
	EXPLORE_CENTER_HEIGHT,
	EXPLORE_COLUMNS,
	EXPLORE_FIRST,
	EXPLORE_GAP,
	EXPLORE_MIN_HEIGHT,
	EXPLORE_MORE,
	EXPLORE_PADDING,
	EXPLORE_PROJECT_GROUPS,
	EXPLORE_ROW,
	EXPLORE_WIDTH,
	exploreKindsPresent,
	exploreLayout,
	exploreSummary,
	exploreTrail,
	type ExploreBox
} from './explore-layout';

const items = (kind: ExploreKind, count: number, prefix: string = kind): ExploreItem[] =>
	Array.from({ length: count }, (_, index) => ({
		kind,
		id: `${prefix}-${index + 1}`,
		name: `${prefix} ${index + 1}`
	}));

function group(
	key: string,
	side: 'left' | 'right',
	list: ExploreItem[],
	over: Partial<ExploreGroup> = {}
): ExploreGroup {
	return { key, side, label: key, items: list, total: list.length, ...over };
}

const projectGroup = (index: number, list: ExploreItem[] = items('task', 1, `t${index}`)) =>
	group(`p${index}`, 'right', list, {
		label: `Project ${index}`,
		head: { kind: 'project', id: `project-${index}`, name: `Project ${index}` }
	});

const middleOf = (box: ExploreBox) => box.rect.y + box.rect.h / 2;
const ofType = <T extends ExploreBox['type']>(boxes: ExploreBox[], type: T) =>
	boxes.filter((box): box is Extract<ExploreBox, { type: T }> => box.type === type);

describe('exploreLayout', () => {
	it('puts each kind of box in its own column', () => {
		const layout = exploreLayout([
			group('people', 'left', items('person', 2)),
			projectGroup(1, items('task', 2, 't'))
		]);

		expect(layout.width).toBe(EXPLORE_WIDTH);
		expect(layout.center).toMatchObject({ x: EXPLORE_COLUMNS.center.x, w: 220 });
		expect(layout.center.h).toBe(EXPLORE_CENTER_HEIGHT);

		const [people] = layout.left;
		const [project] = layout.right;
		expect(people?.heading.rect).toMatchObject(EXPLORE_COLUMNS.leftHeadings);
		expect(people?.items.map((box) => box.rect.x)).toEqual([0, 0]);
		expect(people?.items[0]?.rect).toMatchObject({ w: 290, h: EXPLORE_BOX_HEIGHT });
		expect(project?.heading.rect).toMatchObject(EXPLORE_COLUMNS.rightHeadings);
		expect(project?.items[0]?.rect).toMatchObject(EXPLORE_COLUMNS.rightItems);
		// Nothing reaches past the map's natural width.
		for (const box of layout.boxes)
			expect(box.rect.x + box.rect.w).toBeLessThanOrEqual(layout.width);
	});

	it('centres each side on the middle, a row apart, with a gap between groups', () => {
		const layout = exploreLayout([
			group('a', 'left', items('person', 3)),
			group('b', 'left', items('org', 1)),
			projectGroup(1, items('task', 2, 't'))
		]);

		// Left: 3 rows, a gap, 1 row. It is the taller side, so it sets the height.
		const leftHeight = 4 * EXPLORE_ROW + EXPLORE_GAP;
		expect(layout.height).toBe(leftHeight + EXPLORE_PADDING);
		const middle = layout.height / 2;
		expect(layout.center.y + layout.center.h / 2).toBe(middle);

		const [a, b] = layout.left;
		const rows = [...(a?.items ?? []), ...(b?.items ?? [])].map(middleOf);
		expect(rows[1]! - rows[0]!).toBe(EXPLORE_ROW);
		expect(rows[3]! - rows[2]!).toBe(EXPLORE_ROW + EXPLORE_GAP);
		// As much room above the first row as below the last.
		expect(rows[0]! - EXPLORE_ROW / 2).toBeCloseTo(
			layout.height - (rows[3]! + EXPLORE_ROW / 2)
		);

		// A heading sits level with the middle of its own items.
		expect(middleOf(a!.heading)).toBe(rows[1]);
		expect(middleOf(b!.heading)).toBe(rows[3]);

		// The shorter right side is centred on the same line.
		const right = layout.right[0]!.items.map(middleOf);
		expect((right[0]! + right[1]!) / 2).toBe(middle);
	});

	it('never gets shorter than the middle box needs', () => {
		const layout = exploreLayout([]);
		expect(layout.height).toBe(EXPLORE_MIN_HEIGHT + EXPLORE_PADDING);
		expect(layout.boxes).toEqual([]);
		expect(layout.paths).toEqual([]);
		expect(layout.center.y).toBeGreaterThanOrEqual(0);
		expect(layout.center.y + layout.center.h).toBeLessThanOrEqual(layout.height);
	});

	it('shows eight at first, then sixteen more a press, behind a "+N more" row', () => {
		const groups = [group('people', 'left', items('person', 30))];

		const first = exploreLayout(groups).left[0]!;
		expect(first.items).toHaveLength(EXPLORE_FIRST);
		expect(first.tail).toMatchObject({
			type: 'more-items',
			label: '+22 more',
			hidden: 22,
			next: EXPLORE_FIRST + EXPLORE_MORE
		});
		// The more row takes the next row down, in the items' column.
		expect(middleOf(first.tail!) - middleOf(first.items[7]!)).toBe(EXPLORE_ROW);
		expect(first.tail!.rect.x).toBe(EXPLORE_COLUMNS.leftItems.x);

		const second = exploreLayout(groups, { shown: { people: 24 } }).left[0]!;
		expect(second.items).toHaveLength(24);
		expect(second.tail).toMatchObject({ label: '+6 more', next: 30 });

		const all = exploreLayout(groups, { shown: { people: 30 } }).left[0]!;
		expect(all.items).toHaveLength(30);
		expect(all.tail).toBeNull();
	});

	it('says how many were left out once everything sent is showing', () => {
		const people = group('people', 'left', items('person', 40), { total: 1412 });
		const stillMore = exploreLayout([people]).left[0]!;
		expect(stillMore.tail?.type).toBe('more-items');
		expect(stillMore.heading.count).toBe(1412);

		const shown = exploreLayout([people], { shown: { people: 40 } }).left[0]!;
		expect(shown.tail).toMatchObject({
			type: 'rest',
			label: 'Showing 40 of 1,412. Search to find someone.'
		});

		const orgs = group('orgs', 'left', items('org', 3), { total: 9 });
		expect(exploreLayout([orgs]).left[0]!.tail).toMatchObject({
			label: 'Showing 3 of 9. Search to find one.'
		});

		// Search does not find tasks or documents, so it is not offered for them.
		const work = group('work', 'right', items('task', 2), { total: 60 });
		expect(exploreLayout([work]).right[0]!.tail).toMatchObject({ label: 'Showing 2 of 60.' });
	});

	it('shows six projects, then "+N more projects"', () => {
		const groups = Array.from({ length: 9 }, (_, index) => projectGroup(index + 1));
		groups.push(group('loose', 'right', items('document', 1), { label: 'No project' }));

		const layout = exploreLayout(groups);
		expect(layout.right.map((entry) => entry.key)).toEqual([
			'p1',
			'p2',
			'p3',
			'p4',
			'p5',
			'p6',
			'loose'
		]);
		expect(layout.moreProjects).toMatchObject({
			type: 'more-projects',
			label: '+3 more projects',
			hidden: 3,
			next: EXPLORE_PROJECT_GROUPS * 2
		});
		// Under the last group, in the headings' column, joined to the middle.
		expect(layout.moreProjects!.rect.x).toBe(EXPLORE_COLUMNS.rightHeadings.x);
		expect(middleOf(layout.moreProjects!)).toBeGreaterThan(
			middleOf(layout.right.at(-1)!.heading)
		);
		expect(layout.paths.some((path) => path.key === 'c:more-projects')).toBe(true);
		expect(layout.boxes.at(-1)?.type).toBe('more-projects');

		const more = exploreLayout(groups, { projectGroups: 8 });
		expect(more.right).toHaveLength(9);
		expect(more.moreProjects?.label).toBe('+1 more project');

		expect(exploreLayout(groups, { projectGroups: 12 }).moreProjects).toBeNull();
	});

	it('drops the items of a hidden kind, and a group with nothing left', () => {
		const groups = [
			group('people', 'left', items('person', 2)),
			group('mixed', 'left', [...items('person', 1, 'x'), ...items('org', 2)], { total: 3 }),
			group('work', 'right', [...items('task', 3), ...items('document', 2)], { total: 5 })
		];

		const layout = exploreLayout(groups, { hiddenKinds: ['person', 'task'] });
		expect(layout.left.map((entry) => entry.key)).toEqual(['mixed']);
		expect(layout.left[0]!.items.map((box) => box.item.kind)).toEqual(['org', 'org']);
		// The count follows what is on screen while a kind is off.
		expect(layout.left[0]!.heading.count).toBe(2);
		expect(layout.right[0]!.items.map((box) => box.item.kind)).toEqual([
			'document',
			'document'
		]);
		expect(ofType(layout.boxes, 'item').some((box) => box.item.kind === 'person')).toBe(false);

		expect(exploreLayout(groups, { hiddenKinds: new Set<ExploreKind>() }).left).toHaveLength(2);
	});

	it('does not claim "Showing N of M" while a kind is hidden in that group', () => {
		const work = group('work', 'right', [...items('task', 2), ...items('document', 1)], {
			total: 50
		});
		expect(exploreLayout([work]).right[0]!.tail?.type).toBe('rest');
		expect(exploreLayout([work], { hiddenKinds: ['task'] }).right[0]!.tail).toBeNull();
	});

	it('drops project-headed groups when projects are hidden, and keeps a project whose work is hidden', () => {
		const groups = [
			projectGroup(1, items('task', 2, 't')),
			group('loose', 'right', items('task', 1, 'l'), { label: 'No project' })
		];

		const noProjects = exploreLayout(groups, { hiddenKinds: ['project'] });
		expect(noProjects.right.map((entry) => entry.key)).toEqual(['loose']);
		expect(ofType(noProjects.boxes, 'heading').some((box) => box.head)).toBe(false);

		// Tasks off: the project is still there as a heading, the headless group is gone.
		const noTasks = exploreLayout(groups, { hiddenKinds: ['task'] });
		expect(noTasks.right.map((entry) => entry.key)).toEqual(['p1']);
		expect(noTasks.right[0]!.items).toEqual([]);
		expect(noTasks.right[0]!.heading).toMatchObject({
			count: null,
			head: { kind: 'project', id: 'project-1' }
		});
	});

	it('keeps every key unique and the same as more are shown', () => {
		const groups = [
			group('people', 'left', items('person', 12)),
			group('orgs', 'left', items('org', 2)),
			projectGroup(1, [...items('task', 3, 'same'), ...items('document', 3, 'same')])
		];
		const before = exploreLayout(groups);
		const after = exploreLayout(groups, { shown: { people: 12 } });

		for (const layout of [before, after]) {
			const keys = layout.boxes.map((box) => box.key);
			expect(new Set(keys).size).toBe(keys.length);
			const pathKeys = layout.paths.map((path) => path.key);
			expect(new Set(pathKeys).size).toBe(pathKeys.length);
		}
		const afterKeys = new Set(after.boxes.map((box) => box.key));
		for (const box of before.boxes)
			if (box.type !== 'more-items') expect(afterKeys.has(box.key)).toBe(true);
		expect(before.left[0]!.items[0]!.key).toBe('i:people:person:person-1');
		expect(before.left[0]!.heading.key).toBe('h:people');
		expect(before.left[0]!.tail!.key).toBe('m:people');
	});

	it('draws one of a thing sent twice in a group', () => {
		const twice = group('people', 'left', [...items('person', 2), ...items('person', 2)]);
		expect(exploreLayout([twice]).left[0]!.items).toHaveLength(2);
	});

	it('lists boxes in reading order: left groups, then right, each heading first', () => {
		const layout = exploreLayout([
			projectGroup(1, items('task', 1, 't')),
			group('people', 'left', items('person', 1)),
			group('orgs', 'left', items('org', 1))
		]);
		expect(layout.boxes.map((box) => `${box.side}:${box.type}:${box.group}`)).toEqual([
			'left:heading:people',
			'left:item:people',
			'left:heading:orgs',
			'left:item:orgs',
			'right:heading:p1',
			'right:item:p1'
		]);
	});

	it('joins the middle to each heading and each heading to its rows with curves', () => {
		const layout = exploreLayout([
			group('people', 'left', items('person', 2)),
			projectGroup(1, items('task', 1, 't'))
		]);
		const middle = layout.height / 2;
		const byKey = new Map(layout.paths.map((path) => [path.key, path.d]));

		// One line per heading and one per row.
		expect(layout.paths).toHaveLength(5);
		const people = layout.left[0]!;
		const headingY = middleOf(people.heading);
		// Left: from the middle's left edge to the heading's right edge.
		expect(byKey.get('c:people')).toBe(
			`M580,${middle} C560,${middle} 560,${headingY} 540,${headingY}`
		);
		// Then from the heading's left edge to the item's right edge.
		const firstY = middleOf(people.items[0]!);
		expect(byKey.get(`p:${people.items[0]!.key}`)).toBe(
			`M330,${headingY} C310,${headingY} 310,${firstY} 290,${firstY}`
		);
		// Right: from the middle's right edge to the heading's left edge.
		const project = layout.right[0]!;
		const projectY = middleOf(project.heading);
		expect(byKey.get('c:p1')).toBe(
			`M800,${middle} C820,${middle} 820,${projectY} 840,${projectY}`
		);
		expect(byKey.get(`p:${project.items[0]!.key}`)).toMatch(/^M1060,.* 1100,/);
	});
});

describe('exploreKindsPresent', () => {
	it('lists the kinds in the answer, in the usual order, a project heading included', () => {
		expect(
			exploreKindsPresent([
				projectGroup(1, [...items('document', 1), ...items('task', 1)]),
				group('people', 'left', [...items('org', 1), ...items('person', 1)])
			])
		).toEqual(['person', 'org', 'project', 'task', 'document']);
		expect(exploreKindsPresent([])).toEqual([]);
	});
});

describe('exploreSummary', () => {
	it('names each kind that has any, most personal first', () => {
		expect(
			exploreSummary({ totals: { document: 18, person: 30, project: 7, task: 21 } })
		).toEqual({
			parts: ['30 people', '7 projects', '21 tasks', '18 documents'],
			text: 'is tied to 30 people · 7 projects · 21 tasks · 18 documents'
		});
	});

	it('says one of each in the singular', () => {
		expect(
			exploreSummary({
				totals: { person: 1, org: 1, place: 1, other: 1, project: 1, task: 1, document: 1 }
			}).parts
		).toEqual([
			'1 person',
			'1 organization',
			'1 place',
			'1 other entry',
			'1 project',
			'1 task',
			'1 document'
		]);
	});

	it('puts separators in thousands', () => {
		expect(exploreSummary({ totals: { person: 1412, org: 2 } }).text).toBe(
			'is tied to 1,412 people · 2 organizations'
		);
	});

	it('says so when nothing is tied to it', () => {
		expect(exploreSummary({ totals: {} })).toEqual({
			parts: [],
			text: 'has nothing tied to it yet'
		});
		expect(exploreSummary({ totals: { person: 0 } }).parts).toEqual([]);
	});
});

describe('exploreTrail', () => {
	const stop = (id: string, name = id) => ({ kind: 'person' as const, id, name });

	it('adds each new middle to the end', () => {
		const one = exploreTrail([], stop('a'));
		const two = exploreTrail(one, stop('b'));
		expect(two.map((entry) => entry.id)).toEqual(['a', 'b']);
	});

	it('hands back the same list when the middle has not changed', () => {
		const trail = exploreTrail([], stop('a'));
		expect(exploreTrail(trail, stop('a'))).toBe(trail);
	});

	it('cuts the trail at a stop that is visited again', () => {
		let trail = exploreTrail([], stop('a'));
		for (const id of ['b', 'c', 'd']) trail = exploreTrail(trail, stop(id));
		expect(exploreTrail(trail, stop('b')).map((entry) => entry.id)).toEqual(['a', 'b']);
	});

	it('keeps only the last few', () => {
		let trail = exploreTrail([], stop('a'));
		for (const id of ['b', 'c', 'd', 'e', 'f', 'g']) trail = exploreTrail(trail, stop(id));
		expect(trail.map((entry) => entry.id)).toEqual(['c', 'd', 'e', 'f', 'g']);
	});

	it('tells a person from a project with the same id, and takes a new name', () => {
		const trail = exploreTrail([], stop('a'));
		const next = exploreTrail(trail, { kind: 'project', id: 'a', name: 'Project A' });
		expect(next).toHaveLength(2);
		expect(exploreTrail(next, { kind: 'project', id: 'a', name: 'Renamed' }).at(-1)?.name).toBe(
			'Renamed'
		);
	});
});
