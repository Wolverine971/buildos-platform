// apps/worker/src/workers/link-filer/linkFilerWorker.ts
//
// link_filer: queued 2 minutes after a task, plan or milestone lands in a project (trigger
// private.enqueue_link_filer, one pending run per project, owners with flag 'link_filer').
// Reads the project's tree and every recent item that has no home, asks the decision model
// "where does this belong?" (one multiple-choice question per item), and:
//   - confident and still unplaced: files it through the normal relationship save path
//     (merge mode, so it fails safe if someone placed it meanwhile), logs it on the project,
//     and tells the chat that made it ("I filed ... tell me if any should go elsewhere");
//   - plausible: records a suggestion (shown by a later surface);
//   - otherwise: leaves it loose, and asks again only once a newer home appears.
// Anything someone placed is never touched, and a filed item is never moved again.
// Policy and measured accuracy: docs/research/jev-link-filer-2026-12/README.md.
import type { Json, LinkFilerJobMetadata, LinkFilerResult } from '@buildos/shared-types';
import { JevClient, type JevDecider, LLMUsageLogger } from '@buildos/smart-llm';
import {
	applyRelationshipMutationPlan,
	prepareRelationshipMutationPlan
} from '@buildos/shared-agent-ops/ontology/auto-organizer.service';
import {
	buildLinkFilerRequests,
	buildProjectTree,
	decideHome,
	homeQuestionKey,
	LINK_FILER_POLICY,
	type FilerGraph,
	type FilerItem,
	type FilerRow,
	type LinkFilerRequest
} from '@buildos/shared-agent-ops/ontology/link-filer';
import { interpretLink, type LinkInput } from '@buildos/shared-agent-ops/ontology/link-meaning';
import { supabase as defaultSupabase } from '../../lib/supabase';
import type { ProcessingJob } from '../../lib/supabaseQueue';
import {
	filingNote,
	type FilingForNote,
	LINK_FILER_BACKFILL_BATCH,
	LINK_FILER_MAX_ITEMS_PER_RUN,
	LINK_FILER_NOTE_WINDOW_MS,
	type PriorDecision,
	rowTitle,
	selectItemsToFile
} from './linkFiler';

/** Feature flag name; a row with enabled = false switches the filer off for that person. */
export const LINK_FILER_FLAG = 'link_filer';
export const LINK_FILER_OPERATION_TYPE = 'link_filer';
const DAILY_RUN_CAP = 40;
const MAX_DEFERS = 5;
const DEFER_SECONDS = 90;
const REQUEST_CHARS = 600;
/** A chat message counts as the item's request if sent at most this long before it was made. */
const REQUEST_WINDOW_MS = 30 * 60_000;

// The worker's client is typed against the generated schema; the filer reads a handful of tables
// with explicit column lists, so it uses a loose client type (as the radar's data port does).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export type LinkFilerDeps = {
	supabase: Db;
	jev: JevDecider | null;
	now: () => Date;
};

let defaultJev: JevDecider | null | undefined;

function defaultDecider(): JevDecider | null {
	if (defaultJev !== undefined) return defaultJev;
	const apiKey = process.env.PRIVATE_OPENROUTER_API_KEY?.trim();
	defaultJev = apiKey
		? new JevClient({
				apiKey,
				timeoutMs: 8_000,
				retryOnce: true,
				title: 'BuildOS link filer',
				usage: new LLMUsageLogger({ supabase: defaultSupabase as never })
			})
		: null;
	return defaultJev;
}

const ROW_COLUMNS = 'id, description, state_key, created_at, updated_at, deleted_at, archived_at';

async function loadGraph(db: Db, projectId: string): Promise<FilerGraph> {
	const rows = async (table: string, extra: string): Promise<FilerRow[]> => {
		const { data, error } = await db
			.from(table)
			.select(`${ROW_COLUMNS}, ${extra}`)
			.eq('project_id', projectId);
		if (error) throw new Error(`Could not read ${table}: ${error.message}`);
		return (data ?? []) as FilerRow[];
	};
	const [goals, milestones, plans, tasks, edges] = await Promise.all([
		rows('onto_goals', 'name, target_date'),
		rows('onto_milestones', 'title, due_at'),
		rows('onto_plans', 'name'),
		rows('onto_tasks', 'title'),
		db
			.from('onto_edges')
			.select('src_kind, src_id, rel, dst_kind, dst_id')
			.eq('project_id', projectId)
	]);
	if (edges.error) throw new Error(`Could not read links: ${edges.error.message}`);
	return { goals, milestones, plans, tasks, edges: (edges.data ?? []) as LinkInput[] };
}

/** The chat (if any) each item was made in, and what the person typed just before. */
async function loadChatOrigins(
	db: Db,
	projectId: string,
	items: ReadonlyArray<{ id: string; createdAt: string | null }>
): Promise<Map<string, { sessionId: string; request: string | null }>> {
	const origins = new Map<string, { sessionId: string; request: string | null }>();
	if (items.length === 0) return origins;
	const { data: logs, error } = await db
		.from('onto_project_logs')
		.select('entity_id, chat_session_id')
		.eq('project_id', projectId)
		.eq('action', 'created')
		.in(
			'entity_id',
			items.map((item) => item.id)
		)
		.not('chat_session_id', 'is', null);
	if (error) throw new Error(`Could not read the project log: ${error.message}`);
	const sessionOf = new Map<string, string>();
	for (const log of (logs ?? []) as Array<{ entity_id: string; chat_session_id: string }>) {
		sessionOf.set(log.entity_id, log.chat_session_id);
	}
	const sessions = [...new Set(sessionOf.values())];
	const messagesBySession = new Map<string, Array<{ content: string; at: number }>>();
	await Promise.all(
		sessions.map(async (sessionId) => {
			const { data, error: messageError } = await db
				.from('chat_messages')
				.select('content, created_at')
				.eq('session_id', sessionId)
				.eq('role', 'user')
				.order('created_at', { ascending: false })
				.limit(20);
			if (messageError) return; // the request is a clue, not a requirement
			messagesBySession.set(
				sessionId,
				((data ?? []) as Array<{ content: string; created_at: string }>).map((m) => ({
					content: m.content,
					at: Date.parse(m.created_at)
				}))
			);
		})
	);
	for (const item of items) {
		const sessionId = sessionOf.get(item.id);
		if (!sessionId) continue;
		const madeAt = Date.parse(item.createdAt ?? '');
		const request = (messagesBySession.get(sessionId) ?? []).find(
			(m) => m.at <= madeAt && madeAt - m.at <= REQUEST_WINDOW_MS
		);
		origins.set(item.id, {
			sessionId,
			request: request ? request.content.slice(0, REQUEST_CHARS) : null
		});
	}
	return origins;
}

async function chatTurnActive(db: Db, sessionIds: readonly string[]): Promise<boolean> {
	if (sessionIds.length === 0) return false;
	const { data, error } = await db
		.from('chat_turn_runs')
		.select('id')
		.in('session_id', [...sessionIds])
		.in('status', ['queued', 'running'])
		.limit(1);
	if (error) return true; // fail closed: wait rather than race the chat
	return Array.isArray(data) && data.length > 0;
}

/** Home links of one item, read fresh just before and after writing. */
async function homeLinksOf(db: Db, itemId: string) {
	const { data, error } = await db
		.from('onto_edges')
		.select('id, src_kind, src_id, rel, dst_kind, dst_id')
		.or(`src_id.eq.${itemId},dst_id.eq.${itemId}`);
	if (error) throw new Error(`Could not read the item's links: ${error.message}`);
	return ((data ?? []) as Array<LinkInput & { id: string }>).filter((edge) => {
		const link = interpretLink(edge);
		return link.meaning === 'home' && link.child.id === itemId;
	});
}

/**
 * Queue another run for this project. The queue's dedup index covers pending AND processing jobs,
 * so the running job's own key (`link_filer:<project>`, or this follow-up key) would swallow the
 * request: the follow-up key names the job that asks for it, which runs at most one per job.
 */
async function queueFollowUp(
	db: Db,
	input: {
		userId: string;
		projectId: string;
		parentJobId: string;
		at: Date;
		defers?: number;
		sweep?: boolean;
	}
): Promise<void> {
	const { error } = await db.rpc('add_queue_job', {
		p_user_id: input.userId,
		p_job_type: 'link_filer',
		p_metadata: {
			userId: input.userId,
			projectId: input.projectId,
			...(input.defers ? { defers: input.defers } : {}),
			...(input.sweep ? { sweep: true } : {})
		} as unknown as Json,
		p_priority: 20,
		p_scheduled_for: input.at.toISOString(),
		p_dedup_key: `link_filer:${input.projectId}:after:${input.parentJobId}`
	});
	if (error) throw new Error(`Could not queue a follow-up run: ${error.message}`);
}

/** Did a task, plan or milestone land after the run read the project? Then it needs a run too. */
async function newItemsSince(db: Db, projectId: string, since: string): Promise<boolean> {
	const counts = await Promise.all(
		['onto_tasks', 'onto_plans', 'onto_milestones'].map((table) =>
			db
				.from(table)
				.select('id', { count: 'exact', head: true })
				.eq('project_id', projectId)
				.gt('created_at', since)
		)
	);
	return counts.some((result: { count: number | null }) => (result.count ?? 0) > 0);
}

export async function processLinkFilerJob(
	job: ProcessingJob<LinkFilerJobMetadata>,
	deps: Partial<LinkFilerDeps> = {}
): Promise<LinkFilerResult> {
	const db: Db = deps.supabase ?? defaultSupabase;
	const now = deps.now ?? (() => new Date());
	const userId = job.userId;
	const projectId = typeof job.data?.projectId === 'string' ? job.data.projectId : '';
	if (!userId || !projectId) throw new Error('link_filer needs userId and projectId');
	const done = (
		outcome: LinkFilerResult['outcome'],
		extra: Partial<LinkFilerResult> = {}
	): LinkFilerResult => ({ success: outcome !== 'failed', projectId, outcome, ...extra });
	if (job.data?.userId && job.data.userId !== userId)
		return done('skipped', { reason: 'user mismatch' });

	// On for everyone unless the owner switched it off (flag row enabled = false); read again at
	// run time so switching it off stops queued runs too. The database decides (one place).
	const { data: enabled, error: flagError } = await db.rpc('link_filer_enabled_for', {
		p_user_id: userId
	});
	if (flagError) throw new Error(`Could not read the switch: ${flagError.message}`);
	if (enabled !== true) return done('skipped', { reason: 'switched off' });

	const { data: project, error: projectError } = await db
		.from('onto_projects')
		.select('id, name, description, kind, is_public, deleted_at, created_by')
		.eq('id', projectId)
		.maybeSingle();
	if (projectError) throw new Error(`Could not load the project: ${projectError.message}`);
	if (!project || project.deleted_at || project.kind === 'workspace')
		return done('skipped', { reason: 'no project' });
	// Public example projects are curated showcases: they never change on their own.
	if (project.is_public) return done('skipped', { reason: 'public example' });
	const { data: owner, error: ownerError } = await db
		.from('onto_actors')
		.select('id, user_id')
		.eq('id', project.created_by)
		.maybeSingle();
	if (ownerError) throw new Error(`Could not load the owner: ${ownerError.message}`);
	if (!owner || owner.user_id !== userId) return done('skipped', { reason: 'not the owner' });

	const since = new Date(now().getTime() - 24 * 3600_000).toISOString();
	const { data: recentRuns, error: runsError } = await db
		.from('queue_jobs')
		.select('id, metadata')
		.eq('user_id', userId)
		.eq('job_type', 'link_filer')
		.eq('status', 'completed')
		.gte('completed_at', since)
		.limit(500);
	if (runsError) throw new Error(`Could not read recent runs: ${runsError.message}`);
	const runsToday = (
		(recentRuns ?? []) as Array<{ metadata: { projectId?: string } | null }>
	).filter((run) => run.metadata?.projectId === projectId).length;
	if (runsToday >= DAILY_RUN_CAP) return done('skipped', { reason: 'daily cap' });

	// Items made after this moment (minus clock slack) get a follow-up run at the end.
	const readAt = new Date(now().getTime() - 10_000).toISOString();
	const [graph, decisionsResult, stateResult] = await Promise.all([
		loadGraph(db, projectId),
		db
			.from('link_filing_decisions')
			.select('item_kind, item_id, outcome, attempts, updated_at')
			.eq('project_id', projectId),
		db
			.from('link_filer_projects')
			.select('backfilled_at, backfill_asked')
			.eq('project_id', projectId)
			.maybeSingle()
	]);
	if (decisionsResult.error)
		throw new Error(`Could not read past filings: ${decisionsResult.error.message}`);
	if (stateResult.error)
		throw new Error(`Could not read the filer's project state: ${stateResult.error.message}`);
	const decisions = (decisionsResult.data ?? []) as PriorDecision[];
	// Until the project's backlog is done, every older loose item counts too (in batches).
	const backfill = !stateResult.data?.backfilled_at;
	// "Sort these for me" from the Structure tab: every loose open item, in backlog-size batches.
	const sweep = job.data?.sweep === true;
	const backfillAskedBefore = Number(stateResult.data?.backfill_asked ?? 0);
	const markBackfilled = async (askedNow: number) => {
		const { error } = await db.from('link_filer_projects').upsert(
			{
				project_id: projectId,
				backfilled_at: now().toISOString(),
				backfill_asked: backfillAskedBefore + askedNow,
				updated_at: now().toISOString()
			},
			{ onConflict: 'project_id' }
		);
		if (error) throw new Error(`Could not save the filer's project state: ${error.message}`);
	};
	const tree = buildProjectTree(graph);
	const candidates = selectItemsToFile({
		graph,
		tree,
		decisions,
		now: now(),
		lookbackDays: backfill || sweep ? null : undefined
	});
	const toFile = candidates.slice(
		0,
		backfill || sweep ? LINK_FILER_BACKFILL_BATCH : LINK_FILER_MAX_ITEMS_PER_RUN
	);
	if (toFile.length === 0) {
		if (backfill) await markBackfilled(0);
		return done('nothing_to_file', backfill ? { backfill: true } : {});
	}

	const origins = await loadChatOrigins(
		db,
		projectId,
		toFile.map((item) => ({ id: item.row.id, createdAt: item.row.created_at ?? null }))
	);

	// Let the chat that made these finish first: it may still be placing them itself.
	const sessions = [...new Set([...origins.values()].map((origin) => origin.sessionId))];
	if (await chatTurnActive(db, sessions)) {
		const defers = Number((job.data as { defers?: number })?.defers ?? 0);
		if (defers < MAX_DEFERS) {
			await queueFollowUp(db, {
				userId,
				projectId,
				parentJobId: job.id,
				at: new Date(now().getTime() + DEFER_SECONDS * 1000),
				defers: defers + 1,
				sweep
			});
			return done('deferred', { reason: 'chat turn still running' });
		}
	}

	const jev = deps.jev === undefined ? defaultDecider() : deps.jev;
	if (!jev) return done('skipped', { reason: 'no model key' });

	const items: FilerItem[] = toFile.map((entry, index) => ({
		key: `i${index + 1}`,
		kind: entry.kind,
		id: entry.row.id,
		title: rowTitle(entry.row),
		description: (entry.row.description ?? '').trim(),
		createdAt: entry.row.created_at ?? null,
		...(origins.get(entry.row.id)?.request
			? { request: origins.get(entry.row.id)!.request! }
			: {})
	}));
	const attemptsOf = new Map(toFile.map((entry) => [entry.row.id, entry.attempts]));
	const requests = buildLinkFilerRequests({
		project: { name: project.name, description: project.description },
		tree,
		items,
		includeAims: false
	});

	const runId = crypto.randomUUID();
	const homeTitle = new Map(tree.homes.map((home) => [home.id, home.title]));
	const notesBySession = new Map<string, FilingForNote[]>();
	let asked = 0;
	let filed = 0;
	let suggested = 0;
	let left = 0;
	let costUsd = 0;
	let failedCalls = 0;

	const record = async (row: Record<string, unknown>) => {
		const { error } = await db
			.from('link_filing_decisions')
			.upsert(
				{ ...row, updated_at: now().toISOString() },
				{ onConflict: 'item_kind,item_id' }
			);
		if (error) throw new Error(`Could not record a filing: ${error.message}`);
	};

	for (const request of requests as LinkFilerRequest[]) {
		if (job.signal?.aborted) break;
		const firstSession = request.items
			.map((item) => origins.get(item.id)?.sessionId)
			.find(Boolean);
		const result = await jev.decide(
			{ state: request.state, questions: request.questions as never },
			{
				signal: job.signal,
				usage: {
					operationType: LINK_FILER_OPERATION_TYPE,
					userId,
					projectId,
					...(firstSession ? { chatSessionId: firstSession } : {}),
					metadata: { linkFilerRunId: runId }
				}
			}
		);
		costUsd += result.receipt?.costUsd ?? 0;
		if (!result.ok) {
			failedCalls += 1;
			await job.log(
				`Link filer: model call failed (${result.error}); items stay for next run`
			);
			continue;
		}
		for (const item of request.items) {
			const question = homeQuestionKey(item);
			const answer = (
				result.answers as Record<
					string,
					{ type: string; probabilities?: Record<string, number> } | undefined
				>
			)[question];
			const options = request.options[question];
			if (!answer || answer.type !== 'choice' || !answer.probabilities || !options) {
				await record({
					project_id: projectId,
					user_id: userId,
					item_kind: item.kind,
					item_id: item.id,
					outcome: 'left',
					policy_version: LINK_FILER_POLICY.version,
					run_id: runId,
					attempts: attemptsOf.get(item.id) ?? 1,
					target_kind: null,
					target_id: null,
					confidence: null,
					probabilities: {},
					options: {},
					suggestions: [],
					edges_written: []
				});
				continue;
			}
			asked += 1;
			const probabilities = { ...answer.probabilities };
			const outcome = decideHome({ probabilities, options, currentHomeId: null });
			const origin = origins.get(item.id);
			const base = {
				project_id: projectId,
				user_id: userId,
				item_kind: item.kind,
				item_id: item.id,
				probabilities,
				options,
				policy_version: LINK_FILER_POLICY.version,
				chat_session_id: origin?.sessionId ?? null,
				run_id: runId,
				attempts: attemptsOf.get(item.id) ?? 1,
				// A re-asked item's row is rewritten whole: clear the last run's leftovers.
				target_kind: null,
				target_id: null,
				confidence: null,
				suggestions: [],
				edges_written: []
			};

			if (outcome.kind === 'file') {
				const target = outcome.target;
				// Someone may have placed it since the run started: never override them.
				if ((await homeLinksOf(db, item.id)).length > 0) continue;
				let plan: Awaited<ReturnType<typeof prepareRelationshipMutationPlan>>;
				try {
					plan = await prepareRelationshipMutationPlan({
						supabase: db,
						projectId,
						entity: { kind: item.kind, id: item.id },
						connections: [{ kind: target.kind, id: target.id, intent: 'containment' }],
						options: { mode: 'merge' }
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					await job.log(
						`Link filer: could not plan ${item.kind} ${item.id} (${message})`
					);
					await record({ ...base, outcome: 'left' });
					left += 1;
					continue;
				}
				// The write must carry "this item has no home" as its compare-and-swap guard: an
				// empty expected set. Anything else means a placement appeared (or an old parent
				// was deleted, which disables the guard): leave it to the person.
				const expected = plan.entityContainment?.expectedEdges;
				if (!Array.isArray(expected) || expected.length > 0) continue;
				// Record first: if the run dies after the write, the item still counts as filed and
				// is never filed again.
				const filedRow = {
					...base,
					outcome: 'filed',
					target_kind: target.kind,
					target_id: target.id,
					confidence: Math.min(1, Math.max(0, target.p))
				};
				await record(filedRow);
				try {
					await applyRelationshipMutationPlan({ supabase: db, projectId, plan });
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					await job.log(
						`Link filer: could not file ${item.kind} ${item.id} (${message})`
					);
					// 409: someone placed it a moment ago (the guard held). Either way, not filed.
					await record({ ...base, outcome: 'left' });
					left += 1;
					continue;
				}
				const written = (await homeLinksOf(db, item.id)).filter(
					(edge) => edge.src_id === target.id || edge.dst_id === target.id
				);
				await record({ ...filedRow, edges_written: written });
				const { error: logError } = await db.from('onto_project_logs').insert({
					project_id: projectId,
					entity_type: item.kind,
					entity_id: item.id,
					action: 'updated',
					changed_by: userId,
					changed_by_actor_id: owner.id,
					change_source: 'link_filer',
					change_channel: 'buildos',
					chat_session_id: origin?.sessionId ?? null,
					after_data: {
						filed_under: {
							kind: target.kind,
							id: target.id,
							title: homeTitle.get(target.id)
						},
						confidence: Number(target.p.toFixed(3))
					}
				});
				if (logError)
					await job.log(`Link filer: activity log failed (${logError.message})`);
				filed += 1;
				// Tell the chat only about items it just made: never post into an old chat.
				const madeAt = Date.parse(item.createdAt ?? '');
				const recent =
					Number.isFinite(madeAt) &&
					now().getTime() - madeAt <= LINK_FILER_NOTE_WINDOW_MS;
				if (origin?.sessionId && recent) {
					const list = notesBySession.get(origin.sessionId) ?? [];
					list.push({
						itemKind: item.kind,
						itemTitle: item.title,
						homeKind: target.kind,
						homeTitle: homeTitle.get(target.id) ?? target.kind
					});
					notesBySession.set(origin.sessionId, list);
				}
			} else if (outcome.kind === 'suggest') {
				await record({
					...base,
					outcome: 'suggested',
					confidence: Math.min(1, Math.max(0, outcome.targets[0]?.p ?? 0)),
					suggestions: outcome.targets.map((t) => ({ kind: t.kind, id: t.id, p: t.p }))
				});
				suggested += 1;
			} else {
				await record({ ...base, outcome: 'left' });
				left += 1;
			}
		}
	}

	// Tell each chat what was filed from it. Idempotent per run and session.
	for (const [sessionId, filings] of notesBySession) {
		const { data: session } = await db
			.from('chat_sessions')
			.select('user_id')
			.eq('id', sessionId)
			.maybeSingle();
		if (!session?.user_id) continue;
		const { error } = await db.from('chat_messages').insert({
			session_id: sessionId,
			user_id: session.user_id,
			role: 'assistant',
			message_type: 'assistant_message',
			content: filingNote(filings),
			metadata: {
				source: 'link_filer',
				kind: 'link_filer_note',
				idempotency_key: `link-filer:${runId}:${sessionId}`,
				project_id: projectId,
				run_id: runId
			}
		});
		if (error && error.code !== '23505')
			await job.log(`Link filer: chat note failed (${error.message})`);
	}

	// More items waiting than one run asks (a big backlog, or a burst): keep going in batches.
	// The backlog pass is done once a batch reaches the end of the list.
	const remaining = candidates.length - toFile.length;
	if (remaining > 0 && !job.signal?.aborted) {
		await queueFollowUp(db, {
			userId,
			projectId,
			parentJobId: job.id,
			at: new Date(now().getTime() + 30_000),
			sweep
		});
		await job.log(`Link filer: ${remaining} more items waiting; next batch queued`);
	} else {
		// A failed call leaves its items unasked: the backlog isn't done until they are.
		if (backfill && !job.signal?.aborted && failedCalls === 0) await markBackfilled(asked);
		if (await newItemsSince(db, projectId, readAt)) {
			await queueFollowUp(db, {
				userId,
				projectId,
				parentJobId: job.id,
				at: new Date(now().getTime() + 120_000)
			});
			await job.log('Link filer: new items landed during the run; follow-up queued');
		}
	}

	await job.log(
		`Link filer: ${asked} asked, ${filed} filed, ${suggested} suggested, ${left} left loose ($${costUsd.toFixed(5)})`
	);
	return done(filed > 0 ? 'filed' : 'nothing_to_file', {
		...(backfill ? { backfill: true } : {}),
		remaining,
		asked,
		filed,
		suggested,
		left,
		runId,
		costUsd
	});
}
