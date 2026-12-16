// apps/web/scripts/artifact-lab/gallery.mjs
//
// One page that shows every test page live in a locked frame, next to what the automatic
// checks found, how long it took and what it cost. Written by check.mjs.

const esc = (text) =>
	String(text ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
const money = (n) =>
	n == null ? 'unknown' : n < 0.01 ? `${(n * 100).toFixed(2)}¢` : `$${n.toFixed(3)}`;
const secs = (n) => (n == null ? 'n/a' : `${n.toFixed(1)}s`);

const CSS = `
:root {
	--bg: hsl(40 15% 98%); --fg: hsl(240 10% 10%); --card: hsl(40 12% 94%); --muted: hsl(40 12% 90%);
	--muted-fg: hsl(240 5% 38%); --border: hsl(40 10% 82%); --border-strong: hsl(40 10% 52%);
	--accent: hsl(24 80% 40%); --accent-fg: hsl(0 0% 100%); --accent-soft: hsl(24 80% 40% / 0.1);
	--good: hsl(150 50% 26%); --good-soft: hsl(150 45% 40% / 0.14);
	--bad: hsl(0 65% 40%); --bad-soft: hsl(0 70% 50% / 0.12);
	--warn: hsl(38 90% 30%); --warn-soft: hsl(40 85% 50% / 0.18);
	--frame: hsl(0 0% 100%);
}
@media (prefers-color-scheme: dark) {
	:root:not([data-theme="light"]) {
		color-scheme: dark;
		--bg: hsl(32 4% 11%); --fg: hsl(40 10% 92%); --card: hsl(32 5% 15%); --muted: hsl(32 5% 19%);
		--muted-fg: hsl(40 5% 66%); --border: hsl(32 5% 24%); --border-strong: hsl(32 5% 45%);
		--accent: hsl(24 85% 58%); --accent-fg: hsl(30 6% 11%); --accent-soft: hsl(24 85% 58% / 0.14);
		--good: hsl(150 45% 62%); --good-soft: hsl(150 45% 50% / 0.16);
		--bad: hsl(0 80% 72%); --bad-soft: hsl(0 70% 55% / 0.18);
		--warn: hsl(40 85% 64%); --warn-soft: hsl(40 85% 55% / 0.16);
		--frame: hsl(32 4% 11%);
	}
}
:root[data-theme="dark"] {
	color-scheme: dark;
	--bg: hsl(32 4% 11%); --fg: hsl(40 10% 92%); --card: hsl(32 5% 15%); --muted: hsl(32 5% 19%);
	--muted-fg: hsl(40 5% 66%); --border: hsl(32 5% 24%); --border-strong: hsl(32 5% 45%);
	--accent: hsl(24 85% 58%); --accent-fg: hsl(30 6% 11%); --accent-soft: hsl(24 85% 58% / 0.14);
	--good: hsl(150 45% 62%); --good-soft: hsl(150 45% 50% / 0.16);
	--bad: hsl(0 80% 72%); --bad-soft: hsl(0 70% 55% / 0.18);
	--warn: hsl(40 85% 64%); --warn-soft: hsl(40 85% 55% / 0.16);
	--frame: hsl(32 4% 11%);
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font-family: system-ui, -apple-system, "Segoe UI", sans-serif; font-size: 16px; line-height: 1.5; }
.wrap { max-width: 1080px; margin: 0 auto; padding: 28px 20px 80px; display: flex; flex-direction: column; gap: 40px; }
h1, h2, h3, p { margin: 0; }
h1 { font-size: clamp(1.7rem, 4.5vw, 2.4rem); line-height: 1.15; text-wrap: balance; }
h2 { font-size: 1.3rem; text-wrap: balance; }
p { max-width: 68ch; }
.eyebrow { font-size: 0.72rem; font-weight: 650; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted-fg); }
.muted { color: var(--muted-fg); } .small { font-size: 0.875rem; }
header, section { display: flex; flex-direction: column; gap: 14px; }
.lead { font-size: 1.12rem; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
.tile { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; display: flex; flex-direction: column; gap: 2px; }
.tile b { font-size: 1.5rem; line-height: 1.15; font-variant-numeric: tabular-nums; }
.scroll { overflow-x: auto; border: 1px solid var(--border); border-radius: 10px; }
table { border-collapse: collapse; width: 100%; min-width: 720px; font-size: 0.9rem; }
th, td { text-align: left; padding: 8px 12px; border-bottom: 1px solid var(--border); vertical-align: top; }
th { background: var(--muted); font-size: 0.72rem; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted-fg); }
tr:last-child td { border-bottom: 0; }
td.num { font-variant-numeric: tabular-nums; white-space: nowrap; }
a { color: var(--accent); }
.pill { display: inline-flex; font-size: 0.75rem; font-weight: 700; padding: 2px 10px; border-radius: 999px; white-space: nowrap; }
.pill.good { background: var(--good-soft); color: var(--good); }
.pill.bad { background: var(--bad-soft); color: var(--bad); }
.pill.warn { background: var(--warn-soft); color: var(--warn); }
.pill.plain { background: var(--muted); color: var(--muted-fg); }
.run { border: 1px solid var(--border-strong); border-radius: 14px; overflow: hidden; background: var(--card); }
.run-head { padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; border-bottom: 1px solid var(--border); }
.run-title { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.run-title h2 { margin-right: auto; }
.ask { border-left: 3px solid var(--accent); padding-left: 10px; }
.note { background: var(--accent-soft); border-radius: 8px; padding: 10px 12px; }
.checks { display: flex; flex-wrap: wrap; gap: 6px; }
details { font-size: 0.875rem; }
details ul { margin: 6px 0 0; padding-left: 18px; display: flex; flex-direction: column; gap: 3px; }
summary { cursor: pointer; font-weight: 600; }
.bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 12px; background: var(--muted); border-bottom: 1px solid var(--border); }
.bar button { font: inherit; font-size: 0.82rem; font-weight: 600; padding: 4px 12px; border-radius: 999px; border: 1px solid var(--border-strong); background: var(--bg); color: var(--fg); cursor: pointer; }
.bar button[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: var(--accent-fg); }
.bar .gap { margin-left: auto; }
button:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.stage { padding: 12px; display: flex; justify-content: center; background: var(--muted); }
.stage iframe { display: block; width: 100%; height: 640px; border: 1px solid var(--border-strong); border-radius: 8px; background: var(--frame); }
.stage.phone iframe { max-width: 400px; }
.failed { padding: 16px; }
`;

const JS = `
(function () {
	var frames = [].slice.call(document.querySelectorAll('iframe[data-run]'));
	// Listen only to our own frames, accept only the few message types we know, and use
	// what arrives as a number, never as markup.
	addEventListener('message', function (e) {
		var frame = frames.find(function (f) { return f.contentWindow === e.source; });
		if (!frame || !e.data || (e.data.type !== 'page:ready' && e.data.type !== 'page:height')) return;
		var h = Number(e.data.height);
		if (h > 0) frame.style.height = Math.min(Math.max(h, 200), 6000) + 'px';
	});
	[].forEach.call(document.querySelectorAll('.bar button'), function (button) {
		button.addEventListener('click', function () {
			var run = button.closest('.run');
			var frame = run.querySelector('iframe');
			var group = button.dataset.group;
			[].forEach.call(run.querySelectorAll('button[data-group="' + group + '"]'), function (b) {
				b.setAttribute('aria-pressed', b === button ? 'true' : 'false');
			});
			if (group === 'width') run.querySelector('.stage').classList.toggle('phone', button.dataset.value === 'phone');
			if (group === 'data') frame.src = frame.dataset.run + '/' + (button.dataset.value === 'B' ? 'page-b.html' : 'page.html');
		});
	});
})();
`;

function runCard(o, notes) {
	const note = notes?.runs?.[o.id];
	const allPass = o.passed === o.total;
	const meta = o.meta ?? {};
	const hasPage = o.checks?.some((c) => c.key === 'loads');
	const speed = meta.text_tokens_per_second
		? `${Math.round(meta.text_tokens_per_second)} tokens a second`
		: null;
	const facts = [
		meta.seconds_total != null ? `${secs(meta.seconds_total)} total` : null,
		meta.seconds_to_first_text != null
			? `first words after ${secs(meta.seconds_to_first_text)}`
			: null,
		speed,
		meta.output_tokens != null
			? `${meta.output_tokens.toLocaleString('en-US')} tokens written${meta.reasoning_tokens ? ` (${meta.reasoning_tokens.toLocaleString('en-US')} of them hidden thinking)` : ''}`
			: null,
		o.body_lines ? `${o.body_lines} lines` : null,
		meta.cost_usd != null || meta.cost_is_estimate
			? `cost ${money(meta.cost_usd)}${meta.cost_is_estimate ? ' (estimate)' : ''}`
			: null,
		meta.provider ? `served by ${esc(meta.provider)}` : null
	].filter(Boolean);
	return `
<div class="run" id="${esc(o.id)}">
	<div class="run-head">
		<div class="run-title">
			<h2>${esc(o.editOf ? `Tweak: ${o.id === 'tweak-move' ? 'rename and move a section' : 'add an owner filter'}` : o.name)}</h2>
			${o.thinking ? '<span class="pill warn">Thinking on</span>' : '<span class="pill plain">Thinking off</span>'}
			${note?.grade ? `<span class="pill ${note.grade === 'Good' ? 'good' : note.grade === 'Poor' ? 'bad' : 'warn'}">My read: ${esc(note.grade)}</span>` : ''}
			<span class="pill ${allPass ? 'good' : 'bad'}">${o.passed} of ${o.total} checks passed</span>
		</div>
		${o.request ? `<p class="ask small"><strong>Asked:</strong> ${esc(o.request)}</p>` : `<p class="small muted">${esc(o.family)}</p>`}
		${note?.note ? `<p class="note small">${esc(note.note)}</p>` : ''}
		<p class="small muted">${facts.join(' · ')}</p>
		<div class="checks">${(o.checks ?? []).map((c) => `<span class="pill ${c.pass ? 'good' : 'bad'}" title="${esc(c.detail)}">${c.pass ? 'Pass' : 'Fail'}: ${esc(c.label)}</span>`).join('')}</div>
		<details><summary>What each check found</summary><ul>${(o.checks ?? []).map((c) => `<li><strong>${c.pass ? 'Pass' : 'Fail'}, ${esc(c.label)}:</strong> ${esc(c.detail)}</li>`).join('')}</ul></details>
	</div>
	${
		hasPage
			? `<div class="bar">
		<button type="button" data-group="width" data-value="desktop" aria-pressed="true">Desktop</button>
		<button type="button" data-group="width" data-value="phone" aria-pressed="false">Phone</button>
		<span class="gap"></span>
		<button type="button" data-group="data" data-value="A" aria-pressed="true">Sample data</button>
		<button type="button" data-group="data" data-value="B" aria-pressed="false">Swap in different data</button>
	</div>
	<div class="stage"><iframe sandbox="allow-scripts" data-run="${esc(o.id)}" src="${esc(o.id)}/page.html" title="${esc(o.name)}" loading="lazy"></iframe></div>`
			: `<p class="failed">No page to show: ${esc(o.format?.problems?.join('; ') || o.edit?.failed?.join('; ') || meta.error || 'the reply could not be used')}</p>`
	}
</div>`;
}

export function buildGallery({ runInfo, outcomes, notes }) {
	const pages = outcomes.filter((o) => !o.editOf);
	const tweaks = outcomes.filter((o) => o.editOf);
	const clean = outcomes.filter((o) => o.passed === o.total).length;
	const checksPassed = outcomes.reduce((sum, o) => sum + o.passed, 0);
	const checksTotal = outcomes.reduce((sum, o) => sum + o.total, 0);
	const title = runInfo.paid ? 'DeepSeek page test' : 'Page test rig, dry sample';
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="claude:search" content="Results of a small test of a low-cost AI model writing interactive web pages: each test page shown live in a locked frame with its automatic check results, speed and cost. You can switch each page between desktop and phone width and swap in a second data set to see whether its numbers follow.">
<style>${CSS}</style>
</head>
<body>
<div class="wrap">
<header>
	<span class="eyebrow">${runInfo.paid ? `Test run ${esc(runInfo.at.slice(0, 10))} on ${esc(runInfo.model)}` : 'Free sample run. These pages were hand-written to prove the rig works. No model was called.'}</span>
	<h1>${esc(notes?.headline ?? (runInfo.paid ? 'Can DeepSeek write a good page?' : 'The test rig works'))}</h1>
	${notes?.verdict ? `<p class="lead">${esc(notes.verdict)}</p>` : ''}
	<div class="tiles">
		<div class="tile"><span class="small muted">Pages and tweaks</span><b>${outcomes.length}</b></div>
		<div class="tile"><span class="small muted">Passed every check</span><b>${clean} of ${outcomes.length}</b></div>
		<div class="tile"><span class="small muted">Checks passed</span><b>${checksPassed} of ${checksTotal}</b></div>
		<div class="tile"><span class="small muted">Total spend</span><b>${runInfo.paid ? `$${runInfo.spent_usd.toFixed(3)}` : '$0'}</b></div>
	</div>
	${notes?.points?.length ? `<ul>${notes.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
</header>

<section>
	<h2>At a glance</h2>
	<div class="scroll"><table>
		<thead><tr><th>Test</th><th>Thinking</th><th>Checks</th><th>Time</th><th>Tokens written</th><th>Cost</th>${notes ? '<th>My read</th>' : ''}</tr></thead>
		<tbody>${outcomes
			.map(
				(o) => `<tr>
			<td><a href="#${esc(o.id)}">${esc(o.editOf ? `Tweak: ${o.id}` : o.name)}</a></td>
			<td>${o.thinking ? 'On' : 'Off'}</td>
			<td class="num"><span class="pill ${o.passed === o.total ? 'good' : 'bad'}">${o.passed} of ${o.total}</span></td>
			<td class="num">${secs(o.meta?.seconds_total)}</td>
			<td class="num">${o.meta?.output_tokens?.toLocaleString('en-US') ?? ''}</td>
			<td class="num">${money(o.meta?.cost_usd)}</td>
			${notes ? `<td>${esc(notes.runs?.[o.id]?.grade ?? '')}</td>` : ''}
		</tr>`
			)
			.join('')}</tbody>
	</table></div>
	<p class="small muted">Each page below is live and runs in a locked frame: its scripts work, but it cannot reach the internet or the page around it. Try the controls, switch to phone width, and press "Swap in different data" to see whether the numbers follow.</p>
</section>

<section>
	<span class="eyebrow">Pages written from scratch</span>
	${pages.map((o) => runCard(o, notes)).join('\n')}
</section>
${tweaks.length ? `<section><span class="eyebrow">Tweaks to the status page</span>${tweaks.map((o) => runCard(o, notes)).join('\n')}</section>` : ''}
</div>
<script>${JS}</script>
</body>
</html>
`;
}
