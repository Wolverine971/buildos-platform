// apps/web/src/lib/components/knowledge/tidy-progress.test.ts
import { describe, expect, it } from 'vitest';
import type { TidyProgress } from '@buildos/shared-agent-ops/knowledge';
import { tidyProgressRows, tidyProgressSummary } from './tidy-progress';

const scan: TidyProgress = {
	step: 'scan',
	organizations: 1145,
	found: 32,
	by_name: 10,
	by_filing: 4,
	by_records: 18,
	by_people: 2
};
const gatherStart: TidyProgress = { step: 'gather', state: 'start', names: 1145 };
const gatherDone: TidyProgress = {
	step: 'gather',
	state: 'done',
	picked: [
		{ name: 'USMC', relation: 'same' },
		{ name: 'Recon', relation: 'part' },
		{ name: 'Department of the Navy', relation: 'parent' },
		{ name: 'Marine For Life Network', relation: 'related' }
	],
	added: 3
};
const widen: TidyProgress = {
	step: 'widen',
	around: ['Marine Corps', 'United States Marine Corps'],
	found: 65
};
const sortStart: TidyProgress = {
	step: 'sort',
	state: 'start',
	candidates: 65,
	names: ['MARSOC', '4th Marines', 'SOI']
};
const sortDone: TidyProgress = {
	step: 'sort',
	state: 'done',
	same: 3,
	part: 15,
	not_org: 4,
	unsure: 2,
	unrelated: 41
};
const namesStart: TidyProgress = { step: 'names', state: 'start', count: 5 };
const namesDone: TidyProgress = { step: 'names', state: 'done', count: 4 };

describe('each step in plain words', () => {
	it('starts with one working row before anything is heard', () => {
		expect(tidyProgressRows([])).toEqual([
			{ key: 'scan', state: 'active', title: 'Looking through your organizations…' }
		]);
		expect(tidyProgressRows([], true)).toEqual([]);
	});

	it('says what the free scan found, with the breakdown', () => {
		expect(tidyProgressRows([scan])).toEqual([
			{
				key: 'scan',
				state: 'done',
				title: 'Looked through your 1,145 organizations',
				detail: 'Found 32 that share a name, a record or a person with it: 10 by name · 4 already filed under it · 18 in the same records · 2 through the same people',
				free: true
			}
		]);
	});

	it('drops the parts of the breakdown that are zero', () => {
		const [row] = tidyProgressRows([
			{ ...scan, found: 1, by_name: 1, by_filing: 0, by_records: 0, by_people: 0 }
		]);
		expect(row!.detail).toBe(
			'Found 1 that shares a name, a record or a person with it: 1 by name'
		);
		const [none] = tidyProgressRows([
			{
				...scan,
				organizations: 1,
				found: 0,
				by_name: 0,
				by_filing: 0,
				by_records: 0,
				by_people: 0
			}
		]);
		expect(none!.title).toBe('Looked through your 1 organization');
		expect(none!.detail).toBe('None of them shares a name, a record or a person with it.');
	});

	it('shows the AI reading the names, then what it picked', () => {
		expect(tidyProgressRows([scan, gatherStart])[1]).toEqual({
			key: 'gather',
			state: 'active',
			title: 'AI is reading your list of names…',
			detail: 'Looking for the same organization under another name, and for its parts.'
		});
		expect(tidyProgressRows([scan, gatherStart, gatherDone])[1]).toEqual({
			key: 'gather',
			state: 'done',
			title: 'AI read your list of names',
			detail: 'Picked 4, 3 of them new',
			chips: [
				'USMC · same thing',
				'Recon · part of it',
				'Department of the Navy · it belongs to this',
				'Marine For Life Network'
			]
		});
	});

	it('says so when the AI picked nothing, and leaves out "new" at zero', () => {
		expect(
			tidyProgressRows([
				scan,
				gatherStart,
				{ step: 'gather', state: 'done', picked: [], added: 0 }
			])[1]
		).toEqual({
			key: 'gather',
			state: 'done',
			title: 'AI read your list of names',
			detail: 'Nothing else on your list looks like the same organization.'
		});
		expect(tidyProgressRows([{ ...gatherDone, added: 0 } as TidyProgress])[0]!.detail).toBe(
			'Picked 4'
		);
	});

	it('names what the second look went around, three at most', () => {
		expect(tidyProgressRows([widen])[0]).toEqual({
			key: 'widen',
			state: 'done',
			title: 'Looked again around Marine Corps, United States Marine Corps',
			detail: 'Now 65 candidates',
			free: true
		});
		expect(
			tidyProgressRows([{ step: 'widen', around: ['A', 'B', 'C', 'D', 'E'], found: 1200 }])[0]
		).toMatchObject({
			title: 'Looked again around A, B, C and 2 more',
			detail: 'Now 1,200 candidates'
		});
	});

	it('shows the candidates while they are sorted, then the tally', () => {
		expect(tidyProgressRows([sortStart])[0]).toEqual({
			key: 'sort',
			state: 'active',
			title: 'AI is sorting 65 candidates…',
			detail: 'Each one with a line from your records: same thing, part of it, saved by mistake, or not related.',
			chips: ['MARSOC', '4th Marines', 'SOI'],
			more: 62
		});
		expect(tidyProgressRows([sortStart, sortDone])[0]).toEqual({
			key: 'sort',
			state: 'done',
			title: 'Sorted 65 candidates',
			detail: '3 the same thing · 15 belong under it · 4 look saved by mistake · 2 unsure · 41 not related'
		});
	});

	it('drops zero counts from the tally and gets one of each right', () => {
		expect(
			tidyProgressRows([
				{
					step: 'sort',
					state: 'done',
					same: 0,
					part: 1,
					not_org: 1,
					unsure: 0,
					unrelated: 0
				}
			])[0]
		).toEqual({
			key: 'sort',
			state: 'done',
			title: 'Sorted 2 candidates',
			detail: '1 belongs under it · 1 looks saved by mistake'
		});
		// Every candidate shown as a chip: nothing "more" to add.
		expect(
			tidyProgressRows([{ step: 'sort', state: 'start', candidates: 1, names: ['SOI'] }])[0]
		).toEqual({
			key: 'sort',
			state: 'active',
			title: 'AI is sorting 1 candidate…',
			detail: 'Each one with a line from your records: same thing, part of it, saved by mistake, or not related.',
			chips: ['SOI']
		});
	});

	it('shows the name check and what came of it', () => {
		expect(tidyProgressRows([namesStart])[0]).toEqual({
			key: 'names',
			state: 'active',
			title: 'AI is checking 5 unclear names…',
			detail: 'Abbreviations and names in ALL CAPITALS.'
		});
		expect(tidyProgressRows([namesStart, namesDone])[0]).toEqual({
			key: 'names',
			state: 'done',
			title: 'Suggested 4 clearer names'
		});
		expect(
			tidyProgressRows([namesStart, { step: 'names', state: 'done', count: 1 }])[0]!.title
		).toBe('Suggested 1 clearer name');
		expect(
			tidyProgressRows([namesStart, { step: 'names', state: 'done', count: 0 }])[0]!.title
		).toBe('No clearer names to suggest');
	});
});

describe('order and state as the run goes', () => {
	const all = [scan, gatherStart, gatherDone, widen, sortStart, sortDone, namesStart, namesDone];

	it('keeps one row per step, in the order the steps arrived', () => {
		for (let heard = 1; heard <= all.length; heard++) {
			const rows = tidyProgressRows(all.slice(0, heard));
			expect(rows.map((row) => row.key)).toEqual(
				['scan', 'gather', 'widen', 'sort', 'names'].slice(0, rows.length)
			);
			// Only the last row can still be working.
			expect(rows.slice(0, -1).every((row) => row.state === 'done')).toBe(true);
		}
		expect(tidyProgressRows(all).map((row) => row.state)).toEqual([
			'done',
			'done',
			'done',
			'done',
			'done'
		]);
	});

	it('shows a partial stream as done rows and one working row', () => {
		expect(
			tidyProgressRows([scan, gatherStart, gatherDone, widen, sortStart]).map((row) => [
				row.key,
				row.state
			])
		).toEqual([
			['scan', 'done'],
			['gather', 'done'],
			['widen', 'done'],
			['sort', 'active']
		]);
	});

	it('leaves the last row as it is until something else arrives', () => {
		const rows = tidyProgressRows([scan, gatherStart, gatherDone, sortStart, sortDone]);
		expect(rows.at(-1)).toMatchObject({
			key: 'sort',
			state: 'done',
			title: 'Sorted 65 candidates'
		});
	});

	it('marks a step done when a later one overtakes it', () => {
		const rows = tidyProgressRows([scan, gatherStart, sortStart]);
		expect(rows[1]).toEqual({
			key: 'gather',
			state: 'done',
			title: 'AI read your list of names',
			detail: 'Looking for the same organization under another name, and for its parts.'
		});
		expect(rows[2]!.state).toBe('active');
	});

	it('marks everything done once the run has come back', () => {
		const rows = tidyProgressRows([scan, gatherStart, gatherDone, sortStart], true);
		expect(rows.map((row) => row.state)).toEqual(['done', 'done', 'done']);
		// The candidate names were only news while they were being sorted.
		expect(rows[2]).toEqual({
			key: 'sort',
			state: 'done',
			title: 'Sorted 65 candidates',
			detail: 'Each one with a line from your records: same thing, part of it, saved by mistake, or not related.'
		});
	});
});

describe('the one-line summary', () => {
	it('says what was looked through, read and sorted', () => {
		expect(
			tidyProgressSummary([scan, gatherStart, gatherDone, widen, sortStart, sortDone])
		).toBe('looked through 1,145 organizations, AI read the names, sorted 65 candidates');
	});

	it('leaves out what did not happen', () => {
		expect(tidyProgressSummary([scan, gatherStart, gatherDone])).toBe(
			'looked through 1,145 organizations, AI read the names'
		);
		expect(tidyProgressSummary([sortDone])).toBe('sorted 65 candidates');
		expect(tidyProgressSummary([])).toBe('');
	});
});
