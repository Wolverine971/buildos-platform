// apps/web/src/lib/components/knowledge/explore-layout.ts
//
// Where every box of the explorer goes (tasker 174, follow-on 2). One thing sits in the middle;
// the people, organizations and places tied to it fan out to the left and the work fans out to
// the right, each group hanging off a heading. Pure arithmetic, no DOM: the component draws
// what this returns, as a map on wide screens and as a list on narrow ones.
//
// Geometry is the prototype's: five fixed columns (left items | left headings | middle | right
// headings | right items), one row per box, a gap between groups, and each side centred
// vertically on the middle.

import type {
	ExploreCenter,
	ExploreGroup,
	ExploreItem,
	ExploreKind,
	ExplorePayload
} from './explore-types';

/** Items a group shows at first. */
export const EXPLORE_FIRST = 8;
/** Items one press of "+N more" adds. */
export const EXPLORE_MORE = 16;
/** Projects the right side shows at first, and how many "+N more projects" adds. */
export const EXPLORE_PROJECT_GROUPS = 6;

/** Distance from one row's middle to the next. */
export const EXPLORE_ROW = 34;
/** Extra space between two groups. */
export const EXPLORE_GAP = 16;
export const EXPLORE_BOX_HEIGHT = 28;
/** Room kept for the middle box: its kind, its name and its "Open" link. */
export const EXPLORE_CENTER_HEIGHT = 76;
/** The map is never shorter than this, so the middle box always fits. */
export const EXPLORE_MIN_HEIGHT = 120;
/** Breathing room added above and below the taller side. */
export const EXPLORE_PADDING = 20;

export const EXPLORE_COLUMNS = {
	leftItems: { x: 0, w: 290 },
	leftHeadings: { x: 330, w: 210 },
	center: { x: 580, w: 220 },
	rightHeadings: { x: 840, w: 220 },
	rightItems: { x: 1100, w: 320 }
} as const;
/** The map's natural width. Narrower containers scale it down. */
export const EXPLORE_WIDTH = 1420;
/** Below this scale the text is too small to read, so the explorer becomes a list. */
export const EXPLORE_MIN_SCALE = 0.7;

/** Kinds in the order they are named everywhere: the summary, the Show buttons. */
export const EXPLORE_KIND_ORDER: readonly ExploreKind[] = [
	'person',
	'org',
	'place',
	'other',
	'project',
	'task',
	'document'
];

export const EXPLORE_KIND_LABEL: Record<ExploreKind, { one: string; many: string }> = {
	person: { one: 'Person', many: 'People' },
	org: { one: 'Organization', many: 'Organizations' },
	place: { one: 'Place', many: 'Places' },
	other: { one: 'Saved entry', many: 'Other' },
	project: { one: 'Project', many: 'Projects' },
	task: { one: 'Task', many: 'Tasks' },
	document: { one: 'Document', many: 'Documents' }
};

/** How a count of each kind reads in the summary line. */
const SUMMARY_WORDS: Record<ExploreKind, { one: string; many: string }> = {
	person: { one: 'person', many: 'people' },
	org: { one: 'organization', many: 'organizations' },
	place: { one: 'place', many: 'places' },
	other: { one: 'other entry', many: 'other entries' },
	project: { one: 'project', many: 'projects' },
	task: { one: 'task', many: 'tasks' },
	document: { one: 'document', many: 'documents' }
};

/**
 * The small mark in front of a name: one shape and colour per kind, from Inkprint tokens so
 * light and dark both work. People are round dots and organizations square, as on the small
 * connections map.
 */
export const EXPLORE_MARK_CLASS: Record<ExploreKind, string> = {
	person: 'h-[9px] w-[9px] rounded-full bg-accent',
	org: 'h-[9px] w-[9px] rounded-sm bg-info',
	place: 'h-[9px] w-[9px] -rotate-45 rounded-[50%_50%_50%_0] bg-success',
	other: 'h-2 w-2 rotate-45 rounded-[1px] bg-muted-foreground',
	project: 'h-2 w-[11px] rounded-sm bg-foreground',
	task: 'h-[9px] w-[9px] rounded-[3px] border-[1.6px] border-muted-foreground',
	document: 'h-2.5 w-2 rounded-[1px] bg-warning'
};

/** Numbers read the same on the server and in the browser. */
export function exploreNumber(value: number): string {
	return value.toLocaleString('en-US');
}

export interface ExploreRect {
	x: number;
	y: number;
	w: number;
	h: number;
}

interface BoxBase {
	/** Stable while the middle stays the same: the same box keeps its key as more are shown. */
	key: string;
	/** The group it belongs to; null for "+N more projects". */
	group: string | null;
	side: 'left' | 'right';
	rect: ExploreRect;
}

export interface ExploreHeadingBox extends BoxBase {
	type: 'heading';
	label: string;
	/** How many there are; null when there is nothing to count. */
	count: number | null;
	/** Set when the heading is a project that can itself go in the middle. */
	head?: ExploreGroup['head'];
}

export interface ExploreItemBox extends BoxBase {
	type: 'item';
	item: ExploreItem;
}

/** "+22 more": a press shows `next` of the group's items. */
export interface ExploreMoreItemsBox extends BoxBase {
	type: 'more-items';
	label: string;
	hidden: number;
	next: number;
}

/** The quiet line when there are more than were sent: "Showing 40 of 1,412." */
export interface ExploreRestBox extends BoxBase {
	type: 'rest';
	label: string;
}

/** "+3 more projects": a press shows `next` projects. */
export interface ExploreMoreProjectsBox extends BoxBase {
	type: 'more-projects';
	label: string;
	hidden: number;
	next: number;
}

export type ExploreBox =
	| ExploreHeadingBox
	| ExploreItemBox
	| ExploreMoreItemsBox
	| ExploreRestBox
	| ExploreMoreProjectsBox;

/** One group, laid out: its heading, the items showing, and the row under them if any. */
export interface ExploreLaidGroup {
	key: string;
	side: 'left' | 'right';
	label: string;
	head?: ExploreGroup['head'];
	heading: ExploreHeadingBox;
	items: ExploreItemBox[];
	tail: ExploreMoreItemsBox | ExploreRestBox | null;
}

export interface ExplorePath {
	key: string;
	d: string;
}

export interface ExploreLayout {
	width: number;
	height: number;
	center: ExploreRect;
	/** In reading order, top to bottom. */
	left: ExploreLaidGroup[];
	right: ExploreLaidGroup[];
	moreProjects: ExploreMoreProjectsBox | null;
	/** Every box, left side first, each group's heading before its items. */
	boxes: ExploreBox[];
	/** Connector lines, as SVG path data. */
	paths: ExplorePath[];
}

export interface ExploreLayoutOptions {
	/** Items showing per group key; a group not listed shows EXPLORE_FIRST. */
	shown?: Record<string, number>;
	/** Kinds switched off with the Show buttons. */
	hiddenKinds?: Iterable<ExploreKind>;
	/** Projects showing on the right; EXPLORE_PROJECT_GROUPS when left out. */
	projectGroups?: number;
}

const ENTRY_KINDS: ReadonlySet<ExploreKind> = new Set(['person', 'org', 'place', 'other']);

/**
 * What to say when a group has more than were sent. Search finds saved people, organizations
 * and places, so the nudge to search is only given for those.
 */
function restLabel(sent: number, total: number, items: ExploreItem[]): string {
	const line = `Showing ${exploreNumber(sent)} of ${exploreNumber(total)}.`;
	if (!items.length || !items.every((item) => ENTRY_KINDS.has(item.kind))) return line;
	return items.every((item) => item.kind === 'person')
		? `${line} Search to find someone.`
		: `${line} Search to find one.`;
}

interface Planned {
	group: ExploreGroup;
	items: ExploreItem[];
	count: number | null;
	more: { hidden: number; next: number } | null;
	rest: string | null;
	rows: number;
}

function plan(
	groups: ExploreGroup[],
	shown: Record<string, number>,
	hidden: ReadonlySet<ExploreKind>
): Planned[] {
	const planned: Planned[] = [];
	for (const group of groups) {
		if (group.head && hidden.has(group.head.kind)) continue;
		const seen = new Set<string>();
		const sent = group.items.filter((item) => {
			const id = `${item.kind}:${item.id}`;
			if (seen.has(id)) return false;
			seen.add(id);
			return true;
		});
		const visible = sent.filter((item) => !hidden.has(item.kind));
		// A project stays as a heading even with its tasks and documents switched off.
		if (!visible.length && !group.head) continue;
		const filtered = visible.length !== sent.length;
		const asked = shown[group.key] ?? EXPLORE_FIRST;
		const cap = Math.min(visible.length, Math.max(asked, 1));
		const more =
			visible.length > cap
				? {
						hidden: visible.length - cap,
						next: Math.min(visible.length, cap + EXPLORE_MORE)
					}
				: null;
		const rest =
			!more && !filtered && group.total > sent.length
				? restLabel(sent.length, group.total, sent)
				: null;
		// With a kind switched off the full count would not match what is on screen.
		const count = filtered ? visible.length : Math.max(group.total, sent.length);
		planned.push({
			group,
			items: visible.slice(0, cap),
			count: count > 0 ? count : null,
			more,
			rest,
			rows: Math.max(1, cap + (more || rest ? 1 : 0))
		});
	}
	return planned;
}

const sideHeight = (list: Planned[]) =>
	list.length
		? list.reduce((sum, entry) => sum + entry.rows * EXPLORE_ROW + EXPLORE_GAP, -EXPLORE_GAP)
		: 0;

/** A row's box, from the y of its middle. */
const rowRect = (column: { x: number; w: number }, middleY: number): ExploreRect => ({
	x: column.x,
	y: middleY - EXPLORE_BOX_HEIGHT / 2,
	w: column.w,
	h: EXPLORE_BOX_HEIGHT
});

const curve = (x1: number, y1: number, x2: number, y2: number) => {
	const mx = (x1 + x2) / 2;
	return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
};

/**
 * Lay the answer out as a mind map.
 *
 * A group loses the items whose kind is switched off, and goes altogether when nothing is left
 * (a project heading stays, unless projects are switched off). The right side shows the first
 * `projectGroups` projects; the rest sit behind "+N more projects".
 */
export function exploreLayout(
	groups: ExploreGroup[],
	options: ExploreLayoutOptions = {}
): ExploreLayout {
	const hidden = new Set(options.hiddenKinds ?? []);
	const projectLimit = Math.max(options.projectGroups ?? EXPLORE_PROJECT_GROUPS, 1);
	const planned = plan(groups, options.shown ?? {}, hidden);

	const leftPlan = planned.filter((entry) => entry.group.side === 'left');
	const rightPlan: Planned[] = [];
	let projects = 0;
	let projectsHeld = 0;
	for (const entry of planned) {
		if (entry.group.side !== 'right') continue;
		if (!entry.group.head) rightPlan.push(entry);
		else if (projects++ < projectLimit) rightPlan.push(entry);
		else projectsHeld++;
	}

	const leftHeight = sideHeight(leftPlan);
	const rightHeight =
		sideHeight(rightPlan) +
		(projectsHeld ? EXPLORE_ROW + (rightPlan.length ? EXPLORE_GAP : 0) : 0);
	const height = Math.max(leftHeight, rightHeight, EXPLORE_MIN_HEIGHT) + EXPLORE_PADDING;
	const middleY = height / 2;
	const center: ExploreRect = {
		x: EXPLORE_COLUMNS.center.x,
		y: middleY - EXPLORE_CENTER_HEIGHT / 2,
		w: EXPLORE_COLUMNS.center.w,
		h: EXPLORE_CENTER_HEIGHT
	};

	const boxes: ExploreBox[] = [];
	const paths: ExplorePath[] = [];

	const place = (list: Planned[], side: 'left' | 'right', total: number) => {
		const headings =
			side === 'left' ? EXPLORE_COLUMNS.leftHeadings : EXPLORE_COLUMNS.rightHeadings;
		const itemColumn = side === 'left' ? EXPLORE_COLUMNS.leftItems : EXPLORE_COLUMNS.rightItems;
		// Lines leave the side of a box that faces the next column.
		const centerEdge = side === 'left' ? center.x : center.x + center.w;
		const headingNear = side === 'left' ? headings.x + headings.w : headings.x;
		const headingFar = side === 'left' ? headings.x : headings.x + headings.w;
		const itemEdge = side === 'left' ? itemColumn.x + itemColumn.w : itemColumn.x;

		const laid: ExploreLaidGroup[] = [];
		let y = (height - total) / 2 + EXPLORE_ROW / 2;
		for (const entry of list) {
			const { group } = entry;
			const headingY = y + ((entry.rows - 1) * EXPLORE_ROW) / 2;
			const heading: ExploreHeadingBox = {
				type: 'heading',
				key: `h:${group.key}`,
				group: group.key,
				side,
				rect: rowRect(headings, headingY),
				label: group.label,
				count: entry.count,
				...(group.head ? { head: group.head } : {})
			};
			boxes.push(heading);
			paths.push({
				key: `c:${group.key}`,
				d: curve(centerEdge, middleY, headingNear, headingY)
			});

			const items: ExploreItemBox[] = entry.items.map((item, index) => {
				const rowY = y + index * EXPLORE_ROW;
				const box: ExploreItemBox = {
					type: 'item',
					key: `i:${group.key}:${item.kind}:${item.id}`,
					group: group.key,
					side,
					rect: rowRect(itemColumn, rowY),
					item
				};
				paths.push({ key: `p:${box.key}`, d: curve(headingFar, headingY, itemEdge, rowY) });
				return box;
			});
			boxes.push(...items);

			let tail: ExploreLaidGroup['tail'] = null;
			const tailY = y + entry.items.length * EXPLORE_ROW;
			if (entry.more) {
				tail = {
					type: 'more-items',
					key: `m:${group.key}`,
					group: group.key,
					side,
					rect: rowRect(itemColumn, tailY),
					label: `+${exploreNumber(entry.more.hidden)} more`,
					hidden: entry.more.hidden,
					next: entry.more.next
				};
				paths.push({
					key: `p:${tail.key}`,
					d: curve(headingFar, headingY, itemEdge, tailY)
				});
			} else if (entry.rest) {
				tail = {
					type: 'rest',
					key: `r:${group.key}`,
					group: group.key,
					side,
					rect: rowRect(itemColumn, tailY),
					label: entry.rest
				};
			}
			if (tail) boxes.push(tail);

			laid.push({
				key: group.key,
				side,
				label: group.label,
				...(group.head ? { head: group.head } : {}),
				heading,
				items,
				tail
			});
			y += entry.rows * EXPLORE_ROW + EXPLORE_GAP;
		}
		return { laid, y };
	};

	const left = place(leftPlan, 'left', leftHeight).laid;
	const rightSide = place(rightPlan, 'right', rightHeight);

	let moreProjects: ExploreMoreProjectsBox | null = null;
	if (projectsHeld) {
		const headings = EXPLORE_COLUMNS.rightHeadings;
		moreProjects = {
			type: 'more-projects',
			key: 'more-projects',
			group: null,
			side: 'right',
			rect: rowRect(headings, rightSide.y),
			label: `+${exploreNumber(projectsHeld)} more ${projectsHeld === 1 ? 'project' : 'projects'}`,
			hidden: projectsHeld,
			next: projectLimit + EXPLORE_PROJECT_GROUPS
		};
		boxes.push(moreProjects);
		paths.push({
			key: 'c:more-projects',
			d: curve(center.x + center.w, middleY, headings.x, rightSide.y)
		});
	}

	return {
		width: EXPLORE_WIDTH,
		height,
		center,
		left,
		right: rightSide.laid,
		moreProjects,
		boxes,
		paths
	};
}

/** The kinds this answer holds, for the Show buttons. A project heading counts as a project. */
export function exploreKindsPresent(groups: ExploreGroup[]): ExploreKind[] {
	const present = new Set<ExploreKind>();
	for (const group of groups) {
		if (group.head) present.add(group.head.kind);
		for (const item of group.items) present.add(item.kind);
	}
	return EXPLORE_KIND_ORDER.filter((kind) => present.has(kind));
}

export interface ExploreSummary {
	/** "30 people", "1 project": one per kind that has any. */
	parts: string[];
	/** What follows the name: "is tied to 30 people · 7 projects". */
	text: string;
}

/** The one line under the controls, from the answer's totals. */
export function exploreSummary(payload: Pick<ExplorePayload, 'totals'>): ExploreSummary {
	const parts: string[] = [];
	for (const kind of EXPLORE_KIND_ORDER) {
		const count = payload.totals[kind] ?? 0;
		if (!(count > 0)) continue;
		const words = SUMMARY_WORDS[kind];
		parts.push(`${exploreNumber(count)} ${count === 1 ? words.one : words.many}`);
	}
	return {
		parts,
		text: parts.length ? `is tied to ${parts.join(' · ')}` : 'has nothing tied to it yet'
	};
}

/** One stop on the trail: something that has been in the middle. */
export type ExploreStop = Pick<ExploreCenter, 'kind' | 'id' | 'name'>;

/** How many stops the trail keeps, the current one included. */
export const EXPLORE_TRAIL_LIMIT = 5;

/**
 * The trail with `center` as its last stop. Going back to a stop already on the trail cuts the
 * trail there, so browser Back and a click on a chip both shorten it. Returns `stops` itself
 * when nothing changes.
 */
export function exploreTrail(
	stops: readonly ExploreStop[],
	center: ExploreStop,
	limit = EXPLORE_TRAIL_LIMIT
): readonly ExploreStop[] {
	const at = stops.findIndex((stop) => stop.kind === center.kind && stop.id === center.id);
	const last = stops[stops.length - 1];
	if (at !== -1 && at === stops.length - 1 && last?.name === center.name) return stops;
	const before = at === -1 ? stops : stops.slice(0, at);
	return [...before, { kind: center.kind, id: center.id, name: center.name }].slice(-limit);
}
