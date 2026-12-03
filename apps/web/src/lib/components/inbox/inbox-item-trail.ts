// apps/web/src/lib/components/inbox/inbox-item-trail.ts
//
// "How it got here" for one inbox item (tasker 156): where it came from, which records it
// cited (as links that open in a new tab), how safe it was rated to do, and why it was left for
// the person instead of done. Pure, and built only from what the item already stores (source,
// dates, evidence refs, review items, the auto-apply check), never from reading its wording. The chat's counterpart is
// agent-chat-step-details.ts.

import {
	buildEntityHref,
	type ProjectCleanupAutoApplyBar,
	type ProjectCleanupAutoApplyScores,
	type ProjectCleanupAutoCheck,
	type ProjectCleanupItem,
	type RecordLinkKind
} from '@buildos/shared-types';

export type TrailRecord = {
	key: string;
	/** Short kind word shown to screen readers and in the tooltip. */
	kindLabel: string;
	kind: RecordLinkKind | null;
	title: string;
	/** Null when the record has no page to open (a calendar event, an outside source). */
	href: string | null;
	/** Why the pass cited it, one line. */
	reason: string | null;
};

export type TrailScoreRow = {
	key: keyof ProjectCleanupAutoApplyScores;
	label: string;
	score: number;
	/** Null when the pass recorded scores without the bar (older rows). */
	bar: number | null;
	/** 'max' rows pass when the score is at or under the bar. */
	direction: 'min' | 'max';
	pass: boolean | null;
};

export type TrailCheck = {
	rows: TrailScoreRow[];
	/**
	 * One plain line: how safe the change is to do ("Safe to do: 96%") and, for one still
	 * waiting, why it was left for the person.
	 */
	verdict: string;
};

export type InboxItemTrail = {
	/** "Project review · first seen Nov 7 · seen in 3 reviews". */
	origin: string;
	/** Why now, when it says more than the summary already on the card. */
	whyNow: string | null;
	records: TrailRecord[];
	/** How many more records were cited than `records` shows. */
	more: number;
	check: TrailCheck | null;
};

const LINK_KINDS: ReadonlySet<string> = new Set([
	'project',
	'task',
	'document',
	'goal',
	'milestone',
	'plan',
	'risk'
]);

const KIND_LABELS: Record<string, string> = {
	project: 'Project',
	task: 'Task',
	document: 'Doc',
	goal: 'Goal',
	milestone: 'Milestone',
	plan: 'Plan',
	risk: 'Risk',
	calendar_event: 'Event',
	external: 'Source'
};

const SOURCE_LABELS: Record<ProjectCleanupItem['source'], string> = {
	review: 'Project review',
	audit: 'Project audit',
	radar: 'From your recent chats'
};

const MAX_RECORDS = 6;

const SCORE_ROWS: ReadonlyArray<{
	key: keyof ProjectCleanupAutoApplyScores;
	label: string;
	/** How a miss reads after "Left for you:". */
	miss: string;
	barKey: keyof ProjectCleanupAutoApplyBar;
	direction: 'min' | 'max';
}> = [
	{
		key: 'about',
		label: 'Fits the project',
		miss: 'it may not fit where the project is now',
		barKey: 'minAbout',
		direction: 'min'
	},
	{
		key: 'wanted',
		label: 'You would want it',
		miss: 'not sure you want this',
		barKey: 'minWanted',
		direction: 'min'
	},
	{
		key: 'review',
		label: 'You would want to see it first',
		miss: 'you may want to look at it first',
		barKey: 'maxReview',
		direction: 'max'
	},
	{
		key: 'safe',
		label: 'Safe without asking',
		miss: 'it could lose information',
		barKey: 'minSafe',
		direction: 'min'
	}
];

function shortDate(value: string | null | undefined): string | null {
	if (!value) return null;
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return null;
	return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
	return (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
}

/** The four answers against their bars, as rows the card can draw. */
export function buildScoreRows(
	scores: ProjectCleanupAutoApplyScores,
	bar: ProjectCleanupAutoApplyBar | null | undefined
): TrailScoreRow[] {
	return SCORE_ROWS.map((row) => {
		const score = scores[row.key];
		const limit = bar ? bar[row.barKey] : null;
		return {
			key: row.key,
			label: row.label,
			score,
			bar: limit,
			direction: row.direction,
			pass: limit === null ? null : row.direction === 'min' ? score >= limit : score <= limit
		};
	});
}

/** "Safe to do: 96%": the `safe` answer as a whole percent. */
export function safeToDoLine(scores: Pick<ProjectCleanupAutoApplyScores, 'safe'>): string {
	const safe = Number.isFinite(scores.safe) ? Math.min(1, Math.max(0, scores.safe)) : 0;
	return `Safe to do: ${Math.round(safe * 100)}%`;
}

type HeldBackKey = keyof ProjectCleanupAutoApplyScores;

/** Ties in the size of a miss keep this order (the worker's cleanupAutoApplyHeldBackBy). */
const HELD_BACK_ORDER: readonly HeldBackKey[] = ['safe', 'review', 'wanted', 'about'];

/**
 * The answers that kept a rated change from being applied without asking, biggest miss
 * first. Reads the keys the review saved (`held_back_by`); a rating saved before those
 * existed gets the same keys from its scores and bar. Numbers and fixed keys only.
 */
export function heldBackKeys(
	check: Pick<ProjectCleanupAutoCheck, 'scores' | 'bar'> & { held_back_by?: unknown }
): HeldBackKey[] {
	const stored = check.held_back_by;
	if (Array.isArray(stored)) {
		return stored.filter(
			(key, index): key is HeldBackKey =>
				HELD_BACK_ORDER.includes(key as HeldBackKey) && stored.indexOf(key) === index
		);
	}
	const size = new Map(
		buildScoreRows(check.scores, check.bar)
			.filter((row) => row.pass === false && row.bar !== null)
			.map((row) => [
				row.key,
				Math.round(
					(row.direction === 'min' ? row.bar! - row.score : row.score - row.bar!) * 1000
				)
			])
	);
	return HELD_BACK_ORDER.filter((key) => size.has(key)).sort(
		(a, b) => size.get(b)! - size.get(a)!
	);
}

/** Why a change that cleared every bar was still left, after "Left for you:". */
const LEFT_REASONS: ReadonlyMap<string, string> = new Map([
	['cap', 'that review had already made as many changes as it makes at once'],
	['changed', 'something it touches changed after the review looked at it'],
	['not_applied', 'it could not be done automatically this time']
]);

/** How safe a rated change still waiting is, and why it was left for the person. */
export function buildHeldCheck(check: ProjectCleanupAutoCheck): TrailCheck {
	const rows = buildScoreRows(check.scores, check.bar);
	const [heldBy] = heldBackKeys(check);
	// `outcome` is read as a plain key: reviews may save values newer than this build knows.
	const outcome: string = check.outcome;
	const reason =
		SCORE_ROWS.find((row) => row.key === heldBy)?.miss ??
		LEFT_REASONS.get(outcome) ??
		'it needs your call';
	return { rows, verdict: `${safeToDoLine(check.scores)}. Left for you: ${reason}.` };
}

/** How safe a change applied without asking ("Done for you") was rated. */
export function buildAppliedCheck(
	scores: ProjectCleanupAutoApplyScores | null | undefined,
	bar: ProjectCleanupAutoApplyBar | null | undefined
): TrailCheck | null {
	if (!scores) return null;
	return { rows: buildScoreRows(scores, bar), verdict: safeToDoLine(scores) };
}

type EvidenceLike = {
	entity_type: string;
	entity_id?: string | null;
	title?: string | null;
	reason?: string | null;
	excerpt?: string | null;
};

function recordsFor(item: ProjectCleanupItem, projectId: string): TrailRecord[] {
	return buildTrailRecords(item.evidence_refs ?? [], item.review_items ?? [], projectId);
}

/** Cited records as link chips, from evidence refs and (radar) review items. */
export function buildTrailRecords(
	evidenceRefs: readonly EvidenceLike[],
	reviewItems: readonly EvidenceLike[],
	projectId: string
): TrailRecord[] {
	const seen = new Set<string>();
	const records: TrailRecord[] = [];
	const push = (
		type: string,
		id: string | null | undefined,
		title: string | null | undefined,
		reason: string | null | undefined
	) => {
		const name = (title ?? '').trim();
		if (!name) return;
		const key = id ? `${type}:${id}` : `${type}:${name.toLowerCase()}`;
		if (seen.has(key)) return;
		seen.add(key);
		const kind = LINK_KINDS.has(type) ? (type as RecordLinkKind) : null;
		records.push({
			key,
			kindLabel: KIND_LABELS[type] ?? 'Record',
			kind,
			title: name,
			href:
				kind && id ? buildEntityHref(kind, id, kind === 'project' ? id : projectId) : null,
			reason: reason?.trim() || null
		});
	};
	for (const ref of evidenceRefs) {
		if (ref && typeof ref.entity_type === 'string') {
			push(ref.entity_type, ref.entity_id, ref.title, ref.reason ?? ref.excerpt);
		}
	}
	for (const review of reviewItems) {
		if (review && typeof review.entity_type === 'string') {
			push(review.entity_type, review.entity_id, review.title, review.reason);
		}
	}
	// A record cited by name only is the same one when another citation carries its id.
	const linked = new Set(
		records.filter((record) => record.href).map((record) => nameKey(record))
	);
	return records.filter((record) => record.href || !linked.has(nameKey(record)));
}

function nameKey(record: TrailRecord): string {
	return `${record.kindLabel}:${record.title.toLowerCase()}`;
}

export function buildCleanupItemTrail(item: ProjectCleanupItem, projectId: string): InboxItemTrail {
	const firstSeen = shortDate(item.first_seen_at);
	const origin = [
		SOURCE_LABELS[item.source] ?? 'Project review',
		firstSeen ? `first seen ${firstSeen}` : null,
		item.seen_count > 1 ? `seen in ${item.seen_count} reviews` : null
	]
		.filter(Boolean)
		.join(' · ');
	const whyNow =
		item.why_now && !sameText(item.why_now, item.summary) && !sameText(item.why_now, item.title)
			? item.why_now.trim()
			: null;
	const all = recordsFor(item, projectId);
	return {
		origin,
		whyNow,
		records: all.slice(0, MAX_RECORDS),
		more: Math.max(0, all.length - MAX_RECORDS),
		check: item.auto_check ? buildHeldCheck(item.auto_check) : null
	};
}
