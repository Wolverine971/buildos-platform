// packages/shared-agent-ops/src/ontology/link-filer/questions.ts
/**
 * Link filer, step 2: the decision-model request. One `choice` question per item ("where does
 * this belong?") over its candidate homes plus `none`, and for tasks a second `choice` over the
 * project's milestones ("which milestone does it move toward?").
 *
 * The request shape matches JevClient.decide ({ state, questions }); this package does not
 * depend on smart-llm, so the question types are declared structurally here.
 */

import {
	FILER_HOME_KINDS,
	homesForItem,
	type FilerItem,
	type HomeCandidate,
	type HomeKind,
	type ProjectTree
} from './candidates';

export const LINK_FILER_NONE = 'none';
export const LINK_FILER_LIMITS = {
	maxRequestBytes: 80_000,
	maxItemsPerCall: 12,
	/** Jev allows 255 options; one is `none`. */
	maxOptions: 254
} as const;

export type LinkFilerChoiceQuestion = {
	type: 'choice';
	instructions: { question: string; rules?: readonly string[] };
	criteria: Record<string, string | null>;
};

export type LinkFilerOption = { kind: HomeKind; id: string } | null;

export type LinkFilerRequest = {
	state: {
		policy: readonly string[];
		project: { name: string; description: string };
		homes: Array<Record<string, unknown>>;
		items: Array<Record<string, unknown>>;
	};
	questions: Record<string, LinkFilerChoiceQuestion>;
	items: FilerItem[];
	/** question name -> option key -> what it points at (`none` -> null). */
	options: Record<string, Record<string, LinkFilerOption>>;
};

export const homeQuestionKey = (item: Pick<FilerItem, 'key'>) => `home_${item.key}`;
export const aimQuestionKey = (item: Pick<FilerItem, 'key'>) => `aim_${item.key}`;

const POLICY = [
	'Each item is new work just added to this project. Decide where it belongs in the project structure.',
	'A task belongs in the plan it is a step of. If no plan fits, the milestone it moves toward. If neither fits, the goal it serves.',
	'A plan belongs under the milestone it delivers, or else the goal it serves. A milestone belongs under the goal it marks progress on.',
	'A goal is a broad outcome (money earned, a first client, a launch). Work that clearly helps reach that outcome belongs under it when no narrower home fits, even if the goal never mentions this kind of work.',
	'A plan named for a stretch of time (an outreach week, a sprint) holds the work done in that stretch for its purpose.',
	'Choose none only when the work serves none of the listed homes. Leaving work loose is better than filing it in the wrong place.',
	'Judge by what the work is and what each home is for (its title, description and the tasks already in it), not by shared words.',
	'requested_by_user, when present, is what the person typed in chat when the item was made: the strongest clue to where they meant it to go.'
] as const;

const HOME_RULES = [
	'Pick exactly one option.',
	'Prefer the most specific home that clearly fits: a plan over a milestone over a goal.',
	'A broad goal the work clearly serves counts as a fit.',
	'Pick none if the work serves none of the listed homes.'
] as const;

const AIM_RULES = [
	'Pick the milestone this task directly helps reach, judged by what the milestone marks.',
	'Pick none if the task does not clearly move any listed milestone forward.'
] as const;

function clip(text: string | null | undefined, max: number): string {
	const value = (text ?? '').replace(/\s+/g, ' ').trim();
	return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function describeHome(home: HomeCandidate, byKey: Map<string, HomeCandidate>): string {
	const parent = home.parentKey ? byKey.get(home.parentKey) : undefined;
	const parts = [`${home.kind}: ${home.title}`];
	if (parent) parts.push(`(under ${parent.kind}: ${parent.title})`);
	if (home.due) parts.push(`(due ${home.due.slice(0, 10)})`);
	return parts.join(' ');
}

/** Keep every goal and milestone; fill the rest with the most recently touched plans. */
function capOptions(homes: HomeCandidate[], max: number): HomeCandidate[] {
	if (homes.length <= max) return homes;
	const fixed = homes.filter((home) => home.kind !== 'plan');
	const plans = homes
		.filter((home) => home.kind === 'plan')
		.sort(
			(a, b) =>
				Date.parse(b.updatedAt ?? b.createdAt ?? '') -
				Date.parse(a.updatedAt ?? a.createdAt ?? '')
		);
	return [...fixed, ...plans].slice(0, max);
}

type Shrink = { siblingTitles: boolean; descriptionChars: number };

function buildOne(input: {
	project: { name: string; description?: string | null };
	tree: ProjectTree;
	items: FilerItem[];
	shrink: Shrink;
	includeAims: boolean;
}): LinkFilerRequest {
	const { tree, shrink } = input;
	const byKey = new Map(tree.homes.map((home) => [home.key, home]));
	const questions: Record<string, LinkFilerChoiceQuestion> = {};
	const options: Record<string, Record<string, LinkFilerOption>> = {};
	const shownHomes = new Set<string>();
	const askedItems: FilerItem[] = [];

	const milestones = capOptions(
		tree.homes.filter((home) => home.kind === 'milestone'),
		LINK_FILER_LIMITS.maxOptions
	);

	for (const item of input.items) {
		const candidates = capOptions(homesForItem(tree, item), LINK_FILER_LIMITS.maxOptions);
		let asked = false;
		if (candidates.length > 0) {
			const name = homeQuestionKey(item);
			const criteria: Record<string, string | null> = {};
			const map: Record<string, LinkFilerOption> = {};
			for (const home of candidates) {
				criteria[home.key] = describeHome(home, byKey);
				map[home.key] = { kind: home.kind, id: home.id };
				shownHomes.add(home.key);
			}
			criteria[LINK_FILER_NONE] = 'none: no listed home clearly fits; leave it loose';
			map[LINK_FILER_NONE] = null;
			questions[name] = {
				type: 'choice',
				instructions: {
					question: `Where does ${item.kind} \`${item.key}\` ("${clip(item.title, 120)}") belong? Allowed homes: ${FILER_HOME_KINDS[item.kind].join(', ')}.`,
					rules: HOME_RULES
				},
				criteria
			};
			options[name] = map;
			asked = true;
		}
		if (input.includeAims && item.kind === 'task' && milestones.length > 0) {
			const name = aimQuestionKey(item);
			const criteria: Record<string, string | null> = {};
			const map: Record<string, LinkFilerOption> = {};
			for (const home of milestones) {
				criteria[home.key] = describeHome(home, byKey);
				map[home.key] = { kind: home.kind, id: home.id };
				shownHomes.add(home.key);
			}
			criteria[LINK_FILER_NONE] =
				'none: it does not clearly move any listed milestone forward';
			map[LINK_FILER_NONE] = null;
			questions[name] = {
				type: 'choice',
				instructions: {
					question: `Which milestone does task \`${item.key}\` ("${clip(item.title, 120)}") move toward?`,
					rules: AIM_RULES
				},
				criteria
			};
			options[name] = map;
			asked = true;
		}
		if (asked) askedItems.push(item);
	}

	const homes = tree.homes
		.filter((home) => shownHomes.has(home.key))
		.map((home) => ({
			key: home.key,
			kind: home.kind,
			title: clip(home.title, 160),
			...(home.description
				? { description: clip(home.description, Math.min(160, shrink.descriptionChars)) }
				: {}),
			...(home.due ? { due: home.due.slice(0, 10) } : {}),
			...(home.parentKey ? { under: home.parentKey } : {}),
			...(shrink.siblingTitles && home.openTaskTitles.length > 0
				? { open_tasks: home.openTaskTitles.map((title) => clip(title, 100)) }
				: {})
		}));

	return {
		state: {
			policy: POLICY,
			project: {
				name: clip(input.project.name, 160),
				description: clip(input.project.description, 400)
			},
			homes,
			items: askedItems.map((item) => ({
				key: item.key,
				kind: item.kind,
				title: clip(item.title, 200),
				...(item.description
					? {
							description: clip(
								item.description,
								Math.min(500, shrink.descriptionChars * 3)
							)
						}
					: {}),
				...(item.request ? { requested_by_user: clip(item.request, 600) } : {})
			}))
		},
		questions,
		items: askedItems,
		options
	};
}

const requestBytes = (request: LinkFilerRequest) =>
	new TextEncoder().encode(JSON.stringify({ state: request.state, questions: request.questions }))
		.length;

/**
 * Build the requests for a batch of items that share one project tree. Returns no request for
 * items with nothing to ask (no candidate homes and, for tasks, no milestones): that costs nothing.
 * Over the size cap it drops sibling titles, then shortens descriptions, then splits the batch.
 */
export function buildLinkFilerRequests(input: {
	project: { name: string; description?: string | null };
	tree: ProjectTree;
	items: readonly FilerItem[];
	maxRequestBytes?: number;
	maxItemsPerCall?: number;
	/** Also ask which milestone each task aims at (default true). The filer skips it until aims ship. */
	includeAims?: boolean;
}): LinkFilerRequest[] {
	const maxBytes = input.maxRequestBytes ?? LINK_FILER_LIMITS.maxRequestBytes;
	const perCall = input.maxItemsPerCall ?? LINK_FILER_LIMITS.maxItemsPerCall;
	const shrinkSteps: Shrink[] = [
		{ siblingTitles: true, descriptionChars: 160 },
		{ siblingTitles: false, descriptionChars: 160 },
		{ siblingTitles: false, descriptionChars: 80 }
	];

	const includeAims = input.includeAims ?? true;
	const build = (items: FilerItem[]): LinkFilerRequest[] => {
		for (const shrink of shrinkSteps) {
			const request = buildOne({
				project: input.project,
				tree: input.tree,
				items,
				shrink,
				includeAims
			});
			if (request.items.length === 0) return [];
			if (requestBytes(request) <= maxBytes) return [request];
		}
		if (items.length === 1) {
			// One item still too big: send the smallest form; the client's own limit is the last guard.
			const request = buildOne({
				project: input.project,
				tree: input.tree,
				items,
				shrink: shrinkSteps[shrinkSteps.length - 1]!,
				includeAims
			});
			return request.items.length > 0 ? [request] : [];
		}
		const half = Math.ceil(items.length / 2);
		return [...build(items.slice(0, half)), ...build(items.slice(half))];
	};

	const requests: LinkFilerRequest[] = [];
	for (let i = 0; i < input.items.length; i += perCall) {
		requests.push(...build(input.items.slice(i, i + perCall)));
	}
	return requests;
}
