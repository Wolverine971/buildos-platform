// packages/shared-agent-ops/src/artifacts/shell.ts
//
// The page shell BuildOS owns for an artifact (a model-written interactive page). The model
// writes only the body (sections plus one script). This file supplies everything else: the
// look (Inkprint colors), the layout classes, the chart library, the data block, print
// rules, an error reporter and the no-network rule.
//
// How a page is shown (use assembleArtifactFrame, never the page on its own):
//
//   BuildOS page
//     <iframe sandbox="allow-scripts" srcdoc=FRAME>      the guard frame, no model code
//       <iframe sandbox="allow-scripts" srcdoc=PAGE>     the page the model wrote
//
// Three locks, each covering what the others cannot:
// 1. sandbox="allow-scripts" and nothing else: the page has no BuildOS origin, so no session,
//    cookies or storage, and it cannot open windows or move the tab. Never add
//    allow-same-origin, and never serve the page from a BuildOS address: the model's script
//    would then run as the signed-in person.
// 2. The page's own rule list (ARTIFACT_PAGE_CSP): it can load or contact nothing.
// 3. The guard frame. No rule list can stop a page from pointing ITS OWN frame at an outside
//    address with data in it. The browser checks that move against the rules of whatever
//    embeds the frame, and the BuildOS page has no such rules, so the page sits inside a
//    guard whose rules say "no frame may load anything" (frame-src 'none').
// Proven with a hostile page by apps/web/scripts/artifact-lab/frame-lock-check.mjs.
// One gap no browser rule closes (measured there, 2026-12-16): Safari's engine opens an empty
// connection for a "preconnect" hint. Nothing from the page is sent, but the page picks the
// host name. The body checks refuse outside addresses and hints (parse.ts), as a filter.
//
// Client-safe: no Node imports. Measured 2026-12-16 with apps/web/scripts/artifact-lab.

/** Bumped when the shell's classes or helpers change in a way old bodies would notice. */
export const ARTIFACT_SHELL_VERSION = 1;
export const ARTIFACT_END_MARKER = 'END_OF_PAGE';

/** The one chart library a page may use. The web serves this exact file from /static. */
export const ARTIFACT_CHART_LIBRARY = {
	name: 'Chart.js',
	version: '4.4.1',
	path: '/vendor/chartjs-4.4.1/chart.umd.min.js',
	sha512: 'CQBWl4fJHWbryGE+Pc7UAxWMUMNMWzWxF4SQo9CgkJIN1kx6djDQZjh3Y8SZ1d+6I+1zze6Z7kHXO7q3UyZAWw=='
} as const;

/** What the page may load or contact: nothing outside the page itself. */
export const ARTIFACT_PAGE_CSP = [
	"default-src 'none'",
	"script-src 'unsafe-inline'",
	"style-src 'unsafe-inline'",
	'img-src data: blob:',
	'font-src data:',
	'media-src data: blob:',
	"connect-src 'none'",
	"form-action 'none'",
	"base-uri 'none'",
	"object-src 'none'",
	"worker-src 'none'",
	// In the guard frame this is the lock on navigation (see the note at the top).
	"frame-src 'none'",
	"webrtc 'block'"
].join('; ');

/** The only messages a page sends to the app around it. */
export const ARTIFACT_PAGE_MESSAGE_TYPES = ['page:ready', 'page:height', 'page:error'] as const;
export type ArtifactPageMessageType = (typeof ARTIFACT_PAGE_MESSAGE_TYPES)[number];

const SHELL_CSS = `
:root {
	--bg: hsl(40 15% 98%); --fg: hsl(240 10% 10%);
	--card: hsl(40 12% 94%); --muted: hsl(40 12% 90%); --muted-fg: hsl(240 5% 40%);
	--border: hsl(40 10% 82%); --border-strong: hsl(40 10% 52%);
	--accent: hsl(24 80% 40%); --accent-fg: hsl(0 0% 100%); --accent-soft: hsl(24 80% 40% / 0.1);
	--good: hsl(150 55% 30%); --good-soft: hsl(150 55% 33% / 0.13);
	--warn: hsl(40 90% 30%); --warn-soft: hsl(45 88% 45% / 0.2);
	--bad: hsl(6 70% 42%); --bad-soft: hsl(6 70% 47% / 0.12);
	--info: hsl(200 60% 36%); --info-soft: hsl(200 60% 40% / 0.12);
	--series-1: hsl(24 80% 40%); --series-2: hsl(200 60% 40%); --series-3: hsl(150 55% 33%);
	--series-4: hsl(45 88% 38%); --series-5: hsl(275 35% 48%); --series-6: hsl(240 5% 42%);
	--radius: 10px;
	--font: system-ui, -apple-system, "Segoe UI", sans-serif;
	--font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
:root[data-theme="dark"] {
	color-scheme: dark;
	--bg: hsl(32 4% 11%); --fg: hsl(40 10% 92%);
	--card: hsl(32 5% 15%); --muted: hsl(32 5% 19%); --muted-fg: hsl(40 5% 66%);
	--border: hsl(32 5% 24%); --border-strong: hsl(32 5% 45%);
	--accent: hsl(24 85% 58%); --accent-fg: hsl(30 6% 11%); --accent-soft: hsl(24 85% 58% / 0.14);
	--good: hsl(150 45% 62%); --good-soft: hsl(150 45% 50% / 0.16);
	--warn: hsl(40 85% 64%); --warn-soft: hsl(40 85% 55% / 0.16);
	--bad: hsl(6 80% 72%); --bad-soft: hsl(6 70% 55% / 0.18);
	--info: hsl(200 65% 68%); --info-soft: hsl(200 60% 55% / 0.16);
	--series-1: hsl(24 85% 58%); --series-2: hsl(200 65% 62%); --series-3: hsl(150 45% 58%);
	--series-4: hsl(45 85% 60%); --series-5: hsl(275 50% 72%); --series-6: hsl(40 5% 66%);
}
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--bg); color: var(--fg); font-family: var(--font); font-size: 16px; line-height: 1.5; }
#page-root { max-width: 960px; margin: 0 auto; padding: 28px 20px 56px; display: flex; flex-direction: column; gap: 36px; }
section { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
h1, h2, h3, p { margin: 0; }
h1 { font-size: clamp(1.6rem, 4.5vw, 2.2rem); line-height: 1.15; letter-spacing: -0.01em; text-wrap: balance; }
h2 { font-size: 1.25rem; line-height: 1.25; text-wrap: balance; }
h3 { font-size: 1rem; }
p, li { max-width: 68ch; }
ul, ol { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 4px; }
a { color: var(--accent); }
.eyebrow { font-size: 0.72rem; font-weight: 650; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted-fg); }
.lead { font-size: 1.1rem; }
.muted { color: var(--muted-fg); }
.small { font-size: 0.875rem; }
.num { font-variant-numeric: tabular-nums; }
.row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
.grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
.stat-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 12px; }
.stat { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 12px 14px; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.stat-label { font-size: 0.8rem; color: var(--muted-fg); font-weight: 600; }
.stat-value { font-size: 1.7rem; font-weight: 700; line-height: 1.15; font-variant-numeric: tabular-nums; }
.stat-note { font-size: 0.8rem; color: var(--muted-fg); }
.card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 16px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.callout { border-left: 4px solid var(--accent); background: var(--accent-soft); border-radius: 0 var(--radius) var(--radius) 0; padding: 12px 16px; }
.pill { display: inline-flex; align-items: center; font-size: 0.75rem; font-weight: 700; padding: 2px 10px; border-radius: 999px; background: var(--muted); color: var(--muted-fg); white-space: nowrap; }
.pill-good { background: var(--good-soft); color: var(--good); }
.pill-warn { background: var(--warn-soft); color: var(--warn); }
.pill-bad { background: var(--bad-soft); color: var(--bad); }
.pill-info { background: var(--info-soft); color: var(--info); }
.table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: var(--radius); }
table { border-collapse: collapse; width: 100%; font-size: 0.92rem; }
.table-wrap table { min-width: 540px; }
th, td { text-align: left; vertical-align: top; padding: 9px 12px; border-bottom: 1px solid var(--border); }
th { background: var(--muted); font-size: 0.75rem; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted-fg); white-space: nowrap; }
th[data-sort] { cursor: pointer; }
tr:last-child td { border-bottom: 0; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
.meter { height: 10px; border-radius: 5px; background: var(--muted); overflow: hidden; }
.meter > i { display: block; height: 100%; background: var(--accent); border-radius: 5px; }
.chart-box { position: relative; height: 280px; min-width: 0; }
.controls { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; }
label { font-size: 0.85rem; font-weight: 600; display: flex; flex-direction: column; gap: 4px; }
input, select, button, textarea { font: inherit; color: inherit; }
select, input[type="text"], input[type="number"] { background: var(--bg); border: 1px solid var(--border-strong); border-radius: 8px; padding: 6px 10px; }
input[type="range"], input[type="checkbox"], input[type="radio"] { accent-color: var(--accent); }
.btn { background: var(--bg); border: 1px solid var(--border-strong); border-radius: 999px; padding: 6px 14px; font-weight: 600; font-size: 0.9rem; cursor: pointer; }
.btn[aria-pressed="true"], .btn-primary { background: var(--accent); border-color: var(--accent); color: var(--accent-fg); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
svg { max-width: 100%; height: auto; }
@media (max-width: 640px) {
	#page-root { padding: 20px 16px 40px; gap: 28px; }
	.grid-2, .grid-3 { grid-template-columns: 1fr; }
}
@media print {
	body { background: #fff; color: #000; }
	#page-root { max-width: none; padding: 0; gap: 20px; }
	section { break-inside: avoid; }
	.controls, .btn, .no-print { display: none !important; }
	.chart-box { height: 240px; }
}
@page { margin: 16mm; }
`;

/** Runs before the model's script: data, formatting helpers, chart defaults, error reporter. */
const SHELL_BOOT = `
(function () {
	var post = function (msg) { try { parent.postMessage(msg, '*'); } catch (e) {} };
	// Belt and braces: the rule list already blocks these, and some browsers have leaked
	// through it. A page has no use for them.
	['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'WebSocket', 'EventSource', 'WebTransport'].forEach(function (name) {
		try { Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false }); } catch (e) {}
	});
	// The page's own height, not the frame's: so the frame can shrink as well as grow.
	var height = function () { return Math.ceil(document.body.getBoundingClientRect().height); };
	var css = function (name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); };
	var data = {};
	try { data = JSON.parse(document.getElementById('page-data').textContent); }
	catch (e) { post({ type: 'page:error', message: 'data block did not parse' }); }
	window.addEventListener('error', function (e) {
		post({ type: 'page:error', message: String(e.message || e.error || 'error').slice(0, 300), line: e.lineno || 0 });
	});
	window.addEventListener('unhandledrejection', function (e) {
		post({ type: 'page:error', message: ('unhandled: ' + String(e.reason && e.reason.message || e.reason)).slice(0, 300) });
	});
	var nf = new Intl.NumberFormat('en-US');
	window.Page = {
		data: data,
		isReady: false,
		colors: {
			series: [1, 2, 3, 4, 5, 6].map(function (i) { return css('--series-' + i); }),
			accent: css('--accent'), good: css('--good'), warn: css('--warn'), bad: css('--bad'),
			info: css('--info'), text: css('--fg'), muted: css('--muted-fg'), grid: css('--border')
		},
		fmt: {
			number: function (n) { return nf.format(Math.round(Number(n) || 0)); },
			decimal: function (n, d) { return (Number(n) || 0).toFixed(d == null ? 1 : d); },
			percent: function (n, d) { return (Number(n) || 0).toFixed(d == null ? 0 : d) + '%'; },
			date: function (iso) {
				if (iso == null || iso === '') return '';
				var d = new Date(String(iso).length <= 10 ? iso + 'T12:00:00' : iso);
				return isNaN(d) ? String(iso) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
			}
		},
		ready: function () {
			window.Page.isReady = true;
			post({ type: 'page:ready', height: height() });
		}
	};
	if (window.Chart) {
		Chart.defaults.font.family = css('--font') || 'system-ui, sans-serif';
		Chart.defaults.color = Page.colors.muted;
		Chart.defaults.borderColor = Page.colors.grid;
		Chart.defaults.maintainAspectRatio = false;
		Chart.defaults.animation = false;
		Chart.defaults.plugins.legend.labels.boxWidth = 12;
	}
	if (window.ResizeObserver) {
		new ResizeObserver(function () {
			post({ type: 'page:height', height: height() });
		}).observe(document.body);
	}
})();
`;

function escapeHtml(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * JSON that is safe inside a script element: no "<" can close the tag early, and the two
 * line separators JavaScript treats as newlines are escaped.
 */
export function artifactSafeJson(json: string): string {
	return json
		.replace(/</g, '\\u003c')
		.split(String.fromCharCode(0x2028))
		.join('\\u2028')
		.split(String.fromCharCode(0x2029))
		.join('\\u2029');
}

/** Closes a script element early if it appears inside one; library source must not hold it. */
function withoutScriptClose(source: string): string {
	return source.replace(/<\/script/gi, '<\\/script');
}

export type ArtifactPageInput = {
	title: string;
	/** The model's body, already checked by lintArtifactBody. */
	body: string;
	/** The data as JSON text (an object). Becomes window.Page.data. */
	dataJson: string;
	/** The chart library's source, pasted in so the page loads nothing from anywhere. */
	chartLibrarySource?: string | null;
	theme?: 'light' | 'dark';
};

/** Shell + data + the model's body = one complete page for a locked frame. */
export function assembleArtifactPage(input: ArtifactPageInput): string {
	const theme = input.theme === 'dark' ? 'dark' : 'light';
	const data = input.dataJson.trim() ? input.dataJson : '{}';
	return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_PAGE_CSP}">
<meta name="robots" content="noindex">
<title>${escapeHtml(input.title || 'Artifact')}</title>
<style>${SHELL_CSS}</style>
</head>
<body>
<script type="application/json" id="page-data">${artifactSafeJson(data)}</script>
<script>${withoutScriptClose(input.chartLibrarySource ?? '')}</script>
<script>${SHELL_BOOT}</script>
<main id="page-root">
${input.body}
</main>
</body>
</html>
`;
}

/** Runs in the guard frame: passes the page's three messages up, and nothing else. */
const FRAME_RELAY = `
(function () {
	var inner = document.getElementById('page');
	var loads = 0;
	var up = function (msg) { try { parent.postMessage(msg, '*'); } catch (e) {} };
	inner.addEventListener('load', function () {
		loads += 1;
		// The page loads once. A second load means it tried to go somewhere else.
		if (loads > 1) {
			inner.remove();
			up({ type: 'page:error', message: 'left_page', line: 0 });
		}
	});
	window.addEventListener('message', function (event) {
		if (event.source !== inner.contentWindow) return;
		var data = event.data;
		if (!data || typeof data !== 'object') return;
		if (data.type === 'page:ready' || data.type === 'page:height') {
			up({ type: data.type, height: Number(data.height) || 0 });
		} else if (data.type === 'page:error') {
			up({ type: 'page:error', message: String(data.message || '').slice(0, 300), line: Number(data.line) || 0 });
		}
	});
})();
`;

function escapeAttribute(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

/**
 * The document to put in the outer locked frame: the guard, with the page inside it.
 * `page` is the output of assembleArtifactPage.
 */
export function assembleArtifactFrame(page: string): string {
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_PAGE_CSP}">
<meta name="robots" content="noindex">
<style>html, body { margin: 0; height: 100%; background: transparent; } iframe { display: block; width: 100%; height: 100%; border: 0; }</style>
</head>
<body>
<iframe id="page" sandbox="allow-scripts" title="Artifact" srcdoc="${escapeAttribute(page)}"></iframe>
<script>${FRAME_RELAY}</script>
</body>
</html>
`;
}

/** The sandbox value of BOTH frames. Do not add to it. */
export const ARTIFACT_FRAME_SANDBOX = 'allow-scripts';

export type ArtifactPageMessage =
	| { type: 'page:ready' | 'page:height'; height: number }
	| { type: 'page:error'; message: string; line: number };

/**
 * Reads a message from the guard frame as plain values. The caller must first check that
 * the message came from its own frame (event.source === frame.contentWindow).
 */
export function readArtifactPageMessage(data: unknown): ArtifactPageMessage | null {
	if (!data || typeof data !== 'object') return null;
	const record = data as Record<string, unknown>;
	if (record.type === 'page:ready' || record.type === 'page:height') {
		const height = Number(record.height);
		if (!Number.isFinite(height)) return null;
		return { type: record.type, height: Math.min(Math.max(Math.round(height), 0), 20_000) };
	}
	if (record.type === 'page:error') {
		return {
			type: 'page:error',
			message: String(record.message ?? '').slice(0, 300),
			line: Number.isFinite(Number(record.line)) ? Math.round(Number(record.line)) : 0
		};
	}
	return null;
}
