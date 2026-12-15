// apps/worker/src/workers/agentic-chat/provider/chat-workspace-finder.ts
//
// Global chat (no project in focus): Jev decides which projects the message is about (hop 1,
// always) and, only when the message looks for something specific, ranks records inside them
// (hop 2). Published as the same durable `context_selection` event as project chat, with the
// focused projects on top, so the UI shows "Looking in: …" before the answer starts.
// Design: docs/architecture/JEV_GLOBAL_CONTEXT_2026-09-23.md.
//
// The chips are visible and the block is injected (the `shadow` and `chips` measurement modes
// were retired with tasker 136). Every failure is fail-open: the turn keeps the plain global prompt.
//
// Carry (chat-carry.ts): an Everything chat also starts with what its last two turns used,
// loaded again from whichever projects those records sit in, each access-checked first.
//
// Doors (chat-door-anchors.ts, 2026-12-05): a chat opened from the calendar or the daily brief
// has no project either, so it runs this same finder. What it was opened on (an event's
// project and task, the brief's projects) joins the previous turn's focus; Jev is asked the
// same questions with the same fields.
import {
	type ContextFinderDecider,
	type ContextFinderRecordRef,
	type WorkspaceContextV1,
	type WorkspaceFinderDecider,
	type WorkspaceFinderReadClient,
	contextEvidenceReadTools,
	findWorkspaceContext,
	loadWorkspaceFinderProjects,
	renderWorkspaceContextBlock
} from '@buildos/agentic-chat-runtime/context-finder';
import type { TurnWorkingSetV2 } from '@buildos/agentic-chat-runtime/working-set';
import {
	CHAT_CONTEXT_FINDER_CARRY_READ_MS,
	type ChatCarryOption,
	type ChatTurnCarry,
	carryReadTools,
	loadCarryElsewhere,
	planCarriedSet,
	readStoredCarry,
	renderCarriedSet,
	withinMs
} from './chat-carry';
import {
	type AgenticChatContextFinderPort,
	type ChatContextFinding,
	contextEvidenceChips,
	contextInjectionReceipt,
	contextSelectionTransitionId,
	turnConversation,
	withFinderDeadline
} from './chat-context-finder';
import {
	CHAT_FOCUS_PROJECTS_MAX,
	DOOR_CONTEXT_TYPES,
	doorRecordIds,
	loadProjectWithDoorRecords,
	withDoorProjects
} from './chat-door-anchors';
import type { AgenticChatProviderStepV1, AgenticChatTurnProviderRequestV1 } from './contracts';

/**
 * Card load (~3 round trips) + hop 1 + optional hop 2. Measured 2026-09-23: hedged hop 1 p50
 * 662 ms, max 1.3 s over 48 calls. Hop 2 gets its own window after hop 1 and falls back to
 * the project brief when it misses it.
 */
export const CHAT_WORKSPACE_FINDER_DEADLINE_MS = 3_500;
export const CHAT_WORKSPACE_HOP1_TIMEOUT_MS = 2_000;
export const CHAT_WORKSPACE_HOP2_TIMEOUT_MS = 1_300;
export const CHAT_WORKSPACE_HOP2_DEADLINE_MS = 1_600;
const GLOBAL_CONTEXT_TYPES = new Set(['global', 'general']);
/**
 * Every chat kind this finder serves when the turn has no project id: Everything chats, and
 * chats opened from the calendar or the daily brief. A turn that does carry a project id goes
 * to the project finder whatever its kind (composeContextFinders).
 */
export const WORKSPACE_FINDER_CONTEXT_TYPES: ReadonlySet<string> = new Set([
	...GLOBAL_CONTEXT_TYPES,
	...DOOR_CONTEXT_TYPES
]);
const MAX_CHIPS = 30;
/** The zone is one row read beside the project cards; past this the turn goes on without it. */
const WORKSPACE_TIMEZONE_WAIT_MS = 300;

export class ChatWorkspaceFinder implements AgenticChatContextFinderPort {
	constructor(
		private readonly options: {
			/** Service client: access is decided by the accessible-projects RPC in the loader. */
			client: WorkspaceFinderReadClient;
			decider: WorkspaceFinderDecider & ContextFinderDecider;
			/**
			 * Carry: users whose follow-ups start with what the chat's last turns used, already
			 * loaded. Absent or empty carries for nobody, and the turn reads nothing extra.
			 */
			carry?: ChatCarryOption;
			/** The user's IANA zone (`users.timezone`), so a record's day is their local day. */
			loadTimezone?: (userId: string) => Promise<string | null>;
			deadlineMs?: number;
			now?: () => number;
		}
	) {}

	/**
	 * What this chat carried in, reloaded. An Everything chat has no project of its own, so
	 * every record is read by id from the project it names, after the access check. Never
	 * rejects: a failure only leaves the set as it was stored.
	 */
	private async loadCarry(
		stored: Promise<unknown>,
		request: AgenticChatTurnProviderRequestV1,
		signal: AbortSignal,
		timeZone: Promise<string | null> | null
	): Promise<ReturnType<typeof renderCarriedSet> | null> {
		try {
			const set = readStoredCarry(await stored);
			if (!set) return null;
			const elsewhere = await loadCarryElsewhere({
				set,
				homeProjectId: null,
				userId: request.userId,
				client: this.options.client,
				projectAccess: this.options.carry?.projectAccess,
				signal,
				limitMs: this.options.carry?.elsewhereMs,
				timeZone
			});
			return renderCarriedSet(
				planCarriedSet({ set, homeProjectId: null, homeEntities: [], elsewhere }),
				[]
			);
		} catch {
			return null;
		}
	}

	async find(request: AgenticChatTurnProviderRequestV1): Promise<ChatContextFinding | null> {
		if (request.projectId || !WORKSPACE_FINDER_CONTEXT_TYPES.has(request.contextType))
			return null;
		const turn = turnConversation(request);
		if (!turn) return null;

		const now = this.options.now ?? Date.now;
		const started = now();
		const client = this.options.client;
		const carryOption = this.options.carry;
		// What a calendar or brief chat was opened on, from the turn's structured context data.
		// Absent on Everything chats and on turns prepared before the data existed.
		const anchors = DOOR_CONTEXT_TYPES.has(request.contextType)
			? (request.doorAnchors ?? null)
			: null;
		const keepIds = doorRecordIds(anchors);
		// Read beside the project cards, with its own short limit; a failed or slow read only
		// means this turn starts fresh. No carry option: no read at all.
		const priorSet =
			carryOption && request.sessionId
				? withinMs(
						carryOption.load({ sessionId: request.sessionId, userId: request.userId }),
						carryOption.readMs ?? CHAT_CONTEXT_FINDER_CARRY_READ_MS
					)
				: null;
		const outcome = await withFinderDeadline(
			request,
			this.options.deadlineMs ?? CHAT_WORKSPACE_FINDER_DEADLINE_MS,
			async (signal) => {
				// Beside the ranking, never before it: the carry and the ranking do not depend
				// on each other in a chat without a project.
				// One row, read beside the project cards. A failed or slow read shows stored
				// (UTC) days, as before 2026-12-14.
				const timeZone = this.options.loadTimezone
					? withinMs(this.options.loadTimezone(request.userId), WORKSPACE_TIMEZONE_WAIT_MS)
					: null;
				const carryWork = priorSet
					? this.loadCarry(priorSet, request, signal, timeZone)
					: null;
				const [projects, lastFocus, userTimeZone] = await Promise.all([
					loadWorkspaceFinderProjects(client, request.userId, signal),
					loadPreviousFocus(client, request.sessionId, signal),
					timeZone
				]);
				// The door's projects ride the same hint as the previous turn's: ids the
				// access-checked cards do not hold are dropped by the finder itself.
				const previousFocus = withDoorProjects(lastFocus, anchors);
				const context = await findWorkspaceContext({
					projects,
					// Only ids from the access-checked cards ever reach this loader.
					loadProject: (projectId, hopSignal) =>
						loadProjectWithDoorRecords(client, projectId, hopSignal ?? signal, anchors),
					decider: this.options.decider,
					timeZone: userTimeZone,
					message: turn.message,
					recentConversation: turn.recent,
					previousFocus,
					speculate: previousFocus.length > 0,
					...(keepIds.size ? { keepIds } : {}),
					hop1TimeoutMs: CHAT_WORKSPACE_HOP1_TIMEOUT_MS,
					timeoutMs: CHAT_WORKSPACE_HOP2_TIMEOUT_MS,
					hop2DeadlineMs: CHAT_WORKSPACE_HOP2_DEADLINE_MS,
					signal,
					usage: {
						operationType: 'agentic_chat_context_finder_global',
						userId: request.userId,
						chatSessionId: request.sessionId
					}
				});
				return { context, carry: carryWork ? await carryWork : null };
			}
		);
		const context = outcome.ok ? outcome.value.context : null;
		const carry = outcome.ok ? outcome.value.carry : null;
		const carried = carry?.carried.block ? carry.carried : null;
		// The set the finalizer fades. When the finder missed its deadline or failed, or the
		// carry could not be rendered, last turn's set passes through unchanged.
		let carryIn: TurnWorkingSetV2 | null = carry?.carryIn ?? null;
		if (!carryIn && priorSet) carryIn = readStoredCarry(await priorSet);
		const reviewRecords: ContextFinderRecordRef[] = [];
		if (carried) {
			for (const row of [...carried.carryIn.carry, ...carried.carryIn.scanned])
				reviewRecords.push({
					kind: row.kind,
					id: row.id,
					title: row.title,
					project_id: row.project_id
				});
		}
		const workspaceBlock = context
			? renderWorkspaceContextBlock(context, (record) => reviewRecords.push(record))
			: null;
		// Carried text first, as in project chat. Nothing carried: the block is the ranking's
		// own, unchanged.
		const block = carried
			? [carried.block, ...(workspaceBlock ? [workspaceBlock] : [])].join('\n\n')
			: workspaceBlock;
		const payload = buildWorkspaceSelectionPayload({
			request,
			context,
			injected: block !== null,
			failure: outcome.ok ? null : outcome.failure,
			elapsedMs: now() - started,
			injection: contextInjectionReceipt(block),
			carried,
			carryIn
		});
		// Every tool the rendered records tell the agent to read with (cards, tables, cut records).
		const toolPins = block
			? [
					...new Set([
						...(context?.zoom ?? []).flatMap((entry) =>
							entry.hop2 === 'ran' && entry.evidence?.status === 'selected'
								? contextEvidenceReadTools(entry.evidence)
								: []
						),
						...(carried ? carryReadTools(carried) : [])
					])
				]
			: [];
		return {
			step: {
				type: 'semantic',
				transitionId: contextSelectionTransitionId(request.turnRunId, payload),
				phase: 'stream',
				eventType: 'context_selection',
				currentActivity: 'Finding which projects this is about...',
				eventPayload: payload
			},
			injection: block,
			...(reviewRecords.length ? { reviewRecords } : {}),
			...(toolPins.length ? { toolPins } : {}),
			// Every project the ranker saw, by id, so a receipt can say where a new record
			// went. The Workspace is not a project and reads as the user's own.
			...(context?.ranking.projects.length
				? {
						homes: new Map(
							context.ranking.projects.map((project) => [
								project.id,
								project.workspace ? 'your Workspace' : project.name
							])
						)
					}
				: {})
		};
	}
}

/** The previous turn's focused projects in this session, from its persisted selection. */
export async function loadPreviousFocus(
	client: WorkspaceFinderReadClient,
	sessionId: string,
	signal: AbortSignal
): Promise<string[]> {
	const { data, error } = await client
		.from('chat_turn_events')
		.select('payload')
		.eq('session_id', sessionId)
		.eq('event_type', 'context_selection')
		.order('created_at', { ascending: false })
		.limit(1)
		.abortSignal(signal);
	if (error || !Array.isArray(data)) return [];
	const payload = (data[0] as { payload?: Record<string, unknown> } | undefined)?.payload;
	const projects = Array.isArray(payload?.projects) ? payload.projects : [];
	const ids = projects
		.map((project) => (project as { id?: unknown } | null)?.id)
		.filter((id): id is string => typeof id === 'string');
	if (!ids.length && typeof payload?.project_id === 'string') ids.push(payload.project_id);
	return ids.slice(0, CHAT_FOCUS_PROJECTS_MAX);
}

/**
 * The global chips: focused projects (hop 1) and, when hop 2 ran, their records with a
 * project id each. Ids, titles, tiers and headings only; never record text. Titles stay nested,
 * because the timeline turns top-level title/summary/message/detail fields into a step.
 */
export function buildWorkspaceSelectionPayload(input: {
	request: AgenticChatTurnProviderRequestV1;
	context: WorkspaceContextV1 | null;
	injected: boolean;
	failure: string | null;
	elapsedMs: number;
	/** Size and hash of the exact block added to the prompt. */
	injection?: { chars: number; sha256: string } | null;
	/** What the chat carried in from its last turns, shown in the block. */
	carried?: ChatTurnCarry | null;
	/** The set the finalizer fades; also set when the carry could not be shown this turn. */
	carryIn?: TurnWorkingSetV2 | null;
}): Extract<AgenticChatProviderStepV1, { type: 'semantic' }>['eventPayload'] {
	const { request, context } = input;
	const selection = context?.selection;
	const status: 'selected' | 'empty' | 'unavailable' =
		!context || context.status === 'unavailable'
			? 'unavailable'
			: context.status === 'selected'
				? 'selected'
				: 'empty';
	const focus = selection?.scope === 'portfolio' ? (context?.pulse ?? []) : (context?.zoom ?? []);
	const projects = focus.map((entry) => {
		const pick = 'project' in entry ? entry.project : entry;
		return {
			id: pick.id,
			name: pick.name,
			p: pick.p,
			hop2: 'hop2' in entry ? entry.hop2 : 'skipped'
		};
	});
	// From the rendered evidence, like project chat: a record that did not fit is never a chip,
	// and each chip says whether its text, a card or one line went in. A project whose records
	// did not match shows its brief instead, so it has no chips.
	const picked = (context?.zoom ?? []).flatMap((entry) => {
		if (entry.hop2 !== 'ran' || entry.evidence?.status !== 'selected') return [];
		return contextEvidenceChips(entry.evidence).map((chip) => ({
			...chip,
			project_id: entry.project.id
		}));
	});
	// One chip per record: a carried record's text is in the prompt, so its carried chip wins.
	const carriedChips = (input.carried?.loaded ?? []).map((item) => ({
		kind: item.kind,
		id: item.id,
		label: item.title,
		tier: 'full' as const,
		given: 'text' as const,
		p: null,
		pinned: false,
		sections: [...item.headings],
		carried: true as const,
		project_id: item.project_id
	}));
	const carriedIds = new Set(carriedChips.map((chip) => chip.id));
	const items = [...carriedChips, ...picked.filter((chip) => !carriedIds.has(chip.id))].slice(
		0,
		MAX_CHIPS
	);
	const notes = input.carried?.notes;
	const carryIn = input.carryIn ?? input.carried?.carryIn ?? null;
	return {
		type: 'context_selection',
		version: 1,
		// Kept in the payload for the shared contract, which still reads older shadow/chips rows.
		mode: 'on',
		// "Needs no saved work" turns are receipts only: nothing to show, unless the turn
		// still started with carried records.
		visible: context?.status !== 'skipped' || carriedChips.length > 0,
		injected: input.injected,
		status,
		failure: input.failure,
		client_turn_id: request.clientTurnId,
		turn_run_id: request.turnRunId,
		project_id: null,
		workspace: context
			? {
					scope: selection?.scope ?? null,
					dig: selection?.dig ?? false,
					dig_p: context.ranking.dig,
					// Capture: the message brought new things to save, so the picks are their
					// likely homes. `save_p` is kept so the threshold can be tuned from real turns.
					capture: selection?.capture === true,
					save_p: context.ranking.save ?? null,
					checked: context.ranking.checked,
					unchecked: context.ranking.unchecked,
					hop1_ms: context.ranking.durationMs
				}
			: null,
		projects,
		items,
		// Picks only: carried items are counted apart, never inside `full`.
		counts: {
			full: items.filter((item) => item.tier === 'full' && !item.carried).length,
			summary: items.filter((item) => item.tier === 'summary').length,
			checked: context?.ranking.checked ?? 0,
			carried: items.filter((item) => item.carried).length
		},
		ranker: context
			? {
					status: context.status,
					duration_ms: context.durationMs,
					cost_usd: context.costUsd,
					model: context.ranking.stage.model
				}
			: null,
		elapsed_ms: input.elapsedMs,
		// The same record fields as project chat; global turns hand no snapshot.
		scope: null,
		snapshot: null,
		// Records the carry block names without loading: handed to the model, no chip.
		notes:
			notes && (notes.changed || notes.notLoaded)
				? { changed: notes.changed, not_loaded: notes.notLoaded }
				: null,
		injection: input.injection ?? null,
		// Pointers only: the finalizer fades what this turn carried in but didn't use.
		...(carryIn ? { carry_in: carryIn } : {})
	};
}

/**
 * Turns with a project id go to the project finder, whatever the chat's kind; turns without
 * one (Everything, calendar and daily brief chats) go to the workspace finder.
 */
export function composeContextFinders(
	project: AgenticChatContextFinderPort,
	workspace: AgenticChatContextFinderPort
): AgenticChatContextFinderPort {
	return {
		find: (request) => (request.projectId ? project.find(request) : workspace.find(request))
	};
}
