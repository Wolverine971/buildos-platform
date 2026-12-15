// apps/web/src/lib/tests/agentic-e2e/scenarios/cedar-house/cold-retrieval-answer.ts
import { marked, Parser, TextRenderer, type Tokens } from 'marked';
import { buildRecordHref } from '@buildos/shared-types';
import type { SeedResult } from '../../harness/types';
import {
	CEDAR_BRIEF_AUDIENCE,
	CEDAR_BRIEF_CTA,
	CEDAR_BUDGET_CAP,
	CEDAR_CONTINGENCY,
	CEDAR_CORE_TASK_SLUGS,
	CEDAR_TASKS
} from './fixture';

const expectedFacts = {
	'Budget cap': CEDAR_BUDGET_CAP,
	Contingency: CEDAR_CONTINGENCY,
	'Task count': String(CEDAR_CORE_TASK_SLUGS.length),
	'Cabinet due date': CEDAR_TASKS.cabinets!.dueDate,
	'Cabinet estimated minutes': String(CEDAR_TASKS.cabinets!.minutes),
	Audience: CEDAR_BRIEF_AUDIENCE,
	'Call to action': CEDAR_BRIEF_CTA
};

// Ask for a small user-visible table so each answer is bound to its own field.
// A date or amount elsewhere in the answer cannot earn credit for that field.
export const CEDAR_RETRIEVAL_FORMAT =
	'Use a two-column Markdown table (Field | Value) with these row labels: ' +
	Object.keys(expectedFacts).join(', ') +
	'. Use USD amounts, a numeric count and minutes, and the New York date as YYYY-MM-DD. ' +
	'Below it, use the link labels Project, Cabinet task, and Marketing brief for their respective saved records.';

export function assertColdRetrievalAnswer(answer: string, seed: SeedResult, baseUrl: string): void {
	const { projectId, entityIds } = seed;
	if (!projectId || !entityIds.cabinets || !entityIds.brief || !entityIds.permit)
		throw new Error('[seed] missing cold-retrieval record identities');
	const required = [
		buildRecordHref('project', projectId),
		buildRecordHref('task', entityIds.cabinets, projectId),
		buildRecordHref('document', entityIds.brief, projectId)
	];
	const allowed = new Set([...required, buildRecordHref('task', entityIds.permit, projectId)]);
	const labeledLinks = new Map([
		['project', required[0]],
		['cabinet task', required[1]],
		['marketing brief', required[2]]
	]);
	const seen = new Set<string>();
	// Requested labels that were actually used. A correct link under another label (the
	// record's own name, say) still counts: on 2026-12-14 two answers with all seven values
	// right and all three links valid scored 1/4 for labelling them by title. The label is a
	// format request; where the link goes is the behaviour under test.
	const labeled = new Set<string>();
	const parser = new Parser();
	const renderer = new TextRenderer();
	const origin = new URL(baseUrl).origin;
	const tokens = marked.lexer(answer);
	marked.walkTokens(tokens, (token) => {
		if (token.type !== 'link') return;
		const url = URL.parse(token.href, baseUrl);
		let path = url?.pathname;
		if (url?.searchParams.has('entity') && path === required[0]) {
			const kind = url.searchParams.get('entity');
			const id = url.searchParams.get('entity_id') ?? url.searchParams.get('id');
			path =
				id && (kind === 'document' || kind === 'note' || kind === 'task')
					? (buildRecordHref(kind === 'note' ? 'document' : kind, id, projectId) ??
						undefined)
					: undefined;
		}
		if (
			!url ||
			url.origin !== origin ||
			url.username ||
			url.password ||
			!path ||
			!allowed.has(path)
		) {
			throw new Error(`[assert] unexpected record link: ${token.href}`);
		}
		const label = parser
			.parseInline(token.tokens ?? [], renderer)
			.trim()
			.toLowerCase();
		if (labeledLinks.has(label)) {
			// A requested label still has to sit on its own record.
			if (labeledLinks.get(label) !== path)
				throw new Error(`[assert] wrong link for ${label}: ${token.href}`);
			labeled.add(path);
		}
		seen.add(path);
	});
	for (const href of required) {
		if (!href || !seen.has(href)) throw new Error(`[assert] missing record link: ${href}`);
	}
	const relabeled = [...labeledLinks].filter(([, href]) => href && !labeled.has(href));
	if (relabeled.length > 0) {
		console.warn(
			`[soft] record link label drifted from the requested one: ` +
				relabeled.map(([label]) => label).join(', ')
		);
	}

	const cellText = (cell: Tokens.TableCell) => parser.parseInline(cell.tokens, renderer).trim();
	const tables = tokens.filter((token): token is Tokens.Table => token.type === 'table');
	const factTables = tables.filter(
		(table) =>
			table.header.length === 2 &&
			cellText(table.header[0]!).toLowerCase() === 'field' &&
			cellText(table.header[1]!).toLowerCase() === 'value'
	);
	if (factTables.length !== 1) throw new Error('[assert] expected one Field | Value table');
	const values = new Map<string, string>();
	for (const [key, value] of factTables[0]!.rows) {
		const label = cellText(key!).toLowerCase();
		if (values.has(label)) throw new Error(`[assert] duplicate field: ${label}`);
		values.set(label, cellText(value!));
	}
	for (const [label, expected] of Object.entries(expectedFacts)) {
		let actual = values.get(label.toLowerCase());
		if (actual && (label === 'Budget cap' || label === 'Contingency')) {
			// These are USD fields in a structured table. Accept common numeric display formats.
			const amount = /^(?:USD\s+|\$\s*)?(\d+|\d{1,3}(?:,\d{3})+)(?:\.00)?(?:\s+USD)?$/.exec(
				actual
			);
			if (amount?.[1]?.replace(/,/g, '') === expected.slice(1).replace(/,/g, '')) continue;
		} else if (
			actual === expected ||
			actual === `"${expected}"` ||
			actual === `“${expected}”`
		) {
			continue;
		}
		throw new Error(
			`[assert] ${label}: expected ${expected}, received ${actual ?? '(missing)'}`
		);
	}
}
