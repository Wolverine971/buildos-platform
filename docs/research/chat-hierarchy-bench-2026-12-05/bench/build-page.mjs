// docs/research/chat-hierarchy-bench-2026-12-05/bench/build-page.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { SCENARIOS, ARMS } from './scenarios.mjs';
import { buildWorld } from './world.mjs';
import { buildSections } from './context.mjs';

const tag = process.argv[2] ?? 'haiku';
const here = (f) => new URL(f, import.meta.url).pathname;
const summary = JSON.parse(readFileSync(here(`./summary-${tag}.json`), 'utf8'));
const scoutCache = JSON.parse(readFileSync(here('./scout-cache.json'), 'utf8'));
const w = buildWorld();
const multi = JSON.parse(readFileSync(here('./summary-multi-combined.json'), 'utf8'));
const CARRY = [
	[
		'zero',
		'Nothing carried',
		'Only the message thread. What brief, calendar, person and Everything chats get today, apart from a one-message-deep list of ids.'
	],
	[
		'today',
		"Today's carry",
		"Records used in the last two messages come back in full. Only inside the chat's own project, only in project chats, only where the picker is on."
	],
	[
		'chat',
		'Carry belongs to the chat',
		"Today's carry, for any project, any kind of item, any chat button."
	],
	[
		'trail',
		'Trail only',
		'One line per thing touched so far, with where it sits, kept for the whole chat. Nothing reloaded in full.'
	],
	[
		'ranked',
		'Trail + picker decides',
		'The trail, and the picker always re-checks trail items against the new message and reloads only the ones that matter.'
	]
];
const multiMax = Math.max(...CARRY.map(([id]) => multi.blind[id].follow));
const multiBars = CARRY.map(([id, name]) => {
	const a = multi.reads[id];
	const b = multi.blind[id];
	const bar = (v, cls) =>
		`<div class="bar-track"><div class="bar-fill ${cls}" style="width:${Math.max((v / multiMax) * 100, 1.5)}%"></div><span class="bar-val">${v.toFixed(2)}</span></div>`;
	return `<div class="mrow${id === 'ranked' ? ' is-pick' : ''}"><div class="bar-name">${name}</div>${bar(a.follow, 'calm')}${bar(b.follow, 'lost')}<div class="bar-side">${Math.round(b.carryChars / 4)}<span> tokens carried</span></div></div>`;
}).join('\n');

const NAMES = {
	today: [
		'Today',
		'What ships now: each chat button loads its own block, and the AI has about 30 separate lookup tools.'
	],
	map: [
		'Add a map',
		'Today, plus a "You are here" block: the whole tree, where this item sits, and how to move.'
	],
	frame: [
		'Map + neighborhood',
		'The map, plus one line for each thing next to what you opened: who it is assigned to, what blocks it, what sits beside it.'
	],
	paths: [
		'Map + open-anything tools',
		'The map, and 4 tools that work on any id at any level and always say where a thing sits.'
	],
	scout: [
		'Add the picker',
		"Today, plus Jev's job done first: read the tree from where the chat is and hand over the records that matter."
	],
	map_scout: ['Map + picker', 'Both.'],
	paths_scout: ['All three', 'Map, open-anything tools and the picker together.']
};
const order = ['today', 'map', 'frame', 'paths', 'scout', 'map_scout', 'paths_scout'];
const row = (id) => summary.table.find((t) => t.arm === id);
const runsOf = (arm, sid) =>
	summary.runs.filter((r) => r.arm === arm && r.scenario === sid).sort((a, b) => a.rep - b.rep);

const data = {
	arms: order.map((id) => ({
		id,
		name: NAMES[id][0],
		blurb: NAMES[id][1],
		lookups: row(id).calls,
		read: row(id).readChars,
		sent: row(id).sentChars,
		zero: row(id).zeroLookups,
		n: row(id).n
	})),
	questions: SCENARIOS.map((s) => ({
		id: s.id,
		move: s.move,
		door: s.doorLabel,
		ask: s.ask,
		ideal: s.ideal,
		picker: scoutCache[s.id]
			? {
					opened: scoutCache[s.id].opened.map((o) => o.name),
					picks: scoutCache[s.id].picks.map((p) => `${p.kind}: ${p.title}`)
				}
			: null,
		arms: Object.fromEntries(
			order.map((id) => {
				const rs = runsOf(id, s.id);
				return [
					id,
					{
						mean: rs.reduce((n, r) => n + r.toolCalls, 0) / rs.length,
						read: Math.round(rs.reduce((n, r) => n + r.readChars, 0) / rs.length),
						trail: rs[0].calls
							.flat()
							.map((c) => c.replace(/([0-9a-f]{8})-[0-9a-f-]{27}/g, '$1…'))
					}
				];
			})
		)
	}))
};

const s07 = SCENARIOS.find((s) => s.id === 'S07');
const youAreHere = buildSections(w, s07.door, { map: true, neighbors: true }).sections.find(
	([t]) => t === 'You Are Here'
)[1];
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const shortIds = (t) => t.replace(/([0-9a-f]{8})-[0-9a-f-]{27}/g, '$1…');
const hereSample = esc(
	shortIds(
		youAreHere
			.split('\n')
			.filter(
				(l) =>
					!l.startsWith('How BuildOS nests') &&
					!l.startsWith('Everything (all') &&
					!l.startsWith('Every item has')
			)
			.join('\n')
			.replace('## You Are Here\n', '')
	)
);

const max = Math.max(...data.arms.map((a) => a.lookups));
const bars = data.arms
	.map(
		(a) =>
			`<div class="bar-row${a.id === 'today' ? ' is-today' : ''}"><div class="bar-name">${a.name}</div><div class="bar-track"><div class="bar-fill" style="width:${Math.max((a.lookups / max) * 100, 1.5)}%"></div><span class="bar-val">${a.lookups.toFixed(1)}</span></div><div class="bar-side">${Math.round(a.sent / 1000)}K<span> chars sent</span></div><div class="bar-side">${a.zero} of ${a.n}<span> needed none</span></div></div>`
	)
	.join('\n');
const heat = (v) => (v === 0 ? 'h0' : v <= 1 ? 'h1' : v <= 2 ? 'h2' : v <= 3.5 ? 'h3' : 'h4');
const grid = `<table class="grid"><thead><tr><th class="q">Question, and the move it needs</th>${data.arms.map((a) => `<th>${a.name}</th>`).join('')}</tr></thead><tbody>${data.questions
	.map(
		(q) =>
			`<tr><td class="q"><button type="button" class="qlink" data-q="${q.id}">${esc(q.move)}</button></td>${order.map((id) => `<td class="cell ${heat(q.arms[id].mean)}">${Number.isInteger(q.arms[id].mean) ? q.arms[id].mean : q.arms[id].mean.toFixed(1)}</td>`).join('')}</tr>`
	)
	.join('')}</tbody></table>`;

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Chat hierarchy test results</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Sans+Condensed:wght@600&display=swap" rel="stylesheet">
<style>
/* Layout idea: a lab notebook. One column of findings, wide evidence tables, ink on paper, one signal blue for "the proposal" and heat for effort. */
:root {
	--paper: #f6f7f5; --card: #ffffff; --ink: #14202b; --muted: #5a6875; --line: #d5dbd9; --accent: #1f5fbf; --accent-soft: #e2ecfb;
	--good: #1d7a55; --warn: #a2600c; --bad: #b3372c;
	--h0: #dff1e8; --h1: #eef4d8; --h2: #fbecc4; --h3: #f8d3b0; --h4: #f1b3a6;
	--display: 'IBM Plex Sans Condensed', 'Arial Narrow', sans-serif; --body: 'IBM Plex Sans', system-ui, sans-serif; --mono: 'IBM Plex Mono', ui-monospace, Menlo, monospace;
}
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {
	--paper: #11171c; --card: #19222a; --ink: #e6ecef; --muted: #98a6b1; --line: #2c3943; --accent: #7fb0f5; --accent-soft: #1c2f4a;
	--good: #5fc79b; --warn: #e0a54a; --bad: #ee8479;
	--h0: #173a2c; --h1: #2c3a1f; --h2: #4a3d16; --h3: #56331c; --h4: #5e2a24; color-scheme: dark; } }
:root[data-theme="dark"] {
	--paper: #11171c; --card: #19222a; --ink: #e6ecef; --muted: #98a6b1; --line: #2c3943; --accent: #7fb0f5; --accent-soft: #1c2f4a;
	--good: #5fc79b; --warn: #e0a54a; --bad: #ee8479;
	--h0: #173a2c; --h1: #2c3a1f; --h2: #4a3d16; --h3: #56331c; --h4: #5e2a24; color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 16px/1.55 var(--body); }
main { max-width: 1060px; margin: 0 auto; padding: 28px 20px 80px; display: flex; flex-direction: column; gap: 44px; }
h1 { font: 600 38px/1.08 var(--display); margin: 0; text-wrap: balance; letter-spacing: -0.01em; }
h2 { font: 600 25px/1.15 var(--display); margin: 0 0 4px; text-wrap: balance; }
h3 { font: 600 15px/1.3 var(--body); margin: 0; }
p { margin: 0; max-width: 68ch; }
.kicker { font: 500 12px/1 var(--mono); letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
.lede { font-size: 19px; line-height: 1.45; max-width: 60ch; }
.stack { display: flex; flex-direction: column; gap: 14px; }
.muted { color: var(--muted); } .small { font-size: 14px; }
code, .mono { font-family: var(--mono); font-size: 0.86em; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 6px; padding: 18px; }
.cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 14px; }
.verdict { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 14px; }
.verdict .card { border-top: 3px solid var(--accent); }
.big { font: 600 34px/1 var(--display); font-variant-numeric: tabular-nums; }
.bar-row { display: grid; grid-template-columns: 190px 1fr 120px 130px; gap: 12px; align-items: center; padding: 6px 0; border-top: 1px solid var(--line); }
.bar-row:first-child { border-top: 0; }
.bar-name { font-weight: 500; font-size: 15px; }
.bar-track { position: relative; height: 22px; background: color-mix(in srgb, var(--line) 45%, transparent); border-radius: 3px; }
.bar-fill { height: 100%; background: var(--accent); border-radius: 3px; }
.is-today .bar-fill { background: var(--muted); }
.bar-val { position: absolute; right: 8px; top: 0; line-height: 22px; font: 500 13px/22px var(--mono); }
.bar-side { font: 500 13px var(--mono); font-variant-numeric: tabular-nums; text-align: right; }
.bar-side span { color: var(--muted); font-family: var(--body); font-weight: 400; }
.mrow { display: grid; grid-template-columns: 200px 1fr 1fr 150px; gap: 12px; align-items: center; padding: 6px 0; border-top: 1px solid var(--line); }
.mrow.mhead { border-top: 0; padding-bottom: 0; }
.mrow.is-pick .bar-name { color: var(--accent); }
.bar-fill.calm { background: var(--good); } .bar-fill.lost { background: var(--warn); }
.scroll { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; font-size: 14px; }
th, td { padding: 7px 9px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
th { font: 500 12px/1.25 var(--body); color: var(--muted); }
.grid th:not(.q), .grid td.cell { text-align: center; width: 84px; font-variant-numeric: tabular-nums; }
.grid td.cell { font: 500 14px var(--mono); border-left: 2px solid var(--card); }
.h0 { background: var(--h0); } .h1 { background: var(--h1); } .h2 { background: var(--h2); } .h3 { background: var(--h3); } .h4 { background: var(--h4); }
.qlink { all: unset; cursor: pointer; color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
.qlink:focus-visible, button:focus-visible, select:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.tree { font: 14px/1.9 var(--mono); white-space: pre; overflow-x: auto; margin: 0; }
.tree b { font-weight: 500; color: var(--accent); }
.tag { align-self: flex-start; display: inline-block; font: 500 11px/1 var(--mono); padding: 4px 6px; border-radius: 3px; background: var(--accent-soft); color: var(--accent); white-space: nowrap; }
.tag.no { background: color-mix(in srgb, var(--bad) 16%, transparent); color: var(--bad); }
.tag.ok { background: color-mix(in srgb, var(--good) 16%, transparent); color: var(--good); }
.tag.part { background: color-mix(in srgb, var(--warn) 18%, transparent); color: var(--warn); }
.picker { display: flex; flex-wrap: wrap; gap: 8px; }
.picker button { font: 500 13px var(--body); padding: 7px 11px; border: 1px solid var(--line); background: var(--card); color: var(--ink); border-radius: 4px; cursor: pointer; }
.picker button[aria-pressed="true"] { background: var(--ink); color: var(--paper); border-color: var(--ink); }
.ask { font-size: 20px; line-height: 1.35; font-weight: 500; max-width: 56ch; }
.trails { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 12px; }
.trail { border: 1px solid var(--line); border-radius: 6px; padding: 12px 14px; background: var(--card); display: flex; flex-direction: column; gap: 6px; }
.trail header { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.trail ol { margin: 0; padding-left: 20px; font: 12.5px/1.5 var(--mono); overflow-wrap: anywhere; }
.trail .none { font-size: 14px; color: var(--good); font-weight: 500; }
.count { font: 600 22px/1 var(--display); font-variant-numeric: tabular-nums; }
pre.sample { margin: 0; font: 12.5px/1.55 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; background: var(--paper); border: 1px solid var(--line); border-radius: 4px; padding: 12px; }
.layers { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 0; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; background: var(--card); }
.layer { padding: 16px; border-right: 1px solid var(--line); display: flex; flex-direction: column; gap: 6px; }
.layer:last-child { border-right: 0; }
.layer .n { font: 600 13px var(--mono); color: var(--accent); }
.q-card { border-left: 3px solid var(--accent); }
.opt { display: grid; grid-template-columns: 22px 1fr; gap: 6px; font-size: 15px; }
.opt b { font-weight: 600; } .rec { color: var(--good); font-weight: 500; }
ul { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 6px; max-width: 70ch; }
@media (max-width: 720px) { .mrow { grid-template-columns: 1fr 1fr; } .mrow .bar-name, .mrow .bar-side { grid-column: 1 / -1; text-align: left; } h1 { font-size: 30px; } .bar-row { grid-template-columns: 1fr 1fr; } .bar-track { grid-column: 1 / -1; order: 3; } .layer { border-right: 0; border-bottom: 1px solid var(--line); } }
</style>
</head>
<body>
<main>

<header class="stack">
	<div class="kicker">Tasker 176 · tested 5 Dec 2026 · stand-in results below, real-model check right after</div>
	<h1>Teaching the AI the hierarchy helps a little. Walking it for the AI helps a lot.</h1>
	<p class="lede">I built a made-up BuildOS account (11 projects, three of them nested, a shared one, a brief, a calendar, people), asked 14 questions that each need a move up, down or sideways, and raced seven ways of giving the chat its bearings.</p>
	<div class="verdict">
		<div class="card stack"><div class="big">2.9 → 0.3</div><p class="small">Lookups the AI made per question, today against the best combination. Every approach got every answer, so the difference is effort, speed and cost.</p></div>
		<div class="card stack"><div class="big">11%</div><p class="small">What a map alone saved. Knowing the hierarchy is not the bottleneck. Having to walk it one lookup at a time is.</p></div>
		<div class="card stack"><div class="big">76%</div><p class="small">What the picker saved by itself. This is Jev's existing job, started from where the chat is and run at every chat button, not only in projects.</p></div>
	</div>
</header>

<section class="stack">
	<div class="kicker">Built 5 Dec · not committed, not deployed</div>
	<h2>What got built</h2>
	<div class="card scroll"><table>
		<thead><tr><th style="width:30%">Piece</th><th>What you get</th><th style="width:150px">State</th></tr></thead>
		<tbody>
		<tr><td>Open-anything tools</td><td>The AI can open any id in one step and see where it sits, and list "my overdue tasks under this project and its sub-projects" in one step. A project chat can search your other projects.</td><td><span class="tag part">built, switch off</span></td></tr>
		<tr><td>Carry belongs to the chat</td><td>"Is that blocked?" and "back to the book" work after a step sideways, in Everything chats too. Access is re-checked every message.</td><td><span class="tag ok">built</span></td></tr>
		<tr><td>Short "you are here" block</td><td>A chat on a task, doc, goal or event knows its goal, plan, folder and neighbors. In a shared project it knows which tasks are yours.</td><td><span class="tag ok">built</span></td></tr>
		<tr><td>Picker for calendar and brief chats</td><td>"Prep me for this call" and "why is this at the top?" no longer start from zero.</td><td><span class="tag ok">built</span></td></tr>
		<tr><td>Filing guard</td><td>Asking about your kitchen from inside the Book chat no longer files that exchange under the Book project.</td><td><span class="tag ok">built</span></td></tr>
		<tr><td>One address for chat buttons</td><td>Any page opens a chat about any item with one line. The calendar page has a chat button, and an event's side panel has "Chat about this event".</td><td><span class="tag ok">built</span></td></tr>
		<tr><td>Check per chat button</td><td>A test fails if a chat button loses its context again.</td><td><span class="tag ok">built</span></td></tr>
		</tbody></table></div>
	<p class="small muted">Checked: 1,066 tests, the whole-app type check, and a free live run of the new tools against the real database as the test account. Not checked: a real conversation with the AI using the new pieces. That needs a deploy and a paid live check. The picker and the carry are now on for every account.</p>
</section>

<section class="stack">
	<div class="kicker">Speed and cost</div>
	<h2>What it should do to speed and cost</h2>
	<p class="small muted">No before-and-after on live chats yet, because nothing is deployed. These are the test's measurements, your real chats from the last 21 days, and my guess.</p>
	<div class="cols">
		<div class="card stack"><h3>Measured in the test</h3><p class="small muted">Questions that reach outside what the chat was opened on.</p>
			<div class="scroll"><table>
			<thead><tr><th>Per answer</th><th>Before</th><th>After</th></tr></thead><tbody>
			<tr><td>Lookups</td><td class="mono">4.5</td><td class="mono"><b>1.4</b></td></tr>
			<tr><td>Times the AI is called</td><td class="mono">3.1</td><td class="mono"><b>1.9</b></td></tr>
			<tr><td>Seconds</td><td class="mono">6.8</td><td class="mono"><b>5.0</b></td></tr>
			<tr><td>Cost, picker included</td><td class="mono">$0.0019</td><td class="mono"><b>$0.0016</b></td></tr>
			<tr><td>Answered with no lookup</td><td class="mono">0 of 28</td><td class="mono"><b>10 of 28</b></td></tr>
			</tbody></table></div></div>
		<div class="card stack"><h3>Your real chats, last 21 days</h3><p class="small muted">269 messages, before any of this shipped.</p>
			<div class="scroll"><table>
			<thead><tr><th>Per message</th><th>Real number</th></tr></thead><tbody>
			<tr><td>Cost</td><td class="mono">$0.007 typical, $0.012 average</td></tr>
			<tr><td>Times the AI is called</td><td class="mono">2 typical, 3 average</td></tr>
			<tr><td>One AI call</td><td class="mono">about 2 seconds</td></tr>
			<tr><td>The picker</td><td class="mono">$0.0005, a quarter second</td></tr>
			<tr><td>Already had the picker</td><td class="mono">217 of 269</td></tr>
			<tr><td>All chat spend</td><td class="mono">$3.66</td></tr>
			</tbody></table></div></div>
	</div>
	<div class="cols">
		<div class="card stack"><span class="tag ok">Speed</span><h3>1 to 2 seconds off the hard questions</h3><p class="small">Each avoided AI call is about 2 seconds, and the test cut about one. Ordinary messages stay about the same.</p></div>
		<div class="card stack"><span class="tag part">Cost</span><h3>No real change to the bill</h3><p class="small">Maybe 5 to 10% cheaper overall. At $3.66 for three weeks, that is cents.</p></div>
		<div class="card stack"><span class="tag ok">Quality</span><h3>This is the larger change</h3><p class="small">Follow-ups keep the thread (46 of 46 right, against 43 of 46), and calendar and brief chats stop starting from zero.</p></div>
	</div>
	<p class="small muted">Why the real gain will be smaller than the test: the test only asked the hard questions, it replaced the old lookup tools where the build adds the new ones beside them, and real messages are about five times bigger. One more caveat: the paid test ran on the previous version of the chat model, not the one production uses now. The real answer is a free comparison of these same numbers a week or two after deploy.</p>
</section>

<section class="stack">
	<div class="kicker">Paid check, 5 Dec · the real chat model and real Jev · $0.99 spent</div>
	<h2>What held up on the real model, and what did not</h2>
	<p>Everything below this section was measured with stand-ins. This section is the same tests on deepseek/deepseek-v4-flash with Jev as the picker (about 540 runs). The plan holds. The gains are smaller, and two of my earlier calls were wrong.</p>
	<div class="cols">
		<div class="card scroll"><table>
			<thead><tr><th>Single questions</th><th>Lookups</th><th>Cost each</th><th>Seconds</th></tr></thead>
			<tbody>
			<tr><td>Today</td><td class="mono">4.5</td><td class="mono">$0.0019</td><td class="mono">6.8</td></tr>
			<tr><td>Add a map</td><td class="mono">5.1</td><td class="mono">$0.0022</td><td class="mono">8.8</td></tr>
			<tr><td>Map + neighborhood</td><td class="mono">4.1</td><td class="mono">$0.0019</td><td class="mono">7.2</td></tr>
			<tr><td>Map + open-anything tools</td><td class="mono">3.1</td><td class="mono">$0.0014</td><td class="mono">5.4</td></tr>
			<tr><td>Add the picker</td><td class="mono">2.2</td><td class="mono">$0.0015</td><td class="mono">5.9</td></tr>
			<tr><td>Map + picker</td><td class="mono">2.4</td><td class="mono">$0.0016</td><td class="mono">5.7</td></tr>
			<tr><td><b>All three</b></td><td class="mono"><b>1.4</b></td><td class="mono"><b>$0.0012</b></td><td class="mono"><b>5.0</b></td></tr>
			</tbody></table></div>
		<div class="card scroll"><table>
			<thead><tr><th>Conversations, per follow-up</th><th>Lookups</th><th>Right</th><th>Cost each</th></tr></thead>
			<tbody>
			<tr><td>Nothing carried</td><td class="mono">3.2</td><td class="mono">43 of 46</td><td class="mono">$0.0019</td></tr>
			<tr><td>Today's carry</td><td class="mono">2.4</td><td class="mono">44 of 46</td><td class="mono">$0.0016</td></tr>
			<tr><td><b>Carry belongs to the chat</b></td><td class="mono"><b>1.7</b></td><td class="mono"><b>46 of 46</b></td><td class="mono"><b>$0.0015</b></td></tr>
			<tr><td>Trail only</td><td class="mono">2.2</td><td class="mono">46 of 46</td><td class="mono">$0.0017</td></tr>
			<tr><td>Trail + picker decides</td><td class="mono">2.6</td><td class="mono">45 of 46</td><td class="mono">$0.0018</td></tr>
			</tbody></table></div>
	</div>
	<div class="cols">
		<div class="card stack"><span class="tag ok">Held</span><h3>All three together is the best version</h3><p class="small">About 70% fewer lookups, one fewer call of the AI and a quarter faster per answer. About 17% cheaper once the picker's own cost is counted (I first said 38%, which left that out). Every single-question answer was right in every version.</p></div>
		<div class="card stack"><span class="tag ok">Stronger than I said</span><h3>The open-anything tools are the steadiest win</h3><p class="small">A quarter cheaper with no picker at all, in every variant I tried. They are now first in the build, not last.</p></div>
		<div class="card stack"><span class="tag no">I was wrong</span><h3>The map saves nothing by itself</h3><p class="small">Long or short, it did not cut lookups on the real model, and one run with the long version wandered through every project (26 lookups). It stays, short, because the tools need the ids and "my tasks" needs the assignees. It is not where the saving comes from.</p></div>
		<div class="card stack"><span class="tag no">I was wrong</span><h3>"Let the picker decide what to carry" lost</h3><p class="small">Real Jev is noisier than my stand-in. It is good when the message names the thing and loaded ten unrelated records on 5 of 14 questions when it did not. Plain carry (the last two messages' records, in full, for the whole chat) was the only version with every answer right.</p></div>
	</div>
	<p class="small muted">Also tried and dropped: a stricter picker that loads only what it is sure about (no better), and a shorter frame (no better). Jev answered in 113 ms at the middle and 222 ms at the slow end, for about $0.0002 a call.</p>
</section>

<section class="stack">
	<div class="kicker">Result</div>
	<h2>Lookups per question, by approach</h2>
	<p class="muted small">Average over 14 questions, asked twice each. A lookup is one tool call. "Chars sent" is everything the AI was sent over the whole answer, since every extra lookup re-sends the prompt.</p>
	<div class="card">${bars}</div>
	<div class="cols">
		${data.arms.map((a) => `<div class="stack small"><h3>${a.name}</h3><p class="muted">${esc(a.blurb)}</p></div>`).join('')}
	</div>
</section>

<section class="stack">
	<div class="kicker">Evidence</div>
	<h2>Question by question</h2>
	<p class="muted small">Each cell is the number of lookups. Green is none. Tap a question to see the exact trail each approach took.</p>
	<div class="card scroll">${grid}</div>
	<div id="explorer" class="stack" style="scroll-margin-top:16px">
		<div class="picker" id="qpick" role="group" aria-label="Pick a question"></div>
		<div class="card stack">
			<div class="kicker" id="q-door"></div>
			<div class="ask" id="q-ask"></div>
			<p class="small muted" id="q-ideal"></p>
			<p class="small" id="q-picker"></p>
		</div>
		<div class="trails" id="q-trails"></div>
	</div>
</section>

<section class="stack">
	<div class="kicker">What the numbers say</div>
	<h2>There are three kinds of question, and each needs a different fix</h2>
	<div class="cols">
		<div class="card stack"><span class="tag">Find the thing</span><h3>"What did the parent budget say?" "Prep me for this call."</h3><p class="small">The answer is one or two records somewhere else in the tree. Today the AI searches, opens, searches again (4 to 6 lookups). The picker drops this to zero, because it reads the tree before the AI starts. 9 of the 14 questions are this kind.</p></div>
		<div class="card stack"><span class="tag">Is that everything?</span><h3>"What's overdue across the three sub-projects?" "What's on the wholesale calendar next week?"</h3><p class="small">A picker cannot prove nothing was missed, so the AI still checks, and it should. What helps here is one list tool that works at any level with filters (overdue, mine, this week). It took the sub-project question from 3 lookups to 2 and the person question from 5 to 1.5.</p></div>
		<div class="card stack"><span class="tag">Who am I here?</span><h3>"What's on my plate?" in a shared project</h3><p class="small">Today the AI cannot see who tasks are assigned to. In one of two runs it opened tasks one by one. In the other it listed your teammates' tasks as your week, with a note that it had not checked. With your assigned tasks loaded up front: zero lookups, right answer, both runs.</p></div>
	</div>
</section>

<section class="stack">
	<div class="kicker">The hierarchy as it exists</div>
	<h2>One tree, and three side doors into it</h2>
	<div class="cols">
		<div class="card"><pre class="tree"><b>Everything</b>            all you can open
├─ <b>Workspace</b>          loose notes and tasks
├─ <b>Project</b>
│  ├─ <b>Sub-project</b>     one level deep
│  ├─ Goal
│  │  └─ Milestone
│  │     └─ Plan
│  │        └─ Task
│  ├─ Folder → Document
│  ├─ Event            points at a task
│  └─ Members, assignees
│
side doors (they point into the tree):
├─ <b>Calendar</b>           Everything, by time
├─ <b>Brief</b>              Everything, on one day
└─ <b>Person or org</b>      Everything, by who</pre></div>
		<div class="stack">
			<p>Every item has exactly one home project. So a chat's place can be worked out from the one thing it was opened on. Today it is stored four different ways instead.</p>
			<div class="card scroll"><table>
				<thead><tr><th>Chat button on</th><th>What it sends today</th><th>One address</th></tr></thead>
				<tbody>
				<tr><td>Workspace</td><td>chat kind "global"</td><td class="mono">everything</td></tr>
				<tr><td>A project</td><td>chat kind + project id</td><td class="mono">project</td></tr>
				<tr><td>A task, doc, goal</td><td>project chat + a separate "focus" field</td><td class="mono">task / doc / goal</td></tr>
				<tr><td>The brief</td><td>its own chat kind + brief id</td><td class="mono">brief</td></tr>
				<tr><td>A calendar event</td><td>three different things, depending on what the event links to</td><td class="mono">event</td></tr>
				<tr><td>A person</td><td>an Everything chat + a third field, added after your message</td><td class="mono">person</td></tr>
				<tr><td>A person, from a project's People tab</td><td>same, and the project is lost</td><td class="mono">person, seen from project</td></tr>
				<tr><td>A folder, a file, an org</td><td><span class="tag no">no way to say it</span></td><td class="mono">folder / file / org</td></tr>
				</tbody></table></div>
		</div>
	</div>
</section>

<section class="stack">
	<div class="kicker">What I found in the code</div>
	<h2>Why going up and sideways is hard today</h2>
	<div class="card scroll"><table>
		<thead><tr><th style="width:36%">Gap</th><th>What it means for someone chatting</th><th style="width:110px"></th></tr></thead>
		<tbody>
		<tr><td>No lookup answers "where does this sit?"</td><td>Given a task, the AI cannot get its goal, milestone and project in one step. Task lists leave out the parent and the assignee. Document lists leave out the folder.</td><td><span class="tag no">missing</span></td></tr>
		<tr><td>No lookup takes "an id, whatever it is"</td><td>The AI must already know a thing is a task to open it. The outside connector has such a tool. The in-app chat does not.</td><td><span class="tag no">missing</span></td></tr>
		<tr><td>The tools that move are not guaranteed to be there</td><td>Jev trims the tool list per message (about 88K characters down to 21K). Nothing keeps a core set for moving around, so a move depends on a guess made before the AI has read anything.</td><td><span class="tag part">fragile</span></td></tr>
		<tr><td>A project chat cannot search across projects</td><td>That search exists only in Everything chat. Since yesterday a project chat gets your other projects by name, which is the only bridge.</td><td><span class="tag part">partly</span></td></tr>
		<tr><td>The picker never runs for brief or calendar chats</td><td>It runs in project and Everything chats, for allowlisted accounts. From inside a project it sees that project and its direct parent. It never sees sub-projects, siblings, folders, the goal-to-task links, events or people.</td><td><span class="tag part">partly</span></td></tr>
		<tr><td>A brief chat is given no project list at all</td><td>It gets the brief text and links, and nothing about where those items sit.</td><td><span class="tag no">missing</span></td></tr>
		<tr><td>What carries between messages is per project</td><td>The list of "things we are talking about" is thrown away when the chat's project changes, and does not exist in Everything chat.</td><td><span class="tag part">partly</span></td></tr>
		<tr><td>"Tools are 88% of every message"</td><td>True only before trimming. After Jev trims, tools are roughly half. Folding the lookup tools together is worth doing for clarity, not for cost.</td><td><span class="tag ok">corrected</span></td></tr>
		</tbody></table></div>
</section>

<section class="stack">
	<div class="kicker">Recommendation</div>
	<h2>One address, and three layers built from it</h2>
	<p>Your framing was that the AI needs to understand the hierarchy so it can search well. The test says something slightly different: the system should understand the hierarchy, and do most of the walking before the AI speaks. The AI gets a small map and one set of tools that behave the same at every level, for the times the walk was not enough.</p>
	<div class="layers">
		<div class="layer"><span class="n">0 · the address</span><h3>The one thing the chat was opened on</h3><p class="small muted">A kind and an id, or nothing for Everything. The server works out the home project and the parents. Replaces the chat kind, the focus field, the person field and the event id.</p></div>
		<div class="layer"><span class="n">1 · the frame</span><h3>You are here</h3><p class="small muted">Fixed, no AI involved, the same shape at every button: where this sits, what is beside it, who you are here, what is assigned to you. About 500 tokens.</p></div>
		<div class="layer"><span class="n">2 · the picker</span><h3>Jev walks first</h3><p class="small muted">Per message. Told where the chat is, it looks up, sideways and down, and hands over the records. Runs at every button. About 900 tokens and a tenth of a cent.</p></div>
		<div class="layer"><span class="n">3 · reach tools</span><h3>Open, list, find, calendar</h3><p class="small muted">Four tools that take any id and any level, always say where a thing sits, and are never trimmed away. They replace about 25 separate lookup tools.</p></div>
	</div>
	<div class="cols">
		<div class="stack"><h3>What the frame looks like</h3><p class="small muted">Real output from the test, for a chat opened on a document. With this alone, "which milestone is this chapter part of, and what else is not done?" needed no lookups.</p><pre class="sample">${hereSample}</pre></div>
		<div class="stack">
			<h3>The rules that fall out of it</h3>
			<ul class="small">
				<li><b>Reading never moves the chat.</b> The chat keeps its home. In the test every cross-project question was answered by reaching. Moving stays a button you press.</li>
				<li><b>Calendar, brief and person are not separate chat kinds.</b> They are Everything, entered through one item. The same picker code ran for all of them in the test.</li>
				<li><b>Words are filed by where they were worked, not where the chat lives.</b> The picker already scores which project a message is about. Everything chat uses that score to file what it learns. Use the same score in every chat, and skip a message that was about a different project.</li>
				<li><b>"The things we are talking about" belongs to the chat, not to a project.</b> Each carried item keeps its own home project, so it survives a move sideways.</li>
				<li><b>A new chat button becomes one line.</b> Folders, files, orgs, events: send the kind and the id. No new chat kind, no new loader.</li>
			</ul>
		</div>
	</div>
</section>


<section class="stack">
	<div class="kicker">Added 5 Dec, second test · conversations, not single questions</div>
	<h2>What should a chat bring forward from earlier messages?</h2>
	<p>I ran 5 scripted conversations (4 to 6 messages each) on top of the lean plan, twice, with five ways of carrying things forward. Follow-ups like "is that blocked by anything?" only make sense if the chat still knows what "that" is.</p>
	<div class="card stack">
		<div class="mrow mhead"><div></div><div class="small muted">Picker follows the thread</div><div class="small muted">Picker loses the thread</div><div></div></div>
		${multiBars}
		<p class="small muted">Lookups per follow-up message (36 follow-ups per row). "Loses the thread" is the bad case: the picker understands only the newest message. Real Jev is given the last six messages, and how well it uses them is the thing the stand-in cannot tell us.</p>
	</div>
	<div class="cols">
		${CARRY.map(([, name, blurb]) => `<div class="stack small"><h3>${name}</h3><p class="muted">${esc(blurb)}</p></div>`).join('')}
	</div>
	<div class="cols">
		<div class="card stack"><span class="tag ok">Good news</span><h3>The single-question result holds in conversations</h3><p class="small">When the picker follows the thread, follow-ups need about half a lookup each, even with nothing carried. It re-finds what matters every message.</p></div>
		<div class="card stack"><span class="tag part">The weak spot</span><h3>When the picker misses, it also loads the wrong things</h3><p class="small">In a Book chat, after asking about the kitchen cabinets: "Is that blocked by anything?" The picker looked in the Book project and handed over seven book records. With nothing carried the AI made 4 lookups to find the cabinet task again. With a trail it made 1. With the task carried in full it made 0.</p></div>
		<div class="card stack"><span class="tag no">Today's carry</span><h3>It is tied to one project, so it barely helped</h3><p class="small">It exists only in project chats, only for that project's records, and only where the picker is switched on. The moment a conversation steps sideways, or starts from the brief, the calendar or Everything, there is nothing to carry.</p></div>
	</div>
	<div class="cols">
		<div class="stack"><h3>What a trail looks like</h3><p class="small muted">One line per thing touched. About 275 tokens after several messages. It is a list of pointers, so nothing goes stale: the text is read fresh when it is needed.</p><pre class="sample">Touched earlier in this chat (one line each, not loaded):
- task "Cabinet install" · Kitchen Renovation › Working kitchen by Jan 15 › Cabinets in
- task "Countertop template sign-off" · Kitchen Renovation › Working kitchen by Jan 15
- milestone "Part II to editor" · Book: The Quiet Ledger › Full manuscript to the editor
- task "Revise Chapter 6" · Book: The Quiet Ledger › ... › Part II to editor
- task "Draft Chapter 8" · Book: The Quiet Ledger › ... › Part II to editor</pre></div>
		<div class="stack"><h3>What this changes in the plan</h3>
			<ul class="small">
				<li><b>Carry-over moves into the lean build, and changes shape.</b> It belongs to the chat, not to a project. It covers every chat button and every kind of item, events included.</li>
				<li><b>It is plain carry.</b> The records used in the last two messages come back in full, and older ones stay as a one-line trail. On the stand-in the "picker decides" version looked best. On the real model plain carry won, so that is what gets built (see the paid check at the top).</li>
				<li><b>Nothing else moves.</b> The address, the frame, the picker at every button and the reach tools stay as they were.</li>
			</ul>
			<p class="small muted">Honest limit: the gap between "trail + picker decides" and "carry belongs to the chat" is inside the run-to-run wobble. Both clearly beat today's carry and nothing. On pure "that" follow-ups, full carry did slightly better.</p>
		</div>
	</div>
</section>

<section class="stack">
	<div class="kicker">Build order</div>
	<h2>Lean or ambitious</h2>
	<div class="cols">
		<div class="card stack"><span class="tag">Lean · about a week and a half</span><h3>Frame, picker and trail, no new tools</h3>
			<ul class="small">
				<li><b>One "where does this sit" lookup</b> for any id. You get: nothing visible yet, everything below stands on it.</li>
				<li><b>The frame at every button.</b> You get: a chat on a task, doc, event, brief item or person already knows its project, goal and neighbors, and "my tasks" is right in a shared project.</li>
				<li><b>The picker told where the chat is, and switched on for brief, calendar and person chats.</b> You get: "prep me for this call" and "why is this at the top of my brief" answered in one step.</li>
				<li><b>Carry that belongs to the chat</b> (the last two messages' records in full, older ones as a one-line trail, any project, any button). You get: "is that blocked?" and "back to the book" work without starting over.</li>
				<li><b>A free check per button</b> that fails if a level loses its frame. You get: no more three-month silent breaks.</li>
			</ul>
			<p class="small muted">In the test this is "Map + picker": 0.4 lookups per question against 2.9.</p></div>
		<div class="card stack"><span class="tag">Ambitious · two to three weeks more</span><h3>The single address and the reach tools</h3>
			<ul class="small">
				<li><b>One address end to end</b> (web, iPhone, saved chat, cache). You get: chat buttons on folders, files, orgs and the calendar page for one line each.</li>
				<li><b>Four reach tools, always present.</b> You get: "what's overdue across all of Harbor" and "what do I owe Priya" in one step, and a chat that can always move.</li>
				<li><b>Filing by where each message was worked.</b> You get: safe roaming in and out of shared projects.</li>
			</ul>
			<p class="small muted">In the test this is "All three": 0.3 lookups, and about 70% less text sent per answer.</p></div>
	</div>
</section>

<section class="stack">
	<div class="kicker">Cost</div>
	<h2>What each level sends, before and after</h2>
	<div class="card scroll"><table>
		<thead><tr><th>Chat opened on</th><th>Today, context</th><th>With the frame</th><th>With the picker too</th></tr></thead>
		<tbody>
		<tr><td>Everything</td><td class="mono">3,830 tok</td><td class="mono">+520</td><td class="mono">+870</td></tr>
		<tr><td>One project</td><td class="mono">3,560</td><td class="mono">+270 (replaces the flat project list)</td><td class="mono">+870</td></tr>
		<tr><td>One task or doc</td><td class="mono">3,650</td><td class="mono">+540</td><td class="mono">+870</td></tr>
		<tr><td>Brief</td><td class="mono">4,140</td><td class="mono">+1,390 (it has no project list today, and gets four items' surroundings)</td><td class="mono">+870</td></tr>
		<tr><td>Calendar</td><td class="mono">3,280</td><td class="mono">+790</td><td class="mono">+870</td></tr>
		<tr><td>Person</td><td class="mono">4,820</td><td class="mono">+930</td><td class="mono">+870</td></tr>
		</tbody></table></div>
	<p class="small muted">"Today" is the real prompt from the free harness on the test account, 5 Dec. Add about 5,200 tokens of tools after Jev trims them. The additions are averages from the test. The picker also costs one Jev call, measured at $0.0008 to $0.0015.</p>
	<p>Each message gets about 15% bigger, and needs far fewer passes. Using the test's pass counts with production prompt sizes, a whole answer goes from roughly 34,000 tokens sent to roughly 15,000. That is an estimate until it runs on the real model.</p>
</section>

<section class="stack">
	<div class="kicker">The separate problem</div>
	<h2>Shared projects</h2>
	<div class="cols">
		<div class="card stack"><span class="tag ok">Mostly handled</span><h3>Who can do what</h3><p class="small">Yesterday's fixes tell the chat your role, refuse edits for view-only members and stop your words leaking into shared documents. The picker and the reach tools read with your own access, so they cannot show you a project you cannot open. The one gap this design closes: assignees are loaded, so "mine" is right.</p></div>
		<div class="card stack"><span class="tag part">Still open, and separate</span><h3>Who knows what</h3><p class="small">Nothing durable records what each person has seen. It does not block any of this. The smallest honest version is one line in the frame: "new here since you last opened it, and who did it", from the change log that already exists. Anything per item is a history of who looked at what, and should wait for a real team asking.</p></div>
	</div>
</section>

<section class="stack">
	<div class="kicker">Your call</div>
	<h2>Four questions</h2>
	<div class="cols">
		<div class="card q-card stack"><h3>1. Lean or ambitious?</h3>
			<div class="opt"><b>a</b><span><span class="rec">Recommended.</span> Lean first. It gets most of the gain in a week and nothing in it is thrown away by the ambitious version.</span></div>
			<div class="opt"><b>b</b><span>Go straight to the single address and reach tools.</span></div></div>
		<div class="card q-card stack"><h3>2. Spend $1 to $2 to rerun this on the real chat model and real Jev?</h3>
			<div class="opt"><b>a</b><span><span class="rec">Recommended.</span> Yes. The 14 single questions and the 5 conversations, on deepseek/deepseek-v4-flash with Jev as the picker. About 430 short runs, still about $1 to $2. I used a small Claude model as a stand-in, which is stronger than the production model, so today's numbers are likely kinder to "Today" than reality.</span></div>
			<div class="opt"><b>b</b><span>No. Build lean on the stand-in results.</span></div></div>
		<div class="card q-card stack"><h3>3. Should the picker run for everyone?</h3>
			<div class="opt"><b>a</b><span><span class="rec">Recommended, after question 2.</span> Yes. It is on only for listed accounts today. It adds about a tenth of a cent per message and removes most lookups.</span></div>
			<div class="opt"><b>b</b><span>Keep it to listed accounts until the real-model run is in.</span></div></div>
		<div class="card q-card stack"><h3>4. Can the chat ever move itself?</h3>
			<div class="opt"><b>a</b><span><span class="rec">Recommended.</span> No. It reaches anywhere, and its home changes only when you press "Continue in this project". Simple, and safe for shared projects.</span></div>
			<div class="opt"><b>b</b><span>Yes, after two messages in a row about another project, it offers to move.</span></div></div>
	</div>
</section>

<section class="stack">
	<div class="kicker">Read this before trusting the numbers</div>
	<h2>Limits of the test</h2>
	<ul class="small">
		<li><b>Stand-in models.</b> A small Claude model played the chat AI and also played Jev. The production chat model is weaker, and Jev's measured accuracy is lower than the stand-in's (right project 96% of the time, right records 72%, in Everything chats). Expect smaller gains from the picker and more wrong answers from "Today" on the real ones.</li>
		<li><b>Every approach got every answer.</b> So this measured effort, not accuracy. One "correct" answer was wrong on reading: the shared-project run that listed teammates' tasks.</li>
		<li><b>One lookup at a time.</b> The stand-in never batched lookups. Production runs up to four at once, which narrows the gap on the fan-out questions and not on the chains.</li>
		<li><b>A made-up account.</b> 337 tasks and 133 documents, sized like an active account. The conversation test is 5 scripted chats run twice, so small differences between its rows are noise.</li>
		<li><b>Tool results are my reading of the real ones.</b> Lookup names and what they return about the hierarchy follow the code as of 5 Dec. Search is simpler than the real search.</li>
	</ul>
</section>

</main>
<script>
const DATA = ${JSON.stringify(data)};
const pick = document.getElementById('qpick');
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
function show(id, scroll) {
	const q = DATA.questions.find((x) => x.id === id);
	for (const b of pick.children) b.setAttribute('aria-pressed', String(b.dataset.q === id));
	document.getElementById('q-door').textContent = q.door;
	document.getElementById('q-ask').textContent = '"' + q.ask + '"';
	document.getElementById('q-ideal').textContent = 'The answer: ' + q.ideal;
	document.getElementById('q-picker').textContent = q.picker ? 'The picker looked inside ' + (q.picker.opened.join(', ') || 'nothing') + ' and handed over: ' + (q.picker.picks.join('; ') || 'nothing') + '.' : '';
	const box = document.getElementById('q-trails');
	box.replaceChildren();
	for (const a of DATA.arms) {
		const t = q.arms[a.id];
		const card = el('div', 'trail');
		const head = el('header');
		head.append(el('h3', null, a.name), el('span', 'count', String(t.trail.length)));
		card.append(head);
		if (t.trail.length === 0) card.append(el('div', 'none', 'Answered from what was loaded.'));
		else { const ol = el('ol'); for (const step of t.trail) ol.append(el('li', null, step)); card.append(ol); }
		card.append(el('div', 'small muted', t.read ? 'Read about ' + t.read.toLocaleString() + ' characters of results (average of both runs).' : 'Read nothing extra.'));
		box.append(card);
	}
	if (scroll) document.getElementById('explorer').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
}
for (const q of DATA.questions) { const b = el('button', null, q.move); b.type = 'button'; b.dataset.q = q.id; b.addEventListener('click', () => show(q.id, false)); pick.append(b); }
for (const link of document.querySelectorAll('.qlink')) link.addEventListener('click', () => show(link.dataset.q, true));
show('S05', false);
</script>
</body>
</html>`;
writeFileSync(here('./index.html'), html);
console.log('wrote', html.length, 'chars');
