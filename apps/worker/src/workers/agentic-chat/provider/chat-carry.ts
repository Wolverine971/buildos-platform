// apps/worker/src/workers/agentic-chat/provider/chat-carry.ts
//
// The carry belongs to the chat (2026-12-05). A turn starts with what the last two turns used
// already loaded (`@buildos/agentic-chat-runtime/working-set`). Each carried record names its
// own project, so a project chat that opened a task in another project, an Everything chat,
// and a chat that moved to another project all keep what they were working from.
//
// This file is the part both finders share (project chat in chat-context-finder.ts, Everything
// chat in chat-workspace-finder.ts): reading the stored set, and reloading the records that sit
// outside the chat's own project.
//
// Authority. The worker reads with its service client, so the stored set is trusted for
// nothing but its shape:
//   - before any record of another project is read, the signed-in user's access to that
//     project is checked again through the same access port the tools use
//     (`createChatCarryProjectAccess` in chat-carry-access.ts);
//   - every read is scoped to the project the item names, so an id that sits anywhere else
//     (forged, moved, deleted, archived) loads nothing;
//   - text and titles always come from the database, never from the stored set.
// A project the user can no longer read, and anything not found in it, drops out of the set
// without a word. A check or read that fails or runs out of time is different: nothing of that
// project is shown this turn, and its items stay in the set for the next one.
import {
	type ContextFinderEntity,
	type ContextFinderReadClient,
	type ContextFinderRecordPointer,
	buildContextFinderEntities,
	contextRecordReadTools,
	loadContextFinderRecordsById
} from '@buildos/agentic-chat-runtime/context-finder';
import {
	type RehydratePlan,
	type TurnCarryItem,
	type TurnScannedItem,
	type TurnWorkingSetV2,
	planChatCarry,
	readTurnWorkingSet,
	renderChatCarry
} from '@buildos/agentic-chat-runtime/working-set';

/**
 * The carry read (one indexed row) gets this long, counted from the start of the turn's finder
 * work, so a slow read costs this turn its carry and never the rest of the finder's deadline.
 */
export const CHAT_CONTEXT_FINDER_CARRY_READ_MS = 1_200;
/**
 * Reloading carried records from other projects (an access check, then a read by id, per
 * project) gets this long from the moment it starts. Past it, those records are left out of
 * this turn and stay in the set.
 */
export const CHAT_CONTEXT_FINDER_CARRY_ELSEWHERE_MS = 1_500;

/** The session's latest `last_turn_context.working_set` (tasker 153), or null. */
export type ChatContextFinderWorkingSetLoader = (input: {
	sessionId: string;
	userId: string;
}) => Promise<unknown>;

/**
 * Can this user read that project right now? One checker per turn. True or false is an
 * answer; a thrown error means the check could not be made.
 */
export type ChatCarryProjectAccess = (userId: string) => (projectId: string) => Promise<boolean>;

/** Carry (tasker 153): how the stored set and other projects are read. */
export type ChatCarryOption = {
	load: ChatContextFinderWorkingSetLoader;
	/**
	 * Re-checks access before a record of a project other than the chat's own is read. Absent:
	 * nothing from another project is ever loaded.
	 */
	projectAccess?: ChatCarryProjectAccess;
	/** Limit for the carry read; defaults to CHAT_CONTEXT_FINDER_CARRY_READ_MS. */
	readMs?: number;
	/** Limit for other projects' records; defaults to CHAT_CONTEXT_FINDER_CARRY_ELSEWHERE_MS. */
	elsewhereMs?: number;
};

/**
 * What the turn carried in from the last one: loaded items, the set for the finalizer, and how
 * many records the block names without loading (shown as notes, not chips).
 */
export type ChatTurnCarry = {
	loaded: TurnCarryItem[];
	carryIn: TurnWorkingSetV2;
	notes?: { changed: number; notLoaded: number };
	/** Names of the other projects the shown records sit in, by project id. */
	projects?: ReadonlyMap<string, string>;
};

/** The zone read starts before any project load, so this wait is rarely used at all. */
const CARRY_TIMEZONE_WAIT_MS = 300;

/** The value, or null after `ms`. Never rejects. */
export function withinMs<T>(work: Promise<T>, ms: number): Promise<T | null> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	return Promise.race([
		work.catch(() => null),
		new Promise<null>((resolve) => {
			timer = setTimeout(() => resolve(null), ms);
		})
	]).finally(() => {
		if (timer) clearTimeout(timer);
	});
}

/** A stored set, checked, or null when there is none or it names nothing. */
export function readStoredCarry(value: unknown): TurnWorkingSetV2 | null {
	const set = readTurnWorkingSet(value);
	return set && (set.carry.length || set.scanned.length) ? set : null;
}

/** Carried records outside the chat's own project, re-checked and reloaded. */
export type CarryElsewhere = {
	/** Projects the user can read now, with the carried records still found there. */
	projects: Map<string, { name: string; entities: ContextFinderEntity[] }>;
	/** Projects whose check or read did not finish: their items wait for the next turn. */
	unchecked: Set<string>;
};

const NOTHING_ELSEWHERE = (): CarryElsewhere => ({ projects: new Map(), unchecked: new Set() });

/**
 * Reloads the carried records that sit outside `homeProjectId`. Never rejects. A set with no
 * such records answers at once, with no read at all.
 */
export async function loadCarryElsewhere(input: {
	set: TurnWorkingSetV2 | null;
	/** The chat's own project (loaded by the project finder itself), or null. */
	homeProjectId: string | null;
	userId: string;
	client: ContextFinderReadClient;
	projectAccess?: ChatCarryProjectAccess;
	signal: AbortSignal;
	limitMs?: number;
	/** The user's IANA zone (already loading), so a carried record's day is their local day. */
	timeZone?: Promise<string | null> | null;
}): Promise<CarryElsewhere> {
	const out = NOTHING_ELSEWHERE();
	if (!input.set) return out;
	const wanted = new Map<string, ContextFinderRecordPointer[]>();
	for (const item of [...input.set.carry, ...input.set.scanned]) {
		if (item.project_id === input.homeProjectId) continue;
		wanted.set(item.project_id, [
			...(wanted.get(item.project_id) ?? []),
			{ kind: item.kind, id: item.id }
		]);
	}
	// No checker: other projects stay closed (their items drop, as for a project the user lost).
	if (!wanted.size || !input.projectAccess) return out;

	const limitMs = input.limitMs ?? CHAT_CONTEXT_FINDER_CARRY_ELSEWHERE_MS;
	// Stops the reads when the turn is cancelled, the finder's deadline passes, or the limit
	// is reached; the race below covers a reader that ignores the signal.
	const stop = new AbortController();
	const onAbort = () => stop.abort(input.signal.reason);
	if (input.signal.aborted) onAbort();
	else input.signal.addEventListener('abort', onAbort, { once: true });
	try {
		const canRead = input.projectAccess(input.userId);
		await Promise.all(
			[...wanted].map(async ([projectId, pointers]) => {
				const found = await withinMs(
					(async () => {
						// Access first: nothing of a project is read before this says yes.
						if (!(await canRead(projectId))) return 'closed' as const;
						if (stop.signal.aborted) return null;
						const project = await loadContextFinderRecordsById(
							input.client,
							projectId,
							pointers,
							stop.signal
						);
						if (!project) return 'closed' as const;
						return {
							name: project.project.name,
							entities: buildContextFinderEntities(project, {
								timeZone: input.timeZone
									? await withinMs(input.timeZone, CARRY_TIMEZONE_WAIT_MS)
									: null
							})
						};
					})(),
					limitMs
				);
				if (found === null || input.signal.aborted) out.unchecked.add(projectId);
				else if (found !== 'closed') out.projects.set(projectId, found);
			})
		);
	} catch {
		// The checker itself could not be made: nothing was read, everything waits.
		for (const projectId of wanted.keys())
			if (!out.projects.has(projectId)) out.unchecked.add(projectId);
	} finally {
		stop.abort(new Error('Carried records no longer needed'));
		input.signal.removeEventListener('abort', onAbort);
	}
	return out;
}

/** A chat's carry, planned: which records load, and what waits for the next turn. */
export type PlannedChatCarry = {
	/** The part of the set that could be checked this turn. */
	set: TurnWorkingSetV2;
	plan: RehydratePlan<TurnCarryItem>;
	/** Documents of the chat's own project whose text still has to be read. */
	textIds: string[];
	/** Items of projects that could not be checked this turn; kept, not shown. */
	held: { carry: TurnCarryItem[]; scanned: TurnScannedItem[] };
	homeProjectId: string | null;
	elsewhere: CarryElsewhere;
};

/**
 * Step 1: one plan and one text budget for the whole chat. Items of the chat's own project
 * are matched against `homeEntities` (that project's current records); every other item only
 * against what `loadCarryElsewhere` found in the project it names.
 */
export function planCarriedSet(input: {
	set: TurnWorkingSetV2;
	homeProjectId: string | null;
	homeEntities: readonly ContextFinderEntity[];
	elsewhere: CarryElsewhere;
}): PlannedChatCarry {
	const waits = (item: { project_id: string }) =>
		item.project_id !== input.homeProjectId && input.elsewhere.unchecked.has(item.project_id);
	const set: TurnWorkingSetV2 = {
		...input.set,
		carry: input.set.carry.filter((item) => !waits(item)),
		scanned: input.set.scanned.filter((item) => !waits(item))
	};
	const { plan, textIds } = planChatCarry({
		set,
		entities: carryEntities(input.homeProjectId, input.homeEntities, input.elsewhere)
	});
	return {
		set,
		plan,
		textIds,
		held: { carry: input.set.carry.filter(waits), scanned: input.set.scanned.filter(waits) },
		homeProjectId: input.homeProjectId,
		elsewhere: input.elsewhere
	};
}

function carryEntities(
	homeProjectId: string | null,
	homeEntities: readonly ContextFinderEntity[],
	elsewhere: CarryElsewhere
): Map<string, readonly ContextFinderEntity[]> {
	const entities = new Map<string, readonly ContextFinderEntity[]>();
	for (const [projectId, found] of elsewhere.projects) entities.set(projectId, found.entities);
	// The chat's own project always wins its own id.
	if (homeProjectId) entities.set(homeProjectId, homeEntities);
	return entities;
}

/**
 * Step 2, once the own project's document text is in: the carried block, what it loaded, and
 * the set the finalizer fades (`carryIn`: everything still valid, plus the items that wait).
 */
export function renderCarriedSet(
	planned: PlannedChatCarry,
	/** The chat's own project's records again, now with the text of `textIds`. */
	homeEntities: readonly ContextFinderEntity[]
): { carried: ChatTurnCarry & { block: string }; carryIn: TurnWorkingSetV2 } {
	const names = new Map(
		[...planned.elsewhere.projects].map(([projectId, found]) => [projectId, found.name])
	);
	const rendered = renderChatCarry({
		set: planned.set,
		plan: planned.plan,
		entities: carryEntities(planned.homeProjectId, homeEntities, planned.elsewhere),
		projectId: planned.homeProjectId,
		projectNames: names
	});
	const shown = new Set(
		[...rendered.carryIn.carry, ...rendered.carryIn.scanned]
			.map((item) => item.project_id)
			.filter((projectId) => projectId !== planned.homeProjectId)
	);
	const projects = new Map([...names].filter(([projectId]) => shown.has(projectId)));
	return {
		carried: {
			block: rendered.block,
			loaded: rendered.loaded,
			carryIn: rendered.carryIn,
			notes: rendered.notes,
			...(projects.size ? { projects } : {})
		},
		carryIn: {
			...rendered.carryIn,
			carry: [...rendered.carryIn.carry, ...planned.held.carry],
			scanned: [...rendered.carryIn.scanned, ...planned.held.scanned]
		}
	};
}

/**
 * Readers for what the carry block names: loaded documents (the agent may want another
 * section) and every record listed as changed or not loaded ("read it if you need it").
 */
export function carryReadTools(carried: ChatTurnCarry): string[] {
	const loadedIds = new Set(carried.loaded.map((item) => item.id));
	const kinds = new Set([
		...carried.loaded.filter((item) => item.kind === 'document').map((item) => item.kind),
		...carried.carryIn.carry.filter((item) => !loadedIds.has(item.id)).map((item) => item.kind),
		...carried.carryIn.scanned.map((item) => item.kind)
	]);
	return [...kinds].flatMap((kind) => [...contextRecordReadTools(kind)]);
}
