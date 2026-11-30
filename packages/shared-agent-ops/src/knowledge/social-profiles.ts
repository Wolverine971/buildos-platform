// packages/shared-agent-ops/src/knowledge/social-profiles.ts
//
// Social profiles on a person or org card: LinkedIn, Instagram, X, YouTube and the rest. Each one
// is stored as a `profile_url` fact (a canonical https link) with a `platform` qualifier. This
// file turns what a person types ("@djwayne", "in/jane-doe", a pasted link) into that link, and
// reads a stored link back as "Instagram · @djwayne".
//
// Parses URL and handle formats only (hosts, path segments, handle characters): structured
// values, not language.

import { normalizeUrl, type KnowledgeKey } from './normalize';

export type SocialPlatform =
	| 'linkedin'
	| 'instagram'
	| 'x'
	| 'youtube'
	| 'tiktok'
	| 'facebook'
	| 'github'
	| 'threads'
	| 'bluesky';

export interface SocialPlatformInfo {
	key: SocialPlatform;
	label: string;
	/** What the add box asks for. */
	placeholder: string;
}

export interface SocialProfile {
	platform: SocialPlatform;
	label: string;
	/** Canonical https link: what is stored and what "Open" goes to. */
	url: string;
	/** Short form for the card: "@djwayne", "jane-doe", "company/acme". */
	handle: string;
}

interface PlatformRule extends SocialPlatformInfo {
	hosts: string[];
	/** Handle from a link's path segments; null when the link isn't a profile. */
	fromPath(segments: string[], url: URL): { handle: string; url: string } | null;
	/** Handle typed on its own (no link); null when it can't be one. */
	fromHandle(handle: string): { handle: string; url: string } | null;
}

const at = (handle: string) => `@${handle}`;

/** Instagram, TikTok, Threads: letters, digits, "." and "_". */
const DOTTED_HANDLE = /^[A-Za-z0-9._]{1,30}$/;
const X_HANDLE = /^[A-Za-z0-9_]{1,15}$/;
const GITHUB_HANDLE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const YOUTUBE_HANDLE = /^[A-Za-z0-9._-]{3,30}$/;
const FACEBOOK_NAME = /^[A-Za-z0-9.]{5,50}$/;
const LINKEDIN_SLUG = /^[\p{L}\p{N}_-]{3,100}$/u;
const BLUESKY_HANDLE = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

/** First path segments that are pages of the site, not someone's profile. */
const RESERVED: Record<string, Set<string>> = {
	instagram: new Set(['p', 'reel', 'reels', 'explore', 'stories', 'accounts', 'direct', 'tv']),
	x: new Set(['i', 'home', 'search', 'explore', 'hashtag', 'intent', 'share', 'settings']),
	github: new Set(['orgs', 'topics', 'search', 'settings', 'marketplace', 'explore', 'features']),
	facebook: new Set(['groups', 'events', 'pages', 'watch', 'marketplace', 'share', 'sharer']),
	threads: new Set(['t', 'search'])
};

/**
 * Platforms whose profile is one path segment: instagram.com/name, x.com/name, github.com/name,
 * tiktok.com/@name, threads.net/@name. `urlAt`: the link carries the "@"; `showAt`: the card
 * shows "@name".
 */
const oneSegment = (
	key: SocialPlatform,
	pattern: RegExp,
	base: string,
	{ urlAt, showAt }: { urlAt: boolean; showAt: boolean }
): Pick<PlatformRule, 'fromPath' | 'fromHandle'> => {
	const build = (raw: string) => {
		const handle = raw.replace(/^@/, '');
		if (!pattern.test(handle) || RESERVED[key]?.has(handle.toLowerCase())) return null;
		return {
			handle: showAt ? at(handle) : handle,
			url: `${base}/${urlAt ? '@' : ''}${handle}`
		};
	};
	return {
		fromPath: (segments) => {
			const first = segments[0];
			if (!first || (urlAt && !first.startsWith('@'))) return null;
			return build(first);
		},
		fromHandle: build
	};
};

const RULES: PlatformRule[] = [
	{
		key: 'linkedin',
		label: 'LinkedIn',
		placeholder: 'Link or in/handle',
		hosts: ['linkedin.com'],
		fromPath: (segments) => {
			const [kind, slug] = segments;
			if (!kind || !slug || !['in', 'company', 'school', 'pub'].includes(kind.toLowerCase()))
				return null;
			let clean = slug;
			try {
				clean = decodeURIComponent(slug);
			} catch {
				// A stray "%": keep it as written.
			}
			const lower = kind.toLowerCase();
			return {
				handle: lower === 'in' ? clean : `${lower}/${clean}`,
				url: `https://linkedin.com/${lower}/${slug}`
			};
		},
		fromHandle: (raw) => {
			const handle = raw.replace(/^@/, '');
			const slash = handle.match(/^(in|company|school)\/(.+)$/i);
			if (slash) {
				if (!LINKEDIN_SLUG.test(slash[2]!)) return null;
				const kind = slash[1]!.toLowerCase();
				return {
					handle: kind === 'in' ? slash[2]! : `${kind}/${slash[2]}`,
					url: `https://linkedin.com/${kind}/${encodeURIComponent(slash[2]!)}`
				};
			}
			return LINKEDIN_SLUG.test(handle)
				? { handle, url: `https://linkedin.com/in/${encodeURIComponent(handle)}` }
				: null;
		}
	},
	{
		key: 'instagram',
		label: 'Instagram',
		placeholder: '@handle or link',
		hosts: ['instagram.com', 'instagr.am'],
		...oneSegment('instagram', DOTTED_HANDLE, 'https://instagram.com', {
			urlAt: false,
			showAt: true
		})
	},
	{
		key: 'x',
		label: 'X',
		placeholder: '@handle or link',
		hosts: ['x.com', 'twitter.com', 'mobile.twitter.com'],
		...oneSegment('x', X_HANDLE, 'https://x.com', { urlAt: false, showAt: true })
	},
	{
		key: 'youtube',
		label: 'YouTube',
		placeholder: '@handle or channel link',
		hosts: ['youtube.com', 'm.youtube.com'],
		fromPath: (segments) => {
			const [first, second] = segments;
			if (!first) return null;
			if (first.startsWith('@') && YOUTUBE_HANDLE.test(first.slice(1)))
				return { handle: first, url: `https://youtube.com/${first}` };
			if (first === 'channel' && second && /^UC[A-Za-z0-9_-]{22}$/.test(second))
				return { handle: 'Channel', url: `https://youtube.com/channel/${second}` };
			if ((first === 'c' || first === 'user') && second && YOUTUBE_HANDLE.test(second))
				return { handle: second, url: `https://youtube.com/${first}/${second}` };
			return null;
		},
		fromHandle: (raw) => {
			const handle = raw.replace(/^@/, '');
			return YOUTUBE_HANDLE.test(handle)
				? { handle: at(handle), url: `https://youtube.com/@${handle}` }
				: null;
		}
	},
	{
		key: 'tiktok',
		label: 'TikTok',
		placeholder: '@handle or link',
		hosts: ['tiktok.com'],
		...oneSegment('tiktok', DOTTED_HANDLE, 'https://tiktok.com', { urlAt: true, showAt: true })
	},
	{
		key: 'facebook',
		label: 'Facebook',
		placeholder: 'Profile link or username',
		hosts: ['facebook.com', 'fb.com', 'm.facebook.com'],
		fromPath: (segments, url) => {
			const [first] = segments;
			if (!first) return null;
			if (first === 'profile.php') {
				const id = url.searchParams.get('id');
				return id && /^\d+$/.test(id)
					? { handle: 'Profile', url: `https://facebook.com/profile.php?id=${id}` }
					: null;
			}
			if (RESERVED.facebook!.has(first.toLowerCase()) || !FACEBOOK_NAME.test(first))
				return null;
			return { handle: first, url: `https://facebook.com/${first}` };
		},
		fromHandle: (raw) => {
			const handle = raw.replace(/^@/, '');
			return FACEBOOK_NAME.test(handle) && !RESERVED.facebook!.has(handle.toLowerCase())
				? { handle, url: `https://facebook.com/${handle}` }
				: null;
		}
	},
	{
		key: 'github',
		label: 'GitHub',
		placeholder: 'Username or link',
		hosts: ['github.com'],
		...oneSegment('github', GITHUB_HANDLE, 'https://github.com', {
			urlAt: false,
			showAt: false
		})
	},
	{
		key: 'threads',
		label: 'Threads',
		placeholder: '@handle or link',
		hosts: ['threads.net', 'threads.com'],
		...oneSegment('threads', DOTTED_HANDLE, 'https://threads.net', {
			urlAt: true,
			showAt: true
		})
	},
	{
		key: 'bluesky',
		label: 'Bluesky',
		placeholder: 'handle.bsky.social or link',
		hosts: ['bsky.app'],
		fromPath: (segments) => {
			const [first, handle] = segments;
			if (first !== 'profile' || !handle) return null;
			return BLUESKY_HANDLE.test(handle) || /^did:plc:[a-z0-9]+$/.test(handle)
				? { handle: at(handle), url: `https://bsky.app/profile/${handle}` }
				: null;
		},
		fromHandle: (raw) => {
			let handle = raw.replace(/^@/, '');
			if (!handle.includes('.')) handle = `${handle}.bsky.social`;
			return BLUESKY_HANDLE.test(handle)
				? { handle: at(handle), url: `https://bsky.app/profile/${handle}` }
				: null;
		}
	}
];

const BY_KEY = new Map(RULES.map((rule) => [rule.key, rule]));

/** The platforms a person can add, in menu order. */
export const SOCIAL_PLATFORMS: readonly SocialPlatformInfo[] = RULES.map(
	({ key, label, placeholder }) => ({ key, label, placeholder })
);

export function isSocialPlatform(value: unknown): value is SocialPlatform {
	return typeof value === 'string' && BY_KEY.has(value as SocialPlatform);
}

function ruleForHost(host: string): PlatformRule | null {
	const bare = host.toLowerCase().replace(/^www\./, '');
	return (
		RULES.find((rule) => rule.hosts.some((h) => bare === h || bare.endsWith(`.${h}`))) ?? null
	);
}

function linkParts(value: string): { url: URL; segments: string[] } | null {
	const normalized = normalizeUrl(value);
	if (!normalized) return null;
	const url = new URL(normalized);
	return { url, segments: url.pathname.split('/').filter(Boolean) };
}

/** A pasted link read as a profile on a known platform; null for any other link. */
export function socialProfileFromUrl(value: string): SocialProfile | null {
	const parts = linkParts(value);
	if (!parts) return null;
	const rule = ruleForHost(parts.url.hostname);
	if (!rule) return null;
	const found = rule.fromPath(parts.segments, parts.url);
	return found ? { platform: rule.key, label: rule.label, ...found } : null;
}

/**
 * What someone typed into the add box for `platform` ("@djwayne", "in/jane-doe" or a link),
 * as a stored profile. A link to another known platform is read as that one (an Instagram link
 * pasted under X stays Instagram). Null when it is neither a handle nor a profile link.
 */
export function parseSocialProfile(platform: SocialPlatform, input: string): SocialProfile | null {
	const raw = input.trim();
	if (!raw) return null;
	const rule = BY_KEY.get(platform);
	if (!rule) return null;
	// A handle never has a dot followed by a path, a slash or a scheme; a link does.
	const looksLikeLink =
		/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || /^[^\s/@]+\.[a-z]{2,}\//i.test(raw);
	if (looksLikeLink) return socialProfileFromUrl(raw);
	const found = rule.fromHandle(raw);
	return found ? { platform, label: rule.label, ...found } : null;
}

/**
 * A stored `profile_url` read for the card: the platform from the link itself, else from the
 * fact's platform qualifier (older imports wrote "LinkedIn" or "linkedin"). Null when neither
 * names a known platform.
 */
export function describeSocialProfile(
	url: string,
	platformQualifier?: unknown
): SocialProfile | null {
	const fromUrl = socialProfileFromUrl(url);
	if (fromUrl) return fromUrl;
	const key = typeof platformQualifier === 'string' ? platformQualifier.toLowerCase() : null;
	const rule = key && isSocialPlatform(key) ? BY_KEY.get(key)! : null;
	if (!rule) return null;
	const parts = linkParts(url);
	const tail = parts?.segments.at(-1);
	return { platform: rule.key, label: rule.label, url, handle: tail ?? url };
}

/** Platforms with their own key type (linkedin, youtube_channel); every other one keys by link. */
const OWN_KEY_PLATFORMS = new Set<SocialPlatform>(['linkedin', 'youtube']);

/**
 * The identity key a social profile link carries: the canonical link, lowercased (handles on
 * these platforms ignore case). It lets an Instagram import, a pasted handle and a re-import all
 * land on the same person. Null for other links and for LinkedIn and YouTube, which have keys of
 * their own.
 */
export function socialProfileKey(value: string): KnowledgeKey | null {
	const profile = socialProfileFromUrl(value);
	if (!profile || OWN_KEY_PLATFORMS.has(profile.platform)) return null;
	return { type: 'url', value: profile.url.toLowerCase() };
}
