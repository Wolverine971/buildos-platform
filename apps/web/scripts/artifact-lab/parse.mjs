// apps/web/scripts/artifact-lab/parse.mjs
//
// Reads what the model sent back. Everything here works on structure (tags, markers, exact
// lines), never on what the words mean.

import { END_MARKER } from './shell.mjs';

/** Pulls the page body out of a reply. Forgives code fences and a missing closing tag. */
export function extractPage(reply) {
	const problems = [];
	let text = String(reply ?? '');
	const finished = text.includes(END_MARKER);
	if (!finished) problems.push('end marker missing (the reply was probably cut off)');
	text = text.split(END_MARKER)[0];

	const open = text.match(/<page(\s[^>]*)?>/i);
	if (!open) {
		return {
			ok: false,
			finished,
			title: '',
			body: '',
			problems: [...problems, 'no <page> tag']
		};
	}
	if (text.slice(0, open.index).trim()) problems.push('text before <page>');
	const titleMatch = (open[1] ?? '').match(/title\s*=\s*"([^"]*)"/i);
	const start = open.index + open[0].length;
	const close = text.toLowerCase().lastIndexOf('</page>');
	if (close === -1) problems.push('closing </page> missing');
	const body = text.slice(start, close === -1 ? undefined : close).trim();
	if (close !== -1 && text.slice(close + '</page>'.length).trim())
		problems.push('text after </page>');

	return { ok: body.length > 0, finished, title: titleMatch?.[1] ?? '', body, problems };
}

/** Rule slips that can be seen in the source without running it. A lint, not a lock. */
export function lintBody(body) {
	const problems = [];
	const withoutScripts = body.replace(/<script[\s\S]*?<\/script>/gi, '');
	for (const tag of [
		'html',
		'head',
		'body',
		'main',
		'link',
		'iframe',
		'form',
		'meta',
		'base',
		'object',
		'embed'
	]) {
		if (new RegExp(`<${tag}[\\s>]`, 'i').test(withoutScripts))
			problems.push(`forbidden <${tag}> tag`);
	}
	if (/<script[^>]*\ssrc\s*=/i.test(body)) problems.push('script loaded from a URL');
	const scriptCount = (body.match(/<script[\s>]/gi) ?? []).length;
	if (scriptCount !== 1) problems.push(`${scriptCount} script elements (rule: exactly one)`);
	if (/(?:src|href|action)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(body))
		problems.push('outside address in an attribute');
	if (/url\(\s*["']?\s*(?:https?:)?\/\//i.test(body)) problems.push('outside address in CSS');
	const apis = [
		['fetch(', /\bfetch\s*\(/],
		['XMLHttpRequest', /\bXMLHttpRequest\b/],
		['WebSocket', /\bWebSocket\b/],
		['sendBeacon', /\bsendBeacon\b/],
		['localStorage', /\blocalStorage\b/],
		['sessionStorage', /\bsessionStorage\b/],
		['document.cookie', /document\.cookie/],
		['window.open', /window\.open\s*\(/],
		[
			'parent or top access',
			/\bwindow\.(?:parent|top)\b|(?<![.\w$])(?:parent|top)\.(?:document|location|postMessage|window|frames)\b/
		],
		['alert/confirm/prompt', /\b(?:alert|confirm|prompt)\s*\(/],
		['eval', /\beval\s*\(/]
	];
	for (const [name, pattern] of apis) if (pattern.test(body)) problems.push(`uses ${name}`);
	if (/:\s*["']?#[0-9a-f]{3,8}\b|#[0-9a-f]{6}\b|\brgba?\(\s*\d|\bhsla?\(\s*\d/i.test(body)) {
		problems.push('hard-coded color');
	}
	if (body.includes('—')) problems.push('em dash in copy');
	if (!/Page\.ready\(\)/.test(body)) problems.push('Page.ready() never called');
	return problems;
}

const BLOCK = /<<<<<<< SEARCH\r?\n([\s\S]*?)\r?\n?=======\r?\n([\s\S]*?)\r?\n?>>>>>>> REPLACE/g;

const squash = (line) => line.replace(/\s+/g, ' ').trim();

/** Finds `search` in `body` ignoring indentation and spacing. Returns [start, end] or null. */
function looseFind(body, search) {
	const bodyLines = body.split('\n');
	const want = search
		.split('\n')
		.map(squash)
		.filter((line) => line.length > 0);
	if (want.length === 0) return null;
	const hits = [];
	for (let i = 0; i < bodyLines.length; i++) {
		let b = i;
		let w = 0;
		while (w < want.length && b < bodyLines.length) {
			const got = squash(bodyLines[b]);
			if (got.length === 0) {
				b++;
				continue;
			}
			if (got !== want[w]) break;
			w++;
			b++;
		}
		if (w === want.length && squash(bodyLines[i]).length > 0) hits.push([i, b]);
	}
	if (hits.length !== 1) return null;
	const [from, to] = hits[0];
	const start = bodyLines.slice(0, from).join('\n').length + (from > 0 ? 1 : 0);
	const end = bodyLines.slice(0, to).join('\n').length;
	return [start, end];
}

/**
 * Applies search-and-replace blocks. All or nothing: if any block cannot be placed, the body
 * comes back unchanged with the reasons, so a caller can retry or fall back to a full rewrite.
 */
export function applyEdits(body, reply) {
	const finished = String(reply).includes(END_MARKER);
	const blocks = [...String(reply).matchAll(BLOCK)].map((m) => ({ search: m[1], replace: m[2] }));
	if (blocks.length === 0) {
		return {
			ok: false,
			finished,
			body,
			blocks: 0,
			exact: 0,
			loose: 0,
			failed: ['no edit blocks found']
		};
	}
	let next = body;
	let exact = 0;
	let loose = 0;
	const failed = [];
	blocks.forEach((block, index) => {
		const label = `block ${index + 1}`;
		if (block.search.trim() === '') return failed.push(`${label}: empty SEARCH`);
		const first = next.indexOf(block.search);
		if (first !== -1) {
			if (next.indexOf(block.search, first + 1) !== -1)
				return failed.push(`${label}: SEARCH matches more than once`);
			next = next.slice(0, first) + block.replace + next.slice(first + block.search.length);
			exact++;
			return;
		}
		const span = looseFind(next, block.search);
		if (!span) return failed.push(`${label}: SEARCH not found`);
		next = next.slice(0, span[0]) + block.replace + next.slice(span[1]);
		loose++;
	});
	if (failed.length)
		return { ok: false, finished, body, blocks: blocks.length, exact, loose, failed };
	return { ok: true, finished, body: next, blocks: blocks.length, exact, loose, failed };
}
