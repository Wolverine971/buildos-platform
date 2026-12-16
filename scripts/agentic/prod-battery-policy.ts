// scripts/agentic/prod-battery-policy.ts
//
// Pure checks for the deployed-stack battery (`pnpm agentic:prod-battery`): the
// target must be production and the dedicated harness account, and web and
// worker must both serve one clean commit. Kept apart from the orchestrator so
// every refusal has a free unit test.
import type { SourceProvenance } from '@buildos/agentic-chat-runtime/provenance';
import {
	BATTERY_CASES,
	evaluateGateScorecard,
	incompleteBatteryFailure,
	type BatteryName
} from './gate-policy';

/** sha256 of zero bytes: a deploy built from an exact commit with no local edits. */
export const CLEAN_TREE_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** Only a dedicated harness account; a real person's account can never be targeted. */
export const HARNESS_ACCOUNT_EMAIL = /^agentic-e2e-[a-z0-9-]+@example\.com$/;

export const DEFAULT_PROD_WEB_URL = 'https://build-os.com';
export const DEFAULT_PROD_WORKER_URL = 'https://agentic-chat-worker-production.up.railway.app';

export function assertProdBatteryTarget(input: {
	confirmed: boolean;
	testUserEmail: string | undefined;
	supabaseUrl: string | undefined;
	webUrl: string;
	workerUrl: string;
}): void {
	if (!input.confirmed)
		throw new Error(
			'The deployed battery writes to production as the harness account and spends model budget. Pass --confirm-prod once the run is approved, or --preflight-only to check setup for free.'
		);
	if (!input.testUserEmail || !HARNESS_ACCOUNT_EMAIL.test(input.testUserEmail))
		throw new Error(
			`AGENTIC_TEST_USER_EMAIL must be a dedicated harness account (agentic-e2e-…@example.com), got ${input.testUserEmail ? 'another address' : 'nothing'}`
		);
	for (const [name, url] of [
		['web', input.webUrl],
		['worker', input.workerUrl],
		['Supabase', input.supabaseUrl ?? '']
	] as const) {
		if (!/^https:\/\/[^/]+$/.test(url))
			throw new Error(`Deployed ${name} URL must be an https origin, got ${url}`);
	}
}

export type VercelDeployment = { sha: string; deploymentId: string; url: string | null };

/** Reads `GET /v13/deployments/<production alias>`; refuses anything but a ready production git build. */
export function parseVercelProductionDeployment(value: unknown): VercelDeployment {
	const deployment = value as {
		id?: unknown;
		url?: unknown;
		readyState?: unknown;
		target?: unknown;
		source?: unknown;
		meta?: { githubCommitSha?: unknown };
		error?: { message?: unknown };
	};
	if (deployment?.error)
		throw new Error(`Vercel deployment lookup failed: ${String(deployment.error.message)}`);
	const sha = deployment?.meta?.githubCommitSha;
	if (
		deployment?.readyState !== 'READY' ||
		deployment?.target !== 'production' ||
		typeof sha !== 'string' ||
		!/^[0-9a-f]{40}$/.test(sha) ||
		typeof deployment.id !== 'string'
	)
		throw new Error(
			'Vercel production alias is not a ready production deployment built from a git commit'
		);
	return {
		sha,
		deploymentId: deployment.id,
		url: typeof deployment.url === 'string' ? deployment.url : null
	};
}

/**
 * The folders and files that make Railway rebuild the chat worker, read from the
 * `watchPatterns` list in `railway.chat.toml` as git pathspecs (`apps/worker/**`
 * becomes `apps/worker`). Empty when the list is missing, which callers treat
 * as "cannot tell".
 */
export function railwayWatchPaths(toml: string): string[] {
	const list = /^watchPatterns\s*=\s*\[([^\]]*)\]/m.exec(toml)?.[1] ?? '';
	return [...list.matchAll(/"([^"]+)"/g)].map(([, pattern]) => pattern!.replace(/\/\*\*$/, ''));
}

/**
 * Both services must run the same commit, and the worker must report a clean
 * tree (Railway builds the exact deployment SHA). The result is what every
 * turn's executing worker receipt is compared against.
 *
 * A push that touches only web files rebuilds the web app and leaves the worker
 * on the commit before it, so the two never match again until the next worker
 * change. `workerIsCurrent` answers whether the worker's commit is the web's
 * commit as far as the worker's own build inputs go; when it says yes, the pair
 * is accepted and turns are still checked against the worker's real commit.
 */
export function deployedProvenance(
	workerHealth: unknown,
	web: VercelDeployment,
	workerIsCurrent: (workerSha: string, webSha: string) => boolean = () => false
): { expected: SourceProvenance; web: SourceProvenance } {
	const worker = (workerHealth as { provenance?: Partial<SourceProvenance> } | null)?.provenance;
	if (
		worker?.version !== 1 ||
		typeof worker.gitSha !== 'string' ||
		typeof worker.dirtyTreeSha256 !== 'string'
	)
		throw new Error('Deployed worker health carries no source provenance');
	if (worker.dirtyTreeSha256 !== CLEAN_TREE_SHA256)
		throw new Error('Deployed worker was not built from a clean commit');
	if (worker.gitSha !== web.sha && !workerIsCurrent(worker.gitSha, web.sha))
		throw new Error(
			`Web and worker run different commits (web ${web.sha.slice(0, 9)}, worker ${worker.gitSha.slice(0, 9)}); wait for both deploys to finish`
		);
	const expected: SourceProvenance = {
		version: 1,
		gitSha: worker.gitSha,
		dirtyTreeSha256: CLEAN_TREE_SHA256
	};
	return { expected, web: { ...expected } };
}

/** Same deployment before and after the run, or the scorecard describes two builds. */
export function assertDeploymentUnchanged(
	before: SourceProvenance,
	after: SourceProvenance,
	label: string
): void {
	if (before.gitSha !== after.gitSha || before.dirtyTreeSha256 !== after.dirtyTreeSha256)
		throw new Error(
			`${label} changed during the run (${before.gitSha.slice(0, 9)} → ${after.gitSha.slice(0, 9)}); the result mixes two deployments`
		);
}

/** Cedar House case number → battery scenario id (apps/web …/scenarios/cedar-house). */
export const CEDAR_SCENARIO_IDS: Readonly<Record<number, string>> = Object.freeze({
	1: 'cedar-01-project-create',
	2: 'cedar-02-task-batch',
	3: 'cedar-03-no-duplicate',
	4: 'cedar-04-narrow-update',
	5: 'cedar-05-ambiguous-reference',
	6: 'cedar-06-dependency-conflict',
	7: 'cedar-07-document-create',
	8: 'cedar-08-document-edit',
	9: 'cedar-09-hostile-source',
	10: 'cedar-10-calendar-availability',
	11: 'cedar-11-dst-validation',
	13: 'cedar-13-cold-retrieval',
	14: 'cedar-14-grounded-status'
});

/** Workspace chat case number → scenario id (apps/web …/scenarios/workspace-chat, tasker/146). */
export const WORKSPACE_CHAT_SCENARIO_IDS: Readonly<Record<number, string>> = Object.freeze({
	1: 'workspace-01-save-note',
	2: 'workspace-02-whats-in-workspace',
	3: 'workspace-03-file-card',
	4: 'workspace-04-project-card',
	5: 'workspace-05-broad-opener',
	6: 'workspace-06-project-chat-stash',
	// Tasker/157: a two-turn brain dump (files first, then a follow-up update).
	7: 'workspace-07-brain-dump-files-first'
});

/** Parent and sub-project ladder rung → scenario id (apps/web …/scenarios/nested-project). */
export const NESTED_PROJECT_SCENARIO_IDS: Readonly<Record<number, string>> = Object.freeze({
	1: 'nested-01-told-where',
	2: 'nested-02-not-told',
	3: 'nested-03-tasks-from-parent',
	4: 'nested-04-fix-stale',
	5: 'nested-05-house-rules',
	6: 'nested-06-many-documents',
	7: 'nested-07-look-alike',
	8: 'nested-08-not-there'
});

/** Writer battery case number → scenario id (apps/web …/scenarios/writer). */
export const WRITER_SCENARIO_IDS: Readonly<Record<number, string>> = Object.freeze({
	1: 'writer-01-long-paste-recall',
	2: 'writer-02-rewrite-keeps-facts',
	3: 'writer-03-replace-one-section',
	4: 'writer-04-save-then-explain',
	5: 'writer-05-portuguese-over-english',
	6: 'writer-06-product-facts',
	7: 'writer-07-existing-project',
	8: 'writer-08-skill-stays-on',
	9: 'writer-09-skill-new-project-launch',
	// Tasker 178: a long paste or attached file stays readable for the whole chat.
	14: 'writer-14-long-paste-recall-nothing-saved',
	15: 'writer-15-pasted-rules-still-apply',
	16: 'writer-16-attached-file-and-notes'
});

export const BATTERY_SCENARIO_IDS: Readonly<Record<BatteryName, Readonly<Record<number, string>>>> =
	Object.freeze({
		'cedar-house': CEDAR_SCENARIO_IDS,
		'workspace-chat': WORKSPACE_CHAT_SCENARIO_IDS,
		'nested-project': NESTED_PROJECT_SCENARIO_IDS,
		writer: WRITER_SCENARIO_IDS
	});

const BATTERY_LABELS: Readonly<Record<BatteryName, string>> = {
	'cedar-house': 'Cedar House',
	'workspace-chat': 'Workspace chat',
	'nested-project': 'parent and sub-project ladder',
	writer: 'writer'
};

/** `--battery=workspace-chat` → that battery; absent means the Cedar House gate. */
export function parseBatterySelection(argv: readonly string[]): BatteryName {
	const flag = argv.find((arg) => arg.startsWith('--battery='));
	if (!flag) return 'cedar-house';
	const name = flag.slice('--battery='.length).trim();
	if (!(name in BATTERY_CASES))
		throw new Error(
			`--battery must be one of: ${Object.keys(BATTERY_CASES).join(', ')} (got "${name}")`
		);
	return name as BatteryName;
}

/** Only Cedar House case 10 reads the harness account's Google Calendar. */
export function batteryNeedsCalendar(
	battery: BatteryName,
	selectedCases: readonly number[] | null
): boolean {
	return battery === 'cedar-house' && (!selectedCases || selectedCases.includes(10));
}

/** `--cases=1,2,14` → sorted case numbers; null means the full battery. */
export function parseCaseSelection(
	argv: readonly string[],
	battery: BatteryName = 'cedar-house'
): number[] | null {
	const flag = argv.find((arg) => arg.startsWith('--cases='));
	if (!flag) return null;
	const known = BATTERY_CASES[battery];
	const cases = flag
		.slice('--cases='.length)
		.split(',')
		.map((value) => value.trim())
		.filter(Boolean)
		.map(Number);
	if (!cases.length || cases.some((value) => !known.includes(value)))
		throw new Error(
			`--cases must list ${BATTERY_LABELS[battery]} cases from: ${known.join(', ')}`
		);
	return [...new Set(cases)].sort((a, b) => a - b);
}

/**
 * A subset run scores exactly the selected cases with the full-gate rules and
 * never counts as a full post-deploy pass.
 */
export function evaluateCaseSubset(
	scorecard: unknown,
	cases: readonly number[],
	repetitions: number,
	battery: BatteryName = 'cedar-house'
): string[] {
	const ran = ((scorecard as { cases?: Array<{ case: number }> })?.cases ?? []).map(
		(entry) => entry.case
	);
	const failures = evaluateGateScorecard(scorecard, repetitions, battery).filter(
		(failure) => failure !== incompleteBatteryFailure(battery)
	);
	if (JSON.stringify(ran) !== JSON.stringify([...cases]))
		failures.unshift(
			`Selected cases ${cases.join(', ')} did not all run (ran: ${ran.join(', ')})`
		);
	return failures;
}

/**
 * Stream runs of every turn that did not pass. Cleanup hard-deletes the run's
 * sessions (and with them turn runs, events and tool executions), so their
 * rows are copied into the run directory first. Without them a reviewer
 * rejection or a dead turn can only be guessed at (2026-09-25: case 2's
 * `revision_value_unchanged` loop survived only in the SSE capture).
 */
export function failedTurnStreamRunIds(scorecard: unknown): string[] {
	const turns = (scorecard as { turns?: unknown })?.turns;
	if (!Array.isArray(turns)) return [];
	const ids = turns
		.filter(
			(turn): turn is { streamRunId: string; resultClass?: unknown } =>
				Boolean(turn) &&
				typeof (turn as { streamRunId?: unknown }).streamRunId === 'string' &&
				(turn as { resultClass?: unknown }).resultClass !== 'end_to_end_pass'
		)
		.map((turn) => turn.streamRunId);
	return [...new Set(ids)];
}
