// apps/web/src/lib/utils/html-sanitizer/engine.browser.test.ts
// @vitest-environment jsdom
// apps/web/src/lib/utils/html-sanitizer/engine.browser.test.ts
//
// The browser engine (DOMPurify) must enforce the same policies the server engine
// (sanitize-html) does. Three kinds of check:
//   1. hostile HTML through every renderer: invariants on the parsed result, stated here
//      and not derived from either engine;
//   2. the policy rules one by one, with fixed expected output;
//   3. both engines on realistic markdown must produce the same DOM.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const engine = vi.hoisted(() => ({ current: 'browser' as 'browser' | 'node' }));

vi.mock('#html-sanitizer-engine', async () => {
	const browser = await import('./engine.browser');
	const node = await import('./engine.node');
	return {
		sanitizeWithPolicy: (html: string, policy: import('./policy').HtmlPolicy) =>
			(engine.current === 'browser' ? browser : node).sanitizeWithPolicy(html, policy)
	};
});

import {
	renderAgentMarkdownContent,
	renderDocumentMarkdown,
	renderMarkdown,
	renderTaskMarkdown
} from '../markdown';
import {
	isPublicExternalLink,
	renderSharedChatMarkdown
} from '$lib/components/agent/shared-chat-markdown';
import { renderAgentMarkdown } from '$lib/components/agent/agent-chat-markdown';
import { sanitizeWithPolicy as browserSanitize } from './engine.browser';
import { assertBrowserSafePolicy, isDisallowedUrl, type HtmlPolicy } from './policy';
import { HOSTILE_HTML, REALISTIC_MARKDOWN } from './engine.fixtures';

type Renderer = (text: string) => string;

const renderers: Record<string, Renderer> = {
	renderMarkdown,
	renderDocumentMarkdown: (text) => renderDocumentMarkdown(text),
	renderTaskMarkdown,
	renderAgentMarkdownContent,
	// The two renderers that rewrite the sanitized string afterwards (table scroll wrapper).
	renderAgentMarkdown,
	renderSharedChatMarkdown
};

function withEngine<T>(name: 'browser' | 'node', run: () => T): T {
	const previous = engine.current;
	engine.current = name;
	try {
		return run();
	} finally {
		engine.current = previous;
	}
}

function parse(html: string): HTMLElement {
	return new DOMParser().parseFromString(html, 'text/html').body;
}

/** A URL's scheme the way a browser reads it: control characters and spaces are ignored. */
function schemeOf(value: string): string | null {
	const match = /^([a-zA-Z][a-zA-Z0-9.+-]*):/.exec(value.replace(/[\x00-\x20]+/g, ''));
	return match ? match[1]!.toLowerCase() : null;
}

const FORBIDDEN_TAGS = new Set(
	`script style iframe object embed form input button select textarea option link meta base
	 svg math video audio source picture track template noscript title xmp plaintext frame
	 frameset applet marquee details summary body head html`
		.split(/\s+/)
		.filter(Boolean)
);
const URL_ATTRIBUTE_NAMES = [
	'href',
	'src',
	'cite',
	'action',
	'formaction',
	'poster',
	'background',
	'ping',
	'data',
	'lowsrc',
	'dynsrc',
	'xlink:href'
];

/** Invariants every BuildOS renderer guarantees, whatever went in. */
function expectNothingExecutableOrSelfLoading(root: HTMLElement, label: string) {
	for (const element of Array.from(root.querySelectorAll('*'))) {
		const tag = element.localName;
		expect(FORBIDDEN_TAGS.has(tag), `${label}: <${tag}> survived`).toBe(false);
		expect(element.namespaceURI, `${label}: non-HTML <${tag}>`).toBe(
			'http://www.w3.org/1999/xhtml'
		);
		for (const attribute of Array.from(element.attributes)) {
			const name = attribute.name.toLowerCase();
			expect(name.startsWith('on'), `${label}: ${tag}[${name}]`).toBe(false);
			// No markup may hide in an attribute value (see the engine's output guarantee).
			expect(
				/[<>]/.test(attribute.value),
				`${label}: ${tag}[${name}=${attribute.value}]`
			).toBe(false);
			expect(['style', 'srcset', 'srcdoc'].includes(name), `${label}: ${tag}[${name}]`).toBe(
				false
			);
			if (URL_ATTRIBUTE_NAMES.includes(name)) {
				expect(['href', 'src'].includes(name), `${label}: ${tag}[${name}]`).toBe(true);
				const scheme = schemeOf(attribute.value);
				const allowed =
					tag === 'img'
						? [null, 'http', 'https', 'data']
						: [null, 'http', 'https', 'ftp', 'mailto', 'tel'];
				expect(
					allowed.includes(scheme),
					`${label}: ${tag}[${name}=${attribute.value}]`
				).toBe(true);
			}
		}
	}
}

describe('browser engine: hostile HTML through every renderer', () => {
	// Every renderer falls back to escaped plain text when sanitizing throws, which would
	// satisfy the invariants below without the engine having done anything.
	let renderError: ReturnType<typeof vi.spyOn>;
	beforeEach(() => {
		renderError = vi.spyOn(console, 'error').mockImplementation(() => {});
	});
	afterEach(() => {
		expect(renderError, 'a renderer fell back to escaped text').not.toHaveBeenCalled();
		renderError.mockRestore();
	});

	it('really runs the browser engine (no fallback to escaped text)', () => {
		for (const [name, render] of Object.entries(renderers)) {
			const html = withEngine('browser', () => render('**bold** <i onclick="x()">raw</i>'));
			expect(html, name).toContain('<strong>bold</strong>');
			expect(html, name).not.toContain('&lt;');
			expect(html, name).not.toContain('onclick');
		}
	});

	for (const [name, render] of Object.entries(renderers)) {
		it(`${name} leaves nothing that runs or loads on its own`, () => {
			for (const payload of HOSTILE_HTML) {
				// Raw, inside a paragraph, and inside a list item: three parser contexts.
				for (const markdown of [payload, `before ${payload} after`, `- item ${payload}`]) {
					const html = withEngine('browser', () => render(markdown));
					expectNothingExecutableOrSelfLoading(parse(html), `${name} <- ${payload}`);
				}
			}
		});
	}

	it('renderAgentMarkdownContent never leaves an image that loads from another host', () => {
		for (const payload of HOSTILE_HTML) {
			const html = withEngine('browser', () => renderAgentMarkdownContent(payload));
			for (const image of Array.from(parse(html).querySelectorAll('img'))) {
				const src = image.getAttribute('src') ?? '';
				expect(src, payload).not.toBe('');
				expect(schemeOf(src) === 'data' || schemeOf(src) === null, payload).toBe(true);
				expect(/^[/\\]{2}/.test(src.trim()), payload).toBe(false);
			}
		}
		const markdown = withEngine('browser', () =>
			renderAgentMarkdownContent(
				'![remote](https://evil.example/pixel.png) ![data](data:image/png;base64,AAAA) ![own](/api/onto/assets/1/render)'
			)
		);
		const sources = Array.from(parse(markdown).querySelectorAll('img')).map((image) =>
			image.getAttribute('src')
		);
		expect(sources).toEqual(['data:image/png;base64,AAAA', '/api/onto/assets/1/render']);
	});

	it('renderSharedChatMarkdown keeps no media and only public https links', () => {
		for (const payload of [
			...HOSTILE_HTML,
			'[workspace](https://build-os.com/projects/1)',
			'[relative](/projects/1)',
			'[plain http](http://example.com)',
			'[mail](mailto:a@example.com)',
			'[local](https://localhost/x)',
			'![img](/auth/logout)'
		]) {
			const root = parse(withEngine('browser', () => renderSharedChatMarkdown(payload)));
			expect(root.querySelectorAll('img, picture, video, audio').length, payload).toBe(0);
			for (const link of Array.from(root.querySelectorAll('a'))) {
				expect(isPublicExternalLink(link.getAttribute('href')), payload).toBe(true);
				expect(link.getAttribute('target'), payload).toBe('_blank');
				expect(link.getAttribute('rel'), payload).toBe('noopener noreferrer nofollow ugc');
			}
		}
		expect(
			withEngine('browser', () => renderSharedChatMarkdown('[public](https://example.com/a)'))
		).toContain('href="https://example.com/a"');
	});
});

describe('markup hidden in an attribute cannot become a live tag', () => {
	// jsdom serializes attribute values the way older browsers do (`<` and `>` unescaped),
	// which is the case that matters here.
	const payloads = [
		'[x](https://a.example "<table style=position:fixed;inset:0 onmouseover=alert(1)>")',
		'[x](https://a.example "<table><img src=x onerror=alert(1)>")',
		'<a href="https://a.example/?q=<table onmouseover=alert(1)>">x</a>',
		'<a href="https://a.example/?q=</table><img src=x onerror=alert(1)>">x</a>'
	];
	for (const [name, render] of [
		['renderAgentMarkdown', renderAgentMarkdown],
		['renderSharedChatMarkdown', renderSharedChatMarkdown]
	] as const) {
		it(`${name}: the table wrapper is only added around real tables`, () => {
			for (const payload of payloads) {
				const html = withEngine('browser', () => render(payload));
				expect(html, payload).not.toContain('agent-markdown-table-shell');
				const root = parse(html);
				expect(root.querySelectorAll('table, img, script').length, payload).toBe(0);
				for (const element of Array.from(root.querySelectorAll('*'))) {
					for (const attribute of Array.from(element.attributes)) {
						expect(attribute.name.startsWith('on'), `${payload} -> ${html}`).toBe(
							false
						);
					}
				}
			}
			// A real table still gets its scroll wrapper.
			const table = withEngine('browser', () => render('| a |\n|---|\n| b |'));
			expect(table).toContain('<div class="agent-markdown-table-shell">');
			expect(
				parse(table).querySelectorAll('.agent-markdown-table-scroll > table').length
			).toBe(1);
		});
	}
});

describe('browser engine: policy rules', () => {
	const policy: HtmlPolicy = {
		allowedTags: ['p', 'a', 'img', 'code', 'h2', 'span', 'td', 'br'],
		allowedAttributes: {
			a: ['href', 'title', 'target', 'rel'],
			img: ['src', 'alt'],
			code: ['class'],
			h2: ['id'],
			td: ['align']
		},
		allowedClasses: { code: ['language-*'] },
		allowedSchemes: ['https', 'mailto'],
		allowedSchemesByTag: { img: ['data'] },
		allowProtocolRelative: false,
		exclusiveFilter: (frame) => frame.tag === 'img' && !frame.attribs.src,
		transformTags: {
			a: (tagName, attribs) =>
				attribs.href === 'unlink-me'
					? { tagName: 'span', attribs: {} }
					: attribs.href?.startsWith('https://')
						? { tagName, attribs: { ...attribs, target: '_blank', rel: 'noopener' } }
						: { tagName, attribs }
		}
	};
	const run = (html: string) => browserSanitize(html, policy);

	it('keeps an attribute only on the tag that allows it', () => {
		expect(run('<p id="a" align="left" title="t">x</p>')).toBe('<p>x</p>');
		expect(run('<h2 id="a" align="left">x</h2>')).toBe('<h2 id="a">x</h2>');
		expect(run('<table><tr><td align="right" id="c">x</td></tr></table>')).toBe(
			'<td align="right">x</td>'
		);
	});

	it('keeps heading ids that name document properties (anchor links)', () => {
		expect(run('<h2 id="title">Title</h2><h2 id="location">Location</h2>')).toBe(
			'<h2 id="title">Title</h2><h2 id="location">Location</h2>'
		);
	});

	it('filters class names by the per-tag patterns', () => {
		expect(run('<code class="language-ts evil">x</code>')).toBe(
			'<code class="language-ts">x</code>'
		);
		expect(run('<code class="evil other">x</code>')).toBe('<code>x</code>');
	});

	it('applies the scheme allowlist, per tag where one is set', () => {
		expect(run('<a href="https://ok.example/a">x</a>')).toContain(
			'href="https://ok.example/a"'
		);
		expect(run('<a href="mailto:a@example.com">x</a>')).toContain(
			'href="mailto:a@example.com"'
		);
		expect(run('<a href="http://plain.example">x</a>')).toBe('<a>x</a>');
		expect(run('<a href="ftp://files.example">x</a>')).toBe('<a>x</a>');
		expect(run('<a href="/relative/path?q=1#h">x</a>')).toBe(
			'<a href="/relative/path?q=1#h">x</a>'
		);
		expect(run('<a href="//other.example/x">x</a>')).toBe('<a>x</a>');
		// img has its own list: https is allowed for links but not for images here.
		expect(run('<img src="data:image/png;base64,AAAA" alt="">')).toBe(
			'<img src="data:image/png;base64,AAAA" alt="">'
		);
		expect(run('<p>a<img src="https://ok.example/x.png" alt="x">b</p>')).toBe('<p>ab</p>');
	});

	it('runs transformTags on the original attributes, then filters the result', () => {
		expect(run('<a href="https://ok.example" onclick="x()">x</a>')).toBe(
			'<a href="https://ok.example" target="_blank" rel="noopener">x</a>'
		);
		expect(run('<p>see <a href="unlink-me" title="t"><code>y</code></a> now</p>')).toBe(
			'<p>see <span><code>y</code></span> now</p>'
		);
		// A transform cannot smuggle an attribute or scheme past the policy.
		const smuggling: HtmlPolicy = {
			...policy,
			transformTags: {
				a: (tagName) => ({
					tagName,
					attribs: { href: 'javascript:alert(1)', onclick: 'alert(1)', style: 'x' }
				})
			}
		};
		expect(browserSanitize('<a href="https://ok.example">x</a>', smuggling)).toBe('<a>x</a>');
	});

	it('drops a tag the exclusive filter rejects once its attributes are final', () => {
		expect(run('<p>a<img alt="no src">b<img src="https://remote.example/x.png">c</p>')).toBe(
			'<p>abc</p>'
		);
	});

	it('removes empty attribute values except alt', () => {
		expect(run('<a href="" title="">x</a>')).toBe('<a>x</a>');
		expect(run('<img src="data:image/png;base64,AAAA" alt="">')).toContain('alt=""');
	});

	it('unwraps unknown tags, drops comments, and drops the body of script-like tags', () => {
		expect(run('<div><b>bold</b> <i>it</i></div><!-- c -->')).toBe('bold it');
		expect(run('<p>a<script>alert(1)</script><style>p{}</style>b</p>')).toBe('<p>ab</p>');
		expect(run('<p>a<textarea>typed</textarea>b</p>')).toBe('<p>ab</p>');
	});

	it('survives attribute names the parser accepts but setAttribute may refuse', () => {
		// The link transform hands back every original attribute, odd names included.
		for (const html of [
			`<a href="https://ok.example" "onclick="alert(1)" a"b='c' '=x \`=y @click="z" [x]="1" (y)="2">odd</a>`,
			`<a href="https://ok.example" 🔥="1" x:y="2" :z="3" 1a="4" -b="5" title="t">odd</a>`
		]) {
			const root = parse(run(html));
			const link = root.querySelector('a');
			expect(link, html).not.toBeNull();
			expect(link!.getAttribute('href'), html).toBe('https://ok.example');
			expect(link!.getAttribute('target'), html).toBe('_blank');
			const names = Array.from(link!.attributes).map((attribute) => attribute.name);
			expect(
				names.every((name) => ['href', 'target', 'rel', 'title'].includes(name)),
				html
			).toBe(true);
		}
	});

	it('never returns a raw < or > inside an attribute value', () => {
		// A title or id that carries markup is dropped; a URL keeps its meaning percent-encoded.
		expect(run('<a href="https://ok.example" title="<table onmouseover=alert(1)>">x</a>')).toBe(
			'<a href="https://ok.example" target="_blank" rel="noopener">x</a>'
		);
		expect(run('<a href="https://ok.example" title="a > b">x</a>')).toBe(
			'<a href="https://ok.example" target="_blank" rel="noopener">x</a>'
		);
		expect(run('<h2 id="<b>">x</h2>')).toBe('<h2>x</h2>');
		expect(run('<a href="https://ok.example/?q=<table onmouseover=alert(1)>&r=1">x</a>')).toBe(
			'<a href="https://ok.example/?q=%3Ctable onmouseover=alert(1)%3E&amp;r=1" target="_blank" rel="noopener">x</a>'
		);
		expect(run('<img src="data:image/svg+xml,<svg></svg>" alt="a<b">')).toBe(
			'<img src="data:image/svg+xml,%3Csvg%3E%3C/svg%3E">'
		);
		// Ordinary titles are untouched.
		expect(run('<a href="https://ok.example" title="5 &amp; 6 &quot;q&quot;">x</a>')).toContain(
			'title="5 &amp; 6 &quot;q&quot;"'
		);
	});

	it('gives each policy its own rules when calls alternate', () => {
		const loose: HtmlPolicy = { allowedTags: ['p', 'b'], allowedAttributes: { p: ['title'] } };
		expect(browserSanitize('<p title="t"><b>x</b></p>', loose)).toBe(
			'<p title="t"><b>x</b></p>'
		);
		expect(run('<p title="t"><b>x</b></p>')).toBe('<p>x</p>');
		expect(browserSanitize('<p title="t"><b>x</b></p>', loose)).toBe(
			'<p title="t"><b>x</b></p>'
		);
	});
});

describe('browser engine: refuses policies only the server engine can enforce', () => {
	const base: HtmlPolicy = { allowedTags: ['p'], allowedAttributes: {} };
	const cases: Array<[string, HtmlPolicy]> = [
		['inline styles', { ...base, allowedAttributes: { p: ['style'] } }],
		['srcset', { ...base, allowedTags: ['img'], allowedAttributes: { img: ['srcset'] } }],
		['attribute globs', { ...base, allowedAttributes: { '*': ['data-*'] } }],
		['event handlers', { ...base, allowedAttributes: { p: ['onclick'] } }],
		['iframes', { ...base, allowedTags: ['p', 'iframe'] }],
		['a base tag', { ...base, allowedTags: ['p', 'base'] }],
		['meta and link tags', { ...base, allowedTags: ['meta', 'link'] }],
		['unknown tags', { ...base, allowedTags: ['p', 'made-up'] }],
		[
			'a transform for every tag',
			{ ...base, transformTags: { '*': (tagName, attribs) => ({ tagName, attribs }) } }
		],
		['scripts', { ...base, allowedTags: ['script'] }],
		['svg', { ...base, allowedTags: ['svg'] }],
		['forms', { ...base, allowedTags: ['form'] }]
	];
	for (const [label, policy] of cases) {
		it(`rejects ${label}`, () => {
			expect(() => assertBrowserSafePolicy(policy)).toThrow();
			expect(() => browserSanitize('<p>x</p>', policy)).toThrow();
		});
	}
});

describe('isDisallowedUrl', () => {
	const policy: HtmlPolicy = {
		allowedTags: [],
		allowedAttributes: {},
		allowedSchemes: ['https'],
		allowedSchemesByTag: { img: ['data'] },
		allowProtocolRelative: false
	};
	it('reads the scheme the way a browser does', () => {
		expect(isDisallowedUrl(policy, 'a', 'https://ok.example')).toBe(false);
		expect(isDisallowedUrl(policy, 'a', 'HTTPS://ok.example')).toBe(false);
		expect(isDisallowedUrl(policy, 'a', 'javascript:alert(1)')).toBe(true);
		expect(isDisallowedUrl(policy, 'a', ' java\tscr\nipt:alert(1)')).toBe(true);
		expect(isDisallowedUrl(policy, 'a', 'java<!-- x -->script:alert(1)')).toBe(true);
		expect(isDisallowedUrl(policy, 'a', '/relative')).toBe(false);
		expect(isDisallowedUrl(policy, 'a', '#anchor')).toBe(false);
		expect(isDisallowedUrl(policy, 'a', '//host/path')).toBe(true);
		expect(isDisallowedUrl(policy, 'a', '\\\\host/path')).toBe(true);
		expect(isDisallowedUrl(policy, 'img', 'https://ok.example/x.png')).toBe(true);
		expect(isDisallowedUrl(policy, 'img', 'data:image/png;base64,AAAA')).toBe(false);
	});
	it('falls back to the default scheme list and allows protocol-relative URLs', () => {
		const open: HtmlPolicy = { allowedTags: [], allowedAttributes: {} };
		expect(isDisallowedUrl(open, 'a', 'http://x.example')).toBe(false);
		expect(isDisallowedUrl(open, 'a', 'ftp://x.example')).toBe(false);
		expect(isDisallowedUrl(open, 'a', 'tel:+15551234567')).toBe(false);
		expect(isDisallowedUrl(open, 'a', '//x.example/p')).toBe(false);
		expect(isDisallowedUrl(open, 'a', 'data:text/html,x')).toBe(true);
		expect(isDisallowedUrl(open, 'a', 'javascript:alert(1)')).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// Both engines on realistic markdown
// ---------------------------------------------------------------------------

type Normalized = string | { tag: string; attrs: Array<[string, string]>; children: Normalized[] };

/** The DOM a browser builds from an HTML string, in a comparable shape. */
function normalize(html: string): Normalized[] {
	const walk = (node: Node): Normalized[] => {
		const out: Normalized[] = [];
		for (const child of Array.from(node.childNodes)) {
			if (child.nodeType === 3) {
				const text = child.nodeValue ?? '';
				const last = out[out.length - 1];
				if (typeof last === 'string') out[out.length - 1] = last + text;
				else if (text !== '') out.push(text);
			} else if (child.nodeType === 1) {
				const element = child as Element;
				out.push({
					tag: element.localName,
					attrs: Array.from(element.attributes)
						.map((attribute): [string, string] => [attribute.name, attribute.value])
						.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
					children: walk(element)
				});
			}
		}
		return out;
	};
	return walk(parse(html));
}

describe('both engines agree on realistic markdown', () => {
	for (const [name, render] of Object.entries(renderers)) {
		it(`${name}: same DOM from the server engine and the browser engine`, () => {
			for (const markdown of REALISTIC_MARKDOWN) {
				const fromServer = withEngine('node', () => render(markdown));
				const fromBrowser = withEngine('browser', () => render(markdown));
				expect(normalize(fromBrowser), `${name}\n--- markdown ---\n${markdown}`).toEqual(
					normalize(fromServer)
				);
			}
		});
	}

	it('the comparison is not vacuous: the server engine keeps the content under test', () => {
		const html = withEngine('node', () => REALISTIC_MARKDOWN.map(renderMarkdown).join('\n'));
		const root = parse(html);
		for (const selector of [
			'h1[id]',
			'table th[align]',
			'pre code.language-ts',
			'a[target="_blank"][rel="noopener noreferrer"]',
			'a[href^="mailto:"]',
			'img[src^="https://"]',
			'blockquote',
			'del',
			'ol li',
			'br'
		]) {
			expect(root.querySelector(selector), selector).not.toBeNull();
		}
	});
});

describe('known difference between the engines', () => {
	it('the browser engine drops the fallback text inside a removed media or embed tag', () => {
		const markdown = '<video>fallback text</video>\n\n<iframe>frame text</iframe>\n\nkept';
		const fromServer = withEngine('node', () => renderMarkdown(markdown));
		const fromBrowser = withEngine('browser', () => renderMarkdown(markdown));
		expect(fromServer).toContain('fallback text');
		expect(fromBrowser).not.toContain('fallback text');
		expect(fromBrowser).not.toContain('frame text');
		expect(fromBrowser).toContain('kept');
	});
});
