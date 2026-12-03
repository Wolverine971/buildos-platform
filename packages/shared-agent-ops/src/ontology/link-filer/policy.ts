// packages/shared-agent-ops/src/ontology/link-filer/policy.ts
/**
 * Link filer, step 3: turn the decision model's probabilities into an outcome.
 *
 * Decided with DJ (2026-12-03): an item with no home and a confident answer is filed
 * automatically (with Undo); a plausible answer becomes a suggestion; an item that already has a
 * home is never moved automatically. The numbers are starting points; the offline eval's cutoff
 * replay sets them (target: at least 95% of automatic filings correct).
 */

import { LINK_FILER_NONE, type LinkFilerOption } from './questions';

export type LinkFilerThresholds = {
	/** File automatically: top option at least this likely... */
	fileTop: number;
	/** ...or this likely when the top option is a goal (the broadest home; eval v2 showed goal picks
	 * are the ones most often confidently wrong). Defaults to fileTop. */
	fileTopGoal?: number;
	/** ...ahead of the runner-up by at least this much... */
	fileLead: number;
	/** ...and `none` at most this likely. */
	fileNoneMax: number;
	/** Suggest: top option at least this likely... */
	suggestTop: number;
	/** ...or the top two together at least this likely (then offer both). */
	suggestPair: number;
	/** Add an aims-at milestone automatically (only alongside an automatic filing). */
	aimFile: number;
	/** Suggest an aims-at milestone. */
	aimSuggest: number;
};

export const LINK_FILER_POLICY_V1 = {
	version: 'link-filer-v1',
	thresholds: {
		fileTop: 0.8,
		fileLead: 0.3,
		fileNoneMax: 0.15,
		suggestTop: 0.45,
		suggestPair: 0.7,
		aimFile: 0.85,
		aimSuggest: 0.6
	} satisfies LinkFilerThresholds
} as const;

/**
 * v2 (2026-12-03 eval, question wording that treats a broad goal as a fit): goal picks need 0.90 to
 * be filed automatically; plans and milestones keep 0.80. See docs/research/jev-link-filer-2026-12.
 */
export const LINK_FILER_POLICY_V2 = {
	version: 'link-filer-v2',
	thresholds: {
		...LINK_FILER_POLICY_V1.thresholds,
		fileTopGoal: 0.9
	} satisfies LinkFilerThresholds
} as const;

export const LINK_FILER_POLICY = LINK_FILER_POLICY_V2;

export type LinkFilerTarget = NonNullable<LinkFilerOption> & { optionKey: string; p: number };

export type LinkFilerOutcome =
	| { kind: 'file'; target: LinkFilerTarget }
	| { kind: 'suggest'; targets: LinkFilerTarget[] }
	| { kind: 'leave'; reason: 'none_likely' | 'unsure' | 'no_options' };

/** Options ranked by probability, `none` included (target null). */
export function rankOptions(
	probabilities: Readonly<Record<string, number>>,
	options: Readonly<Record<string, LinkFilerOption>>
): Array<{ optionKey: string; p: number; target: LinkFilerOption }> {
	return Object.keys(options)
		.map((optionKey) => ({
			optionKey,
			p: probabilities[optionKey] ?? 0,
			target: options[optionKey] ?? null
		}))
		.sort((a, b) => b.p - a.p || a.optionKey.localeCompare(b.optionKey));
}

/**
 * Decide an item's home.
 * `hasHome`: the item already sits somewhere, so the most this can produce is a suggestion,
 * and only when the top answer differs from its current home.
 */
export function decideHome(input: {
	probabilities: Readonly<Record<string, number>>;
	options: Readonly<Record<string, LinkFilerOption>>;
	currentHomeId?: string | null;
	thresholds?: LinkFilerThresholds;
}): LinkFilerOutcome {
	const t = input.thresholds ?? LINK_FILER_POLICY.thresholds;
	const ranked = rankOptions(input.probabilities, input.options);
	if (ranked.length === 0) return { kind: 'leave', reason: 'no_options' };
	const pNone = input.probabilities[LINK_FILER_NONE] ?? 0;
	const homes = ranked.filter(
		(entry): entry is { optionKey: string; p: number; target: NonNullable<LinkFilerOption> } =>
			entry.target !== null
	);
	const top = ranked[0]!;
	if (top.target === null) return { kind: 'leave', reason: 'none_likely' };
	const first = homes[0]!;
	const second = homes[1];
	const asTarget = (entry: typeof first): LinkFilerTarget => ({
		...entry.target,
		optionKey: entry.optionKey,
		p: entry.p
	});

	const hasHome = Boolean(input.currentHomeId);
	if (
		!hasHome &&
		first.p >= (first.target.kind === 'goal' ? (t.fileTopGoal ?? t.fileTop) : t.fileTop) &&
		first.p - (second?.p ?? 0) >= t.fileLead &&
		pNone <= t.fileNoneMax
	) {
		return { kind: 'file', target: asTarget(first) };
	}

	const differs = (entry: typeof first) => entry.target.id !== input.currentHomeId;
	// The model agrees with where it already sits: nothing to suggest.
	if (hasHome && !differs(first)) return { kind: 'leave', reason: 'unsure' };
	if (first.p >= t.suggestTop && differs(first)) {
		const targets = [asTarget(first)];
		if (
			second &&
			first.p + second.p >= t.suggestPair &&
			first.p < t.fileTop &&
			differs(second)
		) {
			targets.push(asTarget(second));
		}
		return { kind: 'suggest', targets };
	}
	if (second && first.p + second.p >= t.suggestPair) {
		const targets = [first, second].filter(differs).map(asTarget);
		if (targets.length > 0) return { kind: 'suggest', targets };
	}
	return { kind: 'leave', reason: 'unsure' };
}

/**
 * Decide a task's aims-at milestone. Only asked to add one: never removes an existing aim.
 * `filed`: the same run is filing the task automatically (an aim may then be added with it).
 * `homeMilestoneIds`: milestones the task's home already sits under (an aim there adds nothing).
 */
export function decideAim(input: {
	probabilities: Readonly<Record<string, number>>;
	options: Readonly<Record<string, LinkFilerOption>>;
	filed: boolean;
	existingAimIds?: readonly string[];
	homeMilestoneIds?: readonly string[];
	thresholds?: LinkFilerThresholds;
}): LinkFilerOutcome {
	const t = input.thresholds ?? LINK_FILER_POLICY.thresholds;
	const top = rankOptions(input.probabilities, input.options)[0];
	if (!top) return { kind: 'leave', reason: 'no_options' };
	if (top.target === null) return { kind: 'leave', reason: 'none_likely' };
	const known = new Set([...(input.existingAimIds ?? []), ...(input.homeMilestoneIds ?? [])]);
	if (known.has(top.target.id)) return { kind: 'leave', reason: 'unsure' };
	const target: LinkFilerTarget = { ...top.target, optionKey: top.optionKey, p: top.p };
	if (input.filed && top.p >= t.aimFile) return { kind: 'file', target };
	if (top.p >= t.aimSuggest) return { kind: 'suggest', targets: [target] };
	return { kind: 'leave', reason: 'unsure' };
}
