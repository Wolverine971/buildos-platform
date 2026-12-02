// apps/web/src/lib/components/knowledge/project-people.ts
//
// The People tab on a project (tasker 168): the shape /api/knowledge/project-people returns and
// the pure rules the tab browses it by (sorting, initials, short times). Shared with the server,
// which builds the same types.
import type { LensEntry } from './sharing-types';

export type ProjectPeopleKind = 'person' | 'org' | 'place';
export type ProjectRecordKind = 'task' | 'document';

export type ProjectPeopleRecord = {
	kind: ProjectRecordKind;
	title: string;
	/** Task state (todo, in_progress, blocked, done); null for docs. */
	state: string | null;
	updated_at: string;
};

export type ProjectPeopleMention = { record_id: string; quote: string | null };

export type ProjectPeopleEntry = {
	id: string;
	kind: string;
	name: string;
	summary: string | null;
	image_url: string | null;
	/** Tasks and docs here that name it. */
	records: number;
	/** Of those, tasks not done. */
	open_tasks: number;
	/** When the most recently changed of those tasks and docs changed. */
	last_at: string | null;
	mentions: ProjectPeopleMention[];
};

/** Two entries here that may be one: "same_name" folds to the same name, "review" is in the duplicates review. */
export type ProjectPeopleLookAlike = { ids: [string, string]; reason: 'same_name' | 'review' };

export type ProjectPeopleResponse = {
	mine: ProjectPeopleEntry[];
	records: Record<string, ProjectPeopleRecord>;
	lookalikes: ProjectPeopleLookAlike[];
	others: LensEntry[];
	shared: boolean;
};

/** One row on the tab: your own entry, or a name only other members have filed. */
export type ProjectPeopleRow = {
	key: string;
	kind: ProjectPeopleKind;
	name: string;
	summary: string | null;
	image_url: string | null;
	records: number;
	open_tasks: number;
	last_at: string | null;
	mentions: ProjectPeopleMention[];
	/** Your entry's id; null when only others have the name. */
	mineId: string | null;
	lens: LensEntry[];
};

export const asPeopleKind = (kind: string): ProjectPeopleKind =>
	kind === 'org' || kind === 'place' ? kind : 'person';

export type PeopleSort = 'mentions' | 'recent' | 'open' | 'name';

export const PEOPLE_SORTS: Array<{ value: PeopleSort; label: string }> = [
	{ value: 'mentions', label: 'Most mentioned' },
	{ value: 'recent', label: 'Recently active' },
	{ value: 'open', label: 'Open tasks' },
	{ value: 'name', label: 'A to Z' }
];

export function isPeopleSort(value: unknown): value is PeopleSort {
	return PEOPLE_SORTS.some((s) => s.value === value);
}

/** Rows in the chosen order; ties fall back to most mentioned, then name. */
export function sortPeopleRows(rows: ProjectPeopleRow[], sort: PeopleSort): ProjectPeopleRow[] {
	const byName = (a: ProjectPeopleRow, b: ProjectPeopleRow) =>
		a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
	const byMentions = (a: ProjectPeopleRow, b: ProjectPeopleRow) => b.records - a.records;
	const byRecent = (a: ProjectPeopleRow, b: ProjectPeopleRow) =>
		(b.last_at ?? '').localeCompare(a.last_at ?? '');
	const order: Record<PeopleSort, Array<typeof byName>> = {
		mentions: [byMentions, byRecent, byName],
		recent: [byRecent, byMentions, byName],
		open: [(a, b) => b.open_tasks - a.open_tasks, byMentions, byName],
		name: [byName]
	};
	return [...rows].sort((a, b) => {
		for (const compare of order[sort]) {
			const result = compare(a, b);
			if (result) return result;
		}
		return 0;
	});
}

/** "Phil Velayo" → "PV", "Tru" → "T", "1st Battalion" → "1B". */
export function nameInitials(name: string): string {
	const words = name
		.replace(/[^\p{L}\p{N}\s]/gu, ' ')
		.split(/\s+/)
		.filter(Boolean);
	if (!words.length) return '?';
	const first = Array.from(words[0]!)[0] ?? '';
	const last = words.length > 1 ? (Array.from(words.at(-1)!)[0] ?? '') : '';
	return (first + last).toUpperCase();
}

/** Short time since: "today", "3d", "2w", "5mo", "1y". */
export function shortAgo(iso: string | null, now: Date = new Date()): string {
	if (!iso) return '';
	const then = new Date(iso).getTime();
	if (Number.isNaN(then)) return '';
	const days = Math.floor((now.getTime() - then) / 86_400_000);
	if (days < 1) return 'today';
	if (days < 14) return `${days}d`;
	if (days < 60) return `${Math.floor(days / 7)}w`;
	if (days < 365) return `${Math.floor(days / 30)}mo`;
	return `${Math.floor(days / 365)}y`;
}

/** "3 days ago" style, for screen readers and tooltips. */
export function longAgo(iso: string | null, now: Date = new Date()): string {
	if (!iso) return '';
	const then = new Date(iso).getTime();
	if (Number.isNaN(then)) return '';
	const days = Math.floor((now.getTime() - then) / 86_400_000);
	if (days < 1) return 'today';
	if (days === 1) return 'yesterday';
	if (days < 14) return `${days} days ago`;
	if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
	if (days < 365) return `${Math.floor(days / 30)} months ago`;
	const years = Math.floor(days / 365);
	return `${years} year${years === 1 ? '' : 's'} ago`;
}

export const TASK_STATE_LABEL: Record<string, string> = {
	todo: 'To do',
	in_progress: 'In progress',
	blocked: 'Blocked',
	done: 'Done'
};
