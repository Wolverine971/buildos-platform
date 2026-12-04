// packages/agentic-chat-runtime/src/tools/parent-project-search.ts
//
// A search inside a sub-project also looks in its parent project.
//
// Measured 2026-12-03 on the parent and sub-project ladder
// (apps/web/src/lib/tests/agentic-e2e/scenarios/nested-project): asked something only the
// parent held, chat searched the sub-project, found nothing and answered "not recorded",
// or used a stale copy in the sub-project, three times out of eight. The parent's records
// were one read away. Now search_project and explore_project on a sub-project return the
// parent's best matches beside the project's own, labeled as the parent's, so finding
// them does not depend on the model remembering to look.
//
// Visibility: the parent comes from `onto_project_family_v1`, which only returns a parent
// the viewer can open, and its search runs through the same access check as any search.
// Fails open: when the parent cannot be found or searched, the project's own results come
// back exactly as before.
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import { loadProjectFamilyReadFields } from './project-hierarchy-reads';

/** Parent matches shown beside the project's own. Enough to name the record, not a dump. */
export const PARENT_PROJECT_RESULT_LIMIT = 5;

type ResultRow = { project_id?: string | null; project_name?: string | null };

export type ParentProjectResultsV1<R> = {
	project_id: string;
	project_name: string;
	total_returned: number;
	results: R[];
};

type SearchPayload<R extends ResultRow> = {
	results: R[];
	message: string;
	search_coverage?: { semantic?: string };
};

/**
 * The parent's part of a search may take this long after the project's own search is
 * done. Past it, the project's own results come back alone: a slow parent never costs
 * the answer the search already has.
 */
export const PARENT_PROJECT_SEARCH_BUDGET_MS = 4_000;

/** What the chat is told about the parent's part of the search, in one or two sentences. */
export function parentProjectSearchMessage(
	parentName: string,
	parentCount: number,
	ownCount: number,
	parentCoverageComplete = true
): string {
	if (parentCount === 0) {
		return parentCoverageComplete
			? `Its parent project "${parentName}" was searched too and has no matches.`
			: `Its parent project "${parentName}" was searched too: no keyword matches, but its meaning-based search did not finish, so that does not show it is absent.`;
	}
	const matches = `${parentCount} match${parentCount === 1 ? '' : 'es'}`;
	return ownCount === 0
		? `Nothing in this project matched, but its parent project "${parentName}" has ${matches}, under parent_project. Read them by id before saying it is not recorded.`
		: `Its parent project "${parentName}" also has ${matches}, under parent_project. Where the parent and this project differ, say so.`;
}

/**
 * Runs `own` (the search of the project asked for), and when that project has a parent
 * the viewer can open, `searchParent` too. The project's own results are untouched; the
 * parent's go under `parent_project`. `searchParent` gets the signal to search with: it
 * stops when the turn is cancelled or the parent's time budget runs out.
 */
export async function withParentProjectResults<R extends ResultRow, P extends SearchPayload<R>>(
	context: Pick<AgenticChatSharedReadContextV1, 'client' | 'access' | 'signal'>,
	projectId: string | null | undefined,
	own: () => Promise<P>,
	searchParent: (parentId: string, limit: number, signal: AbortSignal) => Promise<P>,
	options: { budgetMs?: number } = {}
): Promise<P & { parent_project?: ParentProjectResultsV1<R> }> {
	if (!projectId) return own();
	// The search runs first: it holds the access check, and nothing may be read about a
	// project before that check passes.
	const ownPayload = await own();
	context.signal?.throwIfAborted();

	const budget = new AbortController();
	const timer = setTimeout(
		() => budget.abort(new Error('Parent project search ran out of time')),
		options.budgetMs ?? PARENT_PROJECT_SEARCH_BUDGET_MS
	);
	const signal = context.signal
		? AbortSignal.any([context.signal, budget.signal])
		: budget.signal;
	const outOfTime = new Promise<null>((resolve) =>
		signal.addEventListener('abort', () => resolve(null), { once: true })
	);
	const parentPart = (async () => {
		const { parent } = await loadProjectFamilyReadFields(context, projectId).catch(
			(): { parent?: { id: string; name: string } } => ({})
		);
		if (!parent || parent.id === projectId || signal.aborted) return null;
		await context.access.assertProjectAccess(parent.id, 'read');
		return {
			parent,
			payload: await searchParent(parent.id, PARENT_PROJECT_RESULT_LIMIT, signal)
		};
	})();
	// Whatever happens to the parent's part later is handled here, never unhandled.
	parentPart.catch(() => undefined);

	let found: Awaited<typeof parentPart> = null;
	try {
		found = await Promise.race([parentPart, outOfTime]);
	} catch {
		found = null;
	} finally {
		clearTimeout(timer);
	}
	// A cancelled turn stays cancelled; anything else leaves the own results as they were.
	context.signal?.throwIfAborted();
	if (!found) {
		budget.abort(new Error('Parent project search not needed'));
		return ownPayload;
	}
	const { parent, payload: parentPayload } = found;
	const results = parentPayload.results.slice(0, PARENT_PROJECT_RESULT_LIMIT).map((row) => ({
		...row,
		project_id: row.project_id ?? parent.id,
		project_name: row.project_name ?? parent.name
	}));
	const semantic = parentPayload.search_coverage?.semantic;
	const coverageComplete =
		semantic === undefined || semantic === 'complete' || semantic === 'not_requested';
	return {
		...ownPayload,
		parent_project: {
			project_id: parent.id,
			project_name: parent.name,
			total_returned: results.length,
			results
		},
		message: `${ownPayload.message} ${parentProjectSearchMessage(parent.name, results.length, ownPayload.results.length, coverageComplete)}`
	};
}
