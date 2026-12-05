// apps/web/src/lib/server/project-team.service.ts
//
// The project overview's Team section: members and their connected agents, a
// grouped feed of what changed (and what agents looked at), the latest comments,
// and what is new since the viewer last opened the project.
//
// Reads with the admin client because members' agents, visit times and other
// people's rows are private to their owners. The route checks membership first,
// and every query here is scoped to the project and to sub-projects the viewer
// is also a member of. Other members' idle agents are never listed.

import type { TypedSupabaseClient } from '@buildos/supabase-client';
import {
	PROJECT_LOG_ARCHIVE_CHANGE_KEY,
	projectLogChange,
	readProjectLogChannel
} from '@buildos/shared-types';
import { commentPlainText } from '$lib/utils/comment-plain-text';
import type {
	ProjectTeamActivity,
	ProjectTeamAgent,
	ProjectTeamComment,
	ProjectTeamMember,
	ProjectTeamPayload,
	ProjectTeamSince,
	ProjectTeamVerb
} from '$lib/types/project-team';

export const TEAM_WINDOW_DAYS = 30;
const LOG_LIMIT = 1500;
/** Recent project-level reads kept per agent: enough for its last look and a few lines. */
const READS_PER_AGENT = 60;
/** Recent single-item reads per agent, across all its projects, before matching to this one. */
const ITEM_READS_PER_AGENT = 150;
/** Lines kept per person, so a quiet teammate still has a history when picked. */
const PERSON_ACTIVITY_LIMIT = 15;
/** Comments kept per author, for the same reason. */
const PERSON_COMMENT_LIMIT = 5;
const COMMENT_LIMIT = 100;
const ACTIVITY_LIMIT = 8;
const COMMENT_SHOWN = 5;
/** Changes by the same hand within this gap fold into one line. */
const GROUP_WINDOW_MS = 45 * 60 * 1000;
/** A member counts as here while their browser's last check-in is this fresh (it checks in every ~25s). */
const HERE_NOW_WINDOW_MS = 70_000;
/** Sub-project depth walked below the project. */
const MAX_DESCENDANT_DEPTH = 3;

export const BUILDOS_AGENT_KEY = 'buildos';
const BUILDOS_AGENT_NAME = 'BuildOS assistant';

/** Item kinds that are plumbing, not work a teammate wants to read about. */
const SKIPPED_ENTITY_TYPES = new Set(['edge']);

/** Ops agents use to read. Op names are a structured namespace, so suffixes are safe. */
const READ_OP_SUFFIXES = ['.get', '.list', '.search', '.status.get', '.graph.get'];

const PROVIDER_NAMES: Record<string, string> = {
	claude: 'Claude',
	'claude-code': 'Claude Code',
	'claude-browser': 'Claude in Chrome',
	'codex-cli': 'Codex',
	'codex-api': 'Codex',
	chatgpt: 'ChatGPT',
	'chatgpt-actions': 'ChatGPT',
	'chatgpt-developer-mode': 'ChatGPT',
	openclaw: 'OpenClaw'
};

// ---------------------------------------------------------------------------
// Row shapes
// ---------------------------------------------------------------------------

export interface TeamLogRow {
	id: string;
	project_id: string;
	entity_type: string;
	entity_id: string;
	action: string;
	changed_by: string | null;
	changed_by_actor_id: string | null;
	change_source: string | null;
	/** Who the change came through, when the row recorded it (2026-12-04). */
	change_channel?: string | null;
	external_agent_caller_id: string | null;
	created_at: string;
	title: string | null;
}

export interface TeamReadRow {
	caller_id: string;
	user_id: string;
	project_id: string;
	created_at: string;
	/** What was read, in plain words: 'the project status', 'task “Book the venue”'. */
	label: string;
	/** Set when the read was one item, so the line can open it. */
	entity_type: string | null;
	entity_id: string | null;
}

export interface TeamCallerRow {
	id: string;
	user_id: string;
	provider: string | null;
	caller_key: string;
	metadata: unknown;
	status: string | null;
	last_used_at: string | null;
}

interface MemberRow {
	actor_id: string;
	role_key: string | null;
	access: string | null;
	created_at: string | null;
	actor: { id: string; name: string | null; user_id: string | null } | null;
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

export function agentDisplayName(
	caller: Pick<TeamCallerRow, 'provider' | 'caller_key' | 'metadata'>
): string {
	const metadata =
		caller.metadata && typeof caller.metadata === 'object' && !Array.isArray(caller.metadata)
			? (caller.metadata as Record<string, unknown>)
			: {};
	// The app's own name first ("Claude Code"), then the product; setup names like
	// "codex-all-projects" are how the owner told keys apart, not what the agent is.
	const textAt = (key: string) =>
		typeof metadata[key] === 'string' && (metadata[key] as string).trim()
			? (metadata[key] as string).trim()
			: null;
	const client = textAt('client_name') ?? textAt('client');
	if (client) return client;
	const provider = (caller.provider ?? '').trim().toLowerCase();
	if (PROVIDER_NAMES[provider]) return PROVIDER_NAMES[provider];
	const named = textAt('display_name') ?? textAt('installation_name');
	if (named) return named;
	const tail = caller.caller_key.split(':').at(-1)?.replace(/[-_]+/g, ' ').trim();
	return tail || 'Connected agent';
}

/** Which agent made a change: a connected caller, the BuildOS assistant, or nobody (the person). */
export function agentKeyForLog(
	log: Pick<TeamLogRow, 'change_source' | 'change_channel' | 'external_agent_caller_id'>
): string | null {
	if (log.external_agent_caller_id) return `caller:${log.external_agent_caller_id}`;
	// The shared rule (2026-12-04). A person's own click that runs through the agent
	// write path (Undo, a check-in answer) is now the person's, not an agent's.
	const channel = readProjectLogChannel(log);
	return channel === 'person' || channel === 'unknown' ? null : BUILDOS_AGENT_KEY;
}

export function verbForAction(action: string): Exclude<ProjectTeamVerb, 'looked'> {
	if (
		action === 'created' ||
		action === 'deleted' ||
		action === 'archived' ||
		action === 'restored'
	)
		return action;
	return 'updated';
}

export function isReadOp(op: string): boolean {
	return READ_OP_SUFFIXES.some((suffix) => op.endsWith(suffix));
}

const ITEM_WORDS: Record<string, [string, string]> = {
	task: ['task', 'tasks'],
	document: ['doc', 'docs'],
	plan: ['plan', 'plans'],
	goal: ['goal', 'goals'],
	milestone: ['milestone', 'milestones'],
	risk: ['risk', 'risks'],
	event: ['event', 'events']
};

/** "task" / "tasks", "doc" / "docs": the plain word for an item kind. */
export function itemWord(type: string, count: number): string {
	const words = ITEM_WORDS[type] ?? [type.replace(/_/g, ' '), `${type.replace(/_/g, ' ')}s`];
	return count === 1 ? words[0] : words[1];
}

/** The one item a read call was about, from its recorded entity or a document_id argument. */
export function readItem(
	row: Record<string, string | null>
): { entity_type: string; entity_id: string } | null {
	if (row.entity_id && row.entity_kind && ITEM_WORDS[row.entity_kind]) {
		return { entity_type: row.entity_kind, entity_id: row.entity_id };
	}
	if (row.document_id) return { entity_type: 'document', entity_id: row.document_id };
	return null;
}

/**
 * A read in plain words. Op names are a structured namespace (onto.task.list,
 * onto.project.status.get), so reading their parts is safe.
 */
export function readLabel(op: string, item: { type: string; title: string | null } | null): string {
	if (item) {
		const word = ITEM_WORDS[item.type]?.[0] ?? item.type;
		return item.title ? `${word} “${item.title}”` : `a ${word}`;
	}
	if (op.endsWith('.status.get')) return 'the project status';
	if (op.endsWith('.graph.get')) return 'the project map';
	if (op.endsWith('.tree.get')) return 'the doc tree';
	const parts = op.split('.');
	const kind = parts.at(-2) ?? '';
	if (op.endsWith('.list') && ITEM_WORDS[kind]) return `the ${ITEM_WORDS[kind][0]} list`;
	if (op.endsWith('.search') && ITEM_WORDS[kind]) return `a search of ${ITEM_WORDS[kind][1]}`;
	if (op.endsWith('.search')) return 'a search of the project';
	return 'the project';
}

function ms(value: string | null | undefined): number {
	const parsed = value ? Date.parse(value) : Number.NaN;
	return Number.isFinite(parsed) ? parsed : Number.NaN;
}

type ActorResolver = (log: Pick<TeamLogRow, 'changed_by' | 'changed_by_actor_id'>) => string | null;

interface GroupContext {
	resolveActor: ActorResolver;
	actorName: (actorId: string | null) => string;
	agentName: (agentKey: string | null) => string | null;
	projectName: (projectId: string) => string | null;
	viewerActorId: string;
	sinceMs: number;
}

/**
 * Folds logs (newest first) into feed lines: one line per run of the same hand,
 * agent, verb, item kind and project with no gap over 45 minutes.
 */
export function groupActivity(
	logs: TeamLogRow[],
	reads: Array<TeamReadRow & { actorId: string | null }>,
	context: GroupContext
): ProjectTeamActivity[] {
	type Draft = ProjectTeamActivity & { oldestMs: number; entityIds: Set<string>; key: string };
	const lines: Draft[] = [];
	const open = new Map<string, Draft>();

	const sorted = logs
		.filter((log) => !SKIPPED_ENTITY_TYPES.has(log.entity_type))
		.slice()
		.sort((a, b) => ms(b.created_at) - ms(a.created_at));

	for (const log of sorted) {
		const actorId = context.resolveActor(log);
		const agentKey = agentKeyForLog(log);
		const verb = verbForAction(log.action);
		const key = [actorId, agentKey, verb, log.entity_type, log.project_id].join('|');
		const atMs = ms(log.created_at);
		const current = open.get(key);
		if (current && current.oldestMs - atMs <= GROUP_WINDOW_MS) {
			current.oldestMs = atMs;
			if (!current.entityIds.has(log.entity_id)) {
				current.entityIds.add(log.entity_id);
				if (log.title && current.titles.length < 3) current.titles.push(log.title);
			}
			continue;
		}
		const ownEdit = actorId === context.viewerActorId && agentKey === null;
		const draft: Draft = {
			id: log.id,
			key,
			actorId,
			actorName: context.actorName(actorId),
			agentName: context.agentName(agentKey),
			verb,
			entityType: log.entity_type,
			count: 1,
			titles: log.title ? [log.title] : [],
			entityId: log.entity_id,
			projectId: log.project_id,
			projectName: context.projectName(log.project_id),
			at: log.created_at,
			isNew: !ownEdit && Number.isFinite(context.sinceMs) && atMs > context.sinceMs,
			quiet: false,
			oldestMs: atMs,
			entityIds: new Set([log.entity_id])
		};
		open.set(key, draft);
		lines.push(draft);
	}

	const sortedReads = reads.slice().sort((a, b) => ms(b.created_at) - ms(a.created_at));
	for (const read of sortedReads) {
		const agentKey = `caller:${read.caller_id}`;
		const key = ['look', agentKey, read.project_id].join('|');
		const atMs = ms(read.created_at);
		const thing = read.entity_id ?? read.label;
		const current = open.get(key);
		if (current && current.oldestMs - atMs <= GROUP_WINDOW_MS) {
			current.oldestMs = atMs;
			if (!current.entityIds.has(thing)) {
				current.entityIds.add(thing);
				if (current.titles.length < 3) current.titles.push(read.label);
			}
			continue;
		}
		const draft: Draft = {
			id: `look-${read.caller_id}-${read.created_at}`,
			key,
			actorId: read.actorId,
			actorName: context.actorName(read.actorId),
			agentName: context.agentName(agentKey),
			verb: 'looked',
			entityType: read.entity_type ?? 'project',
			count: 1,
			titles: [read.label],
			entityId: read.entity_id,
			quiet: false,
			projectId: read.project_id,
			projectName: context.projectName(read.project_id),
			at: read.created_at,
			isNew:
				read.actorId !== context.viewerActorId &&
				Number.isFinite(context.sinceMs) &&
				atMs > context.sinceMs,
			oldestMs: atMs,
			entityIds: new Set([thing])
		};
		open.set(key, draft);
		lines.push(draft);
	}

	// An agent reading while it edits is just how it works: in the everyone view a look
	// earns a line only when the same hand and agent made no edit around it. A person's
	// own view still shows it ("what did Phil look at").
	const editSpans = lines.filter((line) => line.verb !== 'looked');
	for (const line of lines) {
		if (line.verb !== 'looked') continue;
		const agent = line.key.split('|')[1];
		line.quiet = editSpans.some(
			(edit) =>
				edit.actorId === line.actorId &&
				edit.key.split('|')[1] === agent &&
				ms(edit.at) + GROUP_WINDOW_MS >= line.oldestMs &&
				edit.oldestMs - GROUP_WINDOW_MS <= ms(line.at)
		);
	}

	return lines
		.map(({ oldestMs: _oldest, entityIds, key: _key, ...line }) => ({
			...line,
			count: entityIds.size,
			entityId: entityIds.size === 1 ? line.entityId : null
		}))
		.sort((a, b) => ms(b.at) - ms(a.at));
}

/**
 * Rows (newest first) the section needs for both views: the first `everyoneLimit` that
 * show in the everyone view, plus each person's first `personLimit`. Order is kept.
 */
export function keepForViews<T>(
	rows: T[],
	personOf: (row: T) => string | null,
	options: { everyone: (row: T) => boolean; everyoneLimit: number; personLimit: number }
): T[] {
	const keep = new Set<T>(rows.filter(options.everyone).slice(0, options.everyoneLimit));
	const perPerson = new Map<string, number>();
	for (const row of rows) {
		const person = personOf(row) ?? '';
		const count = perPerson.get(person) ?? 0;
		if (count >= options.personLimit) continue;
		perPerson.set(person, count + 1);
		keep.add(row);
	}
	return rows.filter((row) => keep.has(row));
}

/** What changed since the viewer's last visit, leaving out their own hand edits. */
export function summarizeSince(params: {
	sinceAt: string | null;
	logs: TeamLogRow[];
	resolveActor: ActorResolver;
	viewerActorId: string;
	comments: Array<{ created_by: string; created_at: string }>;
	members: Array<{ actorId: string; name: string; joinedAt: string | null }>;
	/** Changes before this weren't loaded; a visit older than it is counted from here. */
	windowStart: string;
}): ProjectTeamSince | null {
	const sinceMs = ms(params.sinceAt);
	if (!params.sinceAt || !Number.isFinite(sinceMs)) return null;
	const windowLimited = sinceMs < ms(params.windowStart);
	const byTypeIds = new Map<string, Set<string>>();
	let edits = 0;
	for (const log of params.logs) {
		if (SKIPPED_ENTITY_TYPES.has(log.entity_type) || ms(log.created_at) <= sinceMs) continue;
		const own =
			params.resolveActor(log) === params.viewerActorId && agentKeyForLog(log) === null;
		if (own) continue;
		edits += 1;
		const ids = byTypeIds.get(log.entity_type) ?? new Set<string>();
		ids.add(log.entity_id);
		byTypeIds.set(log.entity_type, ids);
	}
	const byType: Record<string, number> = {};
	for (const [type, ids] of byTypeIds) byType[type] = ids.size;
	return {
		at: params.sinceAt,
		edits,
		byType,
		newComments: params.comments.filter(
			(comment) =>
				comment.created_by !== params.viewerActorId && ms(comment.created_at) > sinceMs
		).length,
		windowLimited,
		joined: params.members
			.filter(
				(member) => member.actorId !== params.viewerActorId && ms(member.joinedAt) > sinceMs
			)
			.map((member) => member.name)
	};
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

const TITLE_TABLES: Record<string, { table: string; field: 'title' | 'name' }> = {
	task: { table: 'onto_tasks', field: 'title' },
	document: { table: 'onto_documents', field: 'title' },
	note: { table: 'onto_documents', field: 'title' },
	goal: { table: 'onto_goals', field: 'name' },
	plan: { table: 'onto_plans', field: 'name' },
	milestone: { table: 'onto_milestones', field: 'title' },
	risk: { table: 'onto_risks', field: 'title' },
	event: { table: 'onto_events', field: 'title' }
};

/** Titles (and projects) of items, keeping only those inside `scopeIds`. */
export async function loadEntities(
	admin: TypedSupabaseClient,
	items: Array<{ entity_type: string; entity_id: string }>,
	scopeIds: string[]
): Promise<Map<string, { title: string | null; projectId: string }>> {
	const found = new Map<string, { title: string | null; projectId: string }>();
	const idsByType = new Map<string, Set<string>>();
	for (const item of items) {
		if (!TITLE_TABLES[item.entity_type]) continue;
		const ids = idsByType.get(item.entity_type) ?? new Set<string>();
		ids.add(item.entity_id);
		idsByType.set(item.entity_type, ids);
	}
	await Promise.all(
		[...idsByType].map(async ([type, ids]) => {
			const config = TITLE_TABLES[type]!;
			const { data } = await (admin as any)
				.from(config.table)
				.select(`id, project_id, ${config.field}`)
				.in('id', [...ids])
				.in('project_id', scopeIds);
			for (const row of (data ?? []) as Array<Record<string, string | null>>) {
				if (!row.id || !row.project_id) continue;
				found.set(`${type}:${row.id}`, {
					title: row[config.field] ?? null,
					projectId: row.project_id
				});
			}
		})
	);
	return found;
}

/** The project plus sub-projects (to MAX_DESCENDANT_DEPTH) the viewer is also a member of. */
async function loadScope(
	admin: TypedSupabaseClient,
	projectId: string,
	viewerActorId: string
): Promise<Map<string, string | null>> {
	const scope = new Map<string, string | null>([[projectId, null]]);
	let frontier = [projectId];
	for (let depth = 0; depth < MAX_DESCENDANT_DEPTH && frontier.length > 0; depth += 1) {
		const { data: children } = await admin
			.from('onto_projects')
			.select('id, name')
			.in('parent_project_id', frontier)
			.is('deleted_at', null);
		const childRows = (children ?? []) as Array<{ id: string; name: string | null }>;
		if (childRows.length === 0) break;
		const { data: memberships } = await admin
			.from('onto_project_members')
			.select('project_id')
			.eq('actor_id', viewerActorId)
			.is('removed_at', null)
			.in(
				'project_id',
				childRows.map((row) => row.id)
			);
		const mine = new Set(
			((memberships ?? []) as Array<{ project_id: string }>).map((row) => row.project_id)
		);
		frontier = [];
		for (const child of childRows) {
			if (!mine.has(child.id) || scope.has(child.id)) continue;
			scope.set(child.id, child.name ?? 'Sub-project');
			frontier.push(child.id);
		}
	}
	return scope;
}

export async function loadProjectTeam(params: {
	admin: TypedSupabaseClient;
	projectId: string;
	viewerActorId: string;
	now?: Date;
}): Promise<ProjectTeamPayload> {
	const { admin, projectId, viewerActorId } = params;
	const now = params.now ?? new Date();
	const windowStart = new Date(now.getTime() - TEAM_WINDOW_DAYS * 86_400_000).toISOString();
	const degraded: string[] = [];
	const db = admin as any;

	const [scope, membersResult, visitsResult] = await Promise.all([
		loadScope(admin, projectId, viewerActorId),
		db
			.from('onto_project_members')
			.select(
				'actor_id, role_key, access, created_at, actor:onto_actors!onto_project_members_actor_id_fkey(id, name, user_id)'
			)
			.eq('project_id', projectId)
			.is('removed_at', null),
		db
			.from('onto_project_member_visits')
			.select('actor_id, last_opened_at, prior_opened_at, last_seen_at')
			.eq('project_id', projectId)
	]);
	const scopeIds = [...scope.keys()];

	if (membersResult.error) throw membersResult.error;
	if (visitsResult.error) degraded.push('visits');
	const memberRows = (membersResult.data ?? []) as MemberRow[];
	const visits = new Map<
		string,
		{ last: string | null; prior: string | null; seen: string | null }
	>(
		(
			(visitsResult.data ?? []) as Array<{
				actor_id: string;
				last_opened_at: string | null;
				prior_opened_at: string | null;
				last_seen_at: string | null;
			}>
		).map((row) => [
			row.actor_id,
			{ last: row.last_opened_at, prior: row.prior_opened_at, seen: row.last_seen_at }
		])
	);

	const actorNames = new Map<string, string>();
	const actorByUser = new Map<string, string>();
	for (const row of memberRows) {
		actorNames.set(row.actor_id, row.actor?.name?.trim() || 'Someone');
		if (row.actor?.user_id) actorByUser.set(row.actor.user_id, row.actor_id);
	}
	const memberUserIds = [...actorByUser.keys()];

	const [logsResult, callersResult, commentsResult, readStatesResult] = await Promise.all([
		db
			.from('onto_project_logs')
			.select(
				'id, project_id, entity_type, entity_id, action, changed_by, changed_by_actor_id, change_source, change_channel, external_agent_caller_id, created_at, after_title:after_data->>title, after_name:after_data->>name, before_title:before_data->>title, before_name:before_data->>name, archive_change:after_data->>archive_change'
			)
			.in('project_id', scopeIds)
			.gte('created_at', windowStart)
			.order('created_at', { ascending: false })
			.limit(LOG_LIMIT),
		memberUserIds.length > 0
			? db
					.from('external_agent_callers')
					.select('id, user_id, provider, caller_key, metadata, status, last_used_at')
					.in('user_id', memberUserIds)
			: Promise.resolve({ data: [], error: null }),
		db
			.from('onto_comments')
			.select('id, project_id, entity_type, entity_id, root_id, body, created_by, created_at')
			.in('project_id', scopeIds)
			.is('deleted_at', null)
			.order('created_at', { ascending: false })
			.limit(COMMENT_LIMIT),
		db
			.from('onto_comment_read_states')
			.select('root_id, last_read_at')
			.eq('actor_id', viewerActorId)
			.in('project_id', scopeIds)
	]);

	if (logsResult.error) degraded.push('activity');
	if (callersResult.error) degraded.push('agents');
	if (commentsResult.error) degraded.push('comments');

	const logs: TeamLogRow[] = ((logsResult.data ?? []) as Array<Record<string, any>>).map(
		(row) => ({
			id: row.id,
			project_id: row.project_id,
			entity_type: row.entity_type,
			entity_id: row.entity_id,
			// Archives and restores ride on updated/deleted rows as a marker.
			action: projectLogChange({
				action: row.action,
				after_data: { [PROJECT_LOG_ARCHIVE_CHANGE_KEY]: row.archive_change }
			}),
			changed_by: row.changed_by ?? null,
			changed_by_actor_id: row.changed_by_actor_id ?? null,
			change_source: row.change_source ?? null,
			change_channel: row.change_channel ?? null,
			external_agent_caller_id: row.external_agent_caller_id ?? null,
			created_at: row.created_at,
			title:
				row.after_title ||
				row.after_name ||
				row.before_title ||
				row.before_name ||
				(row.entity_type === 'project' ? (scope.get(row.project_id) ?? null) : null)
		})
	);

	const callers = (callersResult.data ?? []) as TeamCallerRow[];
	const callersById = new Map(callers.map((caller) => [caller.id, caller]));

	// What agents looked at. Each agent gets its own caps, so one busy agent can't push a
	// teammate's off the list; agents unused in the window are skipped without a query.
	// Two reads per agent: calls about this project (status, lists, searches) and calls
	// about one item (a task, a doc), which count when that item lives in this project.
	const activeCallers = callers.filter(
		(caller) => caller.last_used_at && caller.last_used_at >= windowStart
	);
	const readSelect =
		'external_agent_caller_id, user_id, op, entity_kind, entity_id, created_at, project_id:args->>project_id, document_id:args->>document_id';
	const readQuery = (callerId: string) =>
		db
			.from('agent_call_tool_executions')
			.select(readSelect)
			.eq('external_agent_caller_id', callerId)
			.eq('status', 'succeeded')
			.or('op.like.*.get,op.like.*.list,op.like.*.search')
			.gte('created_at', windowStart)
			.order('created_at', { ascending: false });
	const readResults = await Promise.all(
		activeCallers.flatMap((caller) => [
			readQuery(caller.id).in('args->>project_id', scopeIds).limit(READS_PER_AGENT),
			readQuery(caller.id).not('entity_id', 'is', null).limit(ITEM_READS_PER_AGENT)
		])
	);
	const rawReads: Array<Record<string, string | null>> = [];
	const seenReads = new Set<string>();
	for (const result of readResults as Array<{ data: unknown; error: unknown }>) {
		if (result.error) {
			if (!degraded.includes('agent-reads')) degraded.push('agent-reads');
			continue;
		}
		for (const row of (result.data ?? []) as Array<Record<string, string | null>>) {
			if (!isReadOp(row.op ?? '')) continue;
			const key = `${row.external_agent_caller_id}|${row.created_at}|${row.op}`;
			if (seenReads.has(key)) continue;
			seenReads.add(key);
			rawReads.push(row);
		}
	}
	const readItems = rawReads.flatMap((row) => {
		const item = readItem(row);
		return item ? [item] : [];
	});
	const readEntities = await loadEntities(admin, readItems, scopeIds);
	const reads: TeamReadRow[] = [];
	for (const row of rawReads) {
		const item = readItem(row);
		const entity = item ? readEntities.get(`${item.entity_type}:${item.entity_id}`) : undefined;
		const projectId =
			entity?.projectId ?? (scope.has(row.project_id ?? '') ? row.project_id : null);
		if (!projectId) continue;
		reads.push({
			caller_id: row.external_agent_caller_id!,
			user_id: row.user_id!,
			project_id: projectId,
			created_at: row.created_at!,
			label: readLabel(
				row.op ?? '',
				entity && item ? { type: item.entity_type, title: entity.title } : null
			),
			entity_type: entity && item ? item.entity_type : null,
			entity_id: entity && item ? item.entity_id : null
		});
	}

	const resolveActor: ActorResolver = (log) =>
		log.changed_by_actor_id ??
		(log.changed_by ? (actorByUser.get(log.changed_by) ?? null) : null);

	// People who changed things here but have since left still get a name.
	const strayActorIds = new Set<string>();
	for (const log of logs) {
		const actorId = resolveActor(log);
		if (actorId && !actorNames.has(actorId)) strayActorIds.add(actorId);
	}
	const commentRows = (commentsResult.data ?? []) as Array<{
		id: string;
		project_id: string;
		entity_type: string;
		entity_id: string;
		root_id: string;
		body: string;
		created_by: string;
		created_at: string;
	}>;
	for (const comment of commentRows) {
		if (!actorNames.has(comment.created_by)) strayActorIds.add(comment.created_by);
	}
	if (strayActorIds.size > 0) {
		const { data } = await db
			.from('onto_actors')
			.select('id, name')
			.in('id', [...strayActorIds]);
		for (const row of (data ?? []) as Array<{ id: string; name: string | null }>) {
			actorNames.set(row.id, row.name?.trim() || 'Someone');
		}
	}

	const viewerVisit = visits.get(viewerActorId);
	const sinceAt = viewerVisit?.prior ?? null;
	const sinceMs = ms(sinceAt);

	const allActivity = groupActivity(
		logs,
		reads.map((read) => ({ ...read, actorId: actorByUser.get(read.user_id) ?? null })),
		{
			resolveActor,
			actorName: (actorId) => (actorId ? (actorNames.get(actorId) ?? 'Someone') : 'Someone'),
			agentName: (agentKey) => {
				if (!agentKey) return null;
				if (agentKey === BUILDOS_AGENT_KEY) return BUILDOS_AGENT_NAME;
				const caller = callersById.get(agentKey.slice('caller:'.length));
				return caller ? agentDisplayName(caller) : 'Connected agent';
			},
			projectName: (id) => scope.get(id) ?? null,
			viewerActorId,
			sinceMs
		}
	);
	const activity = keepForViews(allActivity, (line) => line.actorId, {
		everyone: (line) => !line.quiet,
		everyoneLimit: ACTIVITY_LIMIT,
		personLimit: PERSON_ACTIVITY_LIMIT
	});

	// Members, each with the agents that did something here.
	const members: ProjectTeamMember[] = memberRows.map((row) => {
		const agents = new Map<string, ProjectTeamAgent>();
		let ownEdits = 0;
		const agentFor = (key: string): ProjectTeamAgent => {
			const existing = agents.get(key);
			if (existing) return existing;
			const caller = key.startsWith('caller:')
				? callersById.get(key.slice('caller:'.length))
				: undefined;
			const created: ProjectTeamAgent = {
				key,
				name:
					key === BUILDOS_AGENT_KEY
						? BUILDOS_AGENT_NAME
						: caller
							? agentDisplayName(caller)
							: 'Connected agent',
				edits: 0,
				lastEditAt: null,
				lastLookAt: null
			};
			agents.set(key, created);
			return created;
		};
		for (const log of logs) {
			if (SKIPPED_ENTITY_TYPES.has(log.entity_type)) continue;
			if (resolveActor(log) !== row.actor_id) continue;
			const key = agentKeyForLog(log);
			if (!key) {
				ownEdits += 1;
				continue;
			}
			const agent = agentFor(key);
			agent.edits += 1;
			if (!agent.lastEditAt || ms(log.created_at) > ms(agent.lastEditAt)) {
				agent.lastEditAt = log.created_at;
			}
		}
		const userId = row.actor?.user_id ?? null;
		for (const read of reads) {
			if (!userId || read.user_id !== userId) continue;
			const agent = agentFor(`caller:${read.caller_id}`);
			if (!agent.lastLookAt || ms(read.created_at) > ms(agent.lastLookAt)) {
				agent.lastLookAt = read.created_at;
			}
		}
		const isMe = row.actor_id === viewerActorId;
		const idleAgentCount = isMe
			? callers.filter(
					(caller) =>
						caller.user_id === userId &&
						caller.status !== 'revoked' &&
						!agents.has(`caller:${caller.id}`)
				).length
			: 0;
		const latest = (agent: ProjectTeamAgent) =>
			Math.max(ms(agent.lastEditAt) || 0, ms(agent.lastLookAt) || 0);
		return {
			actorId: row.actor_id,
			name: actorNames.get(row.actor_id) ?? 'Someone',
			role: row.role_key ?? 'editor',
			isMe,
			joinedAt: row.created_at,
			lastOpenedAt: visits.get(row.actor_id)?.last ?? null,
			hereNow:
				!isMe && now.getTime() - ms(visits.get(row.actor_id)?.seen) <= HERE_NOW_WINDOW_MS,
			ownEdits,
			agents: [...agents.values()].sort((a, b) => latest(b) - latest(a)),
			idleAgentCount
		};
	});
	const roleOrder: Record<string, number> = { owner: 0, editor: 1, viewer: 2 };
	members.sort((a, b) => {
		if (a.isMe !== b.isMe) return a.isMe ? 1 : -1;
		const role = (roleOrder[a.role] ?? 9) - (roleOrder[b.role] ?? 9);
		if (role !== 0) return role;
		return (ms(b.lastOpenedAt) || 0) - (ms(a.lastOpenedAt) || 0);
	});

	// Comments, newest first, with unread worked out from read states.
	const readByRoot = new Map(
		((readStatesResult.data ?? []) as Array<{ root_id: string; last_read_at: string }>).map(
			(row) => [row.root_id, row.last_read_at]
		)
	);
	const viewerJoinedAt =
		memberRows.find((row) => row.actor_id === viewerActorId)?.created_at ?? null;
	const isUnread = (comment: (typeof commentRows)[number]) => {
		if (comment.created_by === viewerActorId) return false;
		const readAt = readByRoot.get(comment.root_id) ?? sinceAt ?? viewerJoinedAt;
		return ms(comment.created_at) > (ms(readAt) || 0);
	};
	const shownComments = keepForViews(commentRows, (comment) => comment.created_by, {
		everyone: () => true,
		everyoneLimit: COMMENT_SHOWN,
		personLimit: PERSON_COMMENT_LIMIT
	});
	const titles = await loadEntities(admin, shownComments, scopeIds);
	const comments: ProjectTeamComment[] = shownComments.map((comment) => ({
		id: comment.id,
		rootId: comment.root_id,
		authorActorId: comment.created_by,
		authorName: actorNames.get(comment.created_by) ?? 'Someone',
		body: commentPlainText(comment.body),
		entityType: comment.entity_type,
		entityId: comment.entity_id,
		entityTitle:
			comment.entity_type === 'project'
				? null
				: (titles.get(`${comment.entity_type}:${comment.entity_id}`)?.title ?? null),
		projectId: comment.project_id,
		projectName: scope.get(comment.project_id) ?? null,
		createdAt: comment.created_at,
		unread: isUnread(comment)
	}));

	const since = summarizeSince({
		sinceAt,
		logs,
		resolveActor,
		viewerActorId,
		comments: commentRows,
		members: members.map((member) => ({
			actorId: member.actorId,
			name: member.name,
			joinedAt: member.joinedAt
		})),
		windowStart
	});

	return {
		projectId,
		shared: memberRows.length > 1,
		viewerActorId,
		windowDays: TEAM_WINDOW_DAYS,
		members,
		activity,
		comments,
		unreadComments: commentRows.filter(isUnread).length,
		since,
		degraded
	};
}
