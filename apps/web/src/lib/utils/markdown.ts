// apps/web/src/lib/utils/markdown.ts
import { Marked, marked, type TokenizerAndRendererExtension } from 'marked';
import { gfmHeadingId } from 'marked-gfm-heading-id';
import { buildRecordHref } from '@buildos/shared-types';
import { sanitizeWithPolicy } from '#html-sanitizer-engine';
import type { HtmlPolicy } from './html-sanitizer/policy';
import { normalizeMarkdownTables } from './markdown-text';
import { isAssistantRecordPath, repairAssistantAppLinkHref } from './assistant-app-links';
import { normalizePhone } from '@buildos/shared-agent-ops/task-entities';

export {
	getProseClasses,
	getMarkdownPreview,
	hasMarkdownFormatting,
	normalizeMarkdownTables,
	stripMarkdown
} from './markdown-text';

// Enable heading IDs for anchor links (marked v16+ dropped them by default)
marked.use(gfmHeadingId());

// Configure marked with useful options
marked.setOptions({
	breaks: true, // Convert line breaks to <br>
	gfm: true, // Enable GitHub Flavored Markdown
	async: false // Force synchronous operation
});

// Safe HTML sanitization policy. The server enforces it with sanitize-html and the browser
// with DOMPurify (see ./html-sanitizer/policy.ts); keep it within what both support.
const sanitizeOptions = {
	allowedTags: [
		'h1',
		'h2',
		'h3',
		'h4',
		'h5',
		'h6',
		'p',
		'br',
		'strong',
		'em',
		'u',
		's',
		'del',
		'ul',
		'ol',
		'li',
		'blockquote',
		'code',
		'pre',
		'a',
		'img',
		'hr',
		'table',
		'thead',
		'tbody',
		'tr',
		'th',
		'td'
	],
	allowedAttributes: {
		a: ['href', 'title', 'target', 'rel'],
		img: ['src', 'alt', 'title', 'width', 'height'],
		h1: ['id'],
		h2: ['id'],
		h3: ['id'],
		h4: ['id'],
		h5: ['id'],
		h6: ['id'],
		code: ['class'],
		pre: ['class'],
		th: ['align'],
		td: ['align']
	},
	allowedClasses: {
		code: ['language-*'],
		pre: ['language-*']
	},
	transformTags: {
		a: (tagName: string, attribs: any) => {
			// Make external links open in new tab
			if (
				attribs.href &&
				(attribs.href.startsWith('http://') || attribs.href.startsWith('https://'))
			) {
				attribs.target = '_blank';
				attribs.rel = 'noopener noreferrer';
			}
			return { tagName, attribs };
		}
	}
} satisfies HtmlPolicy;

// Assistant output is untrusted and renders automatically in the user's browser.
// Keep first-party relative images and embedded data images available, but never
// let model-authored markdown trigger a request to an arbitrary remote host.
const agentSanitizeOptions: HtmlPolicy = {
	...sanitizeOptions,
	// Unlinked record links become attribute-less spans (transformTags.a below). The span
	// must be an allowed tag: transforming into a discarded tag trips a sanitize-html 2.17
	// bug where the next real link closes with </span> and swallows the rest of the text.
	allowedTags: [...sanitizeOptions.allowedTags, 'span'],
	allowedSchemes: ['http', 'https', 'mailto', 'tel'],
	allowedSchemesByTag: {
		img: ['data']
	},
	allowProtocolRelative: false,
	exclusiveFilter: (frame: { tag: string; attribs: Record<string, string> }) =>
		frame.tag === 'img' && !frame.attribs.src,
	transformTags: {
		// Record links with an invented origin render as same-tab app paths; a
		// bare record id as a link target renders as plain text (the tag becomes
		// a disallowed <span>, which the sanitizer unwraps).
		a: (tagName: string, attribs: any) => {
			const repair = repairAssistantAppLinkHref(attribs.href);
			if (repair.kind === 'unlink') return { tagName: 'span', attribs: {} };
			if (repair.kind === 'rewrite') return { tagName, attribs: { href: repair.href } };
			return sanitizeOptions.transformTags.a(tagName, attribs);
		}
	}
};

/**
 * An installed app (home screen icon) has no tabs. On an iPhone a "new tab" there
 * opens a browser sheet that is not signed in, so links stay in the app.
 */
function runsAsInstalledApp(): boolean {
	if (typeof window === 'undefined') return false;
	const navigator = window.navigator as Navigator & { standalone?: boolean };
	return (
		navigator.standalone === true ||
		window.matchMedia?.('(display-mode: standalone)').matches === true
	);
}

// The chat: a record link opens in a new tab, so the conversation stays where it is.
// Everything else about the policy is the agent policy above.
const agentChatSanitizeOptions: HtmlPolicy = {
	...agentSanitizeOptions,
	transformTags: {
		a: (tagName: string, attribs: any) => {
			const link = agentSanitizeOptions.transformTags!.a!(tagName, attribs);
			if (
				link.tagName !== 'a' ||
				!isAssistantRecordPath(link.attribs.href) ||
				runsAsInstalledApp()
			) {
				return link;
			}
			return { tagName, attribs: { ...link.attribs, target: '_blank', rel: 'noopener' } };
		}
	}
};

/**
 * Convert markdown to safe HTML
 */
export function renderMarkdown(text: string | null | undefined): string {
	if (!text || typeof text !== 'string') return '';

	try {
		// Use marked.parse for synchronous operation (async: false is set globally)
		const html = marked.parse(normalizeMarkdownTables(text.trim())) as string;
		return sanitizeWithPolicy(html, sanitizeOptions);
	} catch (error) {
		console.error('Error rendering markdown:', error);
		// Fallback to escaped plain text
		return escapeHtml(text);
	}
}

// ---------------------------------------------------------------------------
// Document bodies: entity references render as links
//
// `[[document:<uuid>|Label]]` (also task/project) is BuildOS's mention grammar
// (packages/shared-agent-ops/src/utils/entity-reference-parser.ts). Document
// bodies render it as an in-app link. It is a marked inline extension, so code
// spans and fences keep the literal text. A separate Marked instance keeps the
// global `marked` (chat, comments, blog) unchanged.
// ---------------------------------------------------------------------------

const ENTITY_REF_PATTERN =
	/^\[\[(document|task|project):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\|([^\]\n]{1,200})\]\]/i;

type EntityRefToken = {
	type: 'buildosEntityRef';
	raw: string;
	kind: 'document' | 'task' | 'project';
	id: string;
	label: string;
};

// Set for the duration of one synchronous parse (marked runs with async: false).
let entityRefProjectId: string | null = null;

const entityRefExtension: TokenizerAndRendererExtension = {
	name: 'buildosEntityRef',
	level: 'inline',
	start(src: string) {
		const index = src.indexOf('[[');
		return index < 0 ? undefined : index;
	},
	tokenizer(src: string) {
		const match = ENTITY_REF_PATTERN.exec(src);
		if (!match) return undefined;
		return {
			type: 'buildosEntityRef',
			raw: match[0],
			kind: match[1]!.toLowerCase() as EntityRefToken['kind'],
			id: match[2]!.toLowerCase(),
			label: match[3]!.trim()
		} satisfies EntityRefToken;
	},
	renderer(token) {
		const ref = token as unknown as EntityRefToken;
		const label = escapeHtml(ref.label);
		const href = buildRecordHref(ref.kind, ref.id, entityRefProjectId ?? undefined);
		return href ? `<a href="${escapeHtml(href)}">${label}</a>` : label;
	}
};

const documentMarked = new Marked({ breaks: true, gfm: true, async: false }, gfmHeadingId(), {
	extensions: [entityRefExtension]
});

/**
 * Render a document body: same sanitizer as `renderMarkdown`, plus
 * `[[document:id|Label]]` links (scoped to `projectId`). Fenced
 * `buildos-table` blocks pass through as `code.language-buildos-table` for
 * post-render embedding (see table-surfaces/document-embeds.ts).
 */
export function renderDocumentMarkdown(
	text: string | null | undefined,
	options: { projectId?: string | null } = {}
): string {
	if (!text || typeof text !== 'string') return '';

	try {
		entityRefProjectId = options.projectId ?? null;
		const html = documentMarked.parse(normalizeMarkdownTables(text.trim())) as string;
		return sanitizeWithPolicy(html, sanitizeOptions);
	} catch (error) {
		console.error('Error rendering document markdown:', error);
		return escapeHtml(text);
	} finally {
		entityRefProjectId = null;
	}
}

// ---------------------------------------------------------------------------
// Task descriptions: phone numbers render as tap-to-call links
//
// GFM already links URLs and emails; phone numbers are the missing fixed format
// (docs/research/task-entity-layer-2026-10-07.md). A structured format, so a
// pattern is fine here. Its own Marked instance keeps chat, comments and blog
// rendering unchanged; code spans and fences keep the literal text.
// ---------------------------------------------------------------------------

const PHONE_START = /(?<![\w/.@#=-])(?:\+\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}(?!\d)/;
const PHONE_AT_START = /^(?:\+\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}(?!\d)/;

type PhoneLinkToken = { type: 'buildosPhoneLink'; raw: string; e164: string };

const phoneLinkExtension: TokenizerAndRendererExtension = {
	name: 'buildosPhoneLink',
	level: 'inline',
	start(src: string) {
		const match = PHONE_START.exec(src);
		return match ? match.index : undefined;
	},
	tokenizer(src: string) {
		const match = PHONE_AT_START.exec(src);
		const e164 = match ? normalizePhone(match[0]) : null;
		if (!match || !e164) return undefined;
		return { type: 'buildosPhoneLink', raw: match[0], e164 } satisfies PhoneLinkToken;
	},
	renderer(token) {
		const phone = token as unknown as PhoneLinkToken;
		return `<a href="tel:${phone.e164}">${escapeHtml(phone.raw)}</a>`;
	}
};

const taskMarked = new Marked({ breaks: true, gfm: true, async: false }, gfmHeadingId(), {
	extensions: [phoneLinkExtension]
});

/** Render a task description: same sanitizer as `renderMarkdown`, plus tap-to-call numbers. */
export function renderTaskMarkdown(text: string | null | undefined): string {
	if (!text || typeof text !== 'string') return '';

	try {
		const html = taskMarked.parse(normalizeMarkdownTables(text.trim())) as string;
		return sanitizeWithPolicy(html, sanitizeOptions);
	} catch (error) {
		console.error('Error rendering task markdown:', error);
		return escapeHtml(text);
	}
}

/**
 * Convert untrusted assistant markdown to safe HTML without zero-click remote
 * image loads. Relative BuildOS image URLs and embedded data images remain
 * available; ordinary links are unaffected and still require a user click.
 * `recordLinksInNewTab` is for the chat, where a link to a project, task or
 * document opens beside the conversation instead of replacing the page under it.
 */
export function renderAgentMarkdownContent(
	text: string | null | undefined,
	options: { recordLinksInNewTab?: boolean } = {}
): string {
	if (!text || typeof text !== 'string') return '';

	try {
		const html = marked.parse(normalizeMarkdownTables(text.trim())) as string;
		return sanitizeWithPolicy(
			html,
			options.recordLinksInNewTab ? agentChatSanitizeOptions : agentSanitizeOptions
		);
	} catch (error) {
		console.error('Error rendering agent markdown:', error);
		return escapeHtml(text);
	}
}

/**
 * Markdown -> HTML with the shared `marked` setup, NOT sanitized. For renderers that apply
 * their own policy (the server-only blog renderer); never put the result on a page as-is.
 */
export function parseMarkdownUnsanitized(text: string): string {
	return marked.parse(normalizeMarkdownTables(text.trim())) as string;
}

/**
 * Escape HTML characters for browser environment
 */
export function escapeHtml(text: string): string {
	// Handle both browser and server environments
	if (typeof document !== 'undefined') {
		const div = document.createElement('div');
		div.textContent = text;
		return div.innerHTML;
	} else {
		// Server-side fallback
		return text
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;')
			.replace(/'/g, '&#39;');
	}
}
