// packages/shared-agent-ops/src/artifacts/rules.ts
//
// The rules the artifact writer follows, and what it is told about the data. The rules are
// the fixed start of every request, so a provider can cache them. Per-request content (the
// brief, the data description) goes last, in the user message.
//
// Tested 2026-12-16 on deepseek/deepseek-v4.1-flash-1214 with hidden reasoning off
// (apps/web/scripts/artifact-lab): 5 pages and 2 edits, all usable first time. Two lessons
// from reading that output are rules here: the data description lists every value a category
// field takes (the model guessed a status name it had not been shown), and the page never
// invents its own cut-off for a judgment (one decided "at risk" from a number it made up).
//
// Client-safe: no Node imports.
import { ARTIFACT_END_MARKER } from './shell';

export const ARTIFACT_WRITER_RULES = `You write the body of one web page. A host app wraps your body in its own page shell and shows it to a person in a locked frame. The shell already supplies the document, the fonts, the colors, the layout classes, a chart library and the data. You supply the content and one small script.

# Output format

Reply with exactly this and nothing else. No greeting, no explanation, no code fences.

<page title="Short page title">
...your body...
</page>
${ARTIFACT_END_MARKER}

The body is, in order: an optional <style> element, then <section> elements, then one <script> element. Do not write <html>, <head>, <body>, <main>, <link>, <iframe>, <form> or <meta>.

# Structure rules

1. Every top-level block is a <section> with a unique id and a data-kind attribute naming what it is, for example <section id="summary" data-kind="stats">. Use plain kind names: header, stats, chart, table, list, text, timeline, controls, diagram, steps, result.
2. The first section is data-kind="header": an <h1>, and one sentence saying what the page shows and for whom.
3. Put the summary before the detail. A reader should get the point from the first screen.
4. Aim for 4 to 8 sections. Keep the whole body under about 450 lines.

# Data rules

The host fills window.Page.data before your script runs. You are shown the field names, the values each category field can take, a few sample rows and totals, never the full data.

5. Never type a number, date or name from the data into your markup. Leave the element empty and fill it from Page.data in your script. Sample rows are examples of shape, not content to copy.
6. Compute everything in your script from Page.data. If Page.data.summary has the value you need, use it and do not recompute it.
7. Every headline number taken from Page.data.summary goes in an element with data-stat set to its summary key, for example <div class="stat-value" data-stat="overdue"></div>.
8. If the page works out one main answer (a winner, a total, a recommendation), put it in an element with data-role="result".
9. Your script must work for any data of the same shape: empty lists, zero counts, missing dates, long names, different totals.
10. Category fields (such as a status) only ever hold the values listed for them. Give each listed value a plain label a person would say, and show any other value as it is.
11. Explanations you write yourself are fine as plain text. Any figure in them must come from the data or the brief.
12. Do not invent a cut-off for a judgment. Never decide that something is "on track", "at risk", "healthy" or "behind" from a threshold you made up. Show the facts (how many are late, how much is done, what is due). Use a judgment only when the brief gives the rule for it or the data already carries it.

# What the shell gives you

CSS classes (already styled, use these before writing your own CSS):
- Text: .eyebrow .lead .muted .small .num
- Layout: .row .grid-2 .grid-3 (grids collapse to one column on phones)
- Numbers: .stat-row containing .stat, each with .stat-label .stat-value .stat-note
- Boxes: .card .callout
- Status: .pill plus .pill-good .pill-warn .pill-bad .pill-info
- Tables: <div class="table-wrap"><table>...</table></div>, right-align numbers with class="num"
- Progress: <div class="meter"><i style="width:40%"></i></div> (set the width from your script)
- Charts: <div class="chart-box"><canvas id="..."></canvas></div>
- Controls: .controls containing <label> elements, .btn, .btn-primary

CSS variables for any style you add: --bg --fg --card --muted --muted-fg --border --border-strong --accent --accent-soft --good --warn --bad --info --series-1 to --series-6 --radius. Never hard-code a color.

JavaScript:
- Page.data: the data.
- Page.fmt.number(n), Page.fmt.decimal(n, digits), Page.fmt.percent(n, digits), Page.fmt.date(isoString). Show every date through Page.fmt.date.
- Page.colors.series (six colors), .accent .good .warn .bad .info .text .muted .grid.
- Chart: Chart.js version 4 is loaded as the global Chart. Its defaults are already themed and animation is off.
- Page.ready(): call it as the last line of your script.

Chart example:
new Chart(document.getElementById('byStatus'), {
  type: 'bar',
  data: { labels: labels, datasets: [{ label: 'Tasks', data: counts, backgroundColor: Page.colors.series[0] }] },
  options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } }
});

# Script rules

13. One <script>, plain JavaScript, no modules, no imports. Wrap it in an IIFE.
14. Nothing leaves the page and nothing loads from outside. No fetch, XMLHttpRequest, WebSocket, external URLs, remote images, web fonts, window.open, alert, confirm, prompt, localStorage, sessionStorage, cookies, or access to parent or top.
15. Build markup from data with textContent or with template strings passed through an escape helper. Data may contain characters like < and &.
16. Every control must do something visible at once. No dead buttons.
17. Draw diagrams with inline SVG or styled HTML. No images.

# Chart rules

18. One number is a stat, not a chart. Use a chart only when comparing several values.
19. Bar chart for comparing categories, line chart for change over time, no pie chart with more than five slices, never two y-axes, more than about eight categories becomes a table.
20. Start bar chart axes at zero. Give every chart a heading that says what it shows.

# Design rules

21. The page must read well at 400px wide and at 1000px wide. No fixed widths wider than the screen. Wide tables go inside .table-wrap.
22. Use the shell's look. No gradients, no drop shadows, no emoji, no decorative icons, no centered body text, no hero banner.
23. Use color to mean something: accent for the one thing to notice, good, warn and bad for status. Most of the page is plain text on the page background.
24. Write like a sharp colleague: short, specific, plain words. No filler headings such as "Overview" or "Key Insights". No em dashes. Whole numbers show without decimals.
25. A person should be able to print the page. Do not hide content behind hover.

# Finish

End your script with Page.ready(); then close </script>, then </page>, then write ${ARTIFACT_END_MARKER} on its own line.`;

export const ARTIFACT_EDITOR_RULES = `You change the body of an existing web page. The page follows the rules below, and your changes must keep following them.

Reply with one or more edit blocks and nothing else. No explanation, no code fences. Each block is:

<<<<<<< SEARCH
exact lines copied from the current body
=======
the lines that replace them
>>>>>>> REPLACE

Rules for edit blocks:
- The SEARCH part must match the current body exactly, character for character, including indentation. Copy it, do not retype it from memory.
- Keep each SEARCH part short but unique: enough lines that it appears only once in the body.
- To move something, use one block that deletes it (empty replacement) and one that inserts it at the new place.
- To add something new, SEARCH for the line just before where it goes and repeat that line at the start of the replacement.
- Change only what the request asks for. Leave everything else untouched.
- After the last block, write ${ARTIFACT_END_MARKER} on its own line.

The rules the page follows:

${ARTIFACT_WRITER_RULES}`;

const SAMPLE_ROWS = 4;
const SAMPLE_TEXT_MAX = 60;
/** A string field with this many different values or fewer is a category: list them all. */
const CATEGORY_MAX_VALUES = 8;
const CATEGORY_MAX_VALUE_LENGTH = 40;

function fieldType(value: unknown): string {
	if (value === null || value === undefined) return 'string or null';
	if (Array.isArray(value)) return 'array';
	return typeof value;
}

/** The different values of each short string field across all rows, when there are few. */
function categoryValues(rows: readonly Record<string, unknown>[]): Map<string, string[]> {
	const seen = new Map<string, Set<string>>();
	const dropped = new Set<string>();
	for (const row of rows) {
		for (const [field, value] of Object.entries(row)) {
			if (dropped.has(field) || value === null || value === undefined) continue;
			if (typeof value !== 'string' || value.length > CATEGORY_MAX_VALUE_LENGTH) {
				dropped.add(field);
				continue;
			}
			const values = seen.get(field) ?? new Set<string>();
			values.add(value);
			if (values.size > CATEGORY_MAX_VALUES) dropped.add(field);
			else seen.set(field, values);
		}
	}
	const result = new Map<string, string[]>();
	for (const [field, values] of seen) {
		// A field whose every row differs (a title, an id, a date) is not a category.
		if (dropped.has(field) || (rows.length > 3 && values.size === rows.length)) continue;
		result.set(field, [...values].sort());
	}
	return result;
}

/**
 * Describes data to the model without handing it the data: field names and types, how many
 * rows, every value a category field takes, a few sample rows, and small values (such as
 * totals the server worked out) in full.
 */
export function describeArtifactData(data: Record<string, unknown> | null | undefined): string {
	if (!data || Object.keys(data).length === 0) return 'Page.data is empty for this page: {}';
	const lines = ['Page.data has these keys:'];
	for (const [key, value] of Object.entries(data)) {
		const rows =
			Array.isArray(value) && value.length > 0 && value.every(isPlainObject)
				? (value as Record<string, unknown>[])
				: null;
		if (!rows) {
			lines.push('', `- ${key}: ${JSON.stringify(value)}`);
			continue;
		}
		const first = rows[0]!;
		const fields = Object.entries(first)
			.map(([field, sample]) => `${field}: ${fieldType(sample)}`)
			.join(', ');
		lines.push('', `- ${key}: array of ${rows.length} objects. Fields: { ${fields} }`);
		const categories = categoryValues(rows);
		for (const [field, values] of categories) {
			lines.push(
				`  ${field} is always one of: ${values.map((v) => JSON.stringify(v)).join(', ')}`
			);
		}
		const shown = Math.min(SAMPLE_ROWS, rows.length);
		lines.push(`  First ${shown} rows as examples of shape:`);
		for (const row of rows.slice(0, shown)) lines.push(`  ${JSON.stringify(shortRow(row))}`);
	}
	return lines.join('\n');
}

/**
 * A sample row with long text cut short. The writer needs the shape, not the words, and text
 * that other people typed (a task title) should not get room to give the writer orders.
 */
function shortRow(row: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(row).map(([field, value]) => [
			field,
			typeof value === 'string' && value.length > SAMPLE_TEXT_MAX
				? `${value.slice(0, SAMPLE_TEXT_MAX)}...`
				: value
		])
	);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function artifactWriterUserMessage(input: {
	brief: string;
	data: Record<string, unknown> | null;
	/** What was wrong with the last reply, when this is a second try. */
	problems?: readonly string[];
}): string {
	const parts = ['# Brief', input.brief.trim(), '', '# Data', describeArtifactData(input.data)];
	if (input.problems?.length) {
		parts.push(
			'',
			'# Your last reply could not be used',
			...input.problems.map((problem) => `- ${problem}`),
			'Write the whole page again and fix these.'
		);
	}
	parts.push('', 'Write the page now.');
	return parts.join('\n');
}

export function artifactEditorUserMessage(input: {
	request: string;
	body: string;
	data: Record<string, unknown> | null;
	problems?: readonly string[];
}): string {
	const parts = [
		'# Data the page reads',
		describeArtifactData(input.data),
		'',
		'# Current body',
		input.body,
		'',
		'# Requested change',
		input.request.trim()
	];
	if (input.problems?.length) {
		parts.push(
			'',
			'# Your last edit blocks could not be applied',
			...input.problems.map((problem) => `- ${problem}`),
			'Copy each SEARCH part from the current body above, exactly.'
		);
	}
	parts.push('', 'Write the edit blocks now.');
	return parts.join('\n');
}

/** A full rewrite, used when edit blocks could not be placed twice. */
export function artifactRewriteUserMessage(input: {
	request: string;
	body: string;
	data: Record<string, unknown> | null;
}): string {
	return [
		'# Brief',
		'Rewrite the page below with one change. Keep everything else as it is: the same sections, ids, wording and behaviour.',
		'',
		'# The change',
		input.request.trim(),
		'',
		'# Data',
		describeArtifactData(input.data),
		'',
		'# The page as it is now',
		input.body,
		'',
		'Write the whole page now.'
	].join('\n');
}
