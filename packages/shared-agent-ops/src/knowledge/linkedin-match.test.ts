// packages/shared-agent-ops/src/knowledge/linkedin-match.test.ts
import { describe, expect, it } from 'vitest';
import { searchPeopleByName } from './linkedin-match';

const linkedin = [
	{ id: 'l1', name: 'Matt Solowynsky' },
	{ id: 'l2', name: 'Matthew Solomon' },
	{ id: 'l3', name: 'Priya Natarajan' }
];

describe('searchPeopleByName', () => {
	it('matches word starts, exact words first', () => {
		expect(searchPeopleByName('matt so', linkedin).map((p) => p.id)).toEqual(['l1', 'l2']);
		expect(searchPeopleByName('solomon', linkedin).map((p) => p.id)).toEqual(['l2']);
		expect(searchPeopleByName('  ', linkedin)).toEqual([]);
		expect(searchPeopleByName('xyz', linkedin)).toEqual([]);
	});
});
