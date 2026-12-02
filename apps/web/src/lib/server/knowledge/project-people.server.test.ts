// apps/web/src/lib/server/knowledge/project-people.server.test.ts
import { describe, expect, it } from 'vitest';
import {
	buildProjectPeople,
	clip,
	findLookAlikes,
	QUOTE_MAX,
	type LinkRow,
	type ProjectPeopleRecord
} from './project-people.server';

const entity = (
	id: string,
	name: string,
	kind = 'person',
	extra: Partial<LinkRow['entity']> = {}
) => ({
	id,
	kind,
	name,
	summary: null,
	status: 'active',
	...extra
});

const records = new Map<string, ProjectPeopleRecord>([
	[
		't1',
		{ kind: 'task', title: 'Book the range', state: 'todo', updated_at: '2026-11-30T00:00:00Z' }
	],
	[
		't2',
		{ kind: 'task', title: 'Send waiver', state: 'done', updated_at: '2026-12-01T00:00:00Z' }
	],
	[
		'd1',
		{ kind: 'document', title: 'Instructors', state: null, updated_at: '2026-11-20T00:00:00Z' }
	]
]);

describe('buildProjectPeople', () => {
	it('counts each task or doc once, open tasks only, and the latest activity', () => {
		const phil = entity('p1', 'Phil Velayo');
		const [entry] = buildProjectPeople(
			[
				{ record_id: 't1', quote: null, entity: phil },
				{ record_id: 't1', quote: 'Phil will confirm the date', entity: phil },
				{ record_id: 't2', quote: 'Phil signed the waiver', entity: phil },
				{ record_id: 'd1', quote: null, entity: phil }
			],
			records
		);
		expect(entry).toMatchObject({ records: 3, open_tasks: 1, last_at: '2026-12-01T00:00:00Z' });
		// Newest work first; a repeat link fills in a missing sentence.
		expect(entry!.mentions).toEqual([
			{ record_id: 't2', quote: 'Phil signed the waiver' },
			{ record_id: 't1', quote: 'Phil will confirm the date' },
			{ record_id: 'd1', quote: null }
		]);
	});

	it('drops hidden entries, other kinds, and links to records outside this project', () => {
		const out = buildProjectPeople(
			[
				{
					record_id: 't1',
					quote: null,
					entity: entity('a', 'Gone', 'person', { status: 'hidden' })
				},
				{ record_id: 't1', quote: null, entity: entity('b', 'Rifles', 'topic') },
				{ record_id: 'elsewhere', quote: null, entity: entity('c', 'Other') },
				{ record_id: 't1', quote: null, entity: null }
			],
			records
		);
		expect(out).toEqual([]);
	});

	it('orders by mentions, then recent activity, then name', () => {
		const out = buildProjectPeople(
			[
				{ record_id: 'd1', quote: null, entity: entity('z', 'Zed') },
				{ record_id: 't2', quote: null, entity: entity('y', 'Yan') },
				{ record_id: 'd1', quote: null, entity: entity('a', 'Abe') },
				{ record_id: 't1', quote: null, entity: entity('a', 'Abe') }
			],
			records
		);
		expect(out.map((e) => e.name)).toEqual(['Abe', 'Yan', 'Zed']);
	});

	it('cuts long sentences and squeezes whitespace', () => {
		const [entry] = buildProjectPeople(
			[
				{
					record_id: 't1',
					quote: `  Phil said\n\nthat ${'x'.repeat(400)}`,
					entity: entity('p', 'Phil')
				}
			],
			records
		);
		const quote = entry!.mentions[0]!.quote!;
		expect(quote.length).toBe(QUOTE_MAX);
		expect(quote.startsWith('Phil said that x')).toBe(true);
		expect(quote.endsWith('…')).toBe(true);
	});
});

describe('findLookAlikes', () => {
	const links = (...entities: Array<ReturnType<typeof entity>>): LinkRow[] =>
		entities.map((e) => ({ record_id: 't1', quote: null, entity: e }));

	it('pairs organizations whose names fold the same ("The Cadre" and "Cadre")', () => {
		expect(
			findLookAlikes(
				links(entity('o2', 'The Cadre', 'org'), entity('o1', 'Cadre', 'org')),
				[]
			)
		).toEqual([{ ids: ['o1', 'o2'], reason: 'same_name' }]);
	});

	it('does not pair a person with an organization of the same name', () => {
		expect(
			findLookAlikes(links(entity('p', 'Cadre'), entity('o', 'Cadre', 'org')), [])
		).toEqual([]);
	});

	it('suggests pairs waiting in the duplicates review, and never ones marked different', () => {
		const people = links(
			entity('a', 'Matt Solo'),
			entity('b', 'Matt Solowynsky'),
			entity('c', 'Tru'),
			entity('d', 'tru')
		);
		expect(
			findLookAlikes(people, [
				{ entity_a: 'a', entity_b: 'b', status: 'pending' },
				{ entity_a: 'd', entity_b: 'c', status: 'rejected' },
				{ entity_a: 'a', entity_b: 'zz', status: 'pending' }
			])
		).toEqual([{ ids: ['a', 'b'], reason: 'review' }]);
	});
});

describe('clip', () => {
	it('drops markdown marks and squeezes whitespace', () => {
		expect(clip('## studied under **Phil Velayo** and `Matt`\n\n at camp')).toBe(
			'studied under Phil Velayo and Matt at camp'
		);
	});
	it('drops previews too short to say anything beyond the name', () => {
		expect(clip('Phil')).toBeNull();
		expect(clip(' Matt  Solo ')).toBeNull();
		expect(clip(null)).toBeNull();
		expect(clip('Waiting on Matt')).toBe('Waiting on Matt');
	});
});
