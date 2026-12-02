// apps/web/src/lib/components/knowledge/project-people.test.ts
import { describe, expect, it } from 'vitest';
import {
	longAgo,
	nameInitials,
	shortAgo,
	sortPeopleRows,
	type ProjectPeopleRow
} from './project-people';

const row = (name: string, extra: Partial<ProjectPeopleRow> = {}): ProjectPeopleRow => ({
	key: name,
	kind: 'person',
	name,
	summary: null,
	image_url: null,
	records: 1,
	open_tasks: 0,
	last_at: null,
	mentions: [],
	mineId: name,
	lens: [],
	...extra
});

describe('sortPeopleRows', () => {
	const rows = [
		row('Bea', { records: 2, open_tasks: 0, last_at: '2026-11-01T00:00:00Z' }),
		row('abe', { records: 5, open_tasks: 1, last_at: '2026-10-01T00:00:00Z' }),
		row('Cal', { records: 2, open_tasks: 3, last_at: '2026-12-01T00:00:00Z' })
	];
	const names = (sort: Parameters<typeof sortPeopleRows>[1]) =>
		sortPeopleRows(rows, sort).map((r) => r.name);

	it('sorts by mentions, breaking ties by recent activity', () => {
		expect(names('mentions')).toEqual(['abe', 'Cal', 'Bea']);
	});
	it('sorts by recent activity', () => {
		expect(names('recent')).toEqual(['Cal', 'Bea', 'abe']);
	});
	it('sorts by open tasks', () => {
		expect(names('open')).toEqual(['Cal', 'abe', 'Bea']);
	});
	it('sorts A to Z ignoring case', () => {
		expect(names('name')).toEqual(['abe', 'Bea', 'Cal']);
	});
	it('does not change the input', () => {
		sortPeopleRows(rows, 'name');
		expect(rows.map((r) => r.name)).toEqual(['Bea', 'abe', 'Cal']);
	});
});

describe('nameInitials', () => {
	it.each([
		['Phil Velayo', 'PV'],
		['Tru', 'T'],
		['Phillip "Phil" Velayo', 'PV'],
		['1st Battalion', '1B'],
		['élodie durand', 'ÉD'],
		['  ', '?']
	])('%s → %s', (name, expected) => expect(nameInitials(name)).toBe(expected));
});

describe('shortAgo / longAgo', () => {
	const now = new Date('2026-12-02T12:00:00Z');
	it.each([
		['2026-12-02T08:00:00Z', 'today', 'today'],
		['2026-12-01T08:00:00Z', '1d', 'yesterday'],
		['2026-11-29T08:00:00Z', '3d', '3 days ago'],
		['2026-11-10T08:00:00Z', '3w', '3 weeks ago'],
		['2026-07-01T08:00:00Z', '5mo', '5 months ago'],
		['2024-11-01T08:00:00Z', '2y', '2 years ago']
	])('%s', (iso, short, long) => {
		expect(shortAgo(iso, now)).toBe(short);
		expect(longAgo(iso, now)).toBe(long);
	});
	it('is empty for missing or bad dates', () => {
		expect(shortAgo(null, now)).toBe('');
		expect(longAgo('nope', now)).toBe('');
	});
});
