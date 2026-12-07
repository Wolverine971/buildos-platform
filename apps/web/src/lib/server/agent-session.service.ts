// apps/web/src/lib/server/agent-session.service.ts
//
// One outside agent's work in one project (see $lib/types/agent-session): the zoom
// level under its line on the live panel. Built only from what BuildOS already
// records: every connector call (agent_call_tool_executions), including the one-line
// status reports agents send with report_agent_status.
//
// Anyone on the project may load it for any agent whose person is also on the project
// (DJ, 2026-12-06: you can see what a teammate's agent read and changed in a project
// you share). What the agent said it was doing stays its own person's: a teammate's
// view never reads those reports. Reads with the admin client after those checks, and
// keeps only calls about items in this project.

import type { TypedSupabaseClient } from '@buildos/supabase-client';
import type {
	AgentSession,
	AgentSessionItem,
	AgentSessionPayload,
	AgentSessionSaid,
	AgentSessionStep
} from '$lib/types/agent-session';
import { AGENT_STATUS_OP } from './agent-call/agent-status-tools.service';
import {
	agentDisplayName,
	isReadOp,
	itemWord,
	loadEntities,
	readItem,
	readLabel,
	type TeamCallerRow
} from './project-team.service';

/** A pause longer than this starts a new session. */
export const SESSION_GAP_MS = 20 * 60_000;
/** Calls this close together, of the same kind, fold into one step. */
const STEP_GAP_MS = 5 * 60_000;
/** How far back the view reads. */
export const SESSION_LOOKBACK_MS = 24 * 60 * 60_000;
/** An agent counts as live while its last call is this fresh (as on the live panel). */
export const SESSION_LIVE_CALL_MS = 2 * 60_000;
/** ...or while it said it is working, and not done, this recently. */
export const STATUS_FRESH_MS = 30 * 60_000;
const MAX_SESSIONS = 10;
const MAX_STEP_ITEMS = 3;
const MAX_COUNTS = 6;
/** Slices in a session's timeline. */
export const BEAT_COUNT = 40;

/** One recorded call, already placed in this project. */
export interface AgentSessionCallRow {
	id: string;
	op: string;
	failed: boolean;
	at: string;
	item: AgentSessionItem | null;
	/** For a status report: what the agent said. */
	said?: string | null;
	done?: boolean;
}

type Verb =
	| 'read'
	| 'said'
	| 'created'
	| 'updated'
	| 'deleted'
	| 'moved'
	| 'linked'
	| 'unlinked'
	| 'changed';

const WRITE_WORDS: Record<string, string> = {
	created: 'Added',
	updated: 'Updated',
	deleted: 'Removed',
	moved: 'Moved',
	linked: 'Linked',
	unlinked: 'Unlinked',
	changed: 'Changed'
};

/** "Tried to update a task": every call in the step failed. */
const TRY_WORDS: Record<string, string> = {
	read: 'read',
	created: 'add',
	updated: 'update',
	deleted: 'remove',
	moved: 'move',
	linked: 'link',
	unlinked: 'unlink',
	changed: 'change'
};

const ACTION_VERBS: Record<string, Verb> = {
	create: 'created',
	update: 'updated',
	delete: 'deleted',
	move: 'moved',
	link: 'linked',
	unlink: 'unlinked'
};

function ms(value: string): number {
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? parsed : 0;
}

/** Op names are a structured namespace (onto.task.update), so reading their parts is safe. */
export function verbOf(op: string): Verb {
	if (op === AGENT_STATUS_OP) return 'said';
	if (isReadOp(op)) return 'read';
	return ACTION_VERBS[op.split('.').at(-1) ?? ''] ?? 'changed';
}

/** The kind of item an op is about: onto.task.update → task. */
function kindOf(row: AgentSessionCallRow): string {
	if (row.item) return row.item.type;
	const parts = row.op.split('.');
	return parts.length >= 3 ? parts[1]! : 'project';
}

function quote(title: string | null, type: string): string {
	const word = itemWord(type, 1);
	return title ? `${word} “${title}”` : `${'aeiou'.includes(word[0] ?? '') ? 'an' : 'a'} ${word}`;
}

/** "a", "a and b", "a, b and c"; past four, "a, b, c and 2 more". */
function joinList(parts: string[]): string {
	if (parts.length > 4) return `${parts.slice(0, 3).join(', ')} and ${parts.length - 3} more`;
	if (parts.length <= 1) return parts[0] ?? '';
	return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/**
 * A run of reads, whatever they read, as one line: "Read 3 docs, the project status
 * and the project map". Agents read a lot around every change; one line keeps the
 * changes visible.
 */
function describeReads(rows: AgentSessionCallRow[], items: AgentSessionItem[]): string {
	const things: string[] = [];
	const byKind = new Map<string, AgentSessionItem[]>();
	for (const item of items) byKind.set(item.type, [...(byKind.get(item.type) ?? []), item]);
	for (const [kind, list] of byKind) {
		things.push(
			list.length === 1
				? quote(list[0]!.title, kind)
				: `${list.length} ${itemWord(kind, list.length)}`
		);
	}
	const searches: string[] = [];
	for (const row of rows) {
		if (row.item) continue;
		const label = readLabel(row.op, null);
		if (label.startsWith('a search of ')) {
			const what = label.slice('a search of '.length);
			if (!searches.includes(what)) searches.push(what);
		} else if (!things.includes(label)) {
			things.push(label);
		}
	}
	const clauses: string[] = [];
	if (things.length > 0) clauses.push(`Read ${joinList(things)}`);
	if (searches.length > 0)
		clauses.push(`${clauses.length > 0 ? 'searched' : 'Searched'} ${joinList(searches)}`);
	const text = clauses.join(things.length > 1 ? ', and ' : ' and ') || 'Read the project';
	// The same thing over and over is the news: "Read the task list 14 times".
	return things.length + searches.length === 1 && rows.length > 1
		? `${text} ${rows.length} times`
		: text;
}

function describeStep(
	verb: Verb,
	kind: string,
	rows: AgentSessionCallRow[],
	items: AgentSessionItem[]
): string {
	const count = items.length;
	if (verb === 'read') return describeReads(rows, items);
	const did = WRITE_WORDS[verb] ?? 'Changed';
	if (kind === 'edge')
		return `${did} ${rows.length} ${rows.length === 1 ? 'connection' : 'connections'}`;
	if (kind === 'project') return `${did} the project details`;
	if (count === 0)
		return `${did} ${rows.length === 1 ? quote(null, kind) : `${rows.length} ${itemWord(kind, rows.length)}`}`;
	return count === 1
		? `${did} ${quote(items[0]!.title, kind)}`
		: `${did} ${count} ${itemWord(kind, count)}`;
}

function distinctItems(rows: AgentSessionCallRow[]): AgentSessionItem[] {
	const seen = new Map<string, AgentSessionItem>();
	for (const row of rows) {
		if (!row.item) continue;
		const key = `${row.item.type}:${row.item.id}`;
		// Keep the newest title the item had.
		seen.delete(key);
		seen.set(key, row.item);
	}
	return [...seen.values()];
}

function buildSteps(rows: AgentSessionCallRow[]): AgentSessionStep[] {
	const steps: AgentSessionStep[] = [];
	let group: AgentSessionCallRow[] = [];
	let groupKey = '';

	const flush = () => {
		if (group.length === 0) return;
		const first = group[0]!;
		const last = group.at(-1)!;
		const verb = verbOf(first.op);
		const failed = group.filter((row) => row.failed).length;
		if (verb === 'said') {
			steps.push({
				id: first.id,
				at: first.at,
				endAt: last.at,
				kind: 'status',
				text: last.said ?? '',
				items: [],
				more: 0,
				gone: false,
				failed: 0
			});
		} else {
			const kind = kindOf(first);
			const items = distinctItems(group.filter((row) => !row.failed));
			const text =
				failed === group.length
					? `Tried to ${TRY_WORDS[verb] ?? 'change'} ${failed === 1 ? quote(null, kind) : `${failed} ${itemWord(kind, failed)}`}`
					: `${describeStep(
							verb,
							kind,
							group.filter((row) => !row.failed),
							items
						)}${failed > 0 ? ` · ${failed} failed` : ''}`;
			steps.push({
				id: first.id,
				at: first.at,
				endAt: last.at,
				kind: verb === 'read' ? 'read' : 'write',
				text,
				items: items.slice(-MAX_STEP_ITEMS).reverse(),
				more: Math.max(0, items.length - MAX_STEP_ITEMS),
				gone: verb === 'deleted',
				failed
			});
		}
		group = [];
	};

	for (const row of rows) {
		const verb = verbOf(row.op);
		const kind = kindOf(row);
		// Reads of any kind fold together; a change folds with the same change.
		const key =
			verb === 'said' ? `said:${row.id}` : verb === 'read' ? 'read' : `${verb}:${kind}`;
		const previous = group.at(-1);
		if (previous && (key !== groupKey || ms(row.at) - ms(previous.at) > STEP_GAP_MS)) flush();
		groupKey = key;
		group.push(row);
	}
	flush();
	return steps;
}

function countLines(rows: AgentSessionCallRow[]): string[] {
	const byKey = new Map<string, { verb: Verb; kind: string; ids: Set<string> }>();
	for (const row of rows) {
		if (row.failed || !row.item) continue;
		const verb = verbOf(row.op);
		if (verb === 'said') continue;
		const key = `${verb}:${row.item.type}`;
		const entry = byKey.get(key) ?? { verb, kind: row.item.type, ids: new Set<string>() };
		entry.ids.add(row.item.id);
		byKey.set(key, entry);
	}
	return [...byKey.values()]
		.filter((entry) => entry.kind !== 'project' && entry.kind !== 'edge')
		.sort((a, b) => b.ids.size - a.ids.size)
		.slice(0, MAX_COUNTS)
		.map((entry) => {
			const did = entry.verb === 'read' ? 'Read' : (WRITE_WORDS[entry.verb] ?? 'Changed');
			return `${did} ${entry.ids.size} ${itemWord(entry.kind, entry.ids.size)}`;
		});
}

/** The session cut into BEAT_COUNT equal slices: reads and changes in each. */
export function sessionBeats(run: AgentSessionCallRow[]): { reads: number; changes: number }[] {
	const start = ms(run[0]!.at);
	const span = ms(run.at(-1)!.at) - start;
	const beats = Array.from({ length: span > 0 ? BEAT_COUNT : 1 }, () => ({
		reads: 0,
		changes: 0
	}));
	for (const row of run) {
		const verb = verbOf(row.op);
		if (row.failed || verb === 'said') continue;
		const slot =
			span > 0
				? Math.min(BEAT_COUNT - 1, Math.floor(((ms(row.at) - start) / span) * BEAT_COUNT))
				: 0;
		if (verb === 'read') beats[slot]!.reads += 1;
		else beats[slot]!.changes += 1;
	}
	return beats;
}

/**
 * Splits one agent's calls in one project into sessions, newest first, each with its
 * steps oldest first. Pure, exported for tests.
 */
export function assembleAgentSessions(rows: AgentSessionCallRow[]): AgentSession[] {
	const sorted = rows.slice().sort((a, b) => ms(a.at) - ms(b.at));
	const runs: AgentSessionCallRow[][] = [];
	for (const row of sorted) {
		const run = runs.at(-1);
		if (run && ms(row.at) - ms(run.at(-1)!.at) <= SESSION_GAP_MS) run.push(row);
		else runs.push([row]);
	}
	return runs
		.reverse()
		.slice(0, MAX_SESSIONS)
		.map((run) => {
			const said = run.filter((row) => verbOf(row.op) === 'said' && row.said).at(-1);
			return {
				id: run[0]!.id,
				startedAt: run[0]!.at,
				endedAt: run.at(-1)!.at,
				calls: run.filter((row) => verbOf(row.op) !== 'said').length,
				failed: run.filter((row) => row.failed).length,
				counts: countLines(run),
				steps: buildSteps(run),
				said: said ? { text: said.said!, at: said.at, done: said.done === true } : null,
				reads: run.filter((row) => !row.failed && verbOf(row.op) === 'read').length,
				changes: run.filter(
					(row) => !row.failed && verbOf(row.op) !== 'read' && verbOf(row.op) !== 'said'
				).length,
				beats: sessionBeats(run)
			};
		});
}

/**
 * The newest line the agent reported, whichever session it fell in: an agent working
 * on its own machine can go past the session gap between BuildOS calls.
 */
export function latestSaid(sessions: AgentSession[]): AgentSessionSaid | null {
	let newest: AgentSessionSaid | null = null;
	for (const session of sessions) {
		if (session.said && (!newest || ms(session.said.at) > ms(newest.at))) newest = session.said;
	}
	return newest;
}

/** Live: a call in the last two minutes, or a fresh "working" line not marked done. */
export function agentSessionLive(sessions: AgentSession[], now: number): boolean {
	const newest = sessions[0];
	if (!newest) return false;
	if (now - ms(newest.endedAt) <= SESSION_LIVE_CALL_MS) return true;
	const said = latestSaid(sessions);
	return Boolean(said && !said.done && now - ms(said.at) <= STATUS_FRESH_MS);
}

/** Where the agent runs, from its setup key (a structured id: provider:local:name). */
export function agentWhere(callerKey: string, ownerFirstName: string | null = null): string | null {
	if (callerKey.split(':')[1] !== 'local') return null;
	return ownerFirstName ? `On ${ownerFirstName}’s computer` : 'On your computer';
}

export async function loadAgentSession(params: {
	admin: TypedSupabaseClient;
	viewerUserId: string;
	viewerActorId: string;
	projectId: string;
	callerId: string;
	now?: Date;
}): Promise<AgentSessionPayload | null> {
	const db = params.admin as any;
	const nowMs = (params.now ?? new Date()).getTime();

	const [callerResult, membersResult, projectResult] = await Promise.all([
		db
			.from('external_agent_callers')
			.select('id, user_id, provider, caller_key, metadata, status, last_used_at')
			.eq('id', params.callerId)
			.maybeSingle(),
		db
			.from('onto_project_members')
			.select(
				'actor_id, actor:onto_actors!onto_project_members_actor_id_fkey(id, name, user_id)'
			)
			.eq('project_id', params.projectId)
			.is('removed_at', null),
		db.from('onto_projects').select('id, name').eq('id', params.projectId).maybeSingle()
	]);
	if (callerResult.error) throw callerResult.error;
	if (membersResult.error) throw membersResult.error;
	if (!callerResult.data || !projectResult.data) return null;
	const caller = callerResult.data as TeamCallerRow;
	const members = (membersResult.data ?? []) as Array<{
		actor_id: string;
		actor: { id: string; name: string | null; user_id: string | null } | null;
	}>;
	const viewerIsMember = members.some((member) => member.actor_id === params.viewerActorId);
	const ownerMember = members.find((member) => member.actor?.user_id === caller.user_id);
	// A project the viewer is not on, or an agent whose person is not on it: nothing to show.
	if (!viewerIsMember || !ownerMember) return null;
	const mine = caller.user_id === params.viewerUserId;
	const ownerName = ownerMember.actor?.name?.trim() || 'Someone';
	const ownerFirst = ownerName.split(/\s+/)[0] || ownerName;

	let query = db
		.from('agent_call_tool_executions')
		.select(
			mine
				? 'id, op, status, entity_kind, entity_id, created_at, project_id:args->>project_id, document_id:args->>document_id, said:args->>status, done:args->>done'
				: 'id, op, status, entity_kind, entity_id, created_at, project_id:args->>project_id, document_id:args->>document_id'
		)
		.eq('external_agent_caller_id', caller.id);
	// What a teammate's agent said it was doing is theirs alone: never read it.
	if (!mine) query = query.neq('op', AGENT_STATUS_OP);
	const { data: executions, error } = await query
		.gte('created_at', new Date(nowMs - SESSION_LOOKBACK_MS).toISOString())
		.lte('created_at', new Date(nowMs).toISOString())
		.order('created_at', { ascending: false })
		.limit(1500);
	if (error) throw error;
	const raw = (executions ?? []) as Array<Record<string, string | null>>;

	const entities = await loadEntities(
		params.admin,
		raw.flatMap((row) => {
			const item = readItem(row);
			return item ? [item] : [];
		}),
		[params.projectId]
	);

	const rows: AgentSessionCallRow[] = [];
	for (const row of raw) {
		if (!row.id || !row.op || !row.created_at || row.status === 'pending') continue;
		if (!mine && row.op === AGENT_STATUS_OP) continue;
		const item = row.op === AGENT_STATUS_OP ? null : readItem(row);
		const entity = item ? entities.get(`${item.entity_type}:${item.entity_id}`) : undefined;
		// In this project: its item lives here, or it named this project.
		const here = entity
			? entity.projectId === params.projectId
			: row.project_id === params.projectId;
		if (!here) continue;
		rows.push({
			id: row.id,
			op: row.op,
			failed: row.status === 'failed',
			at: row.created_at,
			item:
				entity && item
					? { type: item.entity_type, id: item.entity_id, title: entity.title }
					: null,
			said: row.op === AGENT_STATUS_OP ? row.said : null,
			done: row.op === AGENT_STATUS_OP ? row.done === 'true' : undefined
		});
	}

	const sessions = assembleAgentSessions(rows);
	return {
		agent: {
			id: caller.id,
			name: agentDisplayName(caller),
			where: agentWhere(caller.caller_key, mine ? null : ownerFirst)
		},
		owner: { name: ownerName, mine },
		project: { id: projectResult.data.id, name: projectResult.data.name ?? 'Project' },
		lastCallAt: sessions[0]?.endedAt ?? null,
		live: agentSessionLive(sessions, nowMs),
		said: latestSaid(sessions),
		sessions
	};
}
