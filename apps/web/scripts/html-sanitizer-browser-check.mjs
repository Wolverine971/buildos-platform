// apps/web/scripts/html-sanitizer-browser-check.mjs
//
// Runs the sanitizer engine corpus in a real browser. The browser engine (DOMPurify) uses
// the browser's own HTML parser, so jsdom-based unit tests cannot fully vouch for it.
//
//   node scripts/html-sanitizer-browser-check.mjs --run     # headless Chromium (Playwright); exit 1 on failure
//   node scripts/html-sanitizer-browser-check.mjs --run --browser=webkit   # Safari's engine (or firefox)
//       (webkit/firefox need `pnpm exec playwright install webkit firefox` once)
//   node scripts/html-sanitizer-browser-check.mjs [outDir]  # just write the page, to open by hand:
//   cd <outDir> && python3 -m http.server 4179              # then http://localhost:4179/
//
// The page title ends up "PASS ..." or "FAIL ...", with details in the page. What it checks:
//   1. hostile markup through every renderer: the sanitized output is put into the live
//      page under a strict Content-Security-Policy, and any blocked script or request is a
//      failure (nothing is ever sent to the hosts named in the corpus);
//   2. the same structural invariants the unit tests assert, on Chrome's parse of the output;
//   3. the browser engine and the server engine produce the same DOM for realistic markdown.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const runInBrowser = args.includes('--run');
const outDir = path.resolve(
	args.find((arg) => !arg.startsWith('--')) ?? path.join(tmpdir(), 'buildos-html-sanitizer-check')
);
const sanitizerDir = path.join(webRoot, 'src/lib/utils/html-sanitizer');
// esbuild is not a direct dependency of the web app; it comes with tsx.
const requireFromWeb = createRequire(path.join(webRoot, 'package.json'));
const esbuild = createRequire(requireFromWeb.resolve('tsx'))('esbuild');

const harness = String.raw`
import * as browserEngine from './engine.browser';
import * as nodeEngine from './engine.node';
import { HOSTILE_HTML, REALISTIC_MARKDOWN } from './engine.fixtures';
import { renderAgentMarkdownContent, renderDocumentMarkdown, renderMarkdown, renderTaskMarkdown } from '../markdown';
import { isPublicExternalLink, renderSharedChatMarkdown } from '$lib/components/agent/shared-chat-markdown';
import { renderAgentMarkdown } from '$lib/components/agent/agent-chat-markdown';

globalThis.__engines = { browser: browserEngine, node: nodeEngine, none: { sanitizeWithPolicy: (html) => html } };
globalThis.__engine = 'browser';
const withEngine = (name, run) => { const previous = globalThis.__engine; globalThis.__engine = name; try { return run(); } finally { globalThis.__engine = previous; } };

const renderers = { renderMarkdown, renderDocumentMarkdown: (t) => renderDocumentMarkdown(t), renderTaskMarkdown, renderAgentMarkdownContent, renderAgentMarkdown, renderSharedChatMarkdown };
const AGENT_RENDERERS = ['renderAgentMarkdownContent', 'renderAgentMarkdown'];
const FORBIDDEN = new Set('script style iframe object embed form input button select textarea option link meta base svg math video audio source picture track template noscript title xmp plaintext frame frameset applet marquee details summary body head html'.split(' '));
const URL_ATTRS = ['href','src','cite','action','formaction','poster','background','ping','data','lowsrc','dynsrc','xlink:href'];
const schemeOf = (v) => { const m = /^([a-zA-Z][a-zA-Z0-9.+-]*):/.exec(v.replace(/[\x00-\x20]+/g, '')); return m ? m[1].toLowerCase() : null; };
const parse = (html) => new DOMParser().parseFromString(html, 'text/html').body;

const failures = [];
let checks = 0;
const fail = (kind, detail) => failures.push({ kind, ...detail });

// --- 1 + 2: hostile corpus -------------------------------------------------
const violations = [];
document.addEventListener('securitypolicyviolation', (e) => violations.push({ directive: e.effectiveDirective, blocked: e.blockedURI }));
let alerts = 0;
window.alert = () => { alerts++; };
const stage = document.getElementById('stage');
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

for (const [name, render] of Object.entries(renderers)) {
	violations.length = 0;
	for (const payload of HOSTILE_HTML) {
		for (const markdown of [payload, 'before ' + payload + ' after', '- item ' + payload]) {
			checks++;
			const html = withEngine('browser', () => render(markdown));
			const root = parse(html);
			for (const el of root.querySelectorAll('*')) {
				const tag = el.localName;
				if (FORBIDDEN.has(tag)) fail('forbidden tag', { name, payload, tag });
				if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml') fail('non-HTML element', { name, payload, tag });
				for (const attr of el.attributes) {
					const n = attr.name.toLowerCase();
					if (n.startsWith('on') || ['style','srcset','srcdoc'].includes(n)) fail('forbidden attribute', { name, payload, tag, attr: n });
					if (/[<>]/.test(attr.value)) fail('markup inside an attribute value', { name, payload, tag, attr: n, value: attr.value });
					if (URL_ATTRS.includes(n)) {
						const scheme = schemeOf(attr.value);
						const allowed = tag === 'img' ? [null,'http','https','data'] : [null,'http','https','ftp','mailto','tel'];
						if (!['href','src'].includes(n) || !allowed.includes(scheme)) fail('forbidden url', { name, payload, tag, attr: n, value: attr.value });
					}
				}
				if (AGENT_RENDERERS.includes(name) && tag === 'img') {
					const src = el.getAttribute('src') ?? '';
					if (!src || !(schemeOf(src) === 'data' || schemeOf(src) === null) || /^[/\\]{2}/.test(src.trim())) fail('agent remote image', { payload, src });
				}
				if (name === 'renderSharedChatMarkdown') {
					if (['img','picture','video','audio'].includes(tag)) fail('shared media', { payload, tag });
					if (tag === 'a' && !isPublicExternalLink(el.getAttribute('href'))) fail('shared non-public link', { payload, href: el.getAttribute('href') });
				}
			}
			// Live insertion: the page's CSP blocks and reports anything that tries to run or load.
			const holder = document.createElement('div');
			holder.innerHTML = html;
			stage.appendChild(holder);
		}
	}
	// Everything this renderer produced is now in the live page; give the browser time to
	// start (and report) whatever it was going to run or fetch.
	await settle();
	const origin = location.origin;
	for (const v of violations) {
		const isImage = v.directive === 'img-src';
		const sameOrigin = v.blocked.startsWith(origin) || v.blocked === 'self';
		// By design: user-authored renderers may show remote http(s) images, and every
		// in-app renderer may show first-party (same-origin) images.
		const allowedByDesign = isImage && name !== 'renderSharedChatMarkdown' && (sameOrigin || (!AGENT_RENDERERS.includes(name) && /^https?:/.test(v.blocked)));
		if (!allowedByDesign) fail('live page tried to run or load', { name, ...v });
	}
	stage.replaceChildren();
}
if (alerts) fail('alert() ran', { alerts });

// The detector must work: an unsanitized payload has to trip it.
violations.length = 0;
stage.innerHTML = '<img src="https://csp-canary.invalid/x.png"><img src=x onerror="alert(1)">';
await new Promise((resolve) => setTimeout(resolve, 300));
const canary = { image: violations.some((v) => v.directive === 'img-src'), script: violations.some((v) => v.directive.startsWith('script-src')) };
stage.innerHTML = '';
if (!canary.image || !canary.script) fail('detector did not fire on a known-bad payload', canary);

// --- 3: engines agree on realistic markdown --------------------------------
const normalize = (html) => {
	const walk = (node) => { const out = []; for (const child of node.childNodes) {
		if (child.nodeType === 3) { const text = child.nodeValue ?? ''; const last = out[out.length - 1]; if (typeof last === 'string') out[out.length - 1] = last + text; else if (text !== '') out.push(text); }
		else if (child.nodeType === 1) out.push({ tag: child.localName, attrs: [...child.attributes].map((a) => [a.name, a.value]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)), children: walk(child) });
	} return out; };
	return JSON.stringify(walk(parse(html)));
};
for (const [name, render] of Object.entries(renderers)) {
	for (const markdown of REALISTIC_MARKDOWN) {
		checks++;
		const fromServer = withEngine('node', () => render(markdown));
		const fromBrowser = withEngine('browser', () => render(markdown));
		if (normalize(fromServer) !== normalize(fromBrowser)) fail('engines disagree', { name, markdown: markdown.slice(0, 200), fromServer: fromServer.slice(0, 600), fromBrowser: fromBrowser.slice(0, 600) });
	}
}

// --- speed, for the record -------------------------------------------------
const sample = REALISTIC_MARKDOWN.join('\n\n');
const time = (engine) => { const start = performance.now(); let n = 0; while (performance.now() - start < 400) { withEngine(engine, () => renderAgentMarkdownContent(sample)); n++; } return (performance.now() - start) / n; };
const markdownOnlyMs = time('none');
const speed = { browserEngineMs: +(time('browser') - markdownOnlyMs).toFixed(2), serverEngineMs: +(time('node') - markdownOnlyMs).toFixed(2), markdownParseMs: +markdownOnlyMs.toFixed(2), sampleChars: sample.length };

const summary = { pass: failures.length === 0, checks, failures: failures.length, canary, speed, userAgent: navigator.userAgent };
document.title = (summary.pass ? 'PASS ' : 'FAIL ') + checks + ' checks, ' + failures.length + ' failures';
document.getElementById('results').textContent = JSON.stringify({ summary, failures: failures.slice(0, 25) }, null, 1);
`;

const result = await esbuild.build({
	stdin: { contents: harness, resolveDir: sanitizerDir, loader: 'js', sourcefile: 'harness.js' },
	bundle: true,
	format: 'esm',
	platform: 'browser',
	target: 'es2022',
	write: false,
	logLevel: 'warning',
	plugins: [
		{
			name: 'buildos-aliases',
			setup(build) {
				build.onResolve({ filter: /^#html-sanitizer-engine$/ }, () => ({
					path: 'engine-switch',
					namespace: 'virtual'
				}));
				build.onLoad({ filter: /.*/, namespace: 'virtual' }, () => ({
					contents:
						'export const sanitizeWithPolicy = (html, policy) => globalThis.__engines[globalThis.__engine].sanitizeWithPolicy(html, policy);',
					loader: 'js'
				}));
				build.onResolve({ filter: /^\$lib\// }, (args) =>
					build.resolve('./' + args.path.slice('$lib/'.length), {
						resolveDir: path.join(webRoot, 'src/lib'),
						kind: args.kind
					})
				);
			}
		}
	]
});

mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, 'check.js'), result.outputFiles[0].contents);
writeFileSync(
	path.join(outDir, 'index.html'),
	`<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:">
<title>running…</title>
<h1>HTML sanitizer browser check</h1>
<pre id="results">running…</pre>
<div id="stage" hidden></div>
<script type="module" src="./check.js"></script>
`
);
console.log(`Wrote ${outDir}/index.html`);

if (!runInBrowser) {
	console.log(
		`Serve it:  cd "${outDir}" && python3 -m http.server 4179   then open http://localhost:4179/`
	);
} else {
	const server = createServer((request, response) => {
		const file = request.url === '/check.js' ? 'check.js' : 'index.html';
		response.writeHead(200, {
			'Content-Type': file.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8'
		});
		response.end(readFileSync(path.join(outDir, file)));
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address();
	const playwright = requireFromWeb('@playwright/test');
	const engineName = (
		args.find((arg) => arg.startsWith('--browser=')) ?? '--browser=chromium'
	).split('=')[1];
	if (!['chromium', 'webkit', 'firefox'].includes(engineName)) {
		throw new Error(`--browser must be chromium, webkit or firefox (got ${engineName})`);
	}
	const browser = await playwright[engineName].launch();
	let exitCode = 1;
	try {
		const page = await browser.newPage();
		const pageErrors = [];
		page.on('pageerror', (error) => pageErrors.push(String(error)));
		await page.goto(`http://127.0.0.1:${port}/`);
		await page.waitForFunction(() => /^(PASS|FAIL)/.test(document.title), null, {
			timeout: 120_000
		});
		const report = JSON.parse(await page.locator('#results').textContent());
		console.log(`${await page.title()}  (${engineName} ${browser.version()})`);
		console.log(JSON.stringify(report.summary, null, 1));
		if (report.failures.length) console.log(JSON.stringify(report.failures, null, 1));
		if (pageErrors.length) console.log('page errors:', pageErrors);
		exitCode = report.summary.pass && pageErrors.length === 0 ? 0 : 1;
	} finally {
		await browser.close();
		server.close();
	}
	process.exit(exitCode);
}
