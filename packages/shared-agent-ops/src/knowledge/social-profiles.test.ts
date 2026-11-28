// packages/shared-agent-ops/src/knowledge/social-profiles.test.ts
import { describe, expect, it } from 'vitest';
import { describeSocialProfile, parseSocialProfile, socialProfileFromUrl } from './social-profiles';
import { linkedinKey, normalizeKnowledgeValue } from './normalize';

describe('parseSocialProfile', () => {
	it.each([
		['instagram', '@djwayne', 'https://instagram.com/djwayne', '@djwayne'],
		['instagram', 'dj.wayne_35', 'https://instagram.com/dj.wayne_35', '@dj.wayne_35'],
		['x', '@buildos', 'https://x.com/buildos', '@buildos'],
		['youtube', '@BuildOS', 'https://youtube.com/@BuildOS', '@BuildOS'],
		['tiktok', 'djwayne', 'https://tiktok.com/@djwayne', '@djwayne'],
		['threads', '@djwayne', 'https://threads.net/@djwayne', '@djwayne'],
		['github', 'djwayne', 'https://github.com/djwayne', 'djwayne'],
		['facebook', 'dj.wayne.35', 'https://facebook.com/dj.wayne.35', 'dj.wayne.35'],
		[
			'bluesky',
			'djwayne',
			'https://bsky.app/profile/djwayne.bsky.social',
			'@djwayne.bsky.social'
		],
		['linkedin', 'in/jane-doe-123', 'https://linkedin.com/in/jane-doe-123', 'jane-doe-123'],
		['linkedin', 'jane-doe-123', 'https://linkedin.com/in/jane-doe-123', 'jane-doe-123'],
		['linkedin', 'company/acme', 'https://linkedin.com/company/acme', 'company/acme']
	] as const)('%s handle %s', (platform, input, url, handle) => {
		expect(parseSocialProfile(platform, input)).toMatchObject({ platform, url, handle });
	});

	it('reads pasted links, with or without www and tracking', () => {
		expect(
			parseSocialProfile('linkedin', 'https://www.linkedin.com/in/Jane-Doe/?utm_source=x')
		).toMatchObject({ platform: 'linkedin', handle: 'Jane-Doe' });
		expect(parseSocialProfile('x', 'https://twitter.com/buildos/status/1')).toMatchObject({
			platform: 'x',
			url: 'https://x.com/buildos'
		});
		expect(parseSocialProfile('instagram', 'instagram.com/djwayne/')).toMatchObject({
			url: 'https://instagram.com/djwayne'
		});
	});

	it('keeps a link to another platform as that platform', () => {
		expect(parseSocialProfile('x', 'https://www.instagram.com/djwayne')).toMatchObject({
			platform: 'instagram'
		});
	});

	it('refuses things that are not profiles', () => {
		expect(parseSocialProfile('instagram', 'https://instagram.com/p/Cx123')).toBeNull();
		expect(parseSocialProfile('x', 'https://x.com/home')).toBeNull();
		expect(parseSocialProfile('instagram', 'has spaces')).toBeNull();
		expect(parseSocialProfile('x', 'way_too_long_for_x_handles')).toBeNull();
		expect(parseSocialProfile('linkedin', 'https://linkedin.com/feed/')).toBeNull();
		expect(parseSocialProfile('instagram', 'https://example.com/djwayne')).toBeNull();
		expect(parseSocialProfile('tiktok', 'https://tiktok.com/djwayne')).toBeNull();
	});

	it('stores a link the knowledge store accepts and keys LinkedIn the same way', () => {
		const li = parseSocialProfile('linkedin', 'in/jane-doe')!;
		expect(normalizeKnowledgeValue('url', li.url)).toBe(li.url);
		expect(linkedinKey(li.url)).toBe('in/jane-doe');
		const ig = parseSocialProfile('instagram', '@djwayne')!;
		expect(normalizeKnowledgeValue('url', ig.url)).toBe(ig.url);
	});
});

describe('describeSocialProfile', () => {
	it('names the platform from the link', () => {
		expect(describeSocialProfile('https://www.linkedin.com/in/jane-doe')).toMatchObject({
			label: 'LinkedIn',
			handle: 'jane-doe'
		});
		expect(describeSocialProfile('https://facebook.com/profile.php?id=1234567')).toMatchObject({
			label: 'Facebook',
			handle: 'Profile'
		});
	});

	it('falls back to an older platform qualifier', () => {
		expect(describeSocialProfile('https://linkedin.com/pulse/x', 'LinkedIn')).toMatchObject({
			platform: 'linkedin',
			handle: 'x'
		});
		expect(describeSocialProfile('https://example.com/me', 'Wikipedia')).toBeNull();
	});

	it('leaves other links alone', () => {
		expect(socialProfileFromUrl('https://djwayne.com')).toBeNull();
	});
});
