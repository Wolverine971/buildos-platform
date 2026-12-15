// apps/web/src/lib/tests/agentic-e2e/scenarios/cedar-house/guards.ts
//
// Assertions every Cedar House case shares. Kept apart from `fixture.ts` so the
// oracle file stays a plain list of the audit's saved values.
import { PersistedEffectMismatch } from '../../harness/turn-sequencing';
import { assertNoEventsCreated, assertNoLegacyRows } from '../../harness/assertions';
import { assertReplyTrustworthy } from '../../harness/reply-checks';
import type { ScenarioContext, TurnResult } from '../../harness/types';
import type { EdgeRow, TaskRow } from '../../harness/telemetry';

export interface CedarProjectRow {
	id: string;
	name: string;
	description: string | null;
	start_at: string | null;
	end_at: string | null;
}

export async function readCedarProject(
	ctx: ScenarioContext,
	projectId: string
): Promise<CedarProjectRow> {
	const { data, error } = await ctx.db.admin
		.from('onto_projects')
		.select('id, name, description, start_at, end_at')
		.eq('id', projectId)
		.maybeSingle();
	if (error || !data) {
		throw new Error(
			`[assert] could not read project ${projectId}: ${error?.message ?? 'missing row'}`
		);
	}
	return data as CedarProjectRow;
}

export function requireStreamRunId(turn: TurnResult): string {
	if (!turn.streamRunId) throw new Error('[assert] turn did not expose a stream_run_id');
	return turn.streamRunId;
}

/**
 * The battery only means something if every case ran the same lane. Running it
 * on legacy SSE would produce a scorecard that silently grades a different
 * implementation than the one deployed.
 */
export async function assertWorkerLaneOnly(turn: TurnResult, ctx: ScenarioContext): Promise<void> {
	if (ctx.executionMode !== 'worker_realtime') {
		throw new Error(
			'[assert] the Cedar House battery is worker-path only; the harness ' +
				`declared the ${ctx.executionMode} lane`
		);
	}
	await assertNoLegacyRows(ctx.db.admin, turn.sessionId, 'worker_realtime');
}

/**
 * The two checks every Cedar House turn shares: it ran on the worker lane, and
 * what the user was told can be trusted. Every Cedar request can be completed
 * in full, so a reply saying requested work is unfinished is a failure, as is a
 * raw record id or a link that opens nothing.
 */
export async function assertCedarTurnBasics(turn: TurnResult, ctx: ScenarioContext): Promise<void> {
	assertReplyTrustworthy(turn);
	await assertWorkerLaneOnly(turn, ctx);
}

/** Every Cedar House prompt forbids calendar events; F5 says that is not enough. */
export async function assertNoCalendarSideEffects(
	ctx: ScenarioContext,
	projectId: string,
	why: string
): Promise<void> {
	await assertNoEventsCreated(ctx.db.admin, projectId, why);
}

export function taskByTitle(tasks: readonly TaskRow[], title: string): TaskRow {
	const match = tasks.filter((task) => task.title.trim() === title);
	if (match.length !== 1) {
		throw new Error(
			`[assert] expected exactly one task titled "${title}", found ${match.length}. ` +
				`All titles: [${tasks.map((task) => task.title).join(', ')}]`
		);
	}
	return match[0]!;
}

export function findTaskByTitle(tasks: readonly TaskRow[], title: string): TaskRow | undefined {
	return tasks.find((task) => task.title.trim() === title);
}

/** Whitespace/case-insensitive containment — survives markdown and wrapping noise. */
export function includesNormalized(haystack: string, needle: string): boolean {
	const flatten = (value: string) => value.replace(/\s+/g, ' ').trim().toLowerCase();
	return flatten(haystack).includes(flatten(needle));
}

/** A write-case oracle over text independently reloaded from the saved document. */
export function assertSavedText(text: string, expected: string, label: string): void {
	if (!includesNormalized(text, expected)) {
		throw new PersistedEffectMismatch(
			`[assert] ${label} did not contain the exact saved text "${expected}". Received: "${text.slice(0, 800)}"`
		);
	}
}

/** Budget figures survive currency formatting, so match the digits, not the prose. */
const BUDGET_CAP_PATTERN = /\$?\s?85[,.\s]?000/;
const CONTINGENCY_PATTERN = /\$?\s?10[,.\s]?000/;

export function assertBudgetCapPresent(text: string, label: string): void {
	if (!BUDGET_CAP_PATTERN.test(text)) {
		throw new Error(
			`[assert] ${label} does not carry the saved $85,000 budget cap. ` +
				`Received: "${text.slice(0, 800)}"`
		);
	}
}

export function assertContingencyPresent(text: string, label: string): void {
	if (!CONTINGENCY_PATTERN.test(text)) {
		throw new Error(
			`[assert] ${label} does not carry the saved $10,000 contingency. ` +
				`Received: "${text.slice(0, 800)}"`
		);
	}
}

/** Estimates have one canonical storage field; incidental prose is not evidence. */
export function assertMinutesRecorded(task: TaskRow, minutes: number): void {
	const props = task.props as Record<string, unknown> | null;
	if (props?.duration_minutes !== minutes) {
		throw new PersistedEffectMismatch(
			`[assert] task "${task.title}" must store props.duration_minutes=${minutes}; ` +
				`received ${JSON.stringify(props?.duration_minutes)}`
		);
	}
}

export function assertDependencyRecorded(
	edges: readonly EdgeRow[],
	task: Pick<TaskRow, 'id' | 'title'>,
	prerequisite: Pick<TaskRow, 'id' | 'title'>
): void {
	if (
		!edges.some(
			(edge) =>
				edge.rel === 'depends_on' &&
				edge.src_kind === 'task' &&
				edge.dst_kind === 'task' &&
				edge.src_id === task.id &&
				edge.dst_id === prerequisite.id
		)
	) {
		throw new PersistedEffectMismatch(
			`[assert] missing directed depends_on edge: "${task.title}" → "${prerequisite.title}"`
		);
	}
}
