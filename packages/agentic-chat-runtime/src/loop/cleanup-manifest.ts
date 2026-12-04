// packages/agentic-chat-runtime/src/loop/cleanup-manifest.ts
// Requested outcomes and their evidence, kept separate from write receipts.
import type { FastToolExecution } from './shared';
import { buildRequestCompletionLedger, extractReviewedArchiveState } from './request-expectation';
import {
	type TurnContract,
	bindTurnContractLabels,
	resolveTurnContractOutcomeFromLedger
} from './turn-contract';

export type CleanupManifestStatus =
	| 'saved'
	| 'already_satisfied'
	| 'pending'
	| 'blocked'
	| 'uncertain';
export type CleanupManifestItem = {
	outcomeId: string;
	targetId: string | null;
	entityKind: string;
	action: string;
	status: CleanupManifestStatus;
	title?: string;
	description?: string;
	savedEffects: number;
	alreadySatisfiedEffects: number;
	requiredEffects: number;
	reason?: string;
};
export type CleanupManifest = {
	version: 1;
	fulfilled: boolean;
	items: CleanupManifestItem[];
};

const TITLE_SCAN_NODE_LIMIT = 20_000;
const TITLE_MAX_CHARS = 120;
const TITLE_ARGUMENT_MAX_CHARS = 50_000;

/**
 * Titles of the records this turn's tool calls read or named: every object in a tool
 * result or argument payload with an `id` and a `title` (or `name`). Structured fields
 * only. Lets the "still pending" note name a document instead of printing its UUID.
 */
export function collectEntityTitles(
	toolExecutions: readonly FastToolExecution[]
): Map<string, string> {
	const titles = new Map<string, string>();
	let budget = TITLE_SCAN_NODE_LIMIT;
	const visit = (value: unknown, depth: number): void => {
		if (budget-- <= 0 || depth > 12 || value === null || typeof value !== 'object') return;
		if (Array.isArray(value)) {
			for (const entry of value) visit(entry, depth + 1);
			return;
		}
		const record = value as Record<string, unknown>;
		const id = typeof record.id === 'string' ? record.id.trim().toLowerCase() : '';
		const label =
			typeof record.title === 'string' && record.title.trim()
				? record.title
				: typeof record.name === 'string' && record.name.trim()
					? record.name
					: null;
		if (id && label && !titles.has(id))
			titles.set(id, label.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX_CHARS));
		for (const child of Object.values(record)) visit(child, depth + 1);
	};
	// What the server returned wins over what the model wrote into its own arguments.
	for (const execution of toolExecutions) visit(execution.result?.result, 0);
	for (const execution of toolExecutions) {
		const raw = execution.toolCall?.function?.arguments;
		if (typeof raw === 'string' && raw.length <= TITLE_ARGUMENT_MAX_CHARS) {
			try {
				visit(JSON.parse(raw), 0);
			} catch {
				// Unparseable arguments carry no titles.
			}
		}
	}
	return titles;
}

export function buildCleanupManifest(params: {
	contract: TurnContract;
	toolExecutions: readonly FastToolExecution[];
	finishedReason?: string | null;
	partialFailureClass?: string | null;
}): CleanupManifest {
	const { writes, ledger } = buildRequestCompletionLedger(params.toolExecutions);
	const facts = extractReviewedArchiveState(params.toolExecutions)?.targets ?? [];
	const writeBindings = bindTurnContractLabels(params.contract, writes);
	const allBindings = bindTurnContractLabels(params.contract, ledger);
	const resolution = resolveTurnContractOutcomeFromLedger(
		params.contract,
		ledger,
		params.finishedReason
	);
	const items = params.contract.outcomes.flatMap((outcome, index) => {
		// With an explicit lower minimum, targets are eligible candidates. Once
		// that outcome is fulfilled, unselected candidates are not pending work.
		const candidateIds = outcome.targetIds.length ? outcome.targetIds : [null];
		return candidateIds.flatMap((targetId): CleanupManifestItem[] => {
			const resolvedTargetId =
				targetId ??
				(outcome.action === 'create' && outcome.label
					? (allBindings.get(outcome.label) ?? null)
					: null);
			const single = {
				...outcome,
				...(targetId ? { targetIds: [targetId], minimumSuccessfulEffects: 1 } : {})
			};
			const contract = { ...params.contract, outcomes: [single] };
			const saved = resolveTurnContractOutcomeFromLedger(
				contract,
				writes,
				undefined,
				writeBindings
			).outcomes[0]!;
			const all = resolveTurnContractOutcomeFromLedger(
				contract,
				ledger,
				undefined,
				allBindings
			).outcomes[0]!;
			if (targetId && resolution.outcomes[index]?.fulfilled && !all.fulfilled) return [];
			const related = writes.filter(
				(entry) =>
					entry.entityKind === outcome.entityKind &&
					(resolvedTargetId
						? entry.entityId === resolvedTargetId
						: entry.action === outcome.action)
			);
			const latest = related.at(-1);
			const failure = latest?.status === 'failure' ? latest : undefined;
			const fact = targetId
				? facts.find((f) => f.id === targetId && f.entity_kind === outcome.entityKind)
				: undefined;
			const terminalBlock = ['supervisor_question', 'semantic_review_failed'].includes(
				params.finishedReason ?? ''
			);
			const status: CleanupManifestStatus = failure?.uncertain
				? 'uncertain'
				: failure
					? 'blocked'
					: saved.fulfilled
						? 'saved'
						: all.fulfilled
							? 'already_satisfied'
							: fact?.status === 'inconsistent' || terminalBlock
								? 'blocked'
								: 'pending';
			const title = [...related].reverse().find((e) => e.title)?.title ?? fact?.title;
			return [
				{
					outcomeId: outcome.id,
					targetId: resolvedTargetId,
					entityKind: outcome.entityKind,
					action: outcome.action,
					status,
					...(title ? { title } : {}),
					...(outcome.description ? { description: outcome.description } : {}),
					savedEffects: saved.matchedEffects,
					alreadySatisfiedEffects: Math.max(0, all.matchedEffects - saved.matchedEffects),
					requiredEffects: all.requiredEffects,
					...(failure?.error
						? { reason: failure.error }
						: fact?.status === 'inconsistent'
							? { reason: 'archive_tree_inconsistent' }
							: fact?.status === 'unavailable'
								? { reason: 'archive_state_unavailable' }
								: terminalBlock
									? { reason: params.finishedReason ?? undefined }
									: {})
				}
			];
		});
	});
	return { version: 1, fulfilled: resolution.fulfilled && !params.partialFailureClass, items };
}

/** Deterministic labels from structured evidence, never an interpretation of prose. */
const PENDING_NAMES_SHOWN = 3;

/**
 * The unfinished items as short plain lines, grouped by what is owed: "move document
 * “Plan”" or "move 7 documents (“A”, “B”, “C” and 4 more)". Titles come from the manifest
 * or, at display time only, from `titles` (collectEntityTitles over this turn's reads, kept
 * out of the stored manifest so the saved receipt does not grow); an id is shown only when
 * no title is known.
 */
export function describePendingCleanupItems(
	manifest: CleanupManifest,
	titles?: ReadonlyMap<string, string>
): string[] {
	const groups = new Map<string, { head: string; kind: string; names: string[] }>();
	for (const item of manifest.items) {
		if (!['pending', 'blocked', 'uncertain'].includes(item.status)) continue;
		const head = [item.status === 'pending' ? null : item.status, item.action]
			.filter(Boolean)
			.join(' ');
		const key = `${head}|${item.entityKind}`;
		const group = groups.get(key) ?? { head, kind: item.entityKind, names: [] };
		const title =
			item.title ?? (item.targetId ? titles?.get(item.targetId.toLowerCase()) : undefined);
		const name = title
			? `“${title.slice(0, TITLE_MAX_CHARS)}”`
			: (item.targetId ?? item.description ?? item.outcomeId);
		group.names.push(name);
		groups.set(key, group);
	}
	return [...groups.values()].map(({ head, kind, names }) => {
		if (names.length === 1) return `${head} ${kind} ${names[0]}`;
		const shown = names.slice(0, PENDING_NAMES_SHOWN);
		const more = names.length - shown.length;
		return `${head} ${names.length} ${kind}s (${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''})`;
	});
}

export function renderAlreadySatisfiedCleanupItems(manifest: CleanupManifest): string | null {
	const items = manifest.items.filter((item) => item.status === 'already_satisfied');
	if (!items.length) return null;
	return [
		'Already satisfied before this turn (verified; no new write):',
		'',
		...items.map(
			(item) =>
				`- ${item.entityKind}: ${(item.title ?? item.targetId ?? item.outcomeId).replace(/[\r\n\t]/g, ' ').slice(0, 240)}`
		)
	].join('\n');
}
