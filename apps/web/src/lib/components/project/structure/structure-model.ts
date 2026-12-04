// apps/web/src/lib/components/project/structure/structure-model.ts
//
// The Structure tab's model: one project's goals, milestones, plans and tasks, read as a tree
// (each item's one home) plus its soft links (a task that aims at a milestone). Pure; the
// component renders the rows this builds.
//
// Shape of real data (2026-12): at most goal > plan > task; milestones sit under goals and
// mark dates (tasks "aim at" them rather than live in them); about half of open tasks have no
// home at all, so "Not filed yet" is a first-class section, not an afterthought.

export type StructureKind = 'goal' | 'milestone' | 'plan' | 'task';

export type StructureItem = {
	kind: StructureKind;
	id: string;
	title: string;
	state: string;
	/** Goal target date, milestone or task due date (ISO). */
	due: string | null;
	start?: string | null;
	updatedAt?: string | null;
	createdAt?: string | null;
	priority?: number | null;
};

export type StructureRef = { kind: StructureKind; id: string };

export type StructureFiling = {
	outcome: 'filed' | 'suggested' | 'left';
	target: StructureRef | null;
	suggestions: StructureRef[];
};

export type StructurePayload = {
	items: StructureItem[];
	/** Child id -> its home (only homes that are in `items`). */
	homes: Record<string, StructureRef>;
	/** Task or plan id -> milestones/goals it also works toward (not its home). */
	aims: Record<string, StructureRef[]>;
	/** What BuildOS's filer did with an item (by item id). */
	filings: Record<string, StructureFiling>;
	/** Items whose only home is archived or deleted: shown loose, labelled with that old home. */
	oldHomes?: Record<string, { kind: StructureKind; title: string }>;
	sorter: { available: boolean; running: boolean };
	/** More tasks exist than were read. */
	truncated: boolean;
};

/** Which homes each kind may move under (the same rules the server enforces). */
export const MOVE_TARGETS: Record<Exclude<StructureKind, 'goal'>, StructureKind[]> = {
	task: ['plan', 'goal'],
	plan: ['goal'],
	milestone: ['goal']
};

const CLOSED = new Set([
	'done',
	'completed',
	'complete',
	'closed',
	'achieved',
	'cancelled',
	'canceled',
	'abandoned',
	'missed'
]);

export function isClosed(item: Pick<StructureItem, 'state'>): boolean {
	return CLOSED.has(String(item.state ?? '').toLowerCase());
}

export type TaskBucket = 'doing' | 'blocked' | 'todo' | 'done';

export function taskBucket(item: Pick<StructureItem, 'state'>): TaskBucket {
	if (isClosed(item)) return 'done';
	const state = String(item.state ?? '').toLowerCase();
	if (state === 'blocked') return 'blocked';
	if (state === 'in_progress' || state === 'active') return 'doing';
	return 'todo';
}

function byDueThenTitle(a: StructureItem, b: StructureItem): number {
	const ad = a.due ?? '9999';
	const bd = b.due ?? '9999';
	if (ad !== bd) return ad < bd ? -1 : 1;
	const ap = a.priority ?? 99;
	const bp = b.priority ?? 99;
	if (ap !== bp) return ap - bp;
	return a.title.localeCompare(b.title);
}

/** Open first (by date), then closed (most recently changed first). */
function openFirst(a: StructureItem, b: StructureItem): number {
	const ac = isClosed(a);
	const bc = isClosed(b);
	if (ac !== bc) return ac ? 1 : -1;
	if (ac) return (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
	return byDueThenTitle(a, b);
}

export type Rollup = { total: number; done: number; open: number };

export type Structure = {
	byId: Map<string, StructureItem>;
	goals: StructureItem[];
	/** Milestones of a goal, by date (undated last). */
	milestonesOf: (goalId: string) => StructureItem[];
	/** Plans that live under a goal (directly or through one of its milestones). */
	plansOf: (goalId: string) => StructureItem[];
	/** Tasks that live right under a goal or one of its milestones (not in a plan). */
	directTasksOf: (goalId: string) => StructureItem[];
	tasksOf: (planId: string) => StructureItem[];
	loosePlans: StructureItem[];
	looseMilestones: StructureItem[];
	looseTasks: StructureItem[];
	/** Ancestors of an item, top first (milestones skipped when a plan or task sits in one). */
	path: (id: string) => StructureItem[];
	/** Every task under an item (or the item itself when it is a task). */
	rollup: (id: string) => Rollup;
	/** The first open, dated milestone on or after `today` under a goal. */
	nextMilestone: (goalId: string, today: string) => StructureItem | null;
	/** Milestone or goal a task/plan aims at (first one), when it is not its home. */
	aimOf: (id: string) => StructureItem | null;
	homeOf: (id: string) => StructureItem | null;
	filingOf: (id: string) => StructureFiling | null;
	/** Plans and tasks kept in a milestone (shown under it when it has no goal). */
	plansInMilestone: (milestoneId: string) => StructureItem[];
	tasksInMilestone: (milestoneId: string) => StructureItem[];
	/** The archived or deleted home a loose item still points at. */
	oldHomeOf: (id: string) => { kind: StructureKind; title: string } | null;
};

export function buildStructure(payload: StructurePayload): Structure {
	const byId = new Map<string, StructureItem>();
	for (const item of payload.items) byId.set(item.id, item);

	// A home only counts when both ends are here and the kinds fit the tree.
	const fits: Record<StructureKind, StructureKind[]> = {
		goal: [],
		milestone: ['goal'],
		plan: ['milestone', 'goal'],
		task: ['plan', 'milestone', 'goal']
	};
	const home = new Map<string, StructureItem>();
	for (const [childId, ref] of Object.entries(payload.homes ?? {})) {
		const child = byId.get(childId);
		const parent = byId.get(ref.id);
		if (!child || !parent || parent.id === child.id) continue;
		if (!fits[child.kind].includes(parent.kind)) continue;
		home.set(childId, parent);
	}
	// Break cycles (bad data must not hang the page): walk up; a repeat drops that link.
	for (const id of [...home.keys()]) {
		const seen = new Set([id]);
		let cur = home.get(id);
		while (cur) {
			if (seen.has(cur.id)) {
				home.delete(id);
				break;
			}
			seen.add(cur.id);
			cur = home.get(cur.id);
		}
	}

	const kids = new Map<string, StructureItem[]>();
	for (const [childId, parent] of home) {
		const child = byId.get(childId)!;
		kids.set(parent.id, [...(kids.get(parent.id) ?? []), child]);
	}
	const kidsOf = (id: string, kind: StructureKind) =>
		(kids.get(id) ?? []).filter((item) => item.kind === kind);

	const all = payload.items;
	const goals = all.filter((item) => item.kind === 'goal').sort(openFirst);

	const milestonesOf = (goalId: string) =>
		kidsOf(goalId, 'milestone').sort((a, b) => byDueThenTitle(a, b));
	const plansOf = (goalId: string) =>
		[
			...kidsOf(goalId, 'plan'),
			...milestonesOf(goalId).flatMap((milestone) => kidsOf(milestone.id, 'plan'))
		].sort(openFirst);
	const directTasksOf = (goalId: string) =>
		[
			...kidsOf(goalId, 'task'),
			...milestonesOf(goalId).flatMap((milestone) => kidsOf(milestone.id, 'task'))
		].sort(openFirst);
	const tasksOf = (planId: string) => kidsOf(planId, 'task').sort(openFirst);

	const loose = (kind: StructureKind) =>
		all.filter((item) => item.kind === kind && !home.has(item.id)).sort(openFirst);

	const rollCache = new Map<string, Rollup>();
	const rollup = (id: string): Rollup => {
		const hit = rollCache.get(id);
		if (hit) return hit;
		const item = byId.get(id);
		let result: Rollup = { total: 0, done: 0, open: 0 };
		if (item?.kind === 'task') {
			const done = isClosed(item) ? 1 : 0;
			result = { total: 1, done, open: 1 - done };
		} else if (item) {
			for (const child of kids.get(id) ?? []) {
				const sub = rollup(child.id);
				result = {
					total: result.total + sub.total,
					done: result.done + sub.done,
					open: result.open + sub.open
				};
			}
		}
		rollCache.set(id, result);
		return result;
	};

	const path = (id: string) => {
		const out: StructureItem[] = [];
		let cur = home.get(id);
		const start = byId.get(id);
		while (cur) {
			// A plan or task kept in a goal's milestone reads as "goal > plan": the milestone is a
			// date there. A milestone with no goal is the only home it has, so it stays in the path.
			const dateOnly =
				cur.kind === 'milestone' && start && start.kind !== 'milestone' && home.has(cur.id);
			if (!dateOnly) out.unshift(cur);
			cur = home.get(cur.id);
		}
		return out;
	};

	const nextMilestone = (goalId: string, today: string) =>
		milestonesOf(goalId).find(
			(milestone) => !isClosed(milestone) && (localDay(milestone.due) ?? '') >= today
		) ?? null;

	const aimOf = (id: string) => {
		for (const ref of payload.aims?.[id] ?? []) {
			const target = byId.get(ref.id);
			if (target && home.get(id)?.id !== target.id) return target;
		}
		return null;
	};

	return {
		byId,
		goals,
		milestonesOf,
		plansOf,
		directTasksOf,
		tasksOf,
		loosePlans: loose('plan'),
		looseMilestones: loose('milestone'),
		looseTasks: loose('task'),
		path,
		rollup,
		nextMilestone,
		aimOf,
		homeOf: (id) => home.get(id) ?? null,
		filingOf: (id) => payload.filings?.[id] ?? null,
		plansInMilestone: (id) => kidsOf(id, 'plan').sort(openFirst),
		tasksInMilestone: (id) => kidsOf(id, 'task').sort(openFirst),
		oldHomeOf: (id) => (home.has(id) ? null : (payload.oldHomes?.[id] ?? null))
	};
}

// ---------- Rows ----------

export type StructureLens = 'all' | 'goal' | 'milestone' | 'plan' | 'task';

export type SectionKey = 'loose-plans' | 'loose-tasks' | 'loose-milestones';

export type StructureRow =
	| { type: 'item'; key: string; item: StructureItem; depth: number; expandable: boolean; open: boolean }
	| {
			type: 'section';
			key: string;
			section: SectionKey;
			title: string;
			count: number;
			open: boolean;
			/** No goals or plans at all: the loose tasks are simply the project's tasks. */
			plain?: boolean;
	  }
	| { type: 'heading'; key: string; title: string; count: number; depth: number }
	| { type: 'empty'; key: string; text: string; depth: number };

export type RowOptions = {
	lens: StructureLens;
	/** Ids the person opened or closed; goals start open, plans and sections closed. */
	open: ReadonlySet<string>;
	closed: ReadonlySet<string>;
	showDone: boolean;
	/** Lower-case search text; empty shows everything. */
	query: string;
};

export function isOpenRow(
	id: string,
	byDefault: boolean,
	options: Pick<RowOptions, 'open' | 'closed'>
) {
	if (options.open.has(id)) return true;
	if (options.closed.has(id)) return false;
	return byDefault;
}

function matches(item: StructureItem, query: string) {
	return item.title.toLowerCase().includes(query);
}

/** Ids shown while searching: matches and everything above them. */
function searchKeep(structure: Structure, query: string): Set<string> | null {
	if (!query) return null;
	const keep = new Set<string>();
	for (const item of structure.byId.values()) {
		if (!matches(item, query)) continue;
		keep.add(item.id);
		for (const up of structure.path(item.id)) keep.add(up.id);
		const home = structure.homeOf(item.id);
		if (home) keep.add(home.id);
	}
	return keep;
}

export function buildRows(structure: Structure, options: RowOptions): StructureRow[] {
	return options.lens === 'all' ? treeRows(structure, options) : lensRows(structure, options);
}

function treeRows(structure: Structure, options: RowOptions): StructureRow[] {
	const rows: StructureRow[] = [];
	const keep = searchKeep(structure, options.query);
	const searching = keep !== null;
	const shown = (item: StructureItem) => !keep || keep.has(item.id);
	const visibleTask = (task: StructureItem) =>
		shown(task) && (options.showDone || !isClosed(task) || searching);
	// A closed plan or goal with nothing open under it steps aside unless done items show.
	const visibleHolder = (item: StructureItem) =>
		shown(item) &&
		(options.showDone || searching || !isClosed(item) || structure.rollup(item.id).open > 0);

	const planRows = (plan: StructureItem, depth: number) => {
		const open = searching || isOpenRow(plan.id, false, options);
		const tasks = structure.tasksOf(plan.id);
		rows.push({ type: 'item', key: plan.id, item: plan, depth, expandable: tasks.length > 0, open });
		if (!open) return;
		for (const task of tasks.filter(visibleTask)) {
			rows.push({ type: 'item', key: task.id, item: task, depth: depth + 1, expandable: false, open: false });
		}
	};

	for (const goal of structure.goals.filter(visibleHolder)) {
		const open = searching || isOpenRow(goal.id, true, options);
		const plans = structure.plansOf(goal.id).filter(visibleHolder);
		const direct = structure.directTasksOf(goal.id).filter(visibleTask);
		rows.push({
			type: 'item',
			key: goal.id,
			item: goal,
			depth: 0,
			expandable: true,
			open
		});
		if (!open) continue;
		for (const plan of plans) planRows(plan, 1);
		if (direct.length > 0 && plans.length > 0) {
			rows.push({
				type: 'heading',
				key: `${goal.id}:direct`,
				title: 'Right under this goal',
				count: direct.length,
				depth: 1
			});
		}
		for (const task of direct) {
			rows.push({ type: 'item', key: task.id, item: task, depth: 1, expandable: false, open: false });
		}
		if (plans.length === 0 && direct.length === 0 && !searching) {
			rows.push({ type: 'empty', key: `${goal.id}:empty`, text: 'Nothing under this goal yet', depth: 1 });
		}
	}

	const looseMilestones = structure.looseMilestones.filter(visibleHolder);
	if (looseMilestones.length > 0) {
		const open = searching || isOpenRow('section:loose-milestones', true, options);
		rows.push({
			type: 'section',
			key: 'section:loose-milestones',
			section: 'loose-milestones',
			title: 'Milestones not under a goal',
			count: looseMilestones.length,
			open
		});
		if (open) {
			for (const milestone of [...looseMilestones].sort(byDueThenTitle)) {
				// With no goal, the milestone is its plans' and tasks' only home: they show under it.
				const plans = structure.plansInMilestone(milestone.id).filter(visibleHolder);
				const tasks = structure.tasksInMilestone(milestone.id).filter(visibleTask);
				const holds = plans.length + tasks.length > 0;
				const msOpen = holds && (searching || isOpenRow(milestone.id, false, options));
				rows.push({
					type: 'item',
					key: milestone.id,
					item: milestone,
					depth: 1,
					expandable: holds,
					open: msOpen
				});
				if (!msOpen) continue;
				for (const plan of plans) planRows(plan, 2);
				for (const task of tasks) {
					rows.push({ type: 'item', key: task.id, item: task, depth: 2, expandable: false, open: false });
				}
			}
		}
	}

	const loosePlans = structure.loosePlans.filter(visibleHolder);
	if (loosePlans.length > 0) {
		const hasGoals = structure.goals.length > 0;
		// With no goals, plans are the top level: show them open, no section to click.
		const open = !hasGoals || searching || isOpenRow('section:loose-plans', true, options);
		if (hasGoals) {
			rows.push({
				type: 'section',
				key: 'section:loose-plans',
				section: 'loose-plans',
				title: 'Plans not under a goal',
				count: loosePlans.length,
				open
			});
		}
		if (open) for (const plan of loosePlans) planRows(plan, hasGoals ? 1 : 0);
	}

	const looseTasks = structure.looseTasks.filter(visibleTask);
	const openLoose = structure.looseTasks.filter((task) => !isClosed(task)).length;
	const plain = structure.goals.length === 0 && structure.loosePlans.length === 0;
	if (looseTasks.length > 0 || (!searching && openLoose > 0)) {
		const open = searching || isOpenRow('section:loose-tasks', plain, options);
		rows.push({
			type: 'section',
			key: 'section:loose-tasks',
			section: 'loose-tasks',
			title: plain ? 'Tasks' : 'Not filed yet',
			count: openLoose,
			open,
			plain
		});
		if (open) {
			for (const task of looseTasks) {
				rows.push({ type: 'item', key: task.id, item: task, depth: 1, expandable: false, open: false });
			}
		}
	}
	return rows;
}

function lensRows(structure: Structure, options: RowOptions): StructureRow[] {
	const rows: StructureRow[] = [];
	const kind = options.lens as StructureKind;
	const items = [...structure.byId.values()].filter(
		(item) =>
			item.kind === kind &&
			(!options.query || matches(item, options.query)) &&
			(options.showDone || !isClosed(item) || Boolean(options.query))
	);
	const push = (item: StructureItem) =>
		rows.push({ type: 'item', key: item.id, item, depth: 0, expandable: false, open: false });

	if (kind === 'task') {
		const groups: Array<[TaskBucket, string]> = [
			['doing', 'In progress'],
			['blocked', 'Blocked'],
			['todo', 'To do'],
			['done', 'Done']
		];
		for (const [bucket, title] of groups) {
			const tasks = items.filter((task) => taskBucket(task) === bucket).sort(byDueThenTitle);
			if (tasks.length === 0) continue;
			rows.push({ type: 'heading', key: `lens:${bucket}`, title, count: tasks.length, depth: 0 });
			tasks.forEach(push);
		}
	} else if (kind === 'milestone') {
		[...items].sort(byDueThenTitle).forEach(push);
	} else {
		[...items].sort(openFirst).forEach(push);
	}
	if (rows.length === 0) {
		const noun = { goal: 'goals', milestone: 'milestones', plan: 'plans', task: 'tasks' }[kind];
		rows.push({
			type: 'empty',
			key: 'lens:empty',
			text: options.query ? `No ${noun} match "${options.query}"` : `No ${noun} yet`,
			depth: 0
		});
	}
	return rows;
}

/** Ids to open so `id` shows in the tree: its ancestors (and the loose section if it has none). */
export function idsToReveal(structure: Structure, id: string): string[] {
	const item = structure.byId.get(id);
	if (!item) return [];
	const path = structure.path(id);
	const ids = path.map((up) => up.id);
	// Under a milestone with no goal: its section opens too.
	if (path.some((up) => up.kind === 'milestone' && !structure.homeOf(up.id)))
		ids.unshift('section:loose-milestones');
	const home = structure.homeOf(id);
	if (home && home.kind === 'milestone') {
		const goal = structure.homeOf(home.id);
		if (goal) ids.push(goal.id);
	}
	if (!home) {
		if (item.kind === 'task') ids.push('section:loose-tasks');
		if (item.kind === 'plan') ids.push('section:loose-plans');
		if (item.kind === 'milestone') ids.push('section:loose-milestones');
	}
	// A milestone shows as a chip on its goal: the goal opens.
	if (home && item.kind === 'milestone') ids.push(home.id);
	// A goal or plan clicked opens too, so its own contents show.
	if (item.kind === 'goal' || item.kind === 'plan') ids.push(id);
	if (item.kind === 'milestone' && !home) ids.push(id);
	return [...new Set(ids)];
}

/** Homes an item may move under: right kinds, not itself, not something under it. */
export function moveTargets(structure: Structure, id: string): StructureItem[] {
	const item = structure.byId.get(id);
	if (!item || item.kind === 'goal') return [];
	const kinds = MOVE_TARGETS[item.kind];
	const current = structure.homeOf(id)?.id;
	return [...structure.byId.values()]
		.filter(
			(target) =>
				kinds.includes(target.kind) &&
				target.id !== id &&
				target.id !== current &&
				!structure.path(target.id).some((up) => up.id === id) &&
				(!isClosed(target) || target.kind === 'goal')
		)
		.sort((a, b) => {
			if (a.kind !== b.kind) return kinds.indexOf(a.kind) - kinds.indexOf(b.kind);
			return openFirst(a, b);
		});
}

/** Can `item` be dropped on `target` (a home, or null = "Not filed yet")? */
export function canMove(structure: Structure, id: string, target: StructureRef | null): boolean {
	const item = structure.byId.get(id);
	if (!item || item.kind === 'goal') return false;
	const current = structure.homeOf(id);
	if (target === null) return Boolean(current);
	if (current?.id === target.id) return false;
	if (!MOVE_TARGETS[item.kind].includes(target.kind)) return false;
	if (target.id === id) return false;
	return !structure.path(target.id).some((up) => up.id === id);
}

/** A local copy of the payload with one item's home changed (optimistic move). */
export function withHome(
	payload: StructurePayload,
	id: string,
	target: StructureRef | null
): StructurePayload {
	const homes = { ...payload.homes };
	if (target) homes[id] = target;
	else delete homes[id];
	const filings = { ...payload.filings };
	delete filings[id];
	return { ...payload, homes, filings };
}

// ---------- Dates ----------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Local calendar day (YYYY-MM-DD) of an ISO timestamp or date. */
export function localDay(value: string | null | undefined): string | null {
	if (!value) return null;
	if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return null;
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function shortDay(value: string | null | undefined, today: string): string {
	const day = localDay(value);
	if (!day) return '';
	const [y = 0, m = 1, d = 1] = day.split('-').map(Number);
	const thisYear = Number(today.slice(0, 4));
	return `${MONTHS[m - 1]} ${d}${y !== thisYear ? `, ${y}` : ''}`;
}
