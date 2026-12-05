// apps/web/src/lib/server/live-work.service.ts
//
// What is happening on the viewer's projects right now, as one list of cards per
// project (see $lib/types/live-work). Five sources feed it:
//   - people who have a project open (check-ins on onto_project_member_visits),
//   - background agents (agent_runs),
//   - BuildOS chat working on a project (chat_turn_runs),
//   - connected agents such as Claude Code (agent_call_tool_executions + project logs),
//   - automatic work (Project Review passes and Complete Project Audits),
//   - the viewer's own scheduled jobs (saved agents on a timer), shown as "Coming up",
//   - what people and their agents changed in the last hour (project logs), folded
//     into one line per hand, agent and kind of change ("Phil finished 3 tasks"),
//   - every other background job, read from the job queue and named by the catalog
//     in @buildos/shared-types (background-work.ts): agent work shows while it runs,
//     quick helpers leave one "just happened" line, plumbing never shows.
//
// Reads with the admin client because other members' rows are private to their
// owners. Everything is scoped to projects the viewer is a member of, and a
// teammate's work is reduced to one line: who, that it is working, and where it
// runs. Their prompt, label, steps and result never leave this file.
//
// An agent on someone's own machine later becomes one more source here; the
// screens that read the cards do not change.

import type { TypedSupabaseClient } from '@buildos/supabase-client';
import {
	BACKGROUND_WORK,
	backgroundWorkByKey,
	backgroundWorkDid,
	backgroundWorkForJobType,
	projectIdFromJobMetadata
} from '@buildos/shared-types';
import type {
	LiveWorkCard,
	LiveWorkItem,
	LiveWorkPayload,
	LiveWorkProject,
	LiveWorkState
} from '$lib/types/live-work';
import {
	agentDisplayName,
	agentKeyForLog,
	BUILDOS_AGENT_KEY,
	isReadOp,
	itemWord,
	loadEntities,
	readItem,
	readLabel,
	verbForAction,
	type TeamCallerRow
} from './project-team.service';
import { AGENT_STATUS_OP } from './agent-call/agent-status-tools.service';

/** A person counts as here while their last check-in is this fresh (the browser checks in every ~25s). */
export const PRESENCE_WINDOW_MS = 70_000;
/** A connected agent counts as working while its last call is this fresh. */
export const CONNECTED_AGENT_WINDOW_MS = 2 * 60_000;
/**
 * ...or while it said it is working (report_agent_status), not done, this recently:
 * an agent on someone's machine can go a while between BuildOS calls.
 */
export const AGENT_STATUS_FRESH_MS = 30 * 60_000;
/** A chat turn that has not renewed its lease or made progress for this long has lost contact. */
const CHAT_STALE_MS = 90_000;
/** Chat turns older than this are leftovers, not live work. */
const CHAT_MAX_AGE_MS = 30 * 60_000;
/** Review passes and audits still marked running after this are leftovers. */
const AUTOMATIC_MAX_AGE_MS = 30 * 60_000;
/** "In the last hour" on the project panel. */
const RECENT_WINDOW_MS = 60 * 60_000;
const RECENT_LIMIT = 10;
/** "Coming up" shows the viewer's scheduled jobs that run within this window. */
export const UPCOMING_WINDOW_MS = 7 * 24 * 60 * 60_000;
const UPCOMING_LIMIT = 5;
/** A queue job still marked running after this long is a leftover, not live work. */
const QUEUE_MAX_AGE_MS = 45 * 60_000;

/**
 * Queue job types the live view reads from the queue itself. Work with its own
 * record (chat replies, background agents, reviews) is read from that record
 * instead, and plumbing is never shown.
 */
const QUEUE_KINDS = BACKGROUND_WORK.filter(
	(kind) =>
		kind.scope === 'project' &&
		kind.visibility !== 'hidden' &&
		kind.jobTypes.length > 0 &&
		kind.project.from !== 'own_record'
);
const QUEUE_LIVE_JOB_TYPES = QUEUE_KINDS.filter((kind) => kind.visibility === 'live').flatMap(
	(kind) => [...kind.jobTypes]
);
const QUEUE_ALL_JOB_TYPES = QUEUE_KINDS.flatMap((kind) => [...kind.jobTypes]);
/** The viewer's own work that belongs to no project but is worth watching (daily brief, research). */
const PERSONAL_KINDS = BACKGROUND_WORK.filter(
	(kind) => kind.scope === 'person' && kind.visibility === 'live' && kind.jobTypes.length > 0
);
const PERSONAL_JOB_TYPES = PERSONAL_KINDS.flatMap((kind) => [...kind.jobTypes]);
/** Work that is not a queue job but logs each model call with its project. */
const USAGE_LOG_KINDS = BACKGROUND_WORK.filter(
	(kind) => kind.visibility !== 'hidden' && kind.project.from === 'ai_usage_log'
);

const ACTIVE_RUN_STATUSES = ['queued', 'running', 'paused', 'needs_input', 'proposal_ready'];
const FINISHED_RUN_STATUSES = ['completed', 'partial', 'failed'];

// ---------------------------------------------------------------------------
// Row shapes (what the loader hands the assembler)
// ---------------------------------------------------------------------------

export interface LiveMemberRow {
	project_id: string;
	actor_id: string;
	name: string;
	user_id: string | null;
}

export interface LivePresenceRow {
	project_id: string;
	actor_id: string;
	last_seen_at: string;
	item: LiveWorkItem | null;
}

export interface LiveRunRow {
	id: string;
	project_id: string;
	user_id: string;
	label: string | null;
	status: string;
	/** 'chat', 'manual', 'scheduled', ... Optional so older callers and tests need not pass it. */
	trigger?: string | null;
	created_at: string;
	started_at: string | null;
	updated_at: string;
	completed_at: string | null;
}

/** One of the viewer's scheduled jobs (agent_operatives with a schedule switched on). */
export interface LiveScheduledRow {
	id: string;
	project_id: string;
	user_id: string;
	label: string;
	frequency: string | null;
	time_of_day: string | null;
	day_of_week: number | null;
	timezone: string;
	next_run_at: string;
	/** Why the last due run was held back, in plain words ("3 of your agents are already running"). */
	schedule_error?: string | null;
	/**
	 * Set when this run time is already queued: the timer queues a job a few minutes
	 * early, and the run waits for its time. Until then it still reads as "Coming up".
	 */
	run_id?: string | null;
}

export interface LiveTurnRow {
	id: string;
	session_id: string;
	project_id: string;
	user_id: string;
	started_at: string;
	/** Latest of lease renewal, progress and row update. */
	last_seen_at: string;
	/** The viewer's own chat title; never loaded for anyone else. */
	title: string | null;
}

export interface LiveAgentTouchRow {
	caller_id: string;
	caller_name: string;
	user_id: string;
	project_id: string;
	at: string;
	/** "Looking at task “Book the venue”", "Updating a doc". */
	doing: string;
	item: LiveWorkItem | null;
}

/** The newest line a connected agent reported for a project (report_agent_status). */
export interface LiveAgentStatusRow {
	caller_id: string;
	caller_name: string;
	user_id: string;
	project_id: string;
	at: string;
	said: string;
	done: boolean;
}

export interface LiveAutomaticRow {
	id: string;
	kind: 'review' | 'audit';
	project_id: string;
	status: string;
	created_at: string;
	started_at: string | null;
	updated_at: string;
	finished_at: string | null;
	suggestion_count: number;
	/** Whose review or audit it is: its suggestions land in that person's Inbox. */
	user_id?: string | null;
}

/** One background job from the queue (or one logged model call), tied to its project. */
export interface LiveBackgroundRow {
	id: string;
	/** Catalog key: 'chat_memory', 'task_details', ... */
	kind: string;
	project_id: string;
	/** Whose job it is. Null for work nobody started (a sweep). */
	user_id: string | null;
	running: boolean;
	started_at: string | null;
	finished_at: string | null;
	/** The one item the job worked on, when it names one ("task_details" on a task). */
	item?: { type: string; id: string } | null;
	/** The chat the job worked on (chat memory, chat titles). */
	session_id?: string | null;
}

/** One change to a project item (onto_project_logs), with its hand and agent worked out. */
export interface LiveChangeRow {
	id: string;
	project_id: string;
	entity_type: string;
	entity_id: string;
	/** created, updated, deleted, archived, restored, or finished (a task moved to done). */
	verb: string;
	/** The person who made it, or whose agent did. */
	actor_id: string | null;
	/** The agent that made it: a connected app or the BuildOS assistant. Null for a hand edit. */
	agent: { key: string; name: string } | null;
	title: string | null;
	at: string;
}

export interface LiveWorkRows {
	members: LiveMemberRow[];
	presence: LivePresenceRow[];
	runs: LiveRunRow[];
	turns: LiveTurnRow[];
	touches: LiveAgentTouchRow[];
	/** Optional so older callers and tests need not pass it. */
	statuses?: LiveAgentStatusRow[];
	automatic: LiveAutomaticRow[];
	/** Optional so older callers and tests need not pass it. */
	background?: LiveBackgroundRow[];
	scheduled?: LiveScheduledRow[];
	changes?: LiveChangeRow[];
}

// ---------------------------------------------------------------------------
// Assembling cards (pure, exported for tests)
// ---------------------------------------------------------------------------

function ms(value: string | null | undefined): number {
	const parsed = value ? Date.parse(value) : Number.NaN;
	return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function firstName(name: string): string {
	return name.trim().split(/\s+/)[0] || 'Someone';
}

const STATE_ORDER: Record<LiveWorkState, number> = {
	needs_you: 0,
	working: 1,
	waiting: 2,
	lost_contact: 3,
	here: 4,
	upcoming: 5,
	failed: 6,
	done: 7
};

/** Agents count toward a project's "working" number in these states. */
const COUNTS_AS_WORKING = new Set<LiveWorkState>(['working', 'waiting', 'lost_contact']);

const CHANGE_WORDS: Record<string, string> = {
	created: 'Added',
	updated: 'Updated',
	deleted: 'Removed',
	archived: 'Archived',
	restored: 'Restored',
	finished: 'Finished'
};

/** Item kinds the project page opens in place. */
const OPENABLE_TYPES = new Set([
	'task',
	'plan',
	'goal',
	'note',
	'document',
	'milestone',
	'risk',
	'event'
]);

/** "Finished 3 tasks", "Updated doc “Pricing”", "Updated the project details". */
function describeChange(verb: string, type: string, count: number, title: string | null): string {
	const did = CHANGE_WORDS[verb] ?? 'Updated';
	if (type === 'project') return `${did} the project details`;
	if (count > 1) return `${did} ${count} ${itemWord(type, count)}`;
	const word = itemWord(type, 1);
	return title
		? `${did} ${word} “${title}”`
		: `${did} ${'aeiou'.includes(word[0] ?? '') ? 'an' : 'a'} ${word}`;
}

function runState(
	status: string,
	mine: boolean,
	ownerFirstName: string
): { state: LiveWorkState; doing: string } | null {
	switch (status) {
		case 'queued':
			return { state: 'waiting', doing: 'Waiting to start' };
		case 'running':
			return { state: 'working', doing: 'Working' };
		case 'paused':
			return { state: 'waiting', doing: 'Paused' };
		case 'needs_input':
			return mine
				? { state: 'needs_you', doing: 'Needs your answer' }
				: { state: 'waiting', doing: `Waiting on ${ownerFirstName}` };
		case 'proposal_ready':
			return mine
				? { state: 'needs_you', doing: 'Changes ready for your review' }
				: { state: 'waiting', doing: `Waiting on ${ownerFirstName} to review` };
		case 'completed':
			return { state: 'done', doing: 'Finished' };
		case 'partial':
			return { state: 'done', doing: 'Finished part of it' };
		case 'failed':
			return { state: 'failed', doing: 'Stopped with a problem' };
		default:
			return null;
	}
}

/**
 * Turns the loaded rows into cards per project. Every visibility rule lives here:
 * the viewer sees their own work in full, and a teammate's work as one line.
 */
export function assembleLiveWork(
	rows: LiveWorkRows,
	context: { viewerUserId: string; viewerActorId: string; now: number }
): Record<string, LiveWorkProject> {
	const { viewerUserId, viewerActorId, now } = context;

	// Who is on which project. Work by someone who is not a member of the project is
	// never shown, whatever the source rows say.
	const memberByProjectUser = new Map<string, LiveMemberRow>();
	const memberByProjectActor = new Map<string, LiveMemberRow>();
	for (const member of rows.members) {
		memberByProjectActor.set(`${member.project_id}|${member.actor_id}`, member);
		if (member.user_id)
			memberByProjectUser.set(`${member.project_id}|${member.user_id}`, member);
	}

	const cards: LiveWorkCard[] = [];

	for (const row of rows.presence) {
		if (row.actor_id === viewerActorId) continue;
		const member = memberByProjectActor.get(`${row.project_id}|${row.actor_id}`);
		if (!member) continue;
		if (now - ms(row.last_seen_at) > PRESENCE_WINDOW_MS) continue;
		cards.push({
			id: `person:${row.project_id}:${row.actor_id}`,
			kind: 'person',
			projectId: row.project_id,
			who: member.name,
			actorId: member.actor_id,
			actorName: member.name,
			mine: false,
			runsOn: '',
			doing: row.item
				? `Looking at ${readLabel('', { type: row.item.type, title: row.item.title })}`
				: 'Has this project open',
			item: row.item,
			state: 'here',
			startedAt: null,
			lastSeenAt: row.last_seen_at,
			open: null
		});
	}

	// A queued scheduled run whose time has not come shows as its job's "Coming up" line.
	const startsLater = new Set(
		(rows.scheduled ?? [])
			.filter((job) => job.run_id && ms(job.next_run_at) > now)
			.map((job) => job.run_id!)
	);
	for (const run of rows.runs) {
		if (run.status === 'queued' && startsLater.has(run.id)) continue;
		const member = memberByProjectUser.get(`${run.project_id}|${run.user_id}`);
		if (!member) continue;
		const mine = run.user_id === viewerUserId;
		const owner = firstName(member.name);
		const status = runState(run.status, mine, owner);
		if (!status) continue;
		// Finished work is the viewer's own history; a teammate's is in the Team feed.
		if ((status.state === 'done' || status.state === 'failed') && !mine) continue;
		const label = run.label?.trim() || 'Agent work';
		const scheduled = run.trigger === 'scheduled';
		cards.push({
			id: `agent_run:${run.id}`,
			kind: 'agent_run',
			projectId: run.project_id,
			// The label starts as the first words of the prompt, so only its owner sees it.
			who: mine ? label : `${owner}’s agent`,
			actorId: member.actor_id,
			actorName: member.name,
			mine,
			runsOn: 'BuildOS',
			doing: mine
				? `${scheduled ? 'Scheduled job' : 'Your agent'} · ${status.doing}`
				: status.state === 'working'
					? 'Working in this project'
					: status.doing,
			item: null,
			state: status.state,
			startedAt: run.started_at ?? run.created_at,
			lastSeenAt: run.completed_at ?? run.updated_at,
			open: mine ? { kind: 'agent_run', runId: run.id } : null
		});
	}

	// One card per chat, from its newest turn.
	const turnBySession = new Map<string, LiveTurnRow>();
	for (const turn of rows.turns) {
		const current = turnBySession.get(turn.session_id);
		if (!current || ms(turn.started_at) > ms(current.started_at))
			turnBySession.set(turn.session_id, turn);
	}
	for (const turn of turnBySession.values()) {
		const member = memberByProjectUser.get(`${turn.project_id}|${turn.user_id}`);
		if (!member) continue;
		const mine = turn.user_id === viewerUserId;
		const age = now - ms(turn.started_at);
		if (!(age <= CHAT_MAX_AGE_MS)) continue;
		const stale = now - ms(turn.last_seen_at) > CHAT_STALE_MS;
		// A teammate's stalled chat is noise; your own is worth knowing about.
		if (stale && !mine) continue;
		const owner = firstName(member.name);
		cards.push({
			id: `chat:${turn.session_id}`,
			kind: 'chat',
			projectId: turn.project_id,
			who: mine ? turn.title?.trim() || 'BuildOS chat' : `${owner}’s BuildOS chat`,
			actorId: member.actor_id,
			actorName: member.name,
			mine,
			runsOn: 'BuildOS',
			doing: stale
				? 'BuildOS chat · no sign of life for a while'
				: mine
					? 'BuildOS chat · Working'
					: 'Working in this project',
			item: null,
			state: stale ? 'lost_contact' : 'working',
			startedAt: turn.started_at,
			lastSeenAt: turn.last_seen_at,
			open: mine ? { kind: 'chat', sessionId: turn.session_id } : null
		});
	}

	// One card per connected agent per project, from its newest call and the newest
	// line it reported. It is working while it called in the last two minutes, or
	// said it is working (and not done) in the last half hour. Its owner sees the line
	// and can open its session; a teammate sees only that it is working.
	const touchByKey = new Map<string, LiveAgentTouchRow>();
	for (const touch of rows.touches) {
		const key = `${touch.project_id}|${touch.caller_id}`;
		const current = touchByKey.get(key);
		if (!current || ms(touch.at) > ms(current.at)) touchByKey.set(key, touch);
	}
	const statusByKey = new Map<string, LiveAgentStatusRow>();
	for (const status of rows.statuses ?? []) {
		const key = `${status.project_id}|${status.caller_id}`;
		const current = statusByKey.get(key);
		if (!current || ms(status.at) > ms(current.at)) statusByKey.set(key, status);
	}
	for (const key of new Set([...touchByKey.keys(), ...statusByKey.keys()])) {
		const touch = touchByKey.get(key);
		const status = statusByKey.get(key);
		const source = touch ?? status!;
		const member = memberByProjectUser.get(`${source.project_id}|${source.user_id}`);
		if (!member) continue;
		const calling = Boolean(touch && now - ms(touch.at) <= CONNECTED_AGENT_WINDOW_MS);
		const saying = Boolean(
			status && !status.done && now - ms(status.at) <= AGENT_STATUS_FRESH_MS
		);
		const mine = source.user_id === viewerUserId;
		const finished = Boolean(
			mine && !calling && status?.done && now - ms(status.at) <= RECENT_WINDOW_MS
		);
		if (!calling && !saying && !finished) continue;
		// A line said after the newest call is the freshest news; an older one still
		// says what the agent is busy with between calls.
		const said = mine && status && (saying || finished) ? status.said : null;
		cards.push({
			id: `connected_agent:${source.project_id}:${source.caller_id}`,
			kind: 'connected_agent',
			projectId: source.project_id,
			who: mine
				? `Your ${source.caller_name}`
				: `${firstName(member.name)}’s ${source.caller_name}`,
			actorId: member.actor_id,
			actorName: member.name,
			mine,
			runsOn: source.caller_name,
			doing: finished
				? 'Finished'
				: calling
					? touch!.doing
					: mine
						? 'Working outside BuildOS'
						: 'Working in this project',
			said,
			item: calling ? touch!.item : null,
			state: finished ? 'done' : 'working',
			startedAt: null,
			lastSeenAt: [touch?.at, status?.at]
				.filter((at): at is string => Boolean(at))
				.sort((a, b) => ms(b) - ms(a))[0]!,
			open: mine
				? { kind: 'agent_session', projectId: source.project_id, agentId: source.caller_id }
				: null
		});
	}

	for (const row of rows.automatic) {
		const name = row.kind === 'audit' ? 'Complete Project Audit' : 'Project Review';
		const live = row.status === 'queued' || row.status === 'running';
		if (live && !(now - ms(row.created_at) <= AUTOMATIC_MAX_AGE_MS)) continue;
		if (!live && row.status === 'failed') continue;
		cards.push({
			id: `automatic:${row.kind}:${row.id}`,
			kind: 'automatic',
			projectId: row.project_id,
			who: name,
			actorId: null,
			actorName: null,
			mine: false,
			runsOn: 'BuildOS',
			doing: live
				? row.status === 'queued'
					? 'Automatic · Waiting to start'
					: 'Automatic · Reading the project'
				: row.suggestion_count > 0
					? `Automatic · Found ${row.suggestion_count} ${row.suggestion_count === 1 ? 'thing' : 'things'} to look at`
					: 'Automatic · Nothing new to flag',
			item: null,
			state: live ? (row.status === 'queued' ? 'waiting' : 'working') : 'done',
			startedAt: row.started_at ?? row.created_at,
			lastSeenAt: row.finished_at ?? row.updated_at,
			// What it found waits in its owner's Inbox; that line opens it there.
			open:
				!live && row.suggestion_count > 0 && row.user_id === viewerUserId
					? { kind: 'suggestions' }
					: null
		});
	}

	// Everything else BuildOS does in the background, named by the catalog. Agent work
	// shows while it runs. Finished work folds into one "just happened" line per kind:
	// your own jobs, and sweeps nobody started. A teammate's helpers are left out.
	type Trail = {
		row: LiveBackgroundRow;
		count: number;
		/** The one item (or chat) every job in the line worked on; null once they differ. */
		item: LiveBackgroundRow['item'];
		sessionId: string | null;
	};
	const trail = new Map<string, Trail>();
	for (const row of rows.background ?? []) {
		const kind = backgroundWorkByKey(row.kind);
		if (!kind || kind.visibility === 'hidden') continue;
		const member = row.user_id
			? memberByProjectUser.get(`${row.project_id}|${row.user_id}`)
			: undefined;
		if (row.user_id && !member) continue;
		const mine = row.user_id === viewerUserId;
		if (row.running) {
			if (kind.visibility !== 'live') continue;
			if (!(now - ms(row.started_at) <= QUEUE_MAX_AGE_MS)) continue;
			cards.push({
				id: `background:${row.id}`,
				kind: 'background',
				projectId: row.project_id,
				who: kind.doing,
				actorId: member?.actor_id ?? null,
				actorName: member?.name ?? null,
				mine,
				runsOn: 'BuildOS',
				doing: mine
					? 'BuildOS · for you'
					: member
						? `BuildOS · for ${firstName(member.name)}`
						: 'BuildOS',
				item: row.item ? { ...row.item, title: null } : null,
				state: 'working',
				startedAt: row.started_at,
				lastSeenAt: row.started_at,
				open: mine && row.session_id ? { kind: 'chat', sessionId: row.session_id } : null
			});
			continue;
		}
		if (row.user_id && !mine) continue;
		const key = `${row.project_id}|${row.kind}`;
		const current = trail.get(key);
		if (!current)
			trail.set(key, {
				row,
				count: 1,
				item: row.item ?? null,
				sessionId: row.session_id ?? null
			});
		else {
			current.count += 1;
			if (ms(row.finished_at) > ms(current.row.finished_at)) current.row = row;
			if (
				current.item &&
				(!row.item ||
					row.item.type !== current.item.type ||
					row.item.id !== current.item.id)
			)
				current.item = null;
			if (current.sessionId && row.session_id !== current.sessionId) current.sessionId = null;
		}
	}
	for (const { row, count, item, sessionId } of trail.values()) {
		const kind = backgroundWorkByKey(row.kind)!;
		cards.push({
			id: `trail:${row.project_id}:${row.kind}`,
			kind: 'background',
			projectId: row.project_id,
			who: backgroundWorkDid(kind, count),
			actorId: null,
			actorName: null,
			mine: row.user_id === viewerUserId,
			runsOn: 'BuildOS',
			doing: 'BuildOS · automatic',
			// A line about one item or one chat opens it; a line about several opens nothing.
			item: item ? { ...item, title: null } : null,
			state: 'done',
			startedAt: row.started_at,
			lastSeenAt: row.finished_at,
			open: row.user_id === viewerUserId && sessionId ? { kind: 'chat', sessionId } : null
		});
	}

	// What people and their agents changed in the last hour, one line per hand, agent,
	// kind of change and kind of item. Your own edits by hand, and your own BuildOS
	// assistant's, are left out: you were there. Your connected agents' edits stay,
	// since they happen outside BuildOS.
	type ChangeGroup = {
		row: LiveChangeRow;
		member: LiveMemberRow;
		oldestId: string;
		oldestAt: number;
		newestAt: number;
		newestAtIso: string;
		oldestAtIso: string;
		entities: Set<string>;
	};
	const changeGroups = new Map<string, ChangeGroup>();
	for (const row of rows.changes ?? []) {
		if (row.entity_type === 'edge' || !row.actor_id) continue;
		const at = ms(row.at);
		if (!(now - at <= RECENT_WINDOW_MS)) continue;
		const member = memberByProjectActor.get(`${row.project_id}|${row.actor_id}`);
		if (!member) continue;
		if (row.actor_id === viewerActorId && (!row.agent || row.agent.key === BUILDOS_AGENT_KEY))
			continue;
		const key = [
			row.project_id,
			row.actor_id,
			row.agent?.key ?? '',
			row.verb,
			row.entity_type
		].join('|');
		const group = changeGroups.get(key);
		if (!group) {
			changeGroups.set(key, {
				row,
				member,
				oldestId: row.id,
				oldestAt: at,
				newestAt: at,
				newestAtIso: row.at,
				oldestAtIso: row.at,
				entities: new Set([row.entity_id])
			});
			continue;
		}
		group.entities.add(row.entity_id);
		if (at > group.newestAt) {
			group.newestAt = at;
			group.newestAtIso = row.at;
			group.row = row;
		}
		if (at < group.oldestAt) {
			group.oldestAt = at;
			group.oldestAtIso = row.at;
			group.oldestId = row.id;
		}
	}
	for (const group of changeGroups.values()) {
		const { row, member } = group;
		const mine = row.actor_id === viewerActorId;
		const count = group.entities.size;
		const owner = mine ? 'Your' : `${firstName(member.name)}’s`;
		const single = count === 1 && row.entity_type !== 'project';
		cards.push({
			// The group's first change keeps the id steady while more join it.
			id: `change:${group.oldestId}`,
			kind: 'change',
			projectId: row.project_id,
			who: row.agent ? `${owner} ${row.agent.name}` : member.name,
			actorId: member.actor_id,
			actorName: member.name,
			mine,
			runsOn: row.agent
				? row.agent.key === BUILDOS_AGENT_KEY
					? 'BuildOS'
					: row.agent.name
				: '',
			doing: describeChange(row.verb, row.entity_type, count, single ? row.title : null),
			item:
				single &&
				row.verb !== 'deleted' &&
				row.verb !== 'archived' &&
				OPENABLE_TYPES.has(row.entity_type)
					? { type: row.entity_type, id: row.entity_id, title: row.title }
					: null,
			state: 'done',
			startedAt: group.oldestAtIso,
			lastSeenAt: group.newestAtIso,
			// Your own outside agent's changes open its session, one level deeper.
			open:
				mine && row.agent?.key.startsWith('caller:')
					? {
							kind: 'agent_session',
							projectId: row.project_id,
							agentId: row.agent.key.slice('caller:'.length)
						}
					: null
		});
	}

	// Coming up: the viewer's own scheduled jobs, soonest first. A teammate's schedule
	// is theirs alone (DJ, 2026-12-02: teammates see only that an agent is working).
	const upcoming = (rows.scheduled ?? [])
		.filter((job) => job.user_id === viewerUserId)
		.filter((job) => {
			const at = ms(job.next_run_at);
			return at > now && at - now <= UPCOMING_WINDOW_MS;
		})
		.filter((job) => memberByProjectUser.has(`${job.project_id}|${job.user_id}`))
		.sort((a, b) => ms(a.next_run_at) - ms(b.next_run_at));
	const upcomingShown = new Map<string, number>();
	// A job shows once, at its soonest time (a queued weekly job also has next week's).
	const upcomingJobs = new Set<string>();
	for (const job of upcoming) {
		if (upcomingJobs.has(job.id)) continue;
		upcomingJobs.add(job.id);
		const shown = upcomingShown.get(job.project_id) ?? 0;
		if (shown >= UPCOMING_LIMIT) continue;
		upcomingShown.set(job.project_id, shown + 1);
		const member = memberByProjectUser.get(`${job.project_id}|${job.user_id}`)!;
		cards.push({
			id: `scheduled_job:${job.id}`,
			kind: 'scheduled_job',
			projectId: job.project_id,
			who: job.label.trim() || 'Scheduled job',
			actorId: member.actor_id,
			actorName: member.name,
			mine: true,
			runsOn: 'BuildOS',
			doing: job.schedule_error?.trim()
				? `${describeUpcoming(job)} · ${job.schedule_error.trim()}`
				: describeUpcoming(job),
			item: null,
			state: 'upcoming',
			startedAt: null,
			lastSeenAt: job.next_run_at,
			open: { kind: 'scheduled_job', jobId: job.id }
		});
	}

	cards.sort((a, b) => {
		const order = STATE_ORDER[a.state] - STATE_ORDER[b.state];
		if (a.state === 'upcoming' && b.state === 'upcoming')
			return ms(a.lastSeenAt) - ms(b.lastSeenAt);
		if (order !== 0) return order;
		// The last hour reads as a timeline, newest first, whoever did it.
		const history = a.state === 'done' || a.state === 'failed';
		if (!history && a.mine !== b.mine) return a.mine ? -1 : 1;
		return (ms(b.lastSeenAt) || 0) - (ms(a.lastSeenAt) || 0);
	});

	const projects: Record<string, LiveWorkProject> = {};
	const recentShown = new Map<string, number>();
	for (const card of cards) {
		const project = (projects[card.projectId] ??= {
			working: 0,
			needsYou: 0,
			people: [],
			cards: []
		});
		if (card.state === 'done' || card.state === 'failed') {
			const shown = recentShown.get(card.projectId) ?? 0;
			if (shown >= RECENT_LIMIT) continue;
			recentShown.set(card.projectId, shown + 1);
		}
		project.cards.push(card);
		if (card.kind === 'person') {
			if (card.actorId) project.people.push({ actorId: card.actorId, name: card.who });
		} else if (card.state === 'needs_you') {
			project.needsYou += 1;
		} else if (COUNTS_AS_WORKING.has(card.state)) {
			project.working += 1;
		}
	}
	return projects;
}

/**
 * The viewer's own running work that belongs to no project, one card per job. Pure,
 * exported for tests: anyone else's job, a kind the catalog does not show, or a
 * leftover still marked running is dropped.
 */
export function assemblePersonalWork(
	jobs: ReadonlyArray<Pick<QueueJobRow, 'id' | 'job_type' | 'user_id' | 'started_at'>>,
	context: { viewerUserId: string; now: number }
): LiveWorkCard[] {
	const cards: LiveWorkCard[] = [];
	for (const job of jobs) {
		if (job.user_id !== context.viewerUserId) continue;
		const kind = backgroundWorkForJobType(job.job_type);
		if (!kind || kind.scope !== 'person' || kind.visibility !== 'live') continue;
		if (!(context.now - ms(job.started_at) <= QUEUE_MAX_AGE_MS)) continue;
		cards.push({
			id: `personal:${job.id}`,
			kind: 'background',
			projectId: '',
			who: kind.doing,
			actorId: null,
			actorName: null,
			mine: true,
			runsOn: 'BuildOS',
			doing: kind.doing,
			item: null,
			state: 'working',
			startedAt: job.started_at,
			lastSeenAt: job.started_at,
			open: null
		});
	}
	return cards.sort((a, b) => ms(b.startedAt) - ms(a.startedAt));
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "Runs Mon, Dec 8, 9:00 AM · every Monday", in the job's own timezone. */
export function describeUpcoming(
	job: Pick<LiveScheduledRow, 'frequency' | 'day_of_week' | 'timezone' | 'next_run_at'>
): string {
	let when: string;
	try {
		when = new Intl.DateTimeFormat('en-US', {
			timeZone: job.timezone || 'UTC',
			weekday: 'short',
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit'
		}).format(new Date(job.next_run_at));
	} catch {
		when = new Date(job.next_run_at).toUTCString();
	}
	const repeat =
		job.frequency === 'daily'
			? 'every day'
			: job.frequency === 'weekly'
				? `every ${WEEKDAYS[job.day_of_week ?? 1]}`
				: 'once';
	return `Runs ${when} · ${repeat}`;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

const VERB_DOING: Record<string, string> = {
	created: 'Adding',
	deleted: 'Removing'
};

function latest(...values: Array<string | null | undefined>): string | null {
	let best: string | null = null;
	for (const value of values) {
		if (value && (!best || ms(value) > ms(best))) best = value;
	}
	return best;
}

interface QueueJobRow {
	id: string;
	job_type: string;
	user_id: string;
	status: string;
	started_at: string | null;
	completed_at: string | null;
	metadata: unknown;
}

function metadataText(metadata: unknown, key: string): string | null {
	if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
	const value = (metadata as Record<string, unknown>)[key];
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Where a kind of job names the one item it works on, so its line can open that item. */
const BACKGROUND_ITEM_KEYS: Record<string, { key: string; type: string }> = {
	task_details: { key: 'taskId', type: 'task' },
	table_fill: { key: 'documentId', type: 'document' }
};

function backgroundJobItem(
	kindKey: string,
	metadata: unknown
): { type: string; id: string } | null {
	const where = BACKGROUND_ITEM_KEYS[kindKey];
	const id = where ? metadataText(metadata, where.key) : null;
	return where && id ? { type: where.type, id } : null;
}

/**
 * Ties each queue job to its project, the way the catalog says that kind keeps it:
 * on the job itself, or through the chat, document or merge the job is about. Jobs
 * outside `scopeIds` (not the viewer's projects) are dropped.
 */
async function resolveBackgroundRows(
	db: any,
	jobs: QueueJobRow[],
	scopeIds: string[]
): Promise<LiveBackgroundRow[]> {
	if (jobs.length === 0) return [];
	const sessionIds = new Set<string>();
	const documentIds = new Set<string>();
	const mergeIds = new Set<string>();
	for (const job of jobs) {
		const from = backgroundWorkForJobType(job.job_type)?.project.from;
		const add = (set: Set<string>, key: string) => {
			const value = metadataText(job.metadata, key);
			if (value) set.add(value);
		};
		if (from === 'chat_session') add(sessionIds, 'sessionId');
		else if (from === 'document') add(documentIds, 'documentId');
		else if (from === 'consolidation_run') add(mergeIds, 'runId');
	}
	const [sessions, documents, merges] = await Promise.all([
		sessionIds.size > 0
			? db
					.from('chat_turn_runs')
					.select('session_id, project_id, created_at')
					.in('session_id', [...sessionIds])
					.not('project_id', 'is', null)
					.order('created_at', { ascending: false })
					.limit(1000)
			: Promise.resolve({ data: [] }),
		documentIds.size > 0
			? db
					.from('onto_documents')
					.select('id, project_id')
					.in('id', [...documentIds])
			: Promise.resolve({ data: [] }),
		mergeIds.size > 0
			? db
					.from('consolidation_runs')
					.select('id, root_project_id')
					.in('id', [...mergeIds])
			: Promise.resolve({ data: [] })
	]);
	// Newest turn first, so the first project seen for a chat is its current one.
	const projectBySession = new Map<string, string>();
	for (const row of (sessions.data ?? []) as Array<Record<string, string>>) {
		if (!projectBySession.has(row.session_id!))
			projectBySession.set(row.session_id!, row.project_id!);
	}
	const projectByDocument = new Map<string, string>(
		((documents.data ?? []) as Array<Record<string, string>>).map((row) => [
			row.id!,
			row.project_id!
		])
	);
	const projectByMerge = new Map<string, string>(
		((merges.data ?? []) as Array<Record<string, string>>).map((row) => [
			row.id!,
			row.root_project_id!
		])
	);

	const scope = new Set(scopeIds);
	const rows: LiveBackgroundRow[] = [];
	for (const job of jobs) {
		const kind = backgroundWorkForJobType(job.job_type);
		if (!kind) continue;
		const from = kind.project.from;
		const projectId =
			from === 'metadata'
				? projectIdFromJobMetadata(kind, job.metadata)
				: from === 'chat_session'
					? projectBySession.get(metadataText(job.metadata, 'sessionId') ?? '')
					: from === 'document'
						? projectByDocument.get(metadataText(job.metadata, 'documentId') ?? '')
						: from === 'consolidation_run'
							? projectByMerge.get(metadataText(job.metadata, 'runId') ?? '')
							: null;
		if (!projectId || !scope.has(projectId)) continue;
		rows.push({
			id: job.id,
			kind: kind.key,
			project_id: projectId,
			user_id: job.user_id,
			running: job.status === 'processing',
			started_at: job.started_at,
			finished_at: job.completed_at,
			item: backgroundJobItem(kind.key, job.metadata),
			session_id: from === 'chat_session' ? metadataText(job.metadata, 'sessionId') : null
		});
	}
	return rows;
}

export async function loadLiveWork(params: {
	admin: TypedSupabaseClient;
	viewerUserId: string;
	viewerActorId: string;
	/** One project (the project page). All the viewer's projects when left out. */
	projectId?: string;
	/** Also return work finished in the last hour (the project panel). */
	includeRecent?: boolean;
	now?: Date;
}): Promise<LiveWorkPayload> {
	const { admin, viewerUserId, viewerActorId } = params;
	const now = params.now ?? new Date();
	const nowMs = now.getTime();
	const iso = (agoMs: number) => new Date(nowMs - agoMs).toISOString();
	const db = admin as any;
	const degraded: string[] = [];
	const note = (source: string, result: { error: unknown }) => {
		if (result.error && !degraded.includes(source)) degraded.push(source);
	};

	// The viewer's projects: the only ones anything below may read.
	let mineQuery = db
		.from('onto_project_members')
		.select('project_id')
		.eq('actor_id', viewerActorId)
		.is('removed_at', null);
	if (params.projectId) mineQuery = mineQuery.eq('project_id', params.projectId);
	const [mineResult, viewerResult] = await Promise.all([
		mineQuery,
		db.from('users').select('preferences').eq('id', viewerUserId).maybeSingle()
	]);
	if (mineResult.error) throw mineResult.error;
	const scopeIds = [
		...new Set(
			((mineResult.data ?? []) as Array<{ project_id: string }>).map((row) => row.project_id)
		)
	];
	const hidden = presenceHidden(viewerResult.data?.preferences);
	if (scopeIds.length === 0) {
		return { at: now.toISOString(), projects: {}, personal: [], shared: [], hidden, degraded };
	}

	const runSelect =
		'id, project_id, user_id, label, status, trigger, created_at, started_at, updated_at, completed_at';
	const [
		membersResult,
		presenceResult,
		runsResult,
		recentRunsResult,
		turnsResult,
		reviewsResult,
		auditsResult,
		scheduledResult,
		changesResult
	] = await Promise.all([
		db
			.from('onto_project_members')
			.select(
				'project_id, actor_id, actor:onto_actors!onto_project_members_actor_id_fkey(id, name, user_id)'
			)
			.in('project_id', scopeIds)
			.is('removed_at', null),
		db
			.from('onto_project_member_visits')
			.select('project_id, actor_id, last_seen_at, viewing_type, viewing_id')
			.in('project_id', scopeIds)
			.gte('last_seen_at', iso(PRESENCE_WINDOW_MS)),
		db
			.from('agent_runs')
			.select(runSelect)
			.in('project_id', scopeIds)
			.in('status', ACTIVE_RUN_STATUSES)
			.eq('depth', 0)
			.order('created_at', { ascending: false })
			.limit(200),
		params.includeRecent
			? db
					.from('agent_runs')
					.select(runSelect)
					.in('project_id', scopeIds)
					.eq('user_id', viewerUserId)
					.in('status', FINISHED_RUN_STATUSES)
					.eq('depth', 0)
					.gte('completed_at', iso(RECENT_WINDOW_MS))
					.order('completed_at', { ascending: false })
					.limit(RECENT_LIMIT)
			: Promise.resolve({ data: [], error: null }),
		db
			.from('chat_turn_runs')
			.select(
				'id, session_id, project_id, user_id, started_at, last_progress_at, worker_lease_renewed_at, updated_at'
			)
			.in('project_id', scopeIds)
			.in('status', ['queued', 'running'])
			.gte('started_at', iso(CHAT_MAX_AGE_MS))
			.order('started_at', { ascending: false })
			.limit(200),
		db
			.from('project_loop_runs')
			.select(
				'id, project_id, user_id, status, created_at, started_at, updated_at, finished_at, suggestion_count'
			)
			.in('project_id', scopeIds)
			.or(
				params.includeRecent
					? `and(status.in.(queued,running),created_at.gte.${iso(AUTOMATIC_MAX_AGE_MS)}),and(status.in.(completed,waiting_review),finished_at.gte.${iso(RECENT_WINDOW_MS)})`
					: `and(status.in.(queued,running),created_at.gte.${iso(AUTOMATIC_MAX_AGE_MS)})`
			)
			.order('created_at', { ascending: false })
			.limit(100),
		db
			.from('project_audits')
			.select(
				'id, project_id, user_id, status, created_at, started_at, updated_at, finished_at, generated_suggestion_count'
			)
			.in('project_id', scopeIds)
			.in('status', ['queued', 'running'])
			.gte('created_at', iso(AUTOMATIC_MAX_AGE_MS))
			.limit(100),
		// The viewer's own scheduled jobs that run this week ("Coming up").
		db
			.from('agent_operatives')
			.select(
				'id, project_id, user_id, label, schedule_frequency, schedule_time_of_day, schedule_day_of_week, schedule_timezone, next_run_at, schedule_error'
			)
			.eq('user_id', viewerUserId)
			.eq('schedule_enabled', true)
			.in('project_id', scopeIds)
			.gt('next_run_at', now.toISOString())
			.lte('next_run_at', new Date(nowMs + UPCOMING_WINDOW_MS).toISOString())
			.order('next_run_at', { ascending: true })
			.limit(50),
		// What people and their agents changed here in the last hour (the project panel).
		params.includeRecent
			? db
					.from('onto_project_logs')
					.select(
						'id, project_id, entity_type, entity_id, action, changed_by, changed_by_actor_id, change_source, change_channel, external_agent_caller_id, created_at, after_title:after_data->>title, after_name:after_data->>name, before_title:before_data->>title, before_name:before_data->>name, after_state:after_data->>state_key, before_state:before_data->>state_key'
					)
					.in('project_id', scopeIds)
					.neq('entity_type', 'edge')
					.gte('created_at', iso(RECENT_WINDOW_MS))
					.order('created_at', { ascending: false })
					.limit(300)
			: Promise.resolve({ data: [], error: null })
	]);
	if (membersResult.error) throw membersResult.error;
	note('scheduled', scheduledResult);
	// The timer queues a job up to 5 minutes before its time; the run then waits. Read
	// those jobs' run times so the panel keeps saying when they start.
	const queuedScheduledRunIds = ((runsResult.data ?? []) as LiveRunRow[])
		.filter(
			(run) =>
				run.user_id === viewerUserId &&
				run.status === 'queued' &&
				run.trigger === 'scheduled'
		)
		.map((run) => run.id);
	const queuedJobsResult = queuedScheduledRunIds.length
		? await db
				.from('agent_operatives')
				.select(
					'id, project_id, user_id, label, schedule_frequency, schedule_day_of_week, schedule_timezone, last_run_id, last_run_at'
				)
				.eq('user_id', viewerUserId)
				.in('last_run_id', queuedScheduledRunIds)
				.gt('last_run_at', now.toISOString())
				.limit(50)
		: { data: [], error: null };
	note('scheduled', queuedJobsResult);
	note('people', presenceResult);
	note('agents', runsResult);
	note('agents', recentRunsResult);
	note('chat', turnsResult);
	note('reviews', reviewsResult);
	note('reviews', auditsResult);
	note('changes', changesResult);

	const members: LiveMemberRow[] = (
		(membersResult.data ?? []) as Array<{
			project_id: string;
			actor_id: string;
			actor: { name: string | null; user_id: string | null } | null;
		}>
	).map((row) => ({
		project_id: row.project_id,
		actor_id: row.actor_id,
		name: row.actor?.name?.trim() || 'Someone',
		user_id: row.actor?.user_id ?? null
	}));
	const memberUserIds = [
		...new Set(members.flatMap((member) => (member.user_id ? [member.user_id] : [])))
	];

	// Connected agents: skip every further read unless one was used in the last hour
	// (calls count for two minutes; a reported line for up to an hour).
	const touchSince = iso(CONNECTED_AGENT_WINDOW_MS);
	const callersResult =
		memberUserIds.length > 0
			? await db
					.from('external_agent_callers')
					.select('id, user_id, provider, caller_key, metadata, status, last_used_at')
					.in('user_id', memberUserIds)
					.gte('last_used_at', iso(RECENT_WINDOW_MS))
			: { data: [], error: null };
	note('connected-agents', callersResult);
	const callers = (callersResult.data ?? []) as TeamCallerRow[];
	const callerIds = callers.map((caller) => caller.id);

	// Names for the connected agents behind the last hour's changes.
	const changeLogs = (changesResult.data ?? []) as Array<Record<string, string | null>>;
	const changeCallerIds = [
		...new Set(
			changeLogs.flatMap((row) =>
				row.external_agent_caller_id && !callerIds.includes(row.external_agent_caller_id)
					? [row.external_agent_caller_id]
					: []
			)
		)
	];
	const changeCallersResult =
		changeCallerIds.length > 0
			? await db
					.from('external_agent_callers')
					.select('id, user_id, provider, caller_key, metadata, status, last_used_at')
					.in('id', changeCallerIds)
			: { data: [], error: null };
	note('changes', changeCallersResult);
	const agentNameByCaller = new Map<string, string>(
		[...callers, ...((changeCallersResult.data ?? []) as TeamCallerRow[])].map((caller) => [
			caller.id,
			agentDisplayName(caller)
		])
	);
	const actorByUser = new Map<string, string>();
	for (const member of members) {
		if (member.user_id) actorByUser.set(member.user_id, member.actor_id);
	}
	const changes: LiveChangeRow[] = changeLogs.flatMap((row): LiveChangeRow[] => {
		if (!row.id || !row.project_id || !row.entity_type || !row.entity_id || !row.created_at)
			return [];
		const agentKey = agentKeyForLog({
			change_source: row.change_source ?? null,
			change_channel: row.change_channel ?? null,
			external_agent_caller_id: row.external_agent_caller_id ?? null
		});
		const agentName =
			agentKey === null
				? null
				: agentKey === BUILDOS_AGENT_KEY
					? 'BuildOS assistant'
					: (agentNameByCaller.get(row.external_agent_caller_id ?? '') ??
						'connected agent');
		const finished =
			row.entity_type === 'task' &&
			row.action === 'updated' &&
			row.after_state === 'done' &&
			row.before_state !== 'done';
		return [
			{
				id: row.id,
				project_id: row.project_id,
				entity_type: row.entity_type,
				entity_id: row.entity_id,
				verb: finished ? 'finished' : verbForAction(row.action ?? ''),
				actor_id:
					row.changed_by_actor_id ??
					(row.changed_by ? (actorByUser.get(row.changed_by) ?? null) : null),
				agent: agentKey && agentName ? { key: agentKey, name: agentName } : null,
				title:
					row.after_title ||
					row.after_name ||
					row.before_title ||
					row.before_name ||
					null,
				at: row.created_at
			}
		];
	});

	// Background jobs from the queue: running agent work always, and (for one project's
	// panel) what finished in the last hour. Read by owner because the queue has no
	// project column; each row's project is worked out below.
	const queueSelect = 'id, job_type, user_id, status, started_at, completed_at, metadata';
	const [queueLiveResult, queueRecentResult, usageResult, personalResult] = await Promise.all([
		memberUserIds.length > 0 && QUEUE_LIVE_JOB_TYPES.length > 0
			? db
					.from('queue_jobs')
					.select(queueSelect)
					.in('user_id', memberUserIds)
					.in('job_type', QUEUE_LIVE_JOB_TYPES)
					.eq('status', 'processing')
					.gte('started_at', iso(QUEUE_MAX_AGE_MS))
					.limit(200)
			: Promise.resolve({ data: [], error: null }),
		params.includeRecent && QUEUE_ALL_JOB_TYPES.length > 0
			? db
					.from('queue_jobs')
					.select(queueSelect)
					.eq('user_id', viewerUserId)
					.in('job_type', QUEUE_ALL_JOB_TYPES)
					.eq('status', 'completed')
					.gte('completed_at', iso(RECENT_WINDOW_MS))
					.order('completed_at', { ascending: false })
					.limit(400)
			: Promise.resolve({ data: [], error: null }),
		params.includeRecent && USAGE_LOG_KINDS.length > 0
			? db
					.from('llm_usage_logs')
					.select('id, project_id, operation_type, created_at')
					.in('project_id', scopeIds)
					.in(
						'operation_type',
						USAGE_LOG_KINDS.map((kind) =>
							kind.project.from === 'ai_usage_log' ? kind.project.operation : ''
						)
					)
					.eq('status', 'success')
					.gte('created_at', iso(RECENT_WINDOW_MS))
					.order('created_at', { ascending: false })
					.limit(400)
			: Promise.resolve({ data: [], error: null }),
		// The viewer's own running work that belongs to no project (daily brief, research).
		PERSONAL_JOB_TYPES.length > 0
			? db
					.from('queue_jobs')
					.select('id, job_type, user_id, started_at')
					.eq('user_id', viewerUserId)
					.in('job_type', PERSONAL_JOB_TYPES)
					.eq('status', 'processing')
					.gte('started_at', iso(QUEUE_MAX_AGE_MS))
					.limit(20)
			: Promise.resolve({ data: [], error: null })
	]);
	note('background', queueLiveResult);
	note('personal', personalResult);
	note('background', queueRecentResult);
	note('background', usageResult);
	const queueRows = [
		...((queueLiveResult.data ?? []) as QueueJobRow[]),
		...((queueRecentResult.data ?? []) as QueueJobRow[])
	];
	const background = await resolveBackgroundRows(db, queueRows, scopeIds);
	for (const row of (usageResult.data ?? []) as Array<Record<string, string | null>>) {
		const kind = USAGE_LOG_KINDS.find(
			(candidate) =>
				candidate.project.from === 'ai_usage_log' &&
				candidate.project.operation === row.operation_type
		);
		if (!kind || !row.id || !row.project_id || !row.created_at) continue;
		background.push({
			id: `usage:${row.id}`,
			kind: kind.key,
			project_id: row.project_id,
			user_id: null,
			running: false,
			started_at: row.created_at,
			finished_at: row.created_at
		});
	}

	const turnRows = (turnsResult.data ?? []) as Array<Record<string, string | null>>;
	const ownSessionIds = [
		...new Set(
			turnRows.filter((row) => row.user_id === viewerUserId).map((row) => row.session_id!)
		)
	];

	const [executionsResult, agentLogsResult, sessionsResult, statusesResult] = await Promise.all([
		callerIds.length > 0
			? db
					.from('agent_call_tool_executions')
					.select(
						'external_agent_caller_id, user_id, op, entity_kind, entity_id, created_at, project_id:args->>project_id, document_id:args->>document_id'
					)
					.in('external_agent_caller_id', callerIds)
					.neq('status', 'failed')
					.neq('op', AGENT_STATUS_OP)
					.gte('created_at', touchSince)
					.order('created_at', { ascending: false })
					.limit(300)
			: Promise.resolve({ data: [], error: null }),
		callerIds.length > 0
			? db
					.from('onto_project_logs')
					.select(
						'project_id, entity_type, entity_id, action, created_at, external_agent_caller_id, after_title:after_data->>title, after_name:after_data->>name, before_title:before_data->>title, before_name:before_data->>name'
					)
					.in('project_id', scopeIds)
					.in('external_agent_caller_id', callerIds)
					.gte('created_at', touchSince)
					.order('created_at', { ascending: false })
					.limit(300)
			: Promise.resolve({ data: [], error: null }),
		ownSessionIds.length > 0
			? db.from('chat_sessions').select('id, title, auto_title').in('id', ownSessionIds)
			: Promise.resolve({ data: [], error: null }),
		// What connected agents said they are doing (report_agent_status).
		callerIds.length > 0
			? db
					.from('agent_call_tool_executions')
					.select(
						'external_agent_caller_id, user_id, created_at, project_id:args->>project_id, said:args->>status, done:args->>done'
					)
					.in('external_agent_caller_id', callerIds)
					.eq('op', AGENT_STATUS_OP)
					.eq('status', 'succeeded')
					.gte('created_at', iso(RECENT_WINDOW_MS))
					.order('created_at', { ascending: false })
					// At most one line per agent every 20 seconds (report_agent_status).
					.limit(600)
			: Promise.resolve({ data: [], error: null })
	]);
	note('connected-agents', executionsResult);
	note('connected-agents', statusesResult);
	note('connected-agents', agentLogsResult);

	const executions = (executionsResult.data ?? []) as Array<Record<string, string | null>>;
	const presenceRows = (presenceResult.data ?? []) as Array<Record<string, string | null>>;

	// Titles (and the project) of every item a person has open or an agent touched,
	// kept only when the item lives in one of the viewer's projects.
	const entities = await loadEntities(
		admin,
		[
			...executions.flatMap((row) => {
				const item = readItem(row);
				return item ? [item] : [];
			}),
			...presenceRows.flatMap((row) =>
				row.viewing_type && row.viewing_id
					? [{ entity_type: row.viewing_type, entity_id: row.viewing_id }]
					: []
			)
		],
		scopeIds
	);

	const callersById = new Map(callers.map((caller) => [caller.id, caller]));
	const scope = new Set(scopeIds);
	const touches: LiveAgentTouchRow[] = [];
	for (const row of executions) {
		const caller = callersById.get(row.external_agent_caller_id ?? '');
		if (!caller || !row.created_at) continue;
		const item = readItem(row);
		const entity = item ? entities.get(`${item.entity_type}:${item.entity_id}`) : undefined;
		const projectId =
			entity?.projectId ?? (scope.has(row.project_id ?? '') ? row.project_id : null);
		if (!projectId) continue;
		const about = readLabel(
			row.op ?? '',
			entity && item ? { type: item.entity_type, title: entity.title } : null
		);
		touches.push({
			caller_id: caller.id,
			caller_name: agentDisplayName(caller),
			user_id: caller.user_id,
			project_id: projectId,
			at: row.created_at,
			doing: isReadOp(row.op ?? '') ? `Looking at ${about}` : `Working on ${about}`,
			item:
				entity && item
					? { type: item.entity_type, id: item.entity_id, title: entity.title }
					: null
		});
	}
	for (const row of (agentLogsResult.data ?? []) as Array<Record<string, string | null>>) {
		const caller = callersById.get(row.external_agent_caller_id ?? '');
		if (!caller || !row.created_at || !row.project_id || row.entity_type === 'edge') continue;
		const title = row.after_title || row.after_name || row.before_title || row.before_name;
		const type = row.entity_type ?? 'item';
		touches.push({
			caller_id: caller.id,
			caller_name: agentDisplayName(caller),
			user_id: caller.user_id,
			project_id: row.project_id,
			at: row.created_at,
			doing: `${VERB_DOING[row.action ?? ''] ?? 'Updating'} ${readLabel('', { type, title: title ?? null })}`,
			item: row.entity_id ? { type, id: row.entity_id, title: title ?? null } : null
		});
	}

	const sessionTitles = new Map<string, string | null>(
		(
			(sessionsResult.data ?? []) as Array<{
				id: string;
				title: string | null;
				auto_title: string | null;
			}>
		).map((row) => [row.id, row.title?.trim() || row.auto_title?.trim() || null])
	);

	const rows: LiveWorkRows = {
		members,
		presence: presenceRows.flatMap((row) => {
			if (!row.project_id || !row.actor_id || !row.last_seen_at) return [];
			const entity =
				row.viewing_type && row.viewing_id
					? entities.get(`${row.viewing_type}:${row.viewing_id}`)
					: undefined;
			return [
				{
					project_id: row.project_id,
					actor_id: row.actor_id,
					last_seen_at: row.last_seen_at,
					// An item outside the viewer's projects is dropped, not named.
					item:
						entity && entity.projectId === row.project_id
							? { type: row.viewing_type!, id: row.viewing_id!, title: entity.title }
							: null
				}
			];
		}),
		runs: [
			...((runsResult.data ?? []) as LiveRunRow[]),
			...((recentRunsResult.data ?? []) as LiveRunRow[])
		],
		turns: turnRows.flatMap((row) =>
			row.id && row.session_id && row.project_id && row.user_id && row.started_at
				? [
						{
							id: row.id,
							session_id: row.session_id,
							project_id: row.project_id,
							user_id: row.user_id,
							started_at: row.started_at,
							last_seen_at:
								latest(
									row.worker_lease_renewed_at,
									row.last_progress_at,
									row.updated_at,
									row.started_at
								) ?? row.started_at,
							title:
								row.user_id === viewerUserId
									? (sessionTitles.get(row.session_id) ?? null)
									: null
						}
					]
				: []
		),
		touches,
		statuses: ((statusesResult.data ?? []) as Array<Record<string, string | null>>).flatMap(
			(row): LiveAgentStatusRow[] => {
				const caller = callersById.get(row.external_agent_caller_id ?? '');
				if (!caller || !row.created_at || !row.said || !scope.has(row.project_id ?? ''))
					return [];
				return [
					{
						caller_id: caller.id,
						caller_name: agentDisplayName(caller),
						user_id: caller.user_id,
						project_id: row.project_id!,
						at: row.created_at,
						said: row.said,
						done: row.done === 'true'
					}
				];
			}
		),
		background,
		changes,
		scheduled: ((scheduledResult.data ?? []) as Array<Record<string, any>>)
			.flatMap((row): LiveScheduledRow[] =>
				row.id && row.project_id && row.user_id && row.next_run_at
					? [
							{
								id: row.id,
								project_id: row.project_id,
								user_id: row.user_id,
								label: typeof row.label === 'string' ? row.label : '',
								frequency: row.schedule_frequency ?? null,
								time_of_day: row.schedule_time_of_day ?? null,
								day_of_week: row.schedule_day_of_week ?? null,
								timezone: row.schedule_timezone || 'UTC',
								next_run_at: row.next_run_at,
								schedule_error: row.schedule_error ?? null
							}
						]
					: []
			)
			.concat(
				((queuedJobsResult.data ?? []) as Array<Record<string, any>>).flatMap(
					(row): LiveScheduledRow[] =>
						row.id &&
						row.project_id &&
						row.user_id &&
						row.last_run_at &&
						row.last_run_id
							? [
									{
										id: row.id,
										project_id: row.project_id,
										user_id: row.user_id,
										label: typeof row.label === 'string' ? row.label : '',
										frequency: row.schedule_frequency ?? null,
										time_of_day: null,
										day_of_week: row.schedule_day_of_week ?? null,
										timezone: row.schedule_timezone || 'UTC',
										next_run_at: row.last_run_at,
										schedule_error: null,
										run_id: row.last_run_id
									}
								]
							: []
				)
			),
		automatic: [
			...((reviewsResult.data ?? []) as Array<Record<string, any>>).map(
				(row): LiveAutomaticRow => ({
					id: row.id,
					kind: 'review',
					project_id: row.project_id,
					status: row.status,
					created_at: row.created_at,
					started_at: row.started_at ?? null,
					updated_at: row.updated_at,
					finished_at: row.finished_at ?? null,
					suggestion_count: Number(row.suggestion_count) || 0,
					user_id: row.user_id ?? null
				})
			),
			...((auditsResult.data ?? []) as Array<Record<string, any>>).map(
				(row): LiveAutomaticRow => ({
					id: row.id,
					kind: 'audit',
					project_id: row.project_id,
					status: row.status,
					created_at: row.created_at,
					started_at: row.started_at ?? null,
					updated_at: row.updated_at,
					finished_at: row.finished_at ?? null,
					suggestion_count: Number(row.generated_suggestion_count) || 0,
					user_id: row.user_id ?? null
				})
			)
		]
	};

	const memberCounts = new Map<string, number>();
	for (const member of members) {
		memberCounts.set(member.project_id, (memberCounts.get(member.project_id) ?? 0) + 1);
	}

	return {
		at: now.toISOString(),
		projects: assembleLiveWork(rows, { viewerUserId, viewerActorId, now: nowMs }),
		personal: assemblePersonalWork((personalResult.data ?? []) as QueueJobRow[], {
			viewerUserId,
			now: nowMs
		}),
		shared: scopeIds.filter((id) => (memberCounts.get(id) ?? 0) > 1),
		hidden,
		degraded
	};
}

// ---------------------------------------------------------------------------
// Presence (the "still here" check-in)
// ---------------------------------------------------------------------------

/** `users.preferences.hide_presence`: the viewer chose not to show teammates where they are. */
export function presenceHidden(preferences: unknown): boolean {
	return (
		typeof preferences === 'object' &&
		preferences !== null &&
		!Array.isArray(preferences) &&
		(preferences as Record<string, unknown>).hide_presence === true
	);
}

const VIEWABLE_TYPES = new Set(['task', 'document', 'goal', 'plan', 'milestone', 'risk', 'event']);

/**
 * Stamps (or clears) the caller's "here now" mark on a project. The route has already
 * checked membership. Someone who hides their presence is never stamped.
 */
export async function recordProjectPresence(params: {
	admin: TypedSupabaseClient;
	projectId: string;
	userId: string;
	actorId: string;
	viewing: { type: string; id: string } | null;
	leaving: boolean;
	now?: Date;
}): Promise<void> {
	const db = params.admin as any;
	let here = !params.leaving;
	if (here) {
		const { data } = await db
			.from('users')
			.select('preferences')
			.eq('id', params.userId)
			.maybeSingle();
		if (presenceHidden(data?.preferences)) here = false;
	}
	const viewing = here && params.viewing && VIEWABLE_TYPES.has(params.viewing.type);
	const { error } = await db.from('onto_project_member_visits').upsert(
		{
			project_id: params.projectId,
			actor_id: params.actorId,
			last_seen_at: here ? (params.now ?? new Date()).toISOString() : null,
			viewing_type: viewing ? params.viewing!.type : null,
			viewing_id: viewing ? params.viewing!.id : null
		},
		{ onConflict: 'project_id,actor_id' }
	);
	if (error) throw error;
}

/** Turns "show teammates when I'm in a project" off or on, and clears any live marks when off. */
export async function setPresenceHidden(params: {
	admin: TypedSupabaseClient;
	userId: string;
	actorId: string;
	hidden: boolean;
}): Promise<void> {
	const db = params.admin as any;
	const { data, error: readError } = await db
		.from('users')
		.select('preferences')
		.eq('id', params.userId)
		.maybeSingle();
	if (readError) throw readError;
	const current =
		data?.preferences &&
		typeof data.preferences === 'object' &&
		!Array.isArray(data.preferences)
			? (data.preferences as Record<string, unknown>)
			: {};
	const { error } = await db
		.from('users')
		.update({ preferences: { ...current, hide_presence: params.hidden } })
		.eq('id', params.userId);
	if (error) throw error;
	if (params.hidden) {
		await db
			.from('onto_project_member_visits')
			.update({ last_seen_at: null, viewing_type: null, viewing_id: null })
			.eq('actor_id', params.actorId)
			.not('last_seen_at', 'is', null);
	}
}
