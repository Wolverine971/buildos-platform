// packages/shared-agent-ops/src/knowledge/wrong-kind.test.ts
//
// "Saved as the wrong kind?" (tasker 174). These pin the shapes measured on a real graph:
//   - a one-word organization that is a person's last or first name is asked about only when
//     both were saved from the same record ("Holland" and Steve Holland);
//   - contacts filed under a unit ("Recon Bresnan", "Recon Malone", ...) never make "Recon" a
//     person, even with a shared record;
//   - an organization carrying a person's exact full name is asked about with no shared record;
//   - pairs the owner called different never come back.
import { describe, expect, it } from 'vitest';
import { pickWrongKind, wrongKindPairs, wrongKindReason, type WrongKindEntry } from './wrong-kind';

const entries: WrongKindEntry[] = [
	{ id: 'holland', kind: 'org', name: 'Holland' },
	{ id: 'steve', kind: 'person', name: 'Steve Holland' },
	{ id: 'logan', kind: 'org', name: 'Logan' },
	{ id: 'logan-v', kind: 'person', name: 'Logan Vale' },
	{ id: 'recon', kind: 'org', name: 'Recon' },
	{ id: 'r1', kind: 'person', name: 'Recon Abel' },
	{ id: 'r2', kind: 'person', name: 'Recon Baker' },
	{ id: 'r3', kind: 'person', name: 'Recon Cole' },
	{ id: 'ada-org', kind: 'org', name: 'Ada Lovelace' },
	{ id: 'ada', kind: 'person', name: 'Ada  Lovelace' },
	{ id: 'louis-org', kind: 'org', name: 'Louis' },
	{ id: 'louis', kind: 'person', name: 'Louis' },
	{ id: 'acme', kind: 'org', name: 'Acme Holland Group' },
	{ id: 'al', kind: 'org', name: 'Al' },
	{ id: 'al-p', kind: 'person', name: 'Al Green' }
];

const records: Record<string, string[]> = {
	holland: ['doc:1'],
	steve: ['doc:1', 'doc:2'],
	logan: ['task:1', 'doc:3', 'doc:4'],
	'logan-v': ['task:1', 'doc:3', 'doc:4'],
	recon: ['doc:5'],
	r1: ['doc:5'],
	al: ['doc:6'],
	'al-p': ['doc:6']
};
const shared = (a: string, b: string) =>
	(records[a] ?? []).filter((key) => (records[b] ?? []).includes(key)).length;

describe('wrongKindPairs', () => {
	it('pairs by full name, and a one word by a last or first name', () => {
		const pairs = wrongKindPairs(entries);
		expect(pairs).toEqual(
			expect.arrayContaining([
				{ org_id: 'holland', person_id: 'steve', rule: 'name_word' },
				{ org_id: 'logan', person_id: 'logan-v', rule: 'name_word' },
				{ org_id: 'ada-org', person_id: 'ada', rule: 'same_name' }
			])
		);
		// A word that starts three people's names is a label, not a first name. A one-word person
		// pairs with nothing; a word in a longer organization name is not the organization; two
		// letters are too short to mean anything.
		const orgs = new Set(pairs.map((pair) => pair.org_id));
		for (const id of ['recon', 'louis-org', 'acme', 'al']) expect(orgs.has(id)).toBe(false);
	});

	it('checks one organization, and skips pairs the owner called different', () => {
		expect(wrongKindPairs(entries, { only: 'holland' })).toEqual([
			{ org_id: 'holland', person_id: 'steve', rule: 'name_word' }
		]);
		expect(
			wrongKindPairs(entries, {
				only: 'holland',
				exclude: (org, person) => org === 'holland' && person === 'steve'
			})
		).toEqual([]);
	});
});

describe('pickWrongKind', () => {
	it('keeps a name-word pair only with a shared record, and a same-name pair always', () => {
		const lonely: WrongKindEntry[] = [
			...entries,
			{ id: 'grace', kind: 'org', name: 'Grace' },
			{ id: 'grace-p', kind: 'person', name: 'Mia Grace' }
		];
		const suspects = pickWrongKind(lonely, wrongKindPairs(lonely), shared);
		expect(suspects.map((s) => [s.org_name, s.people.map((p) => p.name)])).toEqual([
			['Logan', ['Logan Vale']],
			['Holland', ['Steve Holland']],
			['Ada Lovelace', ['Ada  Lovelace']]
		]);
		expect(suspects[0]!.people[0]).toMatchObject({ rule: 'name_word', shared_records: 3 });
	});

	it('says why in plain words', () => {
		expect(wrongKindReason({ id: 'x', name: 'X', rule: 'name_word', shared_records: 1 })).toBe(
			'Named together in one of your records'
		);
		expect(wrongKindReason({ id: 'x', name: 'X', rule: 'name_word', shared_records: 3 })).toBe(
			'Named together in 3 of your records'
		);
		expect(wrongKindReason({ id: 'x', name: 'X', rule: 'same_name', shared_records: 0 })).toBe(
			'Same name as a person you have'
		);
	});
});
