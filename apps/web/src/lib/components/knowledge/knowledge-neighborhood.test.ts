// apps/web/src/lib/components/knowledge/knowledge-neighborhood.test.ts
import { describe, expect, it } from 'vitest';
import type {
	KnowledgeOrgContext,
	KnowledgeOrgContextPerson,
	KnowledgeOrgTie
} from './knowledge-client';
import {
	buildNeighborhood,
	organizationCount,
	peopleCount,
	tieLabel,
	type KnowledgeNeighborhood
} from './knowledge-neighborhood';

const context = (over: Partial<KnowledgeOrgContext>): KnowledgeOrgContext => ({
	center: { id: 'recon', kind: 'org', name: 'Recon' },
	paths: [],
	orgs: [],
	links: [],
	people: [],
	people_total: 0,
	ties: [],
	suggestions: [],
	...over
});

const tie = (org_id: string, over: Partial<KnowledgeOrgTie> = {}): KnowledgeOrgTie => ({
	how: 'works_at',
	org_id,
	org: org_id,
	current: true,
	...over
});

const person = (id: string, ties: KnowledgeOrgTie[]): KnowledgeOrgContextPerson => ({
	id,
	name: `Person ${id}`,
	direct: ties.some((t) => t.org_id === 'recon'),
	ties
});

const node = (picture: KnowledgeNeighborhood, id: string) =>
	picture.nodes.find((entry) => entry.id === id);
const edgeIds = (picture: KnowledgeNeighborhood) => picture.edges.map((edge) => edge.id).sort();

/** Every line in the picture joins two things that are in the picture. */
function expectNoLooseEnds(picture: KnowledgeNeighborhood) {
	const ids = new Set(picture.nodes.map((entry) => entry.id));
	for (const edge of picture.edges) {
		expect(ids.has(edge.source), `${edge.id} starts at something drawn`).toBe(true);
		expect(ids.has(edge.target), `${edge.id} ends at something drawn`).toBe(true);
	}
	expect(new Set(picture.nodes.map((entry) => entry.id)).size).toBe(picture.nodes.length);
	expect(new Set(picture.edges.map((edge) => edge.id)).size).toBe(picture.edges.length);
}

// Marine Corps > Recon (the card) > BRC > Class 4-26
const tree = context({
	orgs: [
		{ id: 'usmc', name: 'Marine Corps', people: 0 },
		{ id: 'recon', name: 'Recon', people: 2 },
		{ id: 'brc', name: 'BRC', people: 1 },
		{ id: 'class', name: 'Class 4-26', people: 0 }
	],
	links: [
		{ child_id: 'recon', parent_id: 'usmc' },
		{ child_id: 'brc', parent_id: 'recon' },
		{ child_id: 'class', parent_id: 'brc' }
	],
	people: [
		person('ann', [tie('recon')]),
		person('bo', [tie('recon', { how: 'member_of', current: false })]),
		person('cy', [tie('brc', { how: 'educated_at' })])
	],
	people_total: 3
});

describe('buildNeighborhood: an organization in the middle', () => {
	it('draws one box per organization, two levels below and one above', () => {
		const picture = buildNeighborhood(tree);

		const boxes = picture.nodes.filter((entry) => entry.kind === 'org');
		expect(boxes.map((entry) => entry.id)).toEqual(['usmc', 'recon', 'brc', 'class']);
		expect(boxes.filter((entry) => entry.center).map((entry) => entry.id)).toEqual(['recon']);

		expect(node(picture, 'usmc')?.label).toBe('Marine Corps');
		expect(node(picture, 'recon')?.label).toBe('Recon\n2 people');
		expect(node(picture, 'brc')?.label).toBe('BRC\n1 person');

		const filed = picture.edges.filter((edge) => edge.kind === 'filed');
		expect(filed.map((edge) => [edge.source, edge.target])).toEqual([
			['recon', 'usmc'],
			['brc', 'recon'],
			['class', 'brc']
		]);
		expectNoLooseEnds(picture);
	});

	it('draws each person as a dot joined to the organization of their first tie', () => {
		const picture = buildNeighborhood(tree);

		const dots = picture.nodes.filter((entry) => entry.kind === 'person');
		expect(dots.map((entry) => entry.label)).toEqual(['Person ann', 'Person bo', 'Person cy']);
		expect(dots.every((entry) => !entry.center && !entry.more)).toBe(true);

		const ties = picture.edges.filter((edge) => edge.kind === 'tie');
		expect(ties).toEqual([
			{
				id: 'tie:ann>recon',
				source: 'ann',
				target: 'recon',
				kind: 'tie',
				how: 'works_at',
				label: 'works at'
			},
			{
				id: 'tie:bo>recon',
				source: 'bo',
				target: 'recon',
				kind: 'tie',
				how: 'member_of',
				label: 'was part of, past'
			},
			{
				id: 'tie:cy>brc',
				source: 'cy',
				target: 'brc',
				kind: 'tie',
				how: 'educated_at',
				label: 'studied at'
			}
		]);
	});

	it('joins a person to the first tie whose organization is in the picture', () => {
		const picture = buildNeighborhood(
			context({
				orgs: [
					{ id: 'recon', name: 'Recon', people: 1 },
					{ id: 'brc', name: 'BRC', people: 1 }
				],
				links: [{ child_id: 'brc', parent_id: 'recon' }],
				people: [person('dee', [tie('hidden'), tie('brc'), tie('recon')])],
				people_total: 1
			})
		);
		expect(picture.edges.filter((edge) => edge.kind === 'tie').map((edge) => edge.id)).toEqual([
			'tie:dee>brc'
		]);
	});

	// The choice: a person whose organizations are all missing from `orgs` is left out, not
	// drawn as a dot with no line. They still count toward "+N more people".
	it('leaves out a person tied only to an organization that is not in the picture', () => {
		const picture = buildNeighborhood(
			context({
				orgs: [{ id: 'recon', name: 'Recon', people: 1 }],
				people: [person('ann', [tie('recon')]), person('zed', [tie('elsewhere')])],
				people_total: 2
			})
		);

		expect(node(picture, 'zed')).toBeUndefined();
		expect(node(picture, 'ann')).toBeDefined();
		expect(picture.edges.some((edge) => edge.source === 'zed' || edge.target === 'zed')).toBe(
			false
		);
		expect(node(picture, 'more:recon')?.label).toBe('+1 more person');
		expectNoLooseEnds(picture);
	});

	it('adds one "+N more people" dot joined to the center when not everyone is drawn', () => {
		const everyone = Array.from({ length: 30 }, (_, i) => person(`p${i}`, [tie('recon')]));
		const picture = buildNeighborhood(
			context({
				orgs: [{ id: 'recon', name: 'Recon', people: 47 }],
				people: everyone,
				people_total: 47
			})
		);

		const dots = picture.nodes.filter((entry) => entry.kind === 'person');
		expect(dots.filter((entry) => !entry.more)).toHaveLength(18);
		const more = dots.filter((entry) => entry.more);
		expect(more).toEqual([
			{
				id: 'more:recon',
				kind: 'person',
				label: '+29 more people',
				center: false,
				more: true
			}
		]);
		const line = picture.edges.find((edge) => edge.source === 'more:recon');
		expect(line).toEqual({
			id: 'tie:more:recon>recon',
			source: 'more:recon',
			target: 'recon',
			kind: 'tie'
		});
		expectNoLooseEnds(picture);
	});

	it('honors maxPeople and adds no extra dot when everyone fits', () => {
		const few = buildNeighborhood(tree, { maxPeople: 1 });
		expect(few.nodes.filter((entry) => entry.kind === 'person' && !entry.more)).toHaveLength(1);
		expect(node(few, 'more:recon')?.label).toBe('+2 more people');

		const all = buildNeighborhood(tree);
		expect(all.nodes.some((entry) => entry.more)).toBe(false);

		const none = buildNeighborhood(tree, { maxPeople: 0 });
		expect(none.nodes.filter((entry) => entry.kind === 'person' && !entry.more)).toHaveLength(
			0
		);
		expect(node(none, 'more:recon')?.label).toBe('+3 more people');
	});
});

describe('buildNeighborhood: a person in the middle', () => {
	const about = context({
		center: { id: 'sam', kind: 'person', name: 'Sam Rivera' },
		orgs: [
			{ id: 'usmc', name: 'Marine Corps', people: 0 },
			{ id: 'recon', name: 'Recon', people: 0 },
			{ id: 'umd', name: 'University of Maryland', people: 0 }
		],
		links: [{ child_id: 'recon', parent_id: 'usmc' }],
		ties: [
			tie('recon', { how: 'member_of', current: false }),
			tie('umd', { how: 'educated_at', current: false }),
			tie('buildos', { how: 'works_at' })
		]
	});

	it('draws the person once, as the center, with a line to each organization', () => {
		const picture = buildNeighborhood(about);

		const dots = picture.nodes.filter((entry) => entry.kind === 'person');
		expect(dots).toEqual([
			{ id: 'sam', kind: 'person', label: 'Sam Rivera', center: true, more: false }
		]);
		expect(picture.nodes.filter((entry) => entry.kind === 'org')).toHaveLength(3);
		expect(picture.nodes.filter((entry) => entry.kind === 'org' && entry.center)).toHaveLength(
			0
		);
		expect(node(picture, 'recon')?.label).toBe('Recon');
	});

	it('labels a past tie and skips an organization that is not in the picture', () => {
		const picture = buildNeighborhood(about);

		const ties = picture.edges.filter((edge) => edge.kind === 'tie');
		expect(ties.map((edge) => [edge.source, edge.target, edge.how, edge.label])).toEqual([
			['sam', 'recon', 'member_of', 'was part of, past'],
			['sam', 'umd', 'educated_at', 'studied at, past']
		]);
		expect(edgeIds(picture)).toEqual(['filed:recon>usmc', 'tie:sam>recon', 'tie:sam>umd']);
		expect(picture.nodes.some((entry) => entry.more)).toBe(false);
		expectNoLooseEnds(picture);
	});

	it('shares one line when the person has two ties to the same organization', () => {
		const picture = buildNeighborhood(
			context({
				center: { id: 'sam', kind: 'person', name: 'Sam Rivera' },
				orgs: [{ id: 'umd', name: 'University of Maryland', people: 0 }],
				ties: [
					tie('umd', { how: 'educated_at', current: false }),
					tie('umd', { how: 'works_at' }),
					tie('umd', { how: 'works_at' })
				]
			})
		);
		expect(picture.edges).toHaveLength(1);
		expect(picture.edges[0]?.how).toBe('educated_at');
		expect(picture.edges[0]?.label).toBe('studied at, past · works at');
	});
});

describe('buildNeighborhood: nothing loose', () => {
	it('never emits a line with a missing end, and draws each id once', () => {
		const picture = buildNeighborhood(
			context({
				orgs: [
					{ id: 'recon', name: 'Recon', people: 1 },
					{ id: 'recon', name: 'Recon again', people: 9 },
					{ id: 'brc', name: 'BRC', people: 0 }
				],
				links: [
					{ child_id: 'brc', parent_id: 'recon' },
					{ child_id: 'brc', parent_id: 'recon' },
					{ child_id: 'brc', parent_id: 'gone' },
					{ child_id: 'gone', parent_id: 'recon' },
					{ child_id: 'recon', parent_id: 'recon' }
				],
				people: [person('ann', [tie('recon')]), person('ann', [tie('brc')])],
				people_total: 1
			})
		);

		expect(picture.nodes.map((entry) => entry.id)).toEqual(['recon', 'brc', 'ann']);
		expect(node(picture, 'recon')?.label).toBe('Recon\n1 person');
		expect(edgeIds(picture)).toEqual(['filed:brc>recon', 'tie:ann>recon']);
		expectNoLooseEnds(picture);
	});

	it('gives back an empty picture when there are no organizations', () => {
		const picture = buildNeighborhood(
			context({ people: [person('ann', [tie('recon')])], people_total: 1 })
		);
		expect(picture).toEqual({ nodes: [], edges: [] });
	});
});

describe('counts and tie words', () => {
	it('uses the singular for one', () => {
		expect(peopleCount(1)).toBe('1 person');
		expect(peopleCount(0)).toBe('0 people');
		expect(organizationCount(1)).toBe('1 organization');
		expect(organizationCount(3)).toBe('3 organizations');
	});

	it('names each kind of tie in plain words', () => {
		expect(tieLabel({ how: 'works_at', current: true })).toBe('works at');
		expect(tieLabel({ how: 'member_of', current: true })).toBe('was part of');
		expect(tieLabel({ how: 'educated_at', current: false })).toBe('studied at, past');
	});
});
