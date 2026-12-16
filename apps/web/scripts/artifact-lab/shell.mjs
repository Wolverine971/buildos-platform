// apps/web/scripts/artifact-lab/shell.mjs
//
// The page shell BuildOS owns. The model writes only the body (sections plus one script);
// this file supplies everything else: the look (Inkprint colors), the layout classes, the
// chart library, the data block, print rules, an error reporter and the no-network rule.
//
// The finished document is meant to be handed to a locked frame:
//   <iframe sandbox="allow-scripts" srcdoc="...">
// Never add allow-same-origin to that frame.

export const END_MARKER = 'END_OF_PAGE';

/** The browser's "what may this page load or contact" list. Nothing outside the page itself. */
export const PAGE_CSP = [
	"default-src 'none'",
	"script-src 'unsafe-inline'",
	"style-src 'unsafe-inline'",
	'img-src data: blob:',
	'font-src data:',
	"connect-src 'none'",
	"form-action 'none'",
	"base-uri 'none'"
].join('; ');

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
@media (prefers-color-scheme: dark) {
	:root {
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
	var css = function (name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); };
	var data = {};
	try { data = JSON.parse(document.getElementById('page-data').textContent); }
	catch (e) { post({ type: 'page:error', message: 'data block did not parse' }); }
	window.addEventListener('error', function (e) {
		post({ type: 'page:error', message: String(e.message || e.error || 'error'), line: e.lineno || 0 });
	});
	window.addEventListener('unhandledrejection', function (e) {
		post({ type: 'page:error', message: 'unhandled: ' + String(e.reason && e.reason.message || e.reason) });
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
				var d = new Date(String(iso).length <= 10 ? iso + 'T12:00:00' : iso);
				return isNaN(d) ? String(iso) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
			}
		},
		ready: function () {
			window.Page.isReady = true;
			post({ type: 'page:ready', height: document.documentElement.scrollHeight });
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
			post({ type: 'page:height', height: document.documentElement.scrollHeight });
		}).observe(document.documentElement);
	}
})();
`;

const escapeHtml = (text) =>
	String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** JSON that is safe inside a script element: no "<" can close the tag early. */
export const safeJson = (value) => JSON.stringify(value ?? {}).replace(/</g, '\\u003c');

/**
 * Shell + data + the model's body = one complete page.
 * `chartJs` is the pinned chart library's source, pasted in so the page loads nothing.
 */
export function assemblePage({ title, body, data, chartJs }) {
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}">
<meta name="robots" content="noindex">
<title>${escapeHtml(title || 'Page')}</title>
<style>${SHELL_CSS}</style>
</head>
<body>
<script type="application/json" id="page-data">${safeJson(data)}</script>
<script>${chartJs || ''}</script>
<script>${SHELL_BOOT}</script>
<main id="page-root">
${body}
</main>
</body>
</html>
`;
}
