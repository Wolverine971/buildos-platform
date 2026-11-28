// apps/web/src/lib/utils/html-sanitizer/policy.ts
//
// One description of "what HTML is allowed", enforced by two engines:
//
//   server  -> engine.node.ts     sanitize-html (parses HTML itself; ~90 KB gzipped in a browser)
//   browser -> engine.browser.ts  DOMPurify on the browser's own parser (~12 KB gzipped)
//
// The field names and meanings are sanitize-html's, so the server engine passes a policy
// straight through and behaves exactly as it did before the split. The browser engine
// implements the same rules; `engine.browser.test.ts` checks both the rules and that the two
// engines agree on real markdown output.
//
// Only the options below are supported. A policy that needs more (inline styles, iframes,
// srcset, boolean attributes) is server-only and calls sanitize-html directly, as the blog
// and email-preview policies do. `assertBrowserSafePolicy` enforces that.

export type HtmlAttributes = Record<string, string>;

export interface HtmlPolicy {
	/** Lowercase tag names that survive. Anything else is removed and its text kept. */
	allowedTags: string[];
	/** Attributes kept per tag; the `'*'` key applies to every tag. */
	allowedAttributes: Record<string, string[]>;
	/** Class names kept per tag (globs work). A tag absent here keeps any class. */
	allowedClasses?: Record<string, string[]>;
	/** URL schemes for href/src/cite. Relative URLs are always allowed. */
	allowedSchemes?: string[];
	/** Replaces `allowedSchemes` for the given tag. */
	allowedSchemesByTag?: Record<string, string[]>;
	/** Whether `//host/path` URLs are allowed. Default true. */
	allowProtocolRelative?: boolean;
	/** Rewrite a tag before any filtering; receives the tag's original attributes. */
	transformTags?: Record<
		string,
		(tagName: string, attribs: HtmlAttributes) => { tagName: string; attribs: HtmlAttributes }
	>;
	/** Return true to drop a tag (and its contents) after its attributes were filtered. */
	exclusiveFilter?: (frame: { tag: string; attribs: HtmlAttributes }) => boolean;
	/** Only the default is supported; present so a policy can state it. */
	disallowedTagsMode?: 'discard';
}

/** sanitize-html's default when a policy does not set `allowedSchemes`. */
export const DEFAULT_ALLOWED_SCHEMES = ['http', 'https', 'ftp', 'mailto', 'tel'];

/** Attributes whose values are URLs and go through the scheme check (sanitize-html's list). */
export const URL_ATTRIBUTES = new Set([
	'href',
	'src',
	'cite',
	'action',
	'formaction',
	'data',
	'xlink:href',
	'poster',
	'background',
	'ping',
	'longdesc',
	'usemap',
	'codebase',
	'classid',
	'archive',
	'profile',
	'manifest',
	'itemid',
	'dynsrc',
	'lowsrc'
]);

/**
 * Attributes the browser engine cannot enforce the way sanitize-html does. A policy that
 * allows one of them must stay on the server.
 */
const BROWSER_UNSUPPORTED_ATTRIBUTES = new Set([
	'style', // sanitize-html re-parses inline CSS
	'srcset', // needs srcset parsing for the per-URL scheme check
	'imagesrcset',
	'sizes'
]);
const BROWSER_UNSUPPORTED_TAGS = new Set([
	'iframe', // host allowlists
	'script',
	'style',
	'svg',
	'math',
	'object',
	'embed',
	'form',
	'input',
	'button',
	'select',
	'textarea',
	'video', // boolean attributes (controls, autoplay)
	'audio',
	'details',
	'template',
	'noscript'
]);

/** Throws when a policy relies on something only the server engine can enforce. */
export function assertBrowserSafePolicy(policy: HtmlPolicy): void {
	for (const tag of policy.allowedTags) {
		if (tag !== tag.toLowerCase()) {
			throw new Error(`HTML policy tag "${tag}" must be lowercase`);
		}
		if (BROWSER_UNSUPPORTED_TAGS.has(tag)) {
			throw new Error(`HTML policy allows <${tag}>, which only the server engine supports`);
		}
	}
	for (const [tag, attributes] of Object.entries(policy.allowedAttributes)) {
		for (const attribute of attributes) {
			if (typeof attribute !== 'string') {
				throw new Error(`HTML policy for <${tag}> uses a non-string attribute rule`);
			}
			if (attribute.includes('*')) {
				// The server engine supports globs (aria-*, data-*); the browser engine would
				// have to bypass DOMPurify's own checks to keep a name it does not know.
				throw new Error(
					`HTML policy allows ${tag}[${attribute}]: attribute globs are server-only`
				);
			}
			if (BROWSER_UNSUPPORTED_ATTRIBUTES.has(attribute) || attribute.startsWith('on')) {
				throw new Error(
					`HTML policy allows ${tag}[${attribute}], which only the server engine supports`
				);
			}
		}
	}
	if (policy.disallowedTagsMode && policy.disallowedTagsMode !== 'discard') {
		throw new Error('HTML policy: only disallowedTagsMode "discard" is supported');
	}
}

function globToRegExp(glob: string): RegExp {
	const escaped = glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
	return new RegExp(`^${escaped}$`);
}

/** Matches a name against a list of exact names and `*` globs. */
export function createNameMatcher(names: readonly string[] | undefined): (name: string) => boolean {
	if (!names || names.length === 0) return () => false;
	const exact = new Set(names.filter((name) => !name.includes('*')));
	const globs = names.filter((name) => name.includes('*')).map(globToRegExp);
	return (name) => exact.has(name) || globs.some((glob) => glob.test(name));
}

/**
 * Strip what browsers ignore inside a URL (control characters, spaces, embedded HTML
 * comments) before looking at its scheme. Same steps as sanitize-html.
 */
function cleanHref(href: string): string {
	let cleaned = href.replace(/[\x00-\x20]+/g, '');
	for (;;) {
		const start = cleaned.indexOf('<!--');
		if (start === -1) break;
		const end = cleaned.indexOf('-->', start + 4);
		if (end === -1) break;
		cleaned = cleaned.substring(0, start) + cleaned.substring(end + 3);
	}
	return cleaned;
}

/**
 * True when a URL attribute value must be removed: its scheme is not on the tag's
 * allowlist, or it is protocol-relative and the policy forbids that. A value with no
 * scheme is a relative URL and is allowed. Same decision as sanitize-html's.
 */
export function isDisallowedUrl(policy: HtmlPolicy, tag: string, value: string): boolean {
	const allowedSchemes =
		policy.allowedSchemesByTag &&
		Object.prototype.hasOwnProperty.call(policy.allowedSchemesByTag, tag)
			? policy.allowedSchemesByTag[tag]!
			: (policy.allowedSchemes ?? DEFAULT_ALLOWED_SCHEMES);
	const href = cleanHref(value);
	const scheme = /^([a-zA-Z][a-zA-Z0-9.\-+]*):/.exec(href);
	if (!scheme) {
		if (/^[/\\]{2}/.test(href)) return policy.allowProtocolRelative === false;
		return false;
	}
	return !allowedSchemes.includes(scheme[1]!.toLowerCase());
}
