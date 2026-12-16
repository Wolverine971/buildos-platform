// packages/shared-agent-ops/src/artifacts/parse.ts
//
// Reads what the artifact writer sent back. Everything here works on structure (tags,
// markers, exact lines), never on what the words mean.
//
// The checks in lintArtifactBody are a lint, not the lock. What keeps a page from touching
// BuildOS or the network is the locked frame and the page's no-network rule (shell.ts). A
// page that fails a blocking check is simply never shown.
//
// Client-safe: no Node imports.
import { ARTIFACT_END_MARKER } from './shell';

export const ARTIFACT_LIMITS = {
	/** The model's body. A 450-line page is about 20,000 characters. */
	bodyChars: 120_000,
	/** The data handed to a page, as JSON text. */
	dataChars: 250_000,
	titleChars: 120,
	sections: 24
} as const;

export type ArtifactPageParse = {
	ok: boolean;
	/** The end marker arrived: the reply was not cut off. */
	finished: boolean;
	title: string;
	body: string;
	problems: string[];
};

/** Pulls the page body out of a reply. Forgives code fences and a missing closing tag. */
export function extractArtifactPage(reply: string): ArtifactPageParse {
	const problems: string[] = [];
	let text = String(reply ?? '');
	const finished = text.includes(ARTIFACT_END_MARKER);
	if (!finished)
		problems.push('The reply stopped before the end marker, so the page is cut off.');
	text = text.split(ARTIFACT_END_MARKER)[0] ?? '';

	const open = /<page(\s[^>]*)?>/i.exec(text);
	if (!open) {
		return {
			ok: false,
			finished,
			title: '',
			body: '',
			problems: [...problems, 'There was no <page> element.']
		};
	}
	const titleMatch = /title\s*=\s*"([^"]*)"/i.exec(open[1] ?? '');
	const start = open.index + open[0].length;
	const close = text.toLowerCase().lastIndexOf('</page>');
	if (close === -1) problems.push('The closing </page> was missing.');
	const body = text.slice(start, close === -1 ? undefined : close).trim();
	if (!body) problems.push('The page was empty.');
	if (body.length > ARTIFACT_LIMITS.bodyChars) {
		problems.push(`The page is too long (${body.length} characters). Keep it under 450 lines.`);
	}
	return {
		ok: finished && close !== -1 && body.length > 0 && body.length <= ARTIFACT_LIMITS.bodyChars,
		finished,
		title: (titleMatch?.[1] ?? '').trim().slice(0, ARTIFACT_LIMITS.titleChars),
		body,
		problems
	};
}

export type ArtifactLint = {
	/** The page is not shown with any of these. Written so the writer can fix them. */
	blocking: string[];
	/** Style slips that do not stop the page. Machine codes. */
	notes: string[];
};

const FORBIDDEN_TAGS = [
	'html',
	'head',
	'body',
	'main',
	'link',
	'iframe',
	'frame',
	'form',
	'meta',
	'base',
	'object',
	'embed'
] as const;

const BLOCKED_APIS: ReadonlyArray<readonly [string, RegExp]> = [
	['fetch', /\bfetch\s*\(/],
	['XMLHttpRequest', /\bXMLHttpRequest\b/],
	['WebSocket', /\bWebSocket\b/],
	['EventSource', /\bEventSource\b/],
	['sendBeacon', /\bsendBeacon\b/],
	['localStorage', /\blocalStorage\b/],
	['sessionStorage', /\bsessionStorage\b/],
	['indexedDB', /\bindexedDB\b/],
	['document.cookie', /document\.cookie/],
	['window.open', /window\.open\s*\(/],
	[
		'parent or top',
		// No lookbehind: this file also loads in browsers that lack it.
		/\bwindow\.(?:parent|top|opener)\b|(?:^|[^.\w$])(?:parent|top)\.(?:document|location|postMessage|window|frames)\b/
	],
	['RTCPeerConnection', /\bRTCPeerConnection\b/],
	// Leaving the page. The guard frame is the lock; this just fails the page early.
	[
		'location',
		/\b(?:window|document|self|globalThis)\s*\.\s*location\b|(?:^|[^.\w$])location\s*\.\s*(?:href|assign|replace|reload)\b/
	],
	['eval', /\beval\s*\(/],
	['import', /\bimport\s*\(|<script[^>]*type\s*=\s*["']?module/i]
];

/** Rule slips that can be seen in the source without running it. */
export function lintArtifactBody(body: string): ArtifactLint {
	const blocking: string[] = [];
	const notes: string[] = [];
	const withoutScripts = body.replace(/<script[\s\S]*?<\/script>/gi, '');

	for (const tag of FORBIDDEN_TAGS) {
		if (new RegExp(`<${tag}[\\s>/]`, 'i').test(withoutScripts)) {
			blocking.push(`It contains a <${tag}> element, which is not allowed.`);
		}
	}
	if (/<script[^>]*\ssrc\s*=/i.test(body)) {
		blocking.push('A script is loaded from an address. Everything must be inline.');
	}
	const scripts = (body.match(/<script[\s>]/gi) ?? []).length;
	if (scripts === 0) blocking.push('There is no <script> element.');
	if (scripts > 1) notes.push('several_scripts');
	if (/(?:src|href|action|poster|srcset)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(body)) {
		blocking.push('An attribute points at an outside address. Nothing may load from outside.');
	}
	if (/url\(\s*["']?\s*(?:https?:)?\/\//i.test(body)) {
		blocking.push('The CSS points at an outside address. Nothing may load from outside.');
	}
	if (/@import\b/i.test(body)) blocking.push('The CSS uses @import, which is not allowed.');
	// An outside address anywhere, not only in an attribute: a script could build a link or a
	// connection hint from it. The one address a page needs is the SVG namespace.
	if (
		/\b(?:https?|wss?|ftp):\/\/(?!www\.w3\.org\/)/i.test(body) ||
		/["'`]\/\/[a-z0-9]/i.test(body)
	) {
		blocking.push(
			'The page contains an outside address. Pages cannot link to or load anything outside.'
		);
	}
	if (
		/\b(?:preconnect|dns-prefetch|prefetch|modulepreload|prerender)\b/i.test(body) ||
		/\bping\s*=/i.test(body)
	) {
		blocking.push('The page uses a connection hint or link ping, which is not allowed.');
	}
	for (const [name, pattern] of BLOCKED_APIS) {
		if (pattern.test(body)) blocking.push(`The script uses ${name}, which is not allowed.`);
	}
	if (!/\bPage\.ready\s*\(\s*\)/.test(body)) {
		blocking.push('The script never calls Page.ready().');
	}
	if (!/<section[\s>]/i.test(withoutScripts)) {
		blocking.push('There are no <section> elements.');
	}

	if (/\b(?:alert|confirm|prompt)\s*\(/.test(body)) notes.push('uses_dialog');
	if (/:\s*["']?#[0-9a-f]{3,8}\b|#[0-9a-f]{6}\b|\brgba?\(\s*\d|\bhsla?\(\s*\d/i.test(body)) {
		notes.push('hard_coded_color');
	}
	if (body.includes(String.fromCharCode(0x2014))) notes.push('em_dash');
	return { blocking, notes };
}

export type ArtifactSectionOutline = { id: string; kind: string; heading: string };

const stripTags = (html: string) =>
	html
		.replace(/<[^>]*>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

/** The page's sections in order, from its own markup: what a card lists and a model is told. */
export function outlineArtifactBody(body: string): ArtifactSectionOutline[] {
	const withoutScripts = body
		.replace(/<script[\s\S]*?<\/script>/gi, '')
		.replace(/<style[\s\S]*?<\/style>/gi, '');
	const outline: ArtifactSectionOutline[] = [];
	const opener = /<section\b([^>]*)>/gi;
	const openers = [...withoutScripts.matchAll(opener)];
	openers.forEach((match, index) => {
		if (outline.length >= ARTIFACT_LIMITS.sections) return;
		const attributes = match[1] ?? '';
		const id = /\bid\s*=\s*["']([^"']+)["']/i.exec(attributes)?.[1] ?? '';
		const kind = /\bdata-kind\s*=\s*["']([^"']+)["']/i.exec(attributes)?.[1] ?? '';
		const from = (match.index ?? 0) + match[0].length;
		const to = openers[index + 1]?.index ?? withoutScripts.length;
		const inside = withoutScripts.slice(from, to);
		const heading = /<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(inside)?.[1] ?? '';
		outline.push({
			id: id.slice(0, 80),
			kind: kind.slice(0, 40),
			heading: stripTags(heading).slice(0, 120)
		});
	});
	return outline;
}

const EDIT_BLOCK =
	/<<<<<<< SEARCH\r?\n([\s\S]*?)\r?\n?=======\r?\n([\s\S]*?)\r?\n?>>>>>>> REPLACE/g;

const squash = (line: string) => line.replace(/\s+/g, ' ').trim();

/** Finds `search` in `body` ignoring indentation and blank lines. One match or nothing. */
function looseFind(body: string, search: string): [number, number] | null {
	const bodyLines = body.split('\n');
	const want = search
		.split('\n')
		.map(squash)
		.filter((line) => line.length > 0);
	if (want.length === 0) return null;
	const hits: Array<[number, number]> = [];
	for (let i = 0; i < bodyLines.length; i++) {
		if (squash(bodyLines[i]!).length === 0) continue;
		let b = i;
		let w = 0;
		while (w < want.length && b < bodyLines.length) {
			const got = squash(bodyLines[b]!);
			if (got.length === 0) {
				b++;
				continue;
			}
			if (got !== want[w]) break;
			w++;
			b++;
		}
		if (w === want.length) hits.push([i, b]);
	}
	if (hits.length !== 1) return null;
	const [from, to] = hits[0]!;
	const start = bodyLines.slice(0, from).join('\n').length + (from > 0 ? 1 : 0);
	const end = bodyLines.slice(0, to).join('\n').length;
	return [start, end];
}

export type ArtifactEditResult = {
	ok: boolean;
	finished: boolean;
	body: string;
	blocks: number;
	exact: number;
	loose: number;
	/** Why it could not be applied, written so the editor can fix it. */
	problems: string[];
};

/**
 * Applies search-and-replace blocks. All or nothing: if any block cannot be placed, the body
 * comes back unchanged with the reasons, so the caller can ask again or fall back to a full
 * rewrite.
 */
export function applyArtifactEdits(body: string, reply: string): ArtifactEditResult {
	const text = String(reply ?? '');
	const finished = text.includes(ARTIFACT_END_MARKER);
	const blocks = [...text.matchAll(EDIT_BLOCK)].map((match) => ({
		search: match[1] ?? '',
		replace: match[2] ?? ''
	}));
	const failed = (problems: string[]): ArtifactEditResult => ({
		ok: false,
		finished,
		body,
		blocks: blocks.length,
		exact: 0,
		loose: 0,
		problems
	});
	if (blocks.length === 0) return failed(['There were no edit blocks in the reply.']);
	if (!finished)
		return failed(['The reply stopped before the end marker, so edits may be missing.']);

	let next = body;
	let exact = 0;
	let loose = 0;
	const problems: string[] = [];
	blocks.forEach((block, index) => {
		const label = `Block ${index + 1}`;
		const firstLine = squash(block.search.split('\n')[0] ?? '').slice(0, 80);
		if (block.search.trim() === '') {
			problems.push(`${label}: the SEARCH part is empty.`);
			return;
		}
		const first = next.indexOf(block.search);
		if (first !== -1) {
			if (next.indexOf(block.search, first + 1) !== -1) {
				problems.push(
					`${label}: the SEARCH part starting "${firstLine}" appears more than once. Add a line so it is unique.`
				);
				return;
			}
			next = next.slice(0, first) + block.replace + next.slice(first + block.search.length);
			exact++;
			return;
		}
		const span = looseFind(next, block.search);
		if (!span) {
			problems.push(
				`${label}: the SEARCH part starting "${firstLine}" is not in the body (or is there more than once).`
			);
			return;
		}
		next = next.slice(0, span[0]) + block.replace + next.slice(span[1]);
		loose++;
	});
	if (problems.length) return failed(problems);
	if (next.length > ARTIFACT_LIMITS.bodyChars) {
		return failed([`The page would be too long (${next.length} characters).`]);
	}
	return { ok: true, finished, body: next, blocks: blocks.length, exact, loose, problems: [] };
}

/**
 * After an edit: sections that existed before and are gone now. An edit asked to remove a
 * section will list it here too, so this is a signal for the caller, not a refusal.
 */
export function droppedArtifactSections(before: string, after: string): string[] {
	const kept = new Set(outlineArtifactBody(after).map((section) => section.id));
	return outlineArtifactBody(before)
		.map((section) => section.id)
		.filter((id) => id && !kept.has(id));
}
