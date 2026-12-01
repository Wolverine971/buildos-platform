// packages/shared-agent-ops/src/knowledge/account-board.test.ts
import { describe, expect, it } from 'vitest';
import {
	accountKeepFirst,
	buildAccountRows,
	handleMatchesName,
	suggestAccounts,
	type AccountPerson
} from './account-board';

const phone = (id: string, name: string, extra: Partial<AccountPerson> = {}): AccountPerson => ({
	id,
	name,
	has: ['phone'],
	...extra
});
const linkedin = (id: string, name: string, extra: Partial<AccountPerson> = {}): AccountPerson => ({
	id,
	name,
	has: ['linkedin'],
	...extra
});
const insta = (id: string, handle: string, name = `@${handle}`): AccountPerson => ({
	id,
	name,
	has: ['instagram'],
	handles: { instagram: handle }
});

const ids = (map: Map<string, { id: string }[]>, id: string) =>
	(map.get(id) ?? []).map((s) => s.id);

describe('handleMatchesName', () => {
	it.each([
		['quillon.varga', 'Quillon Varga', 0.85],
		['quillonvarga', 'Quillon Varga', 0.85],
		['quillon_varga_88', 'Quillon Varga', 0.85],
		['qvarga', 'Quillon Varga', 0.6],
		['quillonv', 'Quillon Varga', 0.6],
		['d.porras81', 'Porras', 0.45]
	])('%s spells %s', (handle, name, score) => {
		expect(handleMatchesName(handle, name)?.score).toBe(score);
	});

	it('does not match on a first name alone or a short handle', () => {
		expect(handleMatchesName('mike_03_17', 'Mike Schindler')).toBeNull();
		expect(handleMatchesName('qv', 'Quillon Varga')).toBeNull();
		expect(handleMatchesName('porr', 'Porras')).toBeNull();
	});
});

describe('suggestAccounts', () => {
	const linkedinPeople = [
		linkedin('l1', 'Matt Solowynsky'),
		linkedin('l2', 'Matthew Solomon'),
		linkedin('l3', 'Priya Natarajan'),
		linkedin('l4', 'Robert Hale', { employerIds: ['acme'] })
	];

	it('pairs a phone contact with their LinkedIn twin, best first', () => {
		const out = suggestAccounts([
			phone('p1', 'Matt Solo'),
			phone('p2', 'Priya Natarjan'),
			phone('p3', 'Zed Quill'),
			...linkedinPeople
		]);
		expect(ids(out, 'p1')[0]).toBe('l1');
		expect(ids(out, 'p2')[0]).toBe('l3');
		expect(out.has('p3')).toBe(false);
		expect(out.get('p1')![0]!.adds).toEqual(['linkedin']);
		// The LinkedIn side sees the same pair, adding the phone.
		expect(out.get('l1')!.find((s) => s.id === 'p1')?.adds).toEqual(['phone']);
	});

	it('includes the exact same name and uses the company for a nickname', () => {
		const out = suggestAccounts([
			phone('p1', 'Priya Natarajan'),
			phone('p2', 'Bob Hale', { employerIds: ['acme'] }),
			...linkedinPeople
		]);
		expect(out.get('p1')![0]).toMatchObject({ id: 'l3', rule: 'same_name' });
		expect(ids(out, 'p2')[0]).toBe('l4');
	});

	it('leaves out pairs answered "not them"', () => {
		const out = suggestAccounts(
			[phone('p1', 'Matt Solo'), ...linkedinPeople],
			new Map([['p1', new Set(['l1'])]])
		);
		expect(ids(out, 'p1')).not.toContain('l1');
	});

	it('offers a bare first name only when it points at one person', () => {
		const two = suggestAccounts([
			phone('p1', 'Priya'),
			...linkedinPeople,
			linkedin('l5', 'Priya Shah')
		]);
		expect(two.has('p1')).toBe(false);
		const one = suggestAccounts([phone('p1', 'Priya'), ...linkedinPeople]);
		expect(one.get('p1')![0]).toMatchObject({ id: 'l3', rule: 'first_name' });
	});

	it('does not pair a one-word DM name with every person who has that first name', () => {
		const dm = { id: 'd1', name: 'Joseph', has: ['instagram'] } as AccountPerson;
		const many = suggestAccounts([
			dm,
			phone('p1', 'Joseph Chicas'),
			linkedin('l1', 'Joseph Lancaster')
		]);
		expect(many.size).toBe(0);
		const single = suggestAccounts([dm, phone('p1', 'Joseph Chicas')]);
		expect(ids(single, 'p1')).toEqual(['d1']);
	});

	it('pairs an Instagram handle with the person it spells', () => {
		const out = suggestAccounts([
			phone('p1', 'Quillon Varga'),
			insta('i1', 'quillonvarga'),
			insta('i2', 'q.varga_fit'),
			insta('i3', 'brand_shop')
		]);
		expect(out.get('p1')![0]).toMatchObject({ id: 'i1', rule: 'handle', adds: ['instagram'] });
		expect(ids(out, 'p1')).not.toContain('i3');
	});

	it('pairs a handle-named row by its handle words ("@dakota_porter_")', () => {
		const out = suggestAccounts([phone('p1', 'Dakota Porter'), insta('i1', 'dakota_porter_')]);
		expect(ids(out, 'p1')).toEqual(['i1']);
	});

	it('excludes conflicting account handles and a platform explicitly marked absent', () => {
		const same = suggestAccounts([
			linkedin('l1', 'Priya Natarajan', { handles: { linkedin: 'priya1' } }),
			linkedin('l2', 'Priya Natarajan', { handles: { linkedin: 'priya2' } })
		]);
		expect(same.size).toBe(0);
		const absent = suggestAccounts([
			phone('p1', 'Quillon Varga', { absent: ['instagram'] }),
			insta('i1', 'quillonvarga'),
			linkedin('l1', 'Quillon Varga')
		]);
		expect(ids(absent, 'p1')).toEqual(['l1']);
		// The Instagram account can still be the LinkedIn Quillon, just not the phone one.
		expect(ids(absent, 'i1')).toEqual(['l1']);
	});
});

describe('weak presence', () => {
	it('pairs a card known from a DM (no username) with the account that has the handle', () => {
		const dmOnPhoneCard: AccountPerson = {
			id: 'p1',
			name: 'Quillon Varga',
			has: ['phone', 'instagram'],
			weak: ['instagram']
		};
		const out = suggestAccounts([dmOnPhoneCard, insta('i1', 'quillonvarga')]);
		expect(out.get('p1')![0]).toMatchObject({ id: 'i1', adds: ['instagram'] });
		// Two real Instagram accounts are still two people.
		const two = suggestAccounts([
			{ ...dmOnPhoneCard, weak: [], handles: { instagram: 'quillon.v' } },
			insta('i1', 'quillonvarga')
		]);
		expect(two.size).toBe(0);
	});
});

describe('buildAccountRows', () => {
	it('reads each column from the card and from where you know them', () => {
		const rows = buildAccountRows({
			people: [
				{ id: 'a', name: 'Quillon Varga' },
				{ id: 'b', name: 'Priya Natarajan' },
				{ id: 'c', name: 'Dee' }
			],
			facts: [
				{ entity_id: 'a', predicate: 'phone', value_text: '+14065550142' },
				{
					entity_id: 'a',
					predicate: 'profile_url',
					value_text: 'https://instagram.com/quillonvarga',
					qualifiers: { platform: 'instagram' }
				},
				{
					entity_id: 'a',
					predicate: 'profile_url',
					value_text: 'https://www.facebook.com/quillon.varga.7',
					qualifiers: {}
				}
			],
			linkedinKeys: [{ entity_id: 'b', key_value: 'in/priya-natarajan' }],
			knows: [{ object_entity_id: 'c', qualifiers: { via: 'instagram', dm: true } }],
			absences: [
				{ entity_id: 'b', platform: 'instagram' },
				{ entity_id: 'b', platform: 'myspace' }
			]
		});
		const [a, b, c] = rows;
		expect(a).toMatchObject({
			has: ['phone', 'instagram', 'facebook'],
			values: {
				phone: '+14065550142',
				instagram: 'quillonvarga',
				facebook: 'quillon.varga.7'
			},
			handles: { instagram: 'quillonvarga', facebook: 'quillon.varga.7' }
		});
		expect(b).toMatchObject({
			has: ['linkedin'],
			values: { linkedin: 'priya-natarajan' },
			absent: ['instagram']
		});
		expect(c).toMatchObject({
			has: ['instagram'],
			weak: ['instagram'],
			values: { instagram: 'DM' }
		});
		expect(a!.weak).toEqual([]);
	});
});

describe('accountKeepFirst', () => {
	it('keeps the LinkedIn name, then the phone name, then any real name over a handle', () => {
		expect(
			accountKeepFirst(phone('p', 'Porras (Lcpl)'), linkedin('l', 'Daniel Porras'))[0].id
		).toBe('l');
		expect(accountKeepFirst(insta('i', 'd.porras81'), phone('p', 'Porras'))[0].id).toBe('p');
		const dm = { id: 'd', name: 'Daniel Porras', has: ['instagram'] } as AccountPerson;
		expect(accountKeepFirst(insta('i', 'd.porras81'), dm)[0].id).toBe('d');
	});
});
