// apps/worker/src/workers/link-filer/linkFiler.ts
//
// Pure parts of the link filer: which items still need a home, and the plain-words note the
// chat gets after a filing. No database, no model: see linkFilerWorker.ts.
import {
	type FilerGraph,
	type FilerItemKind,
	type FilerRow,
	type HomeKind,
	homesForItem,
	isOpenRow,
	type ProjectTree,
	rowTitle
} from '@buildos/shared-agent-ops/ontology/link-filer';
import { interpretLink, type LinkInput } from '@buildos/shared-agent-ops/ontology/link-meaning';

/** Items made in this window are filed; older loose items wait for the one-time backfill. */
export const LINK_FILER_LOOKBACK_DAYS = 14;
/** An item left loose is asked again when a new home appears, at most this many times. */
export const LINK_FILER_MAX_ATTEMPTS = 3;
/** Newest first; three model calls at most per run. */
export const LINK_FILER_MAX_ITEMS_PER_RUN = 36;
/** The one-time backlog pass over older loose items: five calls at most per batch. */
export const LINK_FILER_BACKFILL_BATCH = 60;
/** Chat notes only for items made this recently: an old chat never gets a surprise note. */
export const LINK_FILER_NOTE_WINDOW_MS = 24 * 3600_000;

export type PriorDecision = {
	item_kind: string;
	item_id: string;
	outcome: 'filed' | 'suggested' | 'left' | 'undone';
	attempts: number;
	updated_at: string;
};

export type ItemToFile = { kind: FilerItemKind; row: FilerRow; attempts: number };

/**
 * Every item that has ever had a home link (even to a deleted parent) counts as placed: someone
 * put it there, and restoring the parent brings it back.
 */
export function placedItemIds(edges: readonly LinkInput[]): Set<string> {
	const placed = new Set<string>();
	for (const edge of edges) {
		const link = interpretLink(edge);
		if (link.meaning === 'home') placed.add(link.child.id);
	}
	return placed;
}

const HOME_TABLE_KEYS: Array<['goals' | 'milestones' | 'plans', HomeKind]> = [
	['goals', 'goal'],
	['milestones', 'milestone'],
	['plans', 'plan']
];

/** Newest creation time of any live, open home: an item left loose is asked again after it. */
function newestHomeCreatedAt(graph: FilerGraph): number {
	let newest = 0;
	for (const [key] of HOME_TABLE_KEYS) {
		for (const row of graph[key]) {
			if (row.deleted_at || row.archived_at || !isOpenRow(row)) continue;
			const at = Date.parse(row.created_at ?? '');
			if (Number.isFinite(at) && at > newest) newest = at;
		}
	}
	return newest;
}

/**
 * Items that need a home: made in the last LINK_FILER_LOOKBACK_DAYS (any age for the backlog
 * pass, `lookbackDays: null`), live and open, never placed, with at least one possible home, and
 * either never asked, or left loose before a newer home appeared. A filed or undone item is never
 * asked again. Newest first; the caller takes as many as it will ask.
 */
export function selectItemsToFile(input: {
	graph: FilerGraph;
	tree: ProjectTree;
	decisions: readonly PriorDecision[];
	now: Date;
	lookbackDays?: number | null;
}): ItemToFile[] {
	const { graph, tree, now } = input;
	const lookbackDays =
		input.lookbackDays === undefined ? LINK_FILER_LOOKBACK_DAYS : input.lookbackDays;
	const cutoff = lookbackDays === null ? -Infinity : now.getTime() - lookbackDays * 86_400_000;
	const placed = placedItemIds(graph.edges);
	const prior = new Map(input.decisions.map((d) => [`${d.item_kind}:${d.item_id}`, d]));
	const newestHome = newestHomeCreatedAt(graph);
	const out: ItemToFile[] = [];
	const kinds: Array<[FilerItemKind, readonly FilerRow[]]> = [
		['task', graph.tasks],
		['plan', graph.plans],
		['milestone', graph.milestones]
	];
	for (const [kind, rows] of kinds) {
		for (const row of rows) {
			if (row.deleted_at || row.archived_at || !isOpenRow(row)) continue;
			const createdAt = Date.parse(row.created_at ?? '');
			if (!Number.isFinite(createdAt) || createdAt < cutoff) continue;
			if (placed.has(row.id)) continue;
			const before = prior.get(`${kind}:${row.id}`);
			if (before) {
				if (before.outcome === 'filed' || before.outcome === 'undone') continue;
				if (before.attempts >= LINK_FILER_MAX_ATTEMPTS) continue;
				if (!(newestHome > Date.parse(before.updated_at))) continue;
			}
			if (homesForItem(tree, { kind, id: row.id }).length === 0) continue;
			out.push({ kind, row, attempts: (before?.attempts ?? 0) + 1 });
		}
	}
	return out.sort(
		(a, b) => Date.parse(b.row.created_at ?? '') - Date.parse(a.row.created_at ?? '')
	);
}

export type FilingForNote = {
	itemKind: FilerItemKind;
	itemTitle: string;
	homeKind: HomeKind;
	homeTitle: string;
};

const quote = (text: string) => `“${text.replace(/\s+/g, ' ').trim().slice(0, 90)}”`;

/**
 * The chat note after a filing. It enters chat history, so it states facts only, and it tells
 * the person (and the next chat turn) that a filing can be moved back.
 */
export function filingNote(filings: readonly FilingForNote[]): string {
	const lines = filings.map(
		(f) => `- ${f.itemKind} ${quote(f.itemTitle)} → ${f.homeKind} ${quote(f.homeTitle)}`
	);
	const what = filings.length === 1 ? 'the new item' : `${filings.length} new items`;
	return [
		`I filed ${what} where ${filings.length === 1 ? 'it belongs' : 'they belong'}:`,
		...lines,
		'',
		'If any should go somewhere else, tell me and I will move it.'
	].join('\n');
}

export { rowTitle };
