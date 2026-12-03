// packages/shared-agent-ops/src/knowledge/similar-orgs.test.ts
import { describe, expect, it } from 'vitest';
import { buildOrgIndex, compareOrgNames, findSimilarOrgs, groupSimilarOrgs } from './similar-orgs';

const org = (name: string) => ({ id: name, name });
const rule = (a: string, b: string) => compareOrgNames(org(a), org(b))?.rule ?? null;

describe('compareOrgNames', () => {
	it('matches the same name written differently', () => {
		expect(rule('Magnum-LPL', 'Magnum/LPL')).toBe('same_name');
		expect(rule('The Cadre', 'thecadre')).toBe('same_name');
	});

	it('matches a name with and without a company ending', () => {
		expect(rule('Murtech', 'Murtech, Inc')).toBe('ending');
		expect(rule('In My Defense', 'In My Defense, LLC')).toBe('ending');
		expect(rule('Ideal Aerosmith', 'Ideal Aerosmith Inc.')).toBe('ending');
	});

	it('matches a web address to the company it spells', () => {
		expect(rule('laindustrialservices.com', 'LA Industrial Services')).toBe('website');
		expect(rule('codyshootingcomplex.org', 'Cody Shooting Complex')).toBe('website');
		// A site that spells something else is not a match.
		expect(rule('sam.gov', 'Samos')).toBeNull();
	});

	it('matches a name to a longer one that starts with it', () => {
		expect(rule('Palantir', 'Palantir Technologies')).toBe('longer_name');
		expect(rule('True North Roofing', 'True North Roofing & Remodeling')).toBe('longer_name');
		// Whole words only: "Trase" does not start "Traseable Solutions".
		expect(rule('Trase', 'Traseable Solutions')).toBeNull();
	});

	it('ranks a short common first word below a distinct one', () => {
		const common = compareOrgNames(org('First'), org('First American'))!;
		const distinct = compareOrgNames(org('Palantir'), org('Palantir Technologies'))!;
		const twoWords = compareOrgNames(org('True North'), org('True North Roofing'))!;
		expect(common.score).toBeLessThan(distinct.score);
		expect(distinct.score).toBeLessThan(twoWords.score);
	});

	it('matches initials to the full name', () => {
		expect(rule('TRNN', 'The Real News Network')).toBe('initials');
		expect(rule('NFCU', 'Navy Federal Credit Union')).toBe('initials');
		// Two letters could be anything, and the initials must be the whole name.
		expect(rule('GC', 'Grace Church')).toBeNull();
		expect(rule('NRL', 'National Rifle League Hunter Series')).toBeNull();
	});

	it('matches a combined name to one it names', () => {
		expect(rule('Trase/Air/Genesis', 'Genesis')).toBe('named_inside');
		expect(rule('Fitzgerald & Murtech', 'Murtech')).toBe('named_inside');
	});

	it('leaves unrelated names alone', () => {
		expect(rule('Anduril', 'Palantir')).toBeNull();
		expect(rule('Navy', 'Air Force')).toBeNull();
		expect(rule('Blue Water', 'Water Blue')).toBeNull();
	});

	it('matches a name with and without a country lead-in', () => {
		for (const [a, b] of [
			['Marine Corps', 'US Marine Corps'],
			['Marine Corps', 'United States Marine Corps'],
			['US Marine Corps', 'United States Marine Corps'],
			['Army', 'US Army'],
			['Navy', 'US Navy'],
			['Navy', 'U.S. Navy'],
			['Air Force', 'United States Air Force'],
			['Air Force', 'The United States Air Force'],
			['Coast Guard', 'USA Coast Guard'],
			['Peace Corps', 'United States of America Peace Corps']
		] as const) {
			expect([a, b, compareOrgNames(org(a), org(b))]).toEqual([
				a,
				b,
				{ rule: 'same_name', reason: 'Same name, written differently', score: 0.9 }
			]);
			expect(rule(b, a)).toBe('same_name');
		}
	});

	it('matches a name whose last word is plural in one and not the other', () => {
		expect(rule('US Army Reserves', 'United States Army Reserve')).toBe('same_name');
		expect(rule('Army Reserve', 'Army Reserves')).toBe('same_name');
		// Only the last word, only one "s", and never a short or "-ss" word.
		expect(rule('Glass', 'Glas')).toBeNull();
		expect(rule('Bus', 'Bu')).toBeNull();
		expect(rule('Systems Group', 'System Group')).toBeNull();
	});

	it('needs the whole name to be the same once the lead-in is gone', () => {
		expect(rule('US Steel', 'Steel City')).toBeNull();
		expect(rule('US Army', 'US Navy')).toBeNull();
		// A longer name is still "may be short for", as before, never "same name".
		expect(rule('Marine Corps', 'Marine Corps Recruiting')).toBe('longer_name');
		expect(rule('US Marine Corps', 'Marine Corps Recruiting')).toBeNull();
	});

	it('keeps the words of a name that is only the lead-in', () => {
		expect(rule('US', 'USA')).toBeNull();
		expect(rule('US', 'United States')).toBeNull();
		expect(rule('United States', 'United States of America')).toBe('longer_name');
		expect(rule('US', 'US Army')).toBe('longer_name');
		expect(rule('United States', 'Army')).toBeNull();
	});
});

describe('buildOrgIndex', () => {
	const names = [
		'Murtech',
		'Murtech, Inc',
		'Fitzgerald & Murtech',
		'LA Industrial',
		'LA Industrial Services',
		'laindustrialservices.com',
		'TRNN',
		'The Real News Network',
		'Real News Network',
		'First',
		'First American',
		'Anduril'
	];
	const index = buildOrgIndex(names.map(org));
	const similar = (name: string, limit = 5) =>
		index.similarTo(name, { limit }).map((match) => match.name);

	it('finds every way a name repeats, best first', () => {
		expect(similar('Murtech')).toEqual(['Murtech, Inc', 'Fitzgerald & Murtech']);
		expect(similar('LA Industrial Services')).toEqual([
			'laindustrialservices.com',
			'LA Industrial'
		]);
		expect(similar('The Real News Network')).toEqual(['Real News Network', 'TRNN']);
	});

	it('returns nothing for a name with no look-alike', () => {
		expect(similar('Anduril')).toEqual([]);
	});

	it('honors the limit and the pairs already answered "different"', () => {
		expect(similar('Murtech', 1)).toEqual(['Murtech, Inc']);
		expect(
			index
				.similarTo('Murtech', { exclude: new Set(['Murtech, Inc']) })
				.map((match) => match.name)
		).toEqual(['Fitzgerald & Murtech']);
	});

	it('agrees with a full pairwise comparison', () => {
		const orgs = names.map(org);
		for (const target of orgs) {
			const expected = orgs
				.filter((other) => compareOrgNames(target, other))
				.map((other) => other.name)
				.sort();
			expect(similar(target.name, 50).sort()).toEqual(expected);
		}
	});
});

describe('buildOrgIndex with country lead-ins and plurals', () => {
	const names = [
		'Marine Corps',
		'US Marine Corps',
		'United States Marine Corps',
		'Marine Corps Recruiting',
		'Army',
		'US Army',
		'US Army Reserves',
		'United States Army Reserve',
		'Navy',
		'U.S. Navy',
		'Air Force',
		'United States Air Force',
		'US',
		'United States',
		'US Steel',
		'Steel City',
		'Glass',
		'Glas'
	];
	const orgs = names.map(org);
	const index = buildOrgIndex(orgs);
	const similar = (name: string) => index.similarTo(name, { limit: 50 }).map((m) => m.name);

	it('brings the lead-in and plural look-alikes together', () => {
		expect(similar('Marine Corps')).toEqual([
			'United States Marine Corps',
			'US Marine Corps',
			'Marine Corps Recruiting'
		]);
		expect(similar('United States Army Reserve')).toContain('US Army Reserves');
		expect(similar('Air Force')).toEqual(['United States Air Force']);
		expect(similar('Steel City')).toEqual([]);
		expect(similar('Glass')).toEqual([]);
	});

	it('agrees with a full pairwise comparison', () => {
		for (const target of orgs) {
			const expected = orgs
				.filter((other) => compareOrgNames(target, other))
				.map((other) => other.name)
				.sort();
			expect([target.name, similar(target.name).sort()]).toEqual([target.name, expected]);
		}
	});
});

describe('groupSimilarOrgs', () => {
	it('puts a chain of look-alikes in one group, even when its ends do not match', () => {
		// TRNN ~ The Real News Network ~ Real News Network Inc, but TRNN is not the last one.
		expect(rule('TRNN', 'Real News Network Inc')).toBeNull();
		const groups = groupSimilarOrgs(
			['TRNN', 'Anduril', 'Real News Network Inc', 'The Real News Network'].map(org)
		);
		expect(groups).toEqual([
			{
				ids: ['Real News Network Inc', 'The Real News Network', 'TRNN'],
				names: ['Real News Network Inc', 'The Real News Network', 'TRNN'],
				// The closest pair: the same name, one with a company ending.
				top: 'ending'
			}
		]);
	});

	it('splits a chain at a pair the user said is different, asked either way round', () => {
		const list = ['TRNN', 'Real News Network Inc', 'The Real News Network'].map(org);
		for (const [first, second] of [
			['TRNN', 'The Real News Network'],
			['The Real News Network', 'TRNN']
		] as const) {
			const groups = groupSimilarOrgs(list, {
				exclude: (a, b) => a === first && b === second
			});
			expect(groups.map((group) => group.names)).toEqual([
				['Real News Network Inc', 'The Real News Network']
			]);
		}
		// With both links vetoed nothing is left to group.
		expect(groupSimilarOrgs(list, { exclude: () => true })).toEqual([]);
	});

	it('returns nothing when no two names look alike', () => {
		expect(groupSimilarOrgs(['Anduril', 'Palantir', 'Navy', 'Air Force'].map(org))).toEqual([]);
		expect(groupSimilarOrgs([])).toEqual([]);
	});

	it('leaves weak look-alikes out unless asked for them', () => {
		const list = ['First', 'First American'].map(org);
		expect(groupSimilarOrgs(list)).toEqual([]);
		expect(groupSimilarOrgs(list, { minScore: 0.4 }).map((group) => group.names)).toEqual([
			['First', 'First American']
		]);
	});

	it('lists the biggest group first, then by name, with ids lined up with names', () => {
		const groups = groupSimilarOrgs([
			{ id: 'n2', name: 'US Navy' },
			{ id: 'm3', name: 'United States Marine Corps' },
			{ id: 'a1', name: 'Army' },
			{ id: 'm1', name: 'Marine Corps' },
			{ id: 'a2', name: 'US Army' },
			{ id: 'n1', name: 'Navy' },
			{ id: 'm2', name: 'US Marine Corps' },
			{ id: 'x', name: 'Anduril' }
		]);
		expect(groups).toEqual([
			{
				ids: ['m1', 'm3', 'm2'],
				names: ['Marine Corps', 'United States Marine Corps', 'US Marine Corps'],
				top: 'same_name'
			},
			{ ids: ['a1', 'a2'], names: ['Army', 'US Army'], top: 'same_name' },
			{ ids: ['n1', 'n2'], names: ['Navy', 'US Navy'], top: 'same_name' }
		]);
	});
});

describe('findSimilarOrgs', () => {
	it('works for an entry that is not in the list', () => {
		const found = findSimilarOrgs(org('Palantir'), [org('Palantir Technologies'), org('Uber')]);
		expect(found.map((match) => match.name)).toEqual(['Palantir Technologies']);
	});
});
