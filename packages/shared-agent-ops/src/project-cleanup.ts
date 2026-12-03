// packages/shared-agent-ops/src/project-cleanup.ts
//
// Tasker 112: one living "Project cleanup" change set per project. It is not a table: it is
// the project's open review items (light review findings, Complete Project Audit
// recommendations, and the freshness radar's bundle), grouped by lineage and arranged by the
// latest review pass's roll-up synthesis (project_loop_runs.brief.cleanup). The AI Inbox shows
// it as one item per project; project chat reads the same view.
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
	InboxAskKind,
	LoopOperation,
	ProjectCleanupAsk,
	ProjectCleanupDecision,
	ProjectCleanupAutoApplied,
	ProjectCleanupAutoApplyBar,
	ProjectCleanupAutoApplyScores,
	ProjectCleanupAutoCheck,
	ProjectCleanupGroup,
	ProjectCleanupHeldBackKey,
	ProjectCleanupItem,
	ProjectCleanupItemRow,
	ProjectCleanupSection,
	ProjectCleanupSource,
	ProjectCleanupSynthesis,
	ProjectCleanupView,
	ProjectSuggestionEvidenceRef,
	ProjectSuggestionKind,
	ProjectSuggestionPreview,
	ProjectSuggestionReviewItem,
	ProjectSuggestionRollup
} from '@buildos/shared-types';
import {
	verifyProjectSuggestionIntegrity,
	type ProjectSuggestionIntegrityDiagnostic
} from './proposal-context/verify-operations';

type AnySupabase = SupabaseClient<any, any, any>;

/** Light review findings: the lineages a review pass carries forward. */
export const PROJECT_REVIEW_FINDING_KINDS = [
	'doc_org',
	'doc_outdated',
	'drift',
	'task_conflict'
] as const;

/** Everything that reaches the AI Inbox through the cleanup card instead of on its own. */
export const PROJECT_CLEANUP_KINDS: readonly ProjectSuggestionKind[] = [
	...PROJECT_REVIEW_FINDING_KINDS,
	'audit_recommendation',
	'freshness_update'
];

/** inbox_items.source_status for an item folded into the project's cleanup card. */
export const GROUPED_INTO_PROJECT_CLEANUP = 'grouped_into_project_cleanup';

/**
 * Tools whose change is reversible from the project itself and never needs a judgment
 * call beyond "yes, do it". Anything else (project edits, goal renames, text edits) sits
 * under "Needs your call" even when it is executable.
 */
const SAFE_CLEANUP_TOOLS = new Set([
	'move_document_in_tree',
	'archive_onto_document',
	'archive_onto_task'
]);

const SECTION_ORDER: ProjectCleanupSection[] = ['safe_cleanup', 'needs_call', 'note'];

const DEFAULT_GROUP_TITLES: Record<ProjectCleanupSection, string> = {
	safe_cleanup: 'Ready to apply',
	needs_call: 'Needs your call',
	note: 'Worth knowing'
};

export interface ProjectCleanupRowRecord {
	id: string;
	project_id: string;
	run_id: string | null;
	kind: ProjectSuggestionKind;
	status: string;
	risk_tier: number | null;
	title: string;
	rationale: string | null;
	why_now: string | null;
	evidence_refs: ProjectSuggestionEvidenceRef[];
	preview: ProjectSuggestionPreview | null;
	operations: LoopOperation[];
	reversible: boolean | null;
	lineage_id: string | null;
	rollup: ProjectSuggestionRollup | null;
	created_at: string;
	updated_at: string;
}

const ROW_SELECT =
	'id, project_id, run_id, kind, status, risk_tier, title, rationale, why_now, evidence_refs, preview, operations, reversible, lineage_id, rollup, created_at, updated_at';

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function asString(value: unknown): string | null {
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function normalizeRow(value: unknown): ProjectCleanupRowRecord | null {
	const row = asRecord(value);
	const id = asString(row?.id);
	const projectId = asString(row?.project_id);
	const kind = asString(row?.kind) as ProjectSuggestionKind | null;
	if (!row || !id || !projectId || !kind) return null;
	return {
		id,
		project_id: projectId,
		run_id: asString(row.run_id),
		kind,
		status: asString(row.status) ?? 'pending',
		risk_tier: typeof row.risk_tier === 'number' ? row.risk_tier : null,
		title: asString(row.title) ?? 'Project review item',
		rationale: asString(row.rationale),
		why_now: asString(row.why_now),
		evidence_refs: Array.isArray(row.evidence_refs)
			? (row.evidence_refs as ProjectSuggestionEvidenceRef[])
			: [],
		preview: (asRecord(row.preview) as ProjectSuggestionPreview | null) ?? null,
		operations: Array.isArray(row.operations) ? (row.operations as LoopOperation[]) : [],
		reversible: typeof row.reversible === 'boolean' ? row.reversible : null,
		lineage_id: asString(row.lineage_id),
		rollup: (asRecord(row.rollup) as ProjectSuggestionRollup | null) ?? null,
		created_at: asString(row.created_at) ?? new Date(0).toISOString(),
		updated_at:
			asString(row.updated_at) ?? asString(row.created_at) ?? new Date(0).toISOString()
	};
}

export function cleanupSourceForKind(kind: string): ProjectCleanupSource {
	if (kind === 'audit_recommendation') return 'audit';
	if (kind === 'freshness_update') return 'radar';
	return 'review';
}

/** The lineage a row belongs to; a row from before the roll-up is its own lineage. */
export function cleanupLineageId(
	row: Pick<ProjectCleanupRowRecord, 'id' | 'lineage_id' | 'kind'>
): string {
	return row.kind === 'freshness_update' ? row.id : (row.lineage_id ?? row.id);
}

export interface CleanupItemFacts {
	source: ProjectCleanupSource;
	kind: string;
	executable: boolean;
	reversible: boolean | null;
	tools: string[];
	cautions: string[];
	hasReviewItems: boolean;
}

/** Where an item belongs when no synthesis has placed it. */
export function defaultCleanupSection(facts: CleanupItemFacts): ProjectCleanupSection {
	if (cleanupSectionAllowed('safe_cleanup', facts)) return 'safe_cleanup';
	if (facts.executable || facts.source !== 'review' || facts.hasReviewItems) return 'needs_call';
	return facts.kind === 'drift' ? 'note' : 'needs_call';
}

/** Code's floor under the model: only a verified, reversible, caution-free change is "safe". */
export function cleanupSectionAllowed(
	section: ProjectCleanupSection,
	facts: CleanupItemFacts
): boolean {
	if (section !== 'safe_cleanup') return true;
	return (
		facts.executable &&
		facts.reversible !== false &&
		facts.cautions.length === 0 &&
		!facts.hasReviewItems &&
		facts.tools.length > 0 &&
		facts.tools.every(
			(tool) =>
				SAFE_CLEANUP_TOOLS.has(tool) ||
				// The radar's scalar updates (status, dates) come from the user's own words.
				(facts.source === 'radar' && tool !== 'update_onto_document')
		)
	);
}

export function resolveCleanupSection(
	requested: ProjectCleanupSection | null | undefined,
	facts: CleanupItemFacts
): ProjectCleanupSection {
	if (requested && cleanupSectionAllowed(requested, facts)) {
		// A finding with nothing to apply is never "ready to apply", and a change is never a note.
		if (requested === 'note' && facts.executable) return 'needs_call';
		return requested;
	}
	return requested === 'safe_cleanup' && facts.executable
		? 'needs_call'
		: defaultCleanupSection(facts);
}

/**
 * What an item asks of the user (AI Inbox "Assistant's Desk", 2026-10-29). Decided from
 * structure only: an audit recommendation with nothing to apply is an offer of work (the rows
 * audits wrote before 2026-12-02), the radar's records may be out of date, a verified safe
 * change is a tidy-up, any other change is a fork, and a finding with nothing to apply is a
 * record to re-check. An audit item that carries a change is a change like any other.
 */
export function cleanupAskKind(
	item: Pick<ProjectCleanupItem, 'source' | 'section' | 'executable'>
): InboxAskKind {
	if (item.source === 'audit' && !item.executable) return 'offer';
	if (item.source === 'radar') return 'stale';
	if (item.section === 'safe_cleanup') return 'tidy';
	return item.executable ? 'path' : 'stale';
}

/**
 * The synthesis's pre-written questions, narrowed to items still open. An ask whose items have
 * all closed is dropped; an answer that applies a change is dropped once any covered item has
 * nothing left to apply; each item belongs to at most one ask.
 */
export function openCleanupAsks(
	asks: readonly ProjectCleanupAsk[] | null | undefined,
	items: readonly ProjectCleanupItem[]
): ProjectCleanupAsk[] {
	if (!asks?.length) return [];
	const byId = new Map(items.map((item) => [item.id, item]));
	const claimed = new Set<string>();
	const open: ProjectCleanupAsk[] = [];
	for (const ask of asks) {
		const itemIds = (ask.item_ids ?? []).filter((id) => byId.has(id) && !claimed.has(id));
		if (!itemIds.length) continue;
		const allExecutable = itemIds.every((id) => byId.get(id)?.executable);
		const answers = ask.answers ?? [];
		// An "apply" answer needs every covered item to have a change. Without it the question
		// would offer only "no" and "talk", so the items keep their own cards instead.
		if (!allExecutable && answers.some((answer) => answer.action === 'apply')) continue;
		if (answers.length < 2) continue;
		itemIds.forEach((id) => claimed.add(id));
		open.push({ ...ask, item_ids: itemIds, answers });
	}
	return open;
}

/**
 * A short stamp of one stored answer: its id, wording and exact changes. The Inbox shows the
 * answer with its stamp and a pick sends the stamp back; the server refuses the pick when the
 * stored answer no longer has that stamp (a later audit rewrote the card). Not a security
 * boundary: the server still checks the picked changes against the live project.
 */
export function decisionChoiceStamp(choice: unknown): string {
	const record = asRecord(choice) ?? {};
	const text = JSON.stringify([
		record.id ?? null,
		record.label ?? null,
		record.does ?? null,
		Array.isArray(record.operations) ? record.operations : []
	]);
	// FNV-1a, 32 bit, twice with different seeds: plenty for telling two answers apart.
	let a = 0x811c9dc5;
	let b = 0x01000193 ^ 0x5bd1e995;
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		a = Math.imul(a ^ code, 0x01000193) >>> 0;
		b = Math.imul(b ^ code, 0x01000193 ^ 0x2f) >>> 0;
	}
	return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}

/**
 * A decision card's question and answers as the Inbox reads them: labels and the code-written
 * "Does" line, never raw operations. Null for any row that is not a decision card, or whose
 * stored decision has no answer that changes something.
 */
export function cleanupDecisionView(
	preview: ProjectSuggestionPreview | Record<string, unknown> | null | undefined
): ProjectCleanupDecision | null {
	const decision = asRecord(asRecord(preview)?.decision);
	const question = asString(decision?.question);
	if (!decision || !question || !Array.isArray(decision.choices)) return null;
	const choices: ProjectCleanupDecision['choices'] = [];
	for (const raw of decision.choices) {
		const choice = asRecord(raw);
		const id = asString(choice?.id);
		const label = asString(choice?.label);
		const does = asString(choice?.does);
		if (!choice || !id || !label || !does) continue;
		choices.push({
			id,
			label,
			description: asString(choice.description),
			does,
			stamp: decisionChoiceStamp(choice),
			...(choice.keep === true ? { keep: true } : {})
		});
	}
	if (!choices.some((choice) => !choice.keep)) return null;
	const recommended = asString(decision.recommended_choice_id);
	return {
		question,
		context: asString(decision.context),
		recommended_choice_id:
			recommended && choices.some((choice) => choice.id === recommended) ? recommended : null,
		choices
	};
}

export type ProjectCleanupVerification =
	| {
			ok: true;
			headline: string;
			fingerprint: string;
			operations: Array<Record<string, unknown>>;
			cautions: string[];
	  }
	| { ok: false; diagnostic: ProjectSuggestionIntegrityDiagnostic };

/**
 * Pure: arrange open rows into the change set. `verification` is optional; without it
 * (the inbox index sync) an executable row is counted as executable unverified.
 */
export function buildProjectCleanupView(params: {
	projectId: string;
	rows: ProjectCleanupRowRecord[];
	synthesis?: ProjectCleanupSynthesis | null;
	synthesisAt?: string | null;
	latestRunId?: string | null;
	latestAudit?: ProjectCleanupView['latest_audit'];
	auditIdBySuggestionId?: ReadonlyMap<string, string>;
	verification?: ReadonlyMap<string, ProjectCleanupVerification>;
	/** Recent changes applied without asking (see loadRecentAutoApplied). */
	autoApplied?: ProjectCleanupAutoApplied[];
}): ProjectCleanupView {
	const verification = params.verification;
	const byLineage = new Map<string, ProjectCleanupRowRecord[]>();
	for (const row of params.rows) {
		if (row.status !== 'pending') continue;
		const check = verification?.get(row.id);
		// A change that no longer applies is not offered; the next review pass closes it.
		if (check && !check.ok) continue;
		const lineageId = cleanupLineageId(row);
		const rows = byLineage.get(lineageId) ?? [];
		rows.push(row);
		byLineage.set(lineageId, rows);
	}

	const requestedSection = new Map<string, ProjectCleanupSection>();
	for (const group of params.synthesis?.groups ?? []) {
		for (const id of group.item_ids) {
			if (!requestedSection.has(id)) requestedSection.set(id, group.section);
		}
	}

	const items: ProjectCleanupItem[] = [];
	for (const [lineageId, lineageRows] of byLineage) {
		const rows = [...lineageRows].sort((a, b) => a.updated_at.localeCompare(b.updated_at));
		const lead = rows.at(-1)!;
		const source = cleanupSourceForKind(lead.kind);
		const itemRows: ProjectCleanupItemRow[] = rows.map((row) => {
			const check = verification?.get(row.id);
			const verified = check?.ok ? check : null;
			return {
				suggestion_id: row.id,
				kind: row.kind,
				title: row.title,
				operation_count: row.operations.length,
				verified_headline: verified?.headline ?? null,
				verified_fingerprint: verified?.fingerprint ?? null,
				...(verified ? { verified_operations: verified.operations } : {}),
				...(treeOperations(row.operations).length
					? { tree_operations: treeOperations(row.operations) }
					: {}),
				...(verified?.cautions.length ? { cautions: verified.cautions } : {}),
				updated_at: row.updated_at
			};
		});
		const reviewItems = rows.flatMap((row) =>
			Array.isArray(row.preview?.review_items)
				? (row.preview?.review_items as ProjectSuggestionReviewItem[])
				: []
		);
		const tools = [...new Set(rows.flatMap((row) => row.operations.map((op) => op.tool)))];
		const facts: CleanupItemFacts = {
			source,
			kind: lead.kind,
			executable: rows.some((row) => row.operations.length > 0),
			reversible: rows.some((row) => row.reversible === false) ? false : lead.reversible,
			tools,
			cautions: itemRows.flatMap((row) => row.cautions ?? []),
			hasReviewItems: reviewItems.length > 0
		};
		const rollup = rows
			.map((row) => row.rollup)
			.filter((value): value is ProjectSuggestionRollup => Boolean(value));
		const seenRuns = new Set(rollup.flatMap((value) => value.seen_run_ids ?? []));
		const firstSeen = [
			...rollup.map((value) => value.first_seen_at),
			...rows.map((row) => row.created_at)
		]
			.filter(Boolean)
			.sort()[0];
		const singleVerified = itemRows.length === 1 ? itemRows[0]?.verified_headline : null;
		const autoCheck = rollup.map((value) => readAutoCheck(value.auto_check)).find(Boolean);
		// The latest synthesis's group wins; the section the roll-up stamped on the rows
		// covers items the synthesis did not group.
		const stampedSection = rollup.map((value) => value.section).find(Boolean) ?? null;
		const section = resolveCleanupSection(
			requestedSection.get(lineageId) ?? stampedSection,
			facts
		);
		const decision = cleanupDecisionView(lead.preview);
		items.push({
			id: lineageId,
			source,
			kind: lead.kind,
			section,
			// A decision card is a fork the owner picks, whatever else is true of it.
			ask_kind: decision
				? 'path'
				: cleanupAskKind({ source, section, executable: facts.executable }),
			title: lead.kind === 'freshness_update' ? lead.title : (singleVerified ?? lead.title),
			summary:
				rollup.map((value) => value.summary).find((value) => Boolean(value)) ??
				lead.rationale ??
				null,
			why_now: lead.why_now,
			executable: facts.executable,
			rows: itemRows,
			evidence_refs: dedupeEvidence(rows.flatMap((row) => row.evidence_refs)).slice(0, 8),
			seen_count: Math.max(1, seenRuns.size),
			first_seen_at: firstSeen ?? lead.created_at,
			updated_at: lead.updated_at,
			...(autoCheck ? { auto_check: autoCheck } : {}),
			...(reviewItems.length ? { review_items: reviewItems } : {}),
			...(decision ? { decision } : {}),
			...(source === 'audit'
				? { audit_id: params.auditIdBySuggestionId?.get(lead.id) ?? null }
				: {})
		});
	}

	const itemIds = new Set(items.map((item) => item.id));
	const placed = new Set<string>();
	const groups: ProjectCleanupGroup[] = [];
	for (const group of params.synthesis?.groups ?? []) {
		const members = group.item_ids.filter(
			(id) =>
				itemIds.has(id) &&
				!placed.has(id) &&
				items.find((item) => item.id === id)?.section === group.section
		);
		if (!members.length) continue;
		members.forEach((id) => placed.add(id));
		groups.push({ ...group, item_ids: members });
	}
	for (const section of SECTION_ORDER) {
		const rest = items
			.filter((item) => item.section === section && !placed.has(item.id))
			.sort((a, b) => a.first_seen_at.localeCompare(b.first_seen_at))
			.map((item) => item.id);
		if (rest.length) {
			groups.push({
				title: DEFAULT_GROUP_TITLES[section],
				section,
				item_ids: rest,
				recommendation: null
			});
		}
	}
	groups.sort((a, b) => SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section));

	const counts = { total: items.length, safe_cleanup: 0, needs_call: 0, note: 0 };
	for (const item of items) counts[item.section] += 1;

	return {
		project_id: params.projectId,
		items,
		groups,
		bottom_line: params.synthesis?.bottom_line ?? null,
		recommendation: params.synthesis?.recommendation ?? null,
		synthesized_at: params.synthesisAt ?? params.synthesis?.generated_at ?? null,
		latest_run_id: params.latestRunId ?? null,
		latest_audit: params.latestAudit ?? null,
		counts,
		recently_closed: (params.synthesis?.closed_this_pass ?? []).map((closed) => ({
			...closed,
			at: params.synthesisAt ?? params.synthesis?.generated_at ?? null
		})),
		asks: openCleanupAsks(params.synthesis?.asks, items),
		auto_applied: params.autoApplied ?? []
	};
}

/** Raw move/archive steps for the card's tree preview; never text edits. */
function treeOperations(
	operations: readonly LoopOperation[]
): Array<{ tool: string; args: Record<string, unknown> }> {
	return operations.flatMap((operation) =>
		SAFE_CLEANUP_TOOLS.has(operation.tool) && asRecord(operation.args)
			? [{ tool: operation.tool, args: asRecord(operation.args)! }]
			: []
	);
}

function dedupeEvidence(refs: ProjectSuggestionEvidenceRef[]): ProjectSuggestionEvidenceRef[] {
	const seen = new Set<string>();
	return refs.filter((ref) => {
		if (!ref || typeof ref !== 'object') return false;
		const key = `${ref.entity_type}:${ref.entity_id ?? ref.title}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

export async function loadProjectCleanupRows(
	supabase: AnySupabase,
	projectId: string
): Promise<ProjectCleanupRowRecord[]> {
	const { data, error } = await (supabase as any)
		.from('project_suggestions')
		.select(ROW_SELECT)
		.eq('project_id', projectId)
		.eq('status', 'pending')
		.in('kind', PROJECT_CLEANUP_KINDS as unknown as string[])
		.order('created_at', { ascending: true })
		.limit(200);
	if (error) throw error;
	return ((data ?? []) as unknown[])
		.map(normalizeRow)
		.filter((row): row is ProjectCleanupRowRecord => Boolean(row));
}

function unit(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
		? value
		: null;
}

function readAutoScores(value: unknown): ProjectCleanupAutoApplyScores | null {
	const record = asRecord(value);
	const about = unit(record?.about);
	const wanted = unit(record?.wanted);
	const review = unit(record?.review);
	const safe = unit(record?.safe);
	if (about === null || wanted === null || review === null || safe === null) return null;
	return { about, wanted, review, safe };
}

function readAutoBar(value: unknown): ProjectCleanupAutoApplyBar | null {
	const record = asRecord(value);
	const minAbout = unit(record?.minAbout);
	const minWanted = unit(record?.minWanted);
	const minSafe = unit(record?.minSafe);
	const maxReview = unit(record?.maxReview);
	if (minAbout === null || minWanted === null || minSafe === null || maxReview === null) {
		return null;
	}
	return { minAbout, minWanted, minSafe, maxReview };
}

const AUTO_CHECK_OUTCOMES: readonly ProjectCleanupAutoCheck['outcome'][] = [
	'below_bar',
	'cap',
	'changed',
	'not_applied'
];

const HELD_BACK_KEYS: readonly ProjectCleanupHeldBackKey[] = ['safe', 'review', 'wanted', 'about'];

/**
 * `rollup.auto_check` as the card reads it; null when absent or malformed. Carries the rating
 * and what held the change back, not the worker's tuning facts (model, question set).
 */
function readAutoCheck(value: unknown): ProjectCleanupAutoCheck | null {
	const record = asRecord(value);
	const scores = readAutoScores(record?.scores);
	const bar = readAutoBar(record?.bar);
	const at = asString(record?.at);
	if (!record || !scores || !bar || !at) return null;
	// Known keys only, in the stored order (biggest miss first), each once.
	const stored = Array.isArray(record.held_back_by) ? (record.held_back_by as unknown[]) : null;
	const heldBackBy = stored
		? stored.filter(
				(key, index): key is ProjectCleanupHeldBackKey =>
					HELD_BACK_KEYS.includes(key as ProjectCleanupHeldBackKey) &&
					stored.indexOf(key) === index
			)
		: null;
	return {
		scores,
		bar,
		outcome: AUTO_CHECK_OUTCOMES.find((outcome) => outcome === record.outcome) ?? 'below_bar',
		...(heldBackBy ? { held_back_by: heldBackBy } : {}),
		at,
		run_id: asString(record.run_id)
	};
}

/** How long a change applied without asking stays on the card with its Undo. */
export const AUTO_APPLIED_VISIBLE_DAYS = 7;

/**
 * Changes a review pass applied without asking, newest first, still within the visible window
 * and not undone. Contract with the worker's auto-apply: status 'applied',
 * result.applied_via 'auto', result.headline, result.auto_apply.reason, and result.undone_at
 * once undone.
 */
export async function loadRecentAutoApplied(
	supabase: AnySupabase,
	projectId: string,
	now: Date = new Date()
): Promise<ProjectCleanupAutoApplied[]> {
	const since = new Date(now.getTime() - AUTO_APPLIED_VISIBLE_DAYS * 86_400_000).toISOString();
	const { data, error } = await (supabase as any)
		.from('project_suggestions')
		.select(AUTO_APPLIED_SELECT)
		.eq('project_id', projectId)
		.eq('status', 'applied')
		.eq('result->>applied_via', 'auto')
		.gte('applied_at', since)
		.order('applied_at', { ascending: false })
		.limit(30);
	if (error) throw error;
	return ((data ?? []) as Array<Record<string, unknown>>).flatMap((row) => {
		const entry = autoAppliedFromRow(row);
		return entry ? [entry] : [];
	});
}

/** The columns autoAppliedFromRow reads. */
export const AUTO_APPLIED_SELECT = 'id, kind, title, lineage_id, applied_at, result, reversible';

/** One auto-applied suggestion row as the card shows it; null when undone or malformed. */
export function autoAppliedFromRow(row: Record<string, unknown>): ProjectCleanupAutoApplied | null {
	const id = asString(row.id);
	const appliedAt = asString(row.applied_at);
	const result = asRecord(row.result);
	if (!id || !appliedAt || !result || result.applied_via !== 'auto') return null;
	if (asString(result.undone_at)) return null;
	const autoApply = asRecord(result.auto_apply);
	return {
		item_id: asString(row.kind) === 'freshness_update' ? id : (asString(row.lineage_id) ?? id),
		suggestion_id: id,
		title: asString(result.headline) ?? asString(row.title) ?? 'Cleanup change',
		applied_at: appliedAt,
		reason: asString(autoApply?.reason),
		undoable: row.reversible !== false,
		scores: readAutoScores(autoApply?.scores),
		bar: readAutoBar(autoApply?.bar)
	};
}

/** The newest review pass that wrote a roll-up synthesis (brief v3). */
export async function loadLatestProjectCleanupSynthesis(
	supabase: AnySupabase,
	projectId: string
): Promise<{ runId: string; at: string | null; synthesis: ProjectCleanupSynthesis } | null> {
	// The newest completed pass that carries a roll-up. Light passes are daily at most, so
	// the few newest runs always include it once the roll-up has run.
	const { data: runs, error } = await (supabase as any)
		.from('project_loop_runs')
		.select('id, finished_at, created_at, brief')
		.eq('project_id', projectId)
		.eq('status', 'completed')
		.order('created_at', { ascending: false })
		.limit(5);
	if (error) throw error;
	const data = ((runs ?? []) as Array<Record<string, unknown>>).find((run) =>
		asRecord(asRecord(run.brief)?.cleanup)
	);
	const synthesis = asRecord(asRecord(data?.brief)?.cleanup) as ProjectCleanupSynthesis | null;
	const runId = asString(data?.id);
	if (!runId || !synthesis) return null;
	return {
		runId,
		at: asString(data?.finished_at) ?? asString(data?.created_at),
		synthesis: {
			...synthesis,
			groups: Array.isArray(synthesis.groups) ? synthesis.groups : [],
			closed_this_pass: Array.isArray(synthesis.closed_this_pass)
				? synthesis.closed_this_pass
				: [],
			asks: Array.isArray(synthesis.asks) ? synthesis.asks : []
		}
	};
}

async function loadAuditContext(
	supabase: AnySupabase,
	projectId: string,
	auditSuggestionIds: string[]
): Promise<{
	latest: ProjectCleanupView['latest_audit'];
	bySuggestionId: Map<string, string>;
}> {
	const bySuggestionId = new Map<string, string>();
	const [latestResult, linkResult] = await Promise.all([
		(supabase as any)
			.from('project_audits')
			.select('id, created_at, summary')
			.eq('project_id', projectId)
			.in('status', ['ready', 'reviewed'])
			.order('created_at', { ascending: false })
			.limit(1)
			.maybeSingle(),
		auditSuggestionIds.length
			? (supabase as any)
					.from('project_audit_suggestions')
					.select('audit_id, suggestion_id')
					.in('suggestion_id', auditSuggestionIds)
			: Promise.resolve({ data: [], error: null })
	]);
	if (latestResult.error) throw latestResult.error;
	if (linkResult.error) throw linkResult.error;
	for (const link of (linkResult.data ?? []) as Record<string, unknown>[]) {
		const suggestionId = asString(link.suggestion_id);
		const auditId = asString(link.audit_id);
		if (suggestionId && auditId) bySuggestionId.set(suggestionId, auditId);
	}
	const latestId = asString(latestResult.data?.id);
	return {
		latest: latestId
			? {
					id: latestId,
					created_at: asString(latestResult.data?.created_at),
					summary: asString(latestResult.data?.summary)
				}
			: null,
		bySuggestionId
	};
}

/**
 * The project's cleanup change set. `verify` re-resolves every executable row against the
 * live project (the card needs the verified wording and fingerprints); the inbox index sync
 * skips it and only counts.
 */
export async function loadProjectCleanupView(
	supabase: AnySupabase,
	projectId: string,
	options: { verify?: boolean } = {}
): Promise<ProjectCleanupView> {
	const [rows, latest, autoApplied] = await Promise.all([
		loadProjectCleanupRows(supabase, projectId),
		loadLatestProjectCleanupSynthesis(supabase, projectId),
		// "Done for you" decorates the card; a failed read never blocks it.
		loadRecentAutoApplied(supabase, projectId).catch((error) => {
			console.warn('[ProjectCleanup] could not load auto-applied changes:', error);
			return [] as ProjectCleanupAutoApplied[];
		})
	]);
	const audit = await loadAuditContext(
		supabase,
		projectId,
		rows.filter((row) => row.kind === 'audit_recommendation').map((row) => row.id)
	);
	let verification: Map<string, ProjectCleanupVerification> | undefined;
	if (options.verify) {
		verification = new Map();
		await Promise.all(
			rows
				.filter((row) => row.operations.length > 0)
				.map(async (row) => {
					const result = await verifyProjectSuggestionIntegrity(supabase, {
						projectId,
						operations: row.operations,
						title: row.title,
						preview: row.preview
					});
					verification!.set(
						row.id,
						result.ok
							? {
									ok: true,
									headline: result.summary.headline,
									fingerprint: result.summary.structural_fingerprint,
									operations: result.summary.operations as unknown as Array<
										Record<string, unknown>
									>,
									cautions:
										(result.summary as { cautions?: string[] }).cautions ?? []
								}
							: { ok: false, diagnostic: result.diagnostic }
					);
				})
		);
	}
	return buildProjectCleanupView({
		projectId,
		rows,
		synthesis: latest?.synthesis ?? null,
		synthesisAt: latest?.at ?? null,
		latestRunId: latest?.runId ?? null,
		latestAudit: audit.latest,
		auditIdBySuggestionId: audit.bySuggestionId,
		verification,
		autoApplied
	});
}

/** Code-authored inbox copy for the card: the synthesis line when there is one. */
export function projectCleanupInboxCopy(view: ProjectCleanupView): {
	title: string;
	summary: string;
} {
	const { safe_cleanup: ready, needs_call: calls, note: notes } = view.counts;
	const parts = [
		ready ? `${ready} ready to apply` : null,
		calls ? `${calls} need${calls === 1 ? 's' : ''} your call` : null,
		notes ? `${notes} to know` : null
	].filter(Boolean);
	const countLine = parts.join(' · ');
	return {
		title: view.bottom_line ?? `Project cleanup: ${countLine || 'nothing open'}`,
		summary: view.recommendation ? `${view.recommendation} (${countLine})` : countLine
	};
}
