// apps/web/src/lib/components/knowledge/explore-types.ts
//
// The explorer (tasker 174, follow-on 2): put one thing in the middle and see everything tied
// to it. Anything can be the middle: a saved person, organization or place, or a project, task
// or document. This is the one answer the page draws; the server composes it
// (`$lib/server/knowledge/explore.server.ts`) with the signed-in person's own client, so a
// record they cannot open is simply not in it.
//
// Words on screen come from here (`label`, `note`, `count_label`): the page does not build
// sentences out of field names.

/** What a box is. `other` is any saved entry that is not a person, organization or place. */
export type ExploreKind = 'person' | 'org' | 'place' | 'other' | 'project' | 'task' | 'document';

/** How the middle is named in the URL: `/knowledge/explore?e=<id>` or `?project=`, `?task=`, `?doc=`. */
export type ExploreParam = 'e' | 'project' | 'task' | 'doc';

export interface ExploreItem {
	kind: ExploreKind;
	id: string;
	name: string;
	/** Why it is here, in a few words: "Works at · Founder", "Was part of BRC", "directly". */
	note?: string;
	/** How many of the same tasks and documents (or, in a project, how many of its records). */
	count?: number;
	/** The count said in full, for the tooltip: "Named in 7 of the same tasks and documents". */
	count_label?: string;
	/** A finished task is drawn struck through. */
	done?: boolean;
}

export interface ExploreGroup {
	/** Stable within one answer; the page keys "show more" on it. */
	key: string;
	/** Left: people, organizations, places. Right: the work. */
	side: 'left' | 'right';
	label: string;
	/** Set when the group's heading is itself a thing to open: a project holding its records. */
	head?: { kind: 'project'; id: string; name: string };
	/** The strongest first. At most EXPLORE_GROUP_LIMIT are sent. */
	items: ExploreItem[];
	/** How many there are in all, which can be more than `items`. */
	total: number;
}

export interface ExploreCenter {
	kind: ExploreKind;
	id: string;
	name: string;
	/** "Person", "Organization", "Task"... */
	kind_label: string;
	/** The signed-in person's own entry. */
	is_self?: boolean;
	done?: boolean;
	/** Where the thing itself opens: its card, its project, its task or document page. */
	href: string | null;
	/** "Open card", "Open project", "Open task", "Open document". */
	open_label: string;
}

export interface ExplorePayload {
	center: ExploreCenter;
	groups: ExploreGroup[];
	/** Distinct things tied to the middle, by kind, for the one-line summary. */
	totals: Partial<Record<ExploreKind, number>>;
	/** Plain sentences about what was left out: "Only the newest 300 tasks and documents were read." */
	notes: string[];
}

/** Most items sent per group. */
export const EXPLORE_GROUP_LIMIT = 40;

const PARAM_OF: Record<ExploreKind, ExploreParam> = {
	person: 'e',
	org: 'e',
	place: 'e',
	other: 'e',
	project: 'project',
	task: 'task',
	document: 'doc'
};

/** The explorer with this thing in the middle. Ids only: names never go in the URL. */
export function exploreHref(kind: ExploreKind, id: string): string {
	return `/knowledge/explore?${PARAM_OF[kind]}=${encodeURIComponent(id)}`;
}
