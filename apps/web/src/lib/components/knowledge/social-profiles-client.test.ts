// apps/web/src/lib/components/knowledge/social-profiles-client.test.ts
import { describe, expect, it } from 'vitest';
import {
	addDetailOptions,
	contactLabel,
	displayValue,
	qualifierNote,
	type KnowledgeFactView
} from './knowledge-client';

const fact = (over: Partial<KnowledgeFactView>): KnowledgeFactView =>
	({
		id: 'f1',
		predicate: 'profile_url',
		label: 'Profile',
		value: null,
		qualifiers: {},
		status: 'active',
		entity: null,
		...over
	}) as KnowledgeFactView;

describe('profile rows on a card', () => {
	it('labels a LinkedIn import by platform and shows the handle', () => {
		const row = fact({
			value: 'https://www.linkedin.com/in/matt-solowynsky',
			qualifiers: { platform: 'LinkedIn' }
		});
		expect(contactLabel(row)).toBe('LinkedIn');
		expect(displayValue(row)).toBe('matt-solowynsky');
		// The platform is the label already: not repeated as a note.
		expect(qualifierNote(row)).toBeNull();
	});

	it('reads Facebook links from phone contacts', () => {
		const row = fact({ value: 'https://facebook.com/dj.wayne.35' });
		expect(contactLabel(row)).toBe('Facebook');
		expect(displayValue(row)).toBe('dj.wayne.35');
	});

	it('leaves an unknown profile site as a plain link', () => {
		const row = fact({
			value: 'https://en.wikipedia.org/wiki/Someone',
			qualifiers: { platform: 'Wikipedia' }
		});
		expect(contactLabel(row)).toBe('Profile');
		expect(displayValue(row)).toBe('en.wikipedia.org/wiki/Someone');
		expect(qualifierNote(row)).toBe('Wikipedia');
	});
});

describe('addDetailOptions', () => {
	it('opens Profile link into one choice per platform for people', () => {
		const options = addDetailOptions('person');
		const keys = options.map((o) => o.key);
		expect(keys.slice(0, 3)).toEqual(['email', 'phone', 'homepage']);
		expect(keys).toContain('profile_url:linkedin');
		expect(keys).toContain('profile_url:instagram');
		expect(keys).toContain('profile_url:youtube');
		expect(keys).toContain('profile_url');
		expect(options.find((o) => o.key === 'profile_url')!.label).toBe('Other profile link');
		expect(new Set(keys).size).toBe(keys.length);
	});

	it('offers no social choices where profiles do not apply', () => {
		expect(addDetailOptions('place').some((o) => o.group === 'social')).toBe(false);
	});
});
