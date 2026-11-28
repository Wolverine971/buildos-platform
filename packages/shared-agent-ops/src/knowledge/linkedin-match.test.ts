// packages/shared-agent-ops/src/knowledge/linkedin-match.test.ts
import { describe, expect, it } from 'vitest';
import { linkedInMatchQueue, searchPeopleByName } from './linkedin-match';

const linkedin = [
	{ id: 'l1', name: 'Matt Solowynsky' },
	{ id: 'l2', name: 'Matthew Solomon' },
	{ id: 'l3', name: 'Priya Natarajan' },
	{ id: 'l4', name: 'Robert Hale', employerIds: ['acme'] }
];

describe('linkedInMatchQueue', () => {
	it('pairs phone contacts with their LinkedIn twin, likeliest first', () => {
		const queue = linkedInMatchQueue(
			[
				{ id: 'p1', name: 'Matt Solo' },
				{ id: 'p2', name: 'Priya Natarjan' },
				{ id: 'p3', name: 'Zed Quill' }
			],
			linkedin
		);
		expect(queue.map((q) => q.id).sort()).toEqual(['p1', 'p2']);
		const best = queue.map((q) => q.candidates[0]!.score);
		expect(best).toEqual([...best].sort((a, b) => b - a));
		expect(queue.find((q) => q.id === 'p1')!.candidates[0]!.id).toBe('l1');
		expect(queue.find((q) => q.id === 'p2')!.candidates[0]!.id).toBe('l3');
	});

	it('includes the exact same name', () => {
		const queue = linkedInMatchQueue([{ id: 'p1', name: 'Priya Natarajan' }], linkedin);
		expect(queue[0]!.candidates[0]).toMatchObject({ id: 'l3', rule: 'same_name' });
	});

	it('leaves out pairs answered "not them"', () => {
		const queue = linkedInMatchQueue(
			[{ id: 'p1', name: 'Matt Solo' }],
			linkedin,
			new Map([['p1', new Set(['l1'])]])
		);
		expect(queue[0]?.candidates.map((c) => c.id) ?? []).not.toContain('l1');
	});

	it('offers a bare first name only when one LinkedIn person has it, after name matches', () => {
		const queue = linkedInMatchQueue(
			[
				{ id: 'p1', name: 'Priya' },
				{ id: 'p3', name: 'Matt Solo' }
			],
			[...linkedin, { id: 'l5', name: 'Priya Shah' }]
		);
		// Two LinkedIn Priyas: a first name alone can't pick one.
		expect(queue.map((q) => q.id)).toEqual(['p3']);
		const single = linkedInMatchQueue([{ id: 'p1', name: 'Priya' }], linkedin);
		expect(single[0]!.candidates[0]).toMatchObject({ id: 'l3', rule: 'first_name' });
	});

	it('uses the company to match a nickname', () => {
		const queue = linkedInMatchQueue(
			[{ id: 'p1', name: 'Bob Hale', employerIds: ['acme'] }],
			linkedin
		);
		expect(queue[0]?.candidates[0]?.id).toBe('l4');
	});
});

describe('searchPeopleByName', () => {
	it('matches word starts, exact words first', () => {
		expect(searchPeopleByName('matt so', linkedin).map((p) => p.id)).toEqual(['l1', 'l2']);
		expect(searchPeopleByName('solomon', linkedin).map((p) => p.id)).toEqual(['l2']);
		expect(searchPeopleByName('  ', linkedin)).toEqual([]);
		expect(searchPeopleByName('xyz', linkedin)).toEqual([]);
	});
});
