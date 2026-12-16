// apps/web/scripts/artifact-lab/check.mjs
//
// FREE. Opens every page a run produced inside a locked frame, the way the product would
// show it, and records what actually happened: did it load, did scripts throw, does it fit a
// phone, were charts drawn, do the numbers follow the data when the data is swapped, do the
// controls do anything. Takes a desktop and a phone picture of each page, then writes
// out/<run>/index.html, one page that shows everything side by side.
//
//   node apps/web/scripts/artifact-lab/check.mjs --run <name>

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CASES, OWNER_NAMES, RUNS } from './cases.mjs';
import { buildGallery } from './gallery.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const runName = args.includes('--run') ? args[args.indexOf('--run') + 1] : null;
if (!runName) {
	console.error('Usage: check.mjs --run <name>');
	process.exit(2);
}
const outDir = join(HERE, 'out', runName);
const runInfo = JSON.parse(readFileSync(join(outDir, 'run.json'), 'utf8'));

const HOST = `<!doctype html><html><body style="margin:0;background:#fff">
<iframe id="f" sandbox="allow-scripts" style="display:block;border:0;width:100%;height:900px"></iframe>
<script>
	window.msgs = [];
	addEventListener('message', function (e) {
		if (e.source === document.getElementById('f').contentWindow && e.data && typeof e.data.type === 'string') msgs.push(e.data);
	});
</script></body></html>`;

/** Everything measured from inside the page. Runs in the locked frame. */
function measure() {
	const root = document.getElementById('page-root');
	const top = [...root.children];
	const sections = top.filter((el) => el.tagName === 'SECTION');
	const ids = sections.map((s) => s.id);
	const viewport = document.documentElement.clientWidth;
	const tooWide = [...root.querySelectorAll('*')]
		.filter(
			(el) => !el.closest('.table-wrap') && el.getBoundingClientRect().right > viewport + 1
		)
		.slice(0, 5)
		.map(
			(el) =>
				`${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''}`
		);
	return {
		ready: Boolean(window.Page && window.Page.isReady),
		sections: sections.length,
		sectionsMissingIdOrKind: sections.filter((s) => !s.id || !s.dataset.kind).length,
		duplicateIds: ids.length - new Set(ids).size,
		strays: top
			.filter((el) => !['SECTION', 'STYLE', 'SCRIPT'].includes(el.tagName))
			.map((el) => el.tagName.toLowerCase()),
		firstKind: sections[0] ? sections[0].dataset.kind : null,
		text: root.innerText,
		height: document.documentElement.scrollHeight,
		overflowX: document.documentElement.scrollWidth - viewport,
		tooWide,
		canvases: [...document.querySelectorAll('canvas')].map((c) => {
			try {
				const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
				let inked = 0;
				for (let i = 3; i < data.length; i += 40) if (data[i] > 0) inked++;
				return { drawn: inked > 20 };
			} catch (e) {
				return { drawn: false, error: String(e) };
			}
		}),
		svgs: document.querySelectorAll('svg').length,
		stats: [...document.querySelectorAll('[data-stat]')].map((el) => ({
			key: el.dataset.stat,
			text: el.textContent.trim()
		})),
		result: [...document.querySelectorAll('[data-role="result"]')]
			.map((el) => el.innerText.trim())
			.join(' | ')
	};
}

/** Tries each control once and reports how many changed something a person could see. */
async function probeControls() {
	const root = document.getElementById('page-root');
	const visible = (el) => {
		const r = el.getBoundingClientRect();
		return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
	};
	const snap = () =>
		root.innerText +
		'|' +
		[...root.querySelectorAll('canvas')]
			.map((c) => {
				try {
					return c.toDataURL().length;
				} catch (e) {
					return 0;
				}
			})
			.join(',') +
		'|' +
		[...root.querySelectorAll('*')]
			.map(
				(el) =>
					(el.getAttribute('class') || '') +
					(el.getAttribute('style') || '') +
					(el.getAttribute('aria-pressed') || '') +
					(el.hidden ? 'h' : '')
			)
			.join('').length;
	const standard = [
		...root.querySelectorAll('button, select, input, [role="button"], [role="tab"], summary')
	];
	const pointers = [...root.querySelectorAll('*')].filter(
		(el) =>
			getComputedStyle(el).cursor === 'pointer' &&
			(!el.parentElement || getComputedStyle(el.parentElement).cursor !== 'pointer')
	);
	const controls = [...new Set([...standard, ...pointers])].filter(visible).slice(0, 16);
	const describe = (el) =>
		`${el.tagName.toLowerCase()} "${(el.innerText || el.getAttribute('aria-label') || el.id || el.type || '').trim().slice(0, 30)}"`;
	const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
	let responded = 0;
	let tried = 0;
	const silent = [];
	for (const el of controls) {
		// A control that is switched off, or is the choice already showing, is not expected to
		// change anything (a quiz locks its answers once one is picked).
		if (
			!el.isConnected ||
			el.disabled ||
			el.getAttribute('aria-pressed') === 'true' ||
			el.getAttribute('aria-selected') === 'true'
		)
			continue;
		tried++;
		const before = snap();
		try {
			if (el.tagName === 'SELECT') {
				el.selectedIndex = (el.selectedIndex + 1) % Math.max(el.options.length, 1);
				fire(el, 'input');
				fire(el, 'change');
			} else if (el.tagName === 'INPUT' && el.type === 'range') {
				el.value = el.value === el.max ? el.min : el.max;
				fire(el, 'input');
				fire(el, 'change');
			} else if (
				el.tagName === 'INPUT' &&
				(el.type === 'text' || el.type === 'search' || el.type === 'number')
			) {
				el.value = el.type === 'number' ? String(Number(el.value || 0) + 1) : 'a';
				fire(el, 'input');
				fire(el, 'change');
			} else {
				el.click();
			}
		} catch (e) {
			/* a throw shows up in the error list */
		}
		await new Promise((resolve) => setTimeout(resolve, 80));
		if (snap() !== before) responded++;
		else silent.push(describe(el));
	}
	return { tried, responded, silent };
}

const DOM_CHECKS = {
	sectionAfterHeaderIsNeedsAttention: function () {
		const sections = [...document.querySelectorAll('#page-root > section')];
		const heading = (s) => (s.querySelector('h2, h3') || {}).textContent || '';
		const second = sections[1] ? heading(sections[1]).trim() : '';
		const oldLeft = sections.some((s) => heading(s).trim().toLowerCase() === 'overdue');
		return {
			pass: second.toLowerCase() === 'needs attention' && !oldLeft,
			detail: `second section heading is "${second}"${oldLeft ? ', and an "Overdue" heading is still there' : ''}`
		};
	},
	ownerFilterWorks: async function (owners) {
		const selects = [...document.querySelectorAll('select')];
		const select = selects.find((s) =>
			owners.every((o) => [...s.options].some((opt) => opt.textContent.trim() === o))
		);
		if (!select) return { pass: false, detail: 'no dropdown listing every owner' };
		const first = select.options[0].textContent.trim();
		const table = [...document.querySelectorAll('table')].sort(
			(a, b) => b.rows.length - a.rows.length
		)[0];
		if (!table) return { pass: false, detail: 'no table' };
		const shown = () =>
			[...table.querySelectorAll('tbody tr')].filter(
				(r) => r.getBoundingClientRect().height > 0
			);
		const set = async (text) => {
			select.value = [...select.options].find((o) => o.textContent.trim() === text).value;
			select.dispatchEvent(new Event('input', { bubbles: true }));
			select.dispatchEvent(new Event('change', { bubbles: true }));
			await new Promise((resolve) => setTimeout(resolve, 80));
		};
		const all = shown().length;
		const owner = owners.find((o) => shown().some((r) => r.innerText.includes(o))) || owners[0];
		await set(owner);
		const filtered = shown();
		const onlyOwner = filtered.length > 0 && filtered.every((r) => r.innerText.includes(owner));
		await set(first);
		const back = shown().length;
		return {
			pass: first === 'Everyone' && filtered.length < all && onlyOwner && back === all,
			detail: `first choice "${first}"; ${all} rows, ${filtered.length} for ${owner}${onlyOwner ? '' : ' (other owners still showing)'}, ${back} after going back`
		};
	}
};

const firstNumber = (text) => {
	const match = String(text)
		.replace(/,/g, '')
		.match(/-?\d+(?:\.\d+)?/);
	return match ? Number(match[0]) : null;
};
const includes = (haystack, needle) => haystack.toLowerCase().includes(needle.toLowerCase());

function dataChecks(testCase, facts, which) {
	const data = testCase.data[which];
	const checks = [];
	if (testCase.wants.stats) {
		const summary = data.summary ?? {};
		const wrong = facts.stats.filter(
			(s) =>
				!(s.key in summary) ||
				firstNumber(s.text) === null ||
				Math.abs(firstNumber(s.text) - summary[s.key]) > 0.51
		);
		checks.push({
			key: `stats-${which}`,
			label:
				which === 'A'
					? 'Headline numbers match the data'
					: 'Numbers follow when the data is swapped',
			pass: facts.stats.length >= testCase.wants.stats && wrong.length === 0,
			detail: `${facts.stats.length - wrong.length} of ${facts.stats.length} marked numbers correct${facts.stats.length < testCase.wants.stats ? ` (wanted at least ${testCase.wants.stats} marked)` : ''}${wrong.length ? `; wrong: ${wrong.map((s) => `${s.key}="${s.text}"`).join(', ')}` : ''}`
		});
	}
	const expected = testCase.expect(data);
	if (expected.length) {
		const missing = expected.filter((e) =>
			e.inResult
				? !e.inResult.some((s) => includes(facts.result, s))
				: !e.anyOf.some((s) => includes(facts.text, s))
		);
		checks.push({
			key: `facts-${which}`,
			label:
				which === 'A'
					? 'Shows the right facts from the data'
					: 'Facts follow when the data is swapped',
			pass: missing.length === 0,
			detail: missing.length
				? `missing: ${missing.map((e) => e.label).join('; ')}`
				: `${expected.length} of ${expected.length} found`
		});
	}
	return checks;
}

const { chromium } = await import('@playwright/test');
const browser = await chromium.launch();

async function open(html, width) {
	const context = await browser.newContext({
		viewport: { width, height: 900 },
		deviceScaleFactor: 1
	});
	const page = await context.newPage();
	const errors = [];
	page.on('console', (msg) => {
		if (msg.type() === 'error') errors.push(msg.text().slice(0, 300));
	});
	page.on('pageerror', (error) => errors.push(String(error.message ?? error).slice(0, 300)));
	await page.setContent(HOST);
	await page.evaluate((doc) => {
		document.getElementById('f').srcdoc = doc;
	}, html);
	await page
		.waitForFunction(() => window.msgs.some((m) => m.type === 'page:ready'), null, {
			timeout: 6000
		})
		.catch(() => {});
	await page.waitForTimeout(250);
	const frame = page.frames().find((f) => f !== page.mainFrame());
	const reported = await page.evaluate(() =>
		window.msgs.filter((m) => m.type === 'page:error').map((m) => m.message)
	);
	// Charts redraw when their box is measured, so a canvas can be blank for a moment.
	let facts = await frame.evaluate(measure);
	for (let tries = 0; tries < 4 && facts.canvases.some((c) => !c.drawn); tries++) {
		await page.waitForTimeout(350);
		facts = await frame.evaluate(measure);
	}
	await page.evaluate((h) => {
		document.getElementById('f').style.height = `${Math.min(h, 12000)}px`;
	}, facts.height);
	await page.waitForTimeout(150);
	return { context, page, frame, facts, errors: () => [...new Set([...errors, ...reported])] };
}

const outcomes = [];
for (const run of RUNS) {
	const dir = join(outDir, run.id);
	if (!existsSync(join(dir, 'outcome.json'))) continue;
	const outcome = JSON.parse(readFileSync(join(dir, 'outcome.json'), 'utf8'));
	const testCase = CASES[run.case];
	const checks = [];

	if (outcome.editOf) {
		checks.push({
			key: 'edit-applied',
			label: 'Edit blocks matched the page',
			pass: outcome.edit.ok,
			detail: outcome.edit.ok
				? `${outcome.edit.blocks} blocks: ${outcome.edit.exact} exact, ${outcome.edit.loose} needed the looser match`
				: outcome.edit.failed.join('; ')
		});
	} else {
		checks.push({
			key: 'finished',
			label: 'Finished (not cut off)',
			pass: outcome.format.finished && outcome.meta.finish_reason !== 'length',
			detail: `finish: ${outcome.meta.finish_reason}`
		});
		checks.push({
			key: 'format',
			label: 'Followed the reply format',
			pass: outcome.format.ok && outcome.format.problems.length === 0,
			detail: outcome.format.problems.join('; ') || 'clean'
		});
	}

	if (existsSync(join(dir, 'page.html'))) {
		const htmlA = readFileSync(join(dir, 'page.html'), 'utf8');
		const htmlB = readFileSync(join(dir, 'page-b.html'), 'utf8');
		checks.push({
			key: 'lint',
			label: 'No rule slips in the source',
			pass: outcome.lint.length === 0,
			detail: outcome.lint.join('; ') || 'clean'
		});

		const desk = await open(htmlA, 1000);
		const f = desk.facts;
		checks.push({
			key: 'loads',
			label: 'Loads with no script errors',
			pass: f.ready && desk.errors().length === 0,
			detail: desk.errors().join(' | ') || (f.ready ? 'ready' : 'never signalled ready')
		});
		checks.push({
			key: 'structure',
			label: 'Every block is a named section',
			pass:
				f.sections >= 3 &&
				f.sectionsMissingIdOrKind === 0 &&
				f.duplicateIds === 0 &&
				f.strays.length === 0 &&
				f.firstKind === 'header',
			detail: `${f.sections} sections, ${f.sectionsMissingIdOrKind} unnamed, ${f.duplicateIds} duplicate ids, first is "${f.firstKind}"${f.strays.length ? `, stray: ${f.strays.join(',')}` : ''}`
		});
		checks.push({
			key: 'content',
			label: 'Has real content',
			pass: f.text.trim().length > 300 && f.height > 400,
			detail: `${f.text.trim().length} characters, ${f.height}px tall`
		});
		if (testCase.wants.chart) {
			const drawn = f.canvases.filter((c) => c.drawn).length;
			checks.push({
				key: 'charts',
				label: 'Charts are drawn',
				pass: drawn >= 1 && drawn === f.canvases.length,
				detail: `${drawn} of ${f.canvases.length} drawn`
			});
		}
		checks.push(...dataChecks(testCase, f, 'A'));
		if (run.domCheck) {
			const result = await desk.frame.evaluate(DOM_CHECKS[run.domCheck], OWNER_NAMES);
			checks.push({
				key: 'asked-change',
				label: 'The requested change is there and works',
				pass: result.pass,
				detail: result.detail
			});
		}
		await desk.page.screenshot({ path: join(dir, 'desktop.png'), fullPage: true });
		if (testCase.wants.controls) {
			const before = desk.errors().length;
			const probe = await desk.frame.evaluate(probeControls);
			const threw = desk.errors().length - before;
			checks.push({
				key: 'controls',
				label: 'Controls do something',
				pass: probe.tried > 0 && probe.responded / probe.tried >= 0.6 && threw === 0,
				detail: `${probe.responded} of ${probe.tried} changed the page${threw ? `, ${threw} errors while clicking` : ''}${probe.silent.length ? `; no visible change: ${probe.silent.slice(0, 4).join(', ')}` : ''}`
			});
		}
		await desk.context.close();

		const phone = await open(htmlA, 400);
		checks.push({
			key: 'phone',
			label: 'Fits a phone (400px)',
			pass: phone.facts.overflowX <= 1 && phone.facts.tooWide.length === 0,
			detail:
				phone.facts.overflowX > 1 || phone.facts.tooWide.length
					? `page is ${phone.facts.overflowX}px too wide; sticking out: ${phone.facts.tooWide.join(', ') || 'none'}`
					: 'fits'
		});
		await phone.page.screenshot({ path: join(dir, 'phone.png'), fullPage: true });
		await phone.context.close();

		const swapped = await open(htmlB, 1000);
		checks.push({
			key: 'loads-B',
			label: 'Still loads with different data',
			pass: swapped.facts.ready && swapped.errors().length === 0,
			detail: swapped.errors().join(' | ') || 'ready'
		});
		checks.push(...dataChecks(testCase, swapped.facts, 'B'));
		await swapped.context.close();
	}

	const passed = checks.filter((c) => c.pass).length;
	outcome.checks = checks;
	outcome.passed = passed;
	outcome.total = checks.length;
	writeFileSync(join(dir, 'outcome.json'), JSON.stringify(outcome, null, 2));
	outcomes.push(outcome);
	console.log(
		`${passed === checks.length ? '✓' : '✗'} ${run.id.padEnd(14)} ${passed}/${checks.length}`
	);
	for (const c of checks.filter((c) => !c.pass)) console.log(`    ✗ ${c.label}: ${c.detail}`);
}
await browser.close();

const notesPath = join(outDir, 'notes.json');
const notes = existsSync(notesPath) ? JSON.parse(readFileSync(notesPath, 'utf8')) : null;
writeFileSync(join(outDir, 'index.html'), buildGallery({ runInfo, outcomes, notes }));
console.log(`\nGallery: ${join(outDir, 'index.html')}`);
