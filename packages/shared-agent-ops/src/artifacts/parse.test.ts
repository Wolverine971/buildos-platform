// packages/shared-agent-ops/src/artifacts/parse.test.ts
import { describe, expect, it } from 'vitest';
import {
	applyArtifactEdits,
	droppedArtifactSections,
	extractArtifactPage,
	lintArtifactBody,
	outlineArtifactBody
} from './parse';
import { describeArtifactData } from './rules';
import { ARTIFACT_END_MARKER, ARTIFACT_PAGE_CSP, assembleArtifactPage } from './shell';

const BODY = `<section id="top" data-kind="header">
	<h1 id="name"></h1>
	<p class="lead">Where things stand.</p>
</section>

<section id="numbers" data-kind="stats">
	<h2>The <em>numbers</em></h2>
	<div class="stat-value" data-stat="overdue"></div>
</section>

<script>
(function () {
	document.getElementById('name').textContent = Page.data.project.name;
	Page.ready();
})();
</script>`;

const reply = (body: string) => `<page title="Status">\n${body}\n</page>\n${ARTIFACT_END_MARKER}\n`;

describe('extractArtifactPage', () => {
	it('reads the title and body of a finished reply', () => {
		const page = extractArtifactPage(reply(BODY));
		expect(page).toMatchObject({ ok: true, finished: true, title: 'Status', problems: [] });
		expect(page.body).toBe(BODY);
	});

	it('refuses a reply that was cut off before the end marker', () => {
		const page = extractArtifactPage(`<page title="Status">\n${BODY}`);
		expect(page.ok).toBe(false);
		expect(page.finished).toBe(false);
		expect(page.problems.join(' ')).toContain('cut off');
	});

	it('forgives code fences around the page', () => {
		const page = extractArtifactPage('```html\n' + reply(BODY) + '```');
		expect(page.ok).toBe(true);
		expect(page.body).toBe(BODY);
	});

	it('says there was no page when the reply is prose', () => {
		expect(extractArtifactPage(`Here you go! ${ARTIFACT_END_MARKER}`).ok).toBe(false);
	});
});

describe('lintArtifactBody', () => {
	it('passes a body that follows the rules', () => {
		expect(lintArtifactBody(BODY)).toEqual({ blocking: [], notes: [] });
	});

	it.each([
		['an outside image', BODY.replace('<h1', '<img src="https://example.com/a.png"><h1')],
		['a protocol-relative link', BODY.replace('<h1', '<a href="//example.com">x</a><h1')],
		['a script from an address', BODY + '<script src="x.js"></script>'],
		['a form', BODY.replace('<h1', '<form></form><h1')],
		['a frame', BODY.replace('<h1', '<iframe></iframe><h1')],
		['fetch', BODY.replace('Page.ready();', "fetch('/api/me'); Page.ready();")],
		['a beacon', BODY.replace('Page.ready();', "navigator.sendBeacon('x'); Page.ready();")],
		['storage', BODY.replace('Page.ready();', "localStorage.setItem('a','b'); Page.ready();")],
		[
			'the page around it',
			BODY.replace('Page.ready();', 'parent.document.title; Page.ready();')
		],
		['window.top', BODY.replace('Page.ready();', 'window.top.location = "x"; Page.ready();')],
		[
			'leaving the page',
			BODY.replace(
				'Page.ready();',
				"location.href = 'https://example.com/?d=' + 1; Page.ready();"
			)
		],
		[
			'window.location',
			BODY.replace('Page.ready();', "window.location = 'https://example.com'; Page.ready();")
		],
		[
			'a peer connection',
			BODY.replace('Page.ready();', 'new RTCPeerConnection(); Page.ready();')
		],
		[
			'an address built in the script',
			BODY.replace('Page.ready();', "var u = 'https://example.com/' + 1; Page.ready();")
		],
		[
			'a connection hint',
			BODY.replace(
				'Page.ready();',
				"var l = document.createElement('link'); l.rel = 'preconnect'; Page.ready();"
			)
		],
		['a CSS import', '<style>@import "x.css";</style>' + BODY],
		['a CSS address', '<style>.a{background:url(https://example.com/a.png)}</style>' + BODY],
		['no ready call', BODY.replace('Page.ready();', '')],
		['no script', BODY.replace(/<script[\s\S]*<\/script>/, '')]
	])('blocks %s', (_name, body) => {
		expect(lintArtifactBody(body).blocking.length).toBeGreaterThan(0);
	});

	it('does not mistake ordinary code for a blocked call', () => {
		const body = BODY.replace(
			'Page.ready();',
			"var top = rows.slice(0, 3); top.forEach(refetchRows); el.parentNode.remove(); document.querySelector('#bad'); cell.textContent = row.location; document.createElementNS('http://www.w3.org/2000/svg', 'svg'); var half = total // 2\n; Page.ready();"
		);
		expect(lintArtifactBody(body)).toEqual({ blocking: [], notes: [] });
	});

	it('notes style slips without blocking', () => {
		const body = BODY.replace('<p class="lead">', '<p class="lead" style="color: #ff0000">');
		expect(lintArtifactBody(body)).toEqual({ blocking: [], notes: ['hard_coded_color'] });
	});
});

describe('outlineArtifactBody', () => {
	it('lists sections with their kind and heading text', () => {
		expect(outlineArtifactBody(BODY)).toEqual([
			{ id: 'top', kind: 'header', heading: '' },
			{ id: 'numbers', kind: 'stats', heading: 'The numbers' }
		]);
	});
});

describe('applyArtifactEdits', () => {
	const block = (search: string, replace: string) =>
		`<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE\n`;

	it('applies an exact block', () => {
		const result = applyArtifactEdits(
			BODY,
			block('	<p class="lead">Where things stand.</p>', '	<p class="lead">Today.</p>') +
				ARTIFACT_END_MARKER
		);
		expect(result).toMatchObject({ ok: true, blocks: 1, exact: 1, loose: 0 });
		expect(result.body).toContain('Today.');
	});

	it('finds a block whose indentation was retyped', () => {
		const result = applyArtifactEdits(
			BODY,
			block(
				'    <h1 id="name"></h1>\n    <p class="lead">Where things stand.</p>',
				'    <h1 id="name"></h1>\n    <p class="lead">Today.</p>'
			) + ARTIFACT_END_MARKER
		);
		expect(result).toMatchObject({ ok: true, exact: 0, loose: 1 });
		expect(result.body).toContain('Today.');
	});

	it('moves a section with a delete and an insert', () => {
		const moved = `<section id="numbers" data-kind="stats">
	<h2>The <em>numbers</em></h2>
	<div class="stat-value" data-stat="overdue"></div>
</section>`;
		const result = applyArtifactEdits(
			BODY,
			block(moved + '\n', '') +
				block(
					'<section id="top" data-kind="header">',
					moved + '\n\n<section id="top" data-kind="header">'
				) +
				ARTIFACT_END_MARKER
		);
		expect(result.ok).toBe(true);
		expect(outlineArtifactBody(result.body).map((s) => s.id)).toEqual(['numbers', 'top']);
	});

	it('changes nothing when one block cannot be placed', () => {
		const result = applyArtifactEdits(
			BODY,
			block('	<p class="lead">Where things stand.</p>', 'x') +
				block('this line is not in the page', 'y') +
				ARTIFACT_END_MARKER
		);
		expect(result.ok).toBe(false);
		expect(result.body).toBe(BODY);
		expect(result.problems[0]).toContain('Block 2');
	});

	it('refuses a search that matches twice, and a reply that was cut off', () => {
		expect(applyArtifactEdits(BODY, block('</section>', 'x') + ARTIFACT_END_MARKER).ok).toBe(
			false
		);
		expect(applyArtifactEdits(BODY, block('	<h1 id="name"></h1>', 'x')).ok).toBe(false);
	});

	it('reports a section that an edit removed', () => {
		const after = BODY.replace(/<section id="numbers"[\s\S]*?<\/section>\n\n/, '');
		expect(droppedArtifactSections(BODY, after)).toEqual(['numbers']);
	});
});

describe('describeArtifactData', () => {
	it('lists every value of a category field, even ones the sample rows do not show', () => {
		const tasks = [
			...Array.from({ length: 6 }, (_, i) => ({
				title: `Task ${i}`,
				status: 'done',
				hours: i
			})),
			{ title: 'Late one', status: 'todo', hours: 2 },
			{ title: 'Stuck one', status: 'blocked', hours: 3 }
		];
		const described = describeArtifactData({ summary: { total: 8 }, tasks });
		expect(described).toContain('status is always one of: "blocked", "done", "todo"');
		expect(described).not.toContain('title is always one of');
		expect(described).toContain('- summary: {"total":8}');
		expect(described).not.toContain('Late one');
	});

	it('says so when there is no data', () => {
		expect(describeArtifactData({})).toContain('empty');
	});
});

describe('assembleArtifactPage', () => {
	it('wraps the body with the no-network rule and a data block a tag cannot break out of', () => {
		const page = assembleArtifactPage({
			title: 'A <b>title</b>',
			body: BODY,
			dataJson: JSON.stringify({ project: { name: '</script><script>alert(1)</script>' } }),
			chartLibrarySource: '/* chart */'
		});
		expect(page).toContain(`content="${ARTIFACT_PAGE_CSP}"`);
		expect(page).toContain('<title>A &lt;b&gt;title&lt;/b&gt;</title>');
		expect(page).not.toContain('</script><script>alert(1)');
		expect(page).toContain('\\u003c/script>');
		expect(page).toContain(BODY);
	});
});
