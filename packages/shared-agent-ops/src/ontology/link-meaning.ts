// packages/shared-agent-ops/src/ontology/link-meaning.ts
/**
 * One shared answer to "what does this link mean?" for every reader of onto_edges.
 *
 * Production stored the same meaning under several names (goal "has" milestone and goal
 * "has_milestone" milestone, task "references" doc and task "task_has_document" doc, ...).
 * The 2026-12-03 cleanup migration renamed old rows, but writers outside the main save path
 * still differ, so readers must not key on a single name. Read a link by the kinds it connects
 * plus its name (a structured token), through `interpretLink`.
 *
 * Meanings:
 * - home:              the child's structural parent (goal > milestone, goal/milestone > plan,
 *                      plan/milestone/goal > task, task > event, ... per ALLOWED_PARENTS)
 * - supports_goal:     a task or plan works toward a goal that is not its home
 * - aims_at_milestone: a task or plan aims at a milestone that is not its home
 * - uses_document:     work and a document are linked (either direction)
 * - comes_before:      `from` comes before `to` (sequence or dependency, normalised)
 * - other:             anything else (risks, related_to, custom names)
 */

import { ALLOWED_PARENTS } from './containment-organizer';
import type { EntityKind } from './edge-direction';

export type LinkMeaning =
	| 'home'
	| 'supports_goal'
	| 'aims_at_milestone'
	| 'uses_document'
	| 'comes_before'
	| 'other';

export type LinkEnd = { kind: string; id: string };

export type LinkInput = {
	src_kind: string;
	src_id: string;
	dst_kind: string;
	dst_id: string;
	rel: string;
};

export type InterpretedLink =
	| { meaning: 'home'; parent: LinkEnd; child: LinkEnd }
	| { meaning: 'supports_goal'; work: LinkEnd; goal: LinkEnd }
	| { meaning: 'aims_at_milestone'; work: LinkEnd; milestone: LinkEnd }
	| { meaning: 'uses_document'; work: LinkEnd; document: LinkEnd }
	| { meaning: 'comes_before'; from: LinkEnd; to: LinkEnd }
	| { meaning: 'other' };

/** Names that mean "parent holds child" when the kinds fit. */
export const HOME_LINK_NAMES: ReadonlySet<string> = new Set([
	'has_goal',
	'has_milestone',
	'has_plan',
	'has_task',
	'has_risk',
	'has_requirement',
	'has_metric',
	'has_part',
	'has_event',
	'contains',
	'has'
]);

/** Old names stored child -> parent. */
const REVERSED_HOME_LINK_NAMES: ReadonlySet<string> = new Set(['part_of', 'belongs_to_plan']);

const SUPPORTS_GOAL_NAMES: ReadonlySet<string> = new Set(['supports_goal', 'supports']);
const SUPPORTS_GOAL_REVERSED_NAMES: ReadonlySet<string> = new Set(['achieved_by']);
const AIMS_AT_MILESTONE_NAMES: ReadonlySet<string> = new Set([
	'targets_milestone',
	'contributes_to',
	'implements',
	'led_to'
]);
/** `src` comes before `dst`. */
const BEFORE_NAMES: ReadonlySet<string> = new Set([
	'precedes',
	'enabled',
	'led_to',
	'next',
	'blocks'
]);
/** `src` comes after `dst` (src waits on dst). */
const AFTER_NAMES: ReadonlySet<string> = new Set([
	'depends_on',
	'requires',
	'blocked_by',
	'builds_on'
]);

const WORK_KINDS: ReadonlySet<string> = new Set([
	'task',
	'plan',
	'goal',
	'milestone',
	'risk',
	'requirement'
]);
const GOAL_SUPPORTER_KINDS: ReadonlySet<string> = new Set(['task', 'plan']);

function canHoldAsHome(parentKind: string, childKind: string): boolean {
	const allowed = ALLOWED_PARENTS[childKind as EntityKind];
	return Array.isArray(allowed) && allowed.includes(parentKind as EntityKind);
}

export function interpretLink(edge: LinkInput): InterpretedLink {
	const src: LinkEnd = { kind: edge.src_kind, id: edge.src_id };
	const dst: LinkEnd = { kind: edge.dst_kind, id: edge.dst_id };
	const rel = edge.rel;

	if (src.kind === 'document' || dst.kind === 'document') {
		if (src.kind === 'document' && dst.kind === 'document') return { meaning: 'other' };
		const work = src.kind === 'document' ? dst : src;
		const document = src.kind === 'document' ? src : dst;
		if (!WORK_KINDS.has(work.kind)) return { meaning: 'other' };
		return { meaning: 'uses_document', work, document };
	}

	// Strict direction: a "has" link stored child -> parent is not read as a home.
	if (HOME_LINK_NAMES.has(rel) && canHoldAsHome(src.kind, dst.kind)) {
		return { meaning: 'home', parent: src, child: dst };
	}
	if (REVERSED_HOME_LINK_NAMES.has(rel) && canHoldAsHome(dst.kind, src.kind)) {
		return { meaning: 'home', parent: dst, child: src };
	}

	if (SUPPORTS_GOAL_NAMES.has(rel) || SUPPORTS_GOAL_REVERSED_NAMES.has(rel)) {
		if (dst.kind === 'goal' && GOAL_SUPPORTER_KINDS.has(src.kind)) {
			return { meaning: 'supports_goal', work: src, goal: dst };
		}
		if (src.kind === 'goal' && GOAL_SUPPORTER_KINDS.has(dst.kind)) {
			return { meaning: 'supports_goal', work: dst, goal: src };
		}
	}

	if (AIMS_AT_MILESTONE_NAMES.has(rel)) {
		if (dst.kind === 'milestone' && GOAL_SUPPORTER_KINDS.has(src.kind)) {
			return { meaning: 'aims_at_milestone', work: src, milestone: dst };
		}
		if (src.kind === 'milestone' && GOAL_SUPPORTER_KINDS.has(dst.kind)) {
			return { meaning: 'aims_at_milestone', work: dst, milestone: src };
		}
	}

	if (src.kind === dst.kind && src.kind !== 'project') {
		if (BEFORE_NAMES.has(rel)) return { meaning: 'comes_before', from: src, to: dst };
		if (AFTER_NAMES.has(rel)) return { meaning: 'comes_before', from: dst, to: src };
	}

	return { meaning: 'other' };
}

/** True when the link is the child's structural parent link. */
export function isHomeLink(edge: LinkInput): boolean {
	return interpretLink(edge).meaning === 'home';
}

/**
 * The parent of `child` if this link is its home link; otherwise null.
 */
export function homeParentOf(edge: LinkInput, child: LinkEnd): LinkEnd | null {
	const link = interpretLink(edge);
	if (link.meaning !== 'home') return null;
	if (link.child.kind !== child.kind || link.child.id !== child.id) return null;
	return link.parent;
}
