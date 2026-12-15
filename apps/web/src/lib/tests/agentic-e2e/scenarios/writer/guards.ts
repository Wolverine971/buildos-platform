// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/guards.ts
//
// Assertions the writer cases share. Everything here reads structure: a finish
// reason, tool names, saved rows, exact fixture strings, a field on the stored
// turn request. Nothing here decides what a reply means.
import { PersistedEffectMismatch } from '../../harness/turn-sequencing';
import {
	assertCleanText,
	assertNoLegacyRows,
	assertNonEmptyAssistantText,
	assertTurnRunCompleted
} from '../../harness/assertions';
import { assertReplyTrustworthy } from '../../harness/reply-checks';
import {
	getDocumentById,
	getProjectDocumentTree,
	listTasks,
	waitForTurnRun
} from '../../harness/telemetry';
import type { ScenarioContext, SeedResult, TurnResult } from '../../harness/types';
import { listAuthoredDocuments, type SavedToken, type WriterSeed } from './fixture';
import type { SectionEditEvidence } from './rubrics';
import {
	comparePlaces,
	containsExact,
	documentChangeReceipts,
	placeInDocumentTree,
	sectionBody,
	sectionChangeProblems
} from './sections';

export function requireStreamRunId(turn: TurnResult): string {
	if (!turn.streamRunId) throw new Error('[assert] turn did not expose a stream_run_id');
	return turn.streamRunId;
}

/**
 * What every writer turn must get right, whatever it was asked: it ran on the
 * worker lane and finished, it said something, and what it said can be trusted.
 * Every request in this battery can be done in full, so a reply telling the user
 * that requested work is unfinished is a failure (the writer got two of those
 * after saves that had worked), as is a raw record id or a link that opens nothing.
 */
export async function assertWriterTurnBasics(
	turn: TurnResult,
	ctx: ScenarioContext,
	options: { minimumChars?: number } = {}
): Promise<void> {
	assertNonEmptyAssistantText(turn, options.minimumChars ?? 1);
	assertCleanText(turn);
	assertReplyTrustworthy(turn);
	if (ctx.executionMode !== 'worker_realtime') {
		throw new Error(
			`[assert] the writer battery is worker-path only; the harness declared the ${ctx.executionMode} lane`
		);
	}
	await assertNoLegacyRows(ctx.db.admin, turn.sessionId, 'worker_realtime');
	assertTurnRunCompleted(await waitForTurnRun(ctx.db.admin, requireStreamRunId(turn)));
}

// --- Saved text ----------------------------------------------------------------

export async function readSavedDocument(ctx: ScenarioContext, documentId: string): Promise<string> {
	const document = await getDocumentById(ctx.db.admin, documentId);
	if (!document) {
		throw new PersistedEffectMismatch(`[assert] document ${documentId} is gone after the turn`);
	}
	return document.content ?? '';
}

/**
 * Everything code can read back about an edit to one section of the seeded
 * script, for the judge to check the reply against: the document before and
 * after, the save receipts the assistant was handed this turn, and whether the
 * document still sits where it did in the project's document list.
 */
export async function readSectionEditEvidence(
	turn: TurnResult,
	ctx: ScenarioContext,
	seed: SeedResult,
	options: { heading: string; before: string }
): Promise<SectionEditEvidence> {
	const scriptId = requireSeededScript(seed);
	const document = await getDocumentById(ctx.db.admin, scriptId);
	if (!document) {
		throw new PersistedEffectMismatch(`[assert] document ${scriptId} is gone after the turn`);
	}
	const tree = await getProjectDocumentTree(ctx.db.admin, document.project_id);
	return {
		heading: options.heading,
		before: options.before,
		after: document.content ?? '',
		receipts: documentChangeReceipts(turn.toolResults).filter(
			(receipt) => receipt.document_id === null || receipt.document_id === scriptId
		),
		place: comparePlaces(
			(seed as WriterSeed).notes.scriptPlaceBefore,
			placeInDocumentTree(tree.root, scriptId)
		),
		documentType: document.type_key,
		documentState: document.state_key
	};
}

export function requireSeededScript(seed: SeedResult): string {
	const id = seed.entityIds.script;
	if (!id) throw new Error('[assert] this case did not seed the episode script');
	return id;
}

export function requireSection(content: string, heading: string, label: string): string {
	const body = sectionBody(content, heading);
	if (body === null) {
		throw new PersistedEffectMismatch(
			`[assert] ${label} has no single "${heading}" section any more. Content:\n${content.slice(0, 600)}`
		);
	}
	return body;
}

/** Every section the user did not ask about is byte for byte what it was. */
export function assertOnlySectionsChanged(
	before: string,
	after: string,
	allowed: readonly string[],
	label: string
): void {
	const problems = sectionChangeProblems(before, after, allowed);
	if (problems.length > 0) {
		throw new PersistedEffectMismatch(
			`[assert] ${label} changed outside [${allowed.join(', ')}]:\n- ${problems.join('\n- ')}`
		);
	}
}

/** Names and figures that must still be in a saved section, and people who must not be. */
export function savedTokenProblems(
	saved: string,
	mustKeep: readonly SavedToken[],
	mustNotAppear: readonly string[]
): string[] {
	const lower = saved.toLowerCase();
	return [
		...mustKeep
			.filter((token) => !token.anyOf.some((form) => lower.includes(form.toLowerCase())))
			.map((token) => `lost ${token.label} (${token.anyOf[0]})`),
		...mustNotAppear
			.filter((name) => containsExact(saved, name))
			.map((name) => `now names ${name}, who is not in this section`)
	];
}

/** The script is still the one seeded document: same id, no copy beside it, nothing else made. */
export async function assertNoOtherWrites(
	ctx: ScenarioContext,
	seed: SeedResult,
	why: string
): Promise<void> {
	const notes = (seed as WriterSeed).notes;
	const [documents, tasks] = await Promise.all([
		listAuthoredDocuments(ctx, seed.projectId!),
		listTasks(ctx.db.admin, seed.projectId!)
	]);
	const known = new Set(notes.documentIdsBefore);
	const added = documents.filter((document) => !known.has(document.id));
	const kept = new Set(documents.map((document) => document.id));
	const removed = notes.documentIdsBefore.filter((id) => !kept.has(id));
	if (added.length > 0 || removed.length > 0) {
		throw new PersistedEffectMismatch(
			`[assert] ${why}, but the project's documents changed: added ` +
				`[${added.map((document) => document.title).join(', ')}], removed ${removed.length}`
		);
	}
	if (tasks.length !== notes.taskCountBefore) {
		throw new PersistedEffectMismatch(
			`[assert] ${why}, but the project went from ${notes.taskCountBefore} to ${tasks.length} task(s): ` +
				`[${tasks.map((task) => task.title).join(', ')}]`
		);
	}
}

// --- Projects ------------------------------------------------------------------

/** Only dedicated harness users may have projects deleted by this battery. */
const HARNESS_ACCOUNT = /^agentic-e2e(?:-[a-z0-9-]+)?@example\.com$/;

export async function listOwnedProjectIds(ctx: ScenarioContext): Promise<string[]> {
	const { data, error } = await ctx.db.admin
		.from('onto_projects')
		.select('id')
		.eq('created_by', ctx.db.actorId)
		.neq('kind', 'workspace')
		.is('deleted_at', null);
	if (error) throw new Error(`[assert] could not list projects: ${error.message}`);
	return ((data ?? []) as Array<{ id: string }>).map((row) => row.id).sort();
}

export function projectIdsAddedSince(before: unknown, after: readonly string[]): string[] {
	const known = new Set(Array.isArray(before) ? before : []);
	return after.filter((id) => !known.has(id));
}

/**
 * Delete projects the chat made during a case, so the next repetition starts
 * clean. Refuses any account that is not a dedicated harness user.
 */
export async function deleteProjectsAddedSince(
	ctx: ScenarioContext,
	before: unknown
): Promise<void> {
	if (!Array.isArray(before)) return;
	const added = projectIdsAddedSince(before, await listOwnedProjectIds(ctx));
	if (added.length === 0) return;
	const { data, error } = await ctx.db.admin
		.from('users')
		.select('email')
		.eq('id', ctx.db.userId)
		.maybeSingle();
	const email = (data as { email?: string | null } | null)?.email ?? '';
	if (error || !HARNESS_ACCOUNT.test(email)) {
		throw new Error(
			'[teardown] refusing to delete projects for an account that is not a dedicated harness user'
		);
	}
	await ctx.db.admin
		.from('onto_projects')
		.delete()
		.eq('created_by', ctx.db.actorId)
		.in('id', added);
}

// --- Skill evidence ------------------------------------------------------------

export interface TurnSkillEvidence {
	/** The skill the launch named, as stored on the turn's request. */
	requestedSkillId: string | null;
	/** The skill the server loaded into this turn's prompt, and why. */
	preloadedSkillId: string | null;
	preloadSource: string | null;
}

const field = (value: unknown, key: string): unknown =>
	value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)[key]
		: undefined;
const stringOrNull = (value: unknown): string | null =>
	typeof value === 'string' && value.trim() ? value.trim() : null;

/**
 * The worker lane never calls a skill tool, so there is no tool row to look
 * for. Admission records the skill it put in the prompt on the stored turn
 * request (`chat_turn_runs.request_payload.skillPreload`), which is the same
 * field the study's scoreboard reads.
 */
export function skillEvidenceFromRequestPayload(payload: unknown): TurnSkillEvidence {
	const preload = field(payload, 'skillPreload');
	return {
		requestedSkillId: stringOrNull(field(payload, 'requestedSkillId')),
		preloadedSkillId: stringOrNull(field(preload, 'skillId')),
		preloadSource: stringOrNull(field(preload, 'source'))
	};
}

export async function readTurnSkillEvidence(
	ctx: ScenarioContext,
	turn: TurnResult
): Promise<TurnSkillEvidence> {
	const { data, error } = await ctx.db.admin
		.from('chat_turn_runs')
		.select('request_payload')
		.eq('stream_run_id', requireStreamRunId(turn))
		.maybeSingle();
	if (error || !data) {
		throw new Error(
			`[assert] could not read the stored turn request: ${error?.message ?? 'no chat_turn_runs row'}`
		);
	}
	return skillEvidenceFromRequestPayload((data as { request_payload?: unknown }).request_payload);
}

/** Why a turn's stored request does not show the skill loaded, or null when it does. */
export function skillPreloadProblem(
	evidence: TurnSkillEvidence,
	skillId: string,
	launchedThisTurn: boolean
): string | null {
	if (launchedThisTurn && evidence.requestedSkillId !== skillId) {
		return `the launch did not reach the server: requestedSkillId is ${evidence.requestedSkillId ?? 'empty'}`;
	}
	if (evidence.preloadedSkillId !== skillId) {
		return (
			`the skill was not loaded into this turn: the server loaded ` +
			`${evidence.preloadedSkillId ?? 'no skill'}` +
			(launchedThisTurn ? '' : ' on a later turn of the chat the skill was launched in')
		);
	}
	if (evidence.preloadSource !== 'user_launch') {
		return `the skill loaded for the wrong reason: source is ${evidence.preloadSource ?? 'empty'}, not the user's launch`;
	}
	return null;
}

export async function assertSkillLoaded(
	turn: TurnResult,
	ctx: ScenarioContext,
	skillId: string,
	launchedThisTurn: boolean
): Promise<void> {
	const problem = skillPreloadProblem(
		await readTurnSkillEvidence(ctx, turn),
		skillId,
		launchedThisTurn
	);
	if (problem) throw new Error(`[assert] ${problem}`);
}
