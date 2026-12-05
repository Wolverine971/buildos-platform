// apps/worker/src/workers/chat/checkpoint/supabaseCheckpointPorts.ts
//
// Database ports for chat checkpoint capture (tasker/95). Writes go through the
// op gateway, so project access, document versions and START HERE managed
// regions are enforced exactly as for any other agent write. Each save re-checks
// the document's updated_at first: a document edited since capture read it is a
// conflict, and the queue job retries against the fresh copy.
import {
	attributeGlobalTurns,
	globalCaptureUserIds,
	receiptsForMessages
} from './globalAttribution';
import { randomUUID } from 'node:crypto';
import type {
	AgentCallScope,
	ChangeSet,
	Database,
	Json,
	ProposedChange,
	RunResult
} from '@buildos/shared-types';
import { syncInboxItemForAgentRun } from '@buildos/shared-agent-ops';
import { resolveUserCivilTimezone } from '@buildos/shared-agent-ops/dates/civil-date';
import {
	runGatewayWriteOp,
	stageGatewayWriteOp
} from '@buildos/shared-agent-ops/gateway/op-execution-gateway';
import { buildTurnWorkingSet } from '@buildos/agentic-chat-runtime/working-set';
import { ensureActorId } from '@buildos/shared-agent-ops/ontology/ontology-projects.service';
import {
	preserveCurrentStartHereManagedRegions,
	stripStartHereManagedRegions
} from '@buildos/shared-agent-ops/ontology/start-here';
import { ensureProjectStartHereDocument } from '@buildos/shared-agent-ops/ontology/start-here.service';
import { supabase } from '../../../lib/supabase';
import { accessibleSessionProjectId } from '../../../lib/projectAccess';
import {
	type PromptEntity,
	type PromptMessage,
	type PromptSavedChange,
	latestSavedChanges
} from './capturePrompts';
import type {
	CheckpointAudience,
	CheckpointCapturePorts,
	CheckpointDocument,
	CheckpointRecord,
	CheckpointSession
} from './checkpointCapture';
import { createCheckpointCompleteJson } from './checkpointLlm';
import { JevClient, LLMUsageLogger } from '@buildos/smart-llm';
import {
	type ChatKnowledgePorts,
	chatKnowledgeCaptureEnabled,
	runChatKnowledgeCapture
} from './knowledgeCapture';
import { type ChatWebPage, uniqueWebPages, webPagesFromToolResult } from './knowledgePrompt';
import { THINKING_LOG_TYPE_KEY } from '@buildos/shared-agent-ops/ontology/thinking-log';

export const START_HERE_CAPTURE_RUN_LABEL = 'Update project START HERE';
const THINKING_LOG_TITLE = 'Thinking log';
const NEW_MESSAGE_BATCH = 60;
const PRIOR_CONTEXT_MESSAGES = 4;
const SAVED_CHANGE_ROWS = 200;
/** Chat tools whose stored results name the pages the chat read (their text is never stored). */
const WEB_TOOL_NAMES = ['web_search', 'web_visit', 'web_navigate'];
const WEB_TOOL_ROWS = 40;
/** Shared-project knowledge reads (tasker 168) whose stored trace lists granted-value keys. */
const LENS_TOOL_NAME = 'get_project_knowledge_lens';
const LENS_TOOL_ROWS = 50;
/**
 * Most stored tool calls read to tell which projects a batch's turns touched. A full page may
 * have cut a turn's calls short, so at this many no turn is left out.
 */
const TURN_TOOL_CALL_ROWS = 300;
/** A turn still queued or running has not made all its tool calls yet, so it is not judged. */
const FINISHED_TURN_STATUSES = new Set(['completed', 'failed', 'cancelled']);

let knowledgeGate: JevClient | null | undefined;

/** The knowledge gate, built once; null without an OpenRouter key (extraction runs ungated). */
function getKnowledgeGate(): JevClient | null {
	if (knowledgeGate !== undefined) return knowledgeGate;
	const apiKey = process.env.PRIVATE_OPENROUTER_API_KEY?.trim();
	knowledgeGate = apiKey
		? new JevClient({
				apiKey,
				timeoutMs: 6_000,
				maxRequestBytes: 96_000,
				retryOnce: false,
				// Jev latency is bimodal; one hedge rescues most slow calls (chat finder data).
				hedgeAfterMs: 1_500,
				title: 'BuildOS Chat Checkpoint (knowledge gate)',
				usage: new LLMUsageLogger({ supabase: supabase as never })
			})
		: null;
	return knowledgeGate;
}

type AgentRunInsert = Database['public']['Tables']['agent_runs']['Insert'];

/** The document changed after capture read it; the job retries on fresh data. */
export class CheckpointConflictError extends Error {
	constructor(documentId: string) {
		super(`Document ${documentId} changed during checkpoint capture`);
		this.name = 'CheckpointConflictError';
	}
}

/** An active member row, with the kind of its actor when the read returned it. */
export type CheckpointMemberRow = {
	actor_id: string;
	role_key: string;
	/** 'human' or 'agent'; null when unknown, which counts as a person. */
	kind?: string | null;
};

/**
 * Who else can read this project's documents, from the chatting person's side. Chats are
 * private per person; a shared project's documents are not.
 * - Shared: another person is on the project. That is any active member who is not the chatter,
 *   or the creator when the chatter did not create it (a creator can always read their project,
 *   with or without a member row).
 * - Only people count. A member row can belong to an agent actor (the owner row of a project
 *   an agent created, for one), and an agent is not a teammate who reads the documents. An
 *   actor of unknown kind counts as a person.
 * - Owner: the chatter created the project or is an active member with the owner role.
 */
export function checkpointAudience(params: {
	/** The chatting person's actor. */
	actorId: string;
	createdBy: string | null | undefined;
	/** Active members only (removed_at is null). */
	members: ReadonlyArray<CheckpointMemberRow>;
}): CheckpointAudience {
	const creator = params.createdBy === params.actorId;
	const agents = new Set(
		params.members.filter((member) => member.kind === 'agent').map((member) => member.actor_id)
	);
	const anotherPerson = (actorId: string | null | undefined) =>
		actorId !== params.actorId && !(actorId && agents.has(actorId));
	const shared =
		anotherPerson(params.createdBy) ||
		params.members.some((member) => anotherPerson(member.actor_id));
	if (!shared) return 'solo';
	const owner =
		creator ||
		params.members.some(
			(member) => member.actor_id === params.actorId && member.role_key === 'owner'
		);
	return owner ? 'shared_owner' : 'shared_teammate';
}

/**
 * Reads the project's active members and decides the audience, or null when the member list
 * cannot be read. The caller then writes nothing and leaves the chat for the next sweep.
 */
async function loadCheckpointAudience(params: {
	projectId: string;
	actorId: string;
	createdBy: string | null | undefined;
}): Promise<CheckpointAudience | null> {
	let failure: string;
	try {
		const { data, error } = await supabase
			.from('onto_project_members')
			.select(
				'actor_id, role_key, actor:onto_actors!onto_project_members_actor_id_fkey(kind)'
			)
			.eq('project_id', params.projectId)
			.is('removed_at', null);
		if (!error) {
			return checkpointAudience({
				actorId: params.actorId,
				createdBy: params.createdBy,
				members: (
					(data ?? []) as Array<{ actor_id: string; role_key: string; actor: unknown }>
				).map((row) => {
					const actor = asRecord(Array.isArray(row.actor) ? row.actor[0] : row.actor);
					return {
						actor_id: row.actor_id,
						role_key: row.role_key,
						kind: typeof actor?.kind === 'string' ? actor.kind : null
					};
				})
			});
		}
		failure = error.message;
	} catch (error) {
		failure = error instanceof Error ? error.message : String(error);
	}
	console.warn(
		`⚠️ Checkpoint capture could not read the members of project ${params.projectId}; writing nothing and leaving the chat for the next sweep:`,
		failure
	);
	return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/** One successful tool call of a turn, as `chat_tool_executions` stores it. */
export type CheckpointToolCallRow = {
	tool_name: string;
	arguments: unknown;
	result: unknown;
	affected_entities: unknown;
};

const PROJECT_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The projects of the records one turn's tool calls read or changed, from the stored calls
 * alone: ids in structured fields, never the words of a message or of a result.
 * - What the turn opened or changed, by the reader the chat's own carry uses
 *   (`buildTurnWorkingSet`). It gives a record whose row names no project to `homeProjectId`,
 *   the chat's own project.
 * - The project each row names (`project_id`, or the id of a `project` row), in a call's
 *   arguments and in its stored result. This adds list, search and open-by-id results, which
 *   that reader skips on purpose.
 * - The chat's own project, when any field of the arguments or the result holds exactly its id
 *   under any name (the parent a project was put under, the place a folder was moved to).
 *   Another project is never read off a loosely named field, so this can only keep a turn.
 * - The project on each saved-change receipt (`affected_entities`). A receipt that names no
 *   project belongs to the chat's own, by the same rule as the first point.
 * Empty when the calls touched no project record (a web search, an email read, a note saved
 * to the person's own knowledge).
 */
export function turnTouchedProjectIds(
	calls: ReadonlyArray<CheckpointToolCallRow>,
	homeProjectId: string
): string[] {
	const home = homeProjectId.toLowerCase();
	const touched = new Set<string>();
	const add = (value: unknown) => {
		if (typeof value === 'string' && PROJECT_ID_SHAPE.test(value.trim()))
			touched.add(value.trim().toLowerCase());
	};
	const carried = buildTurnWorkingSet({
		projectId: home,
		executions: calls.map((call) => ({
			toolName: call.tool_name,
			arguments: call.arguments,
			result: call.result,
			success: true
		}))
	});
	for (const item of [...(carried?.carry ?? []), ...(carried?.scanned ?? [])]) {
		touched.add(item.project_id.toLowerCase());
	}
	// Stored arguments and results are plain JSON from the database: a tree, walked without
	// recursion. A text value counts only when the whole of it is the chat's own project id.
	const readRows = (root: unknown) => {
		const pending: unknown[] = [root];
		while (pending.length > 0) {
			const node = pending.pop();
			if (typeof node === 'string') {
				if (node.trim().toLowerCase() === home) touched.add(home);
				continue;
			}
			if (Array.isArray(node)) {
				for (const entry of node) pending.push(entry);
				continue;
			}
			const row = asRecord(node);
			if (!row) continue;
			add(row.project_id);
			add(asRecord(row.project)?.id);
			for (const child of Object.values(row)) pending.push(child);
		}
	};
	for (const call of calls) {
		let args: unknown = call.arguments;
		if (typeof args === 'string') {
			try {
				args = JSON.parse(args);
			} catch {
				args = null;
			}
		}
		readRows(args);
		readRows(call.result);
		for (const raw of Array.isArray(call.affected_entities) ? call.affected_entities : []) {
			const entity = asRecord(raw);
			if (!entity || typeof entity.id !== 'string' || !entity.id.trim()) continue;
			const named =
				entity.projectId ??
				entity.project_id ??
				(entity.kind === 'project' ? entity.id : null);
			if (typeof named === 'string' && named.trim()) add(named);
			else touched.add(home);
		}
	}
	return [...touched];
}

function documentScope(projectId: string): AgentCallScope {
	return {
		mode: 'read_write',
		project_ids: [projectId],
		allowed_ops: ['onto.document.create', 'onto.document.update']
	};
}

async function assertUnchanged(document: CheckpointDocument): Promise<void> {
	const { data, error } = await supabase
		.from('onto_documents')
		.select('updated_at')
		.eq('id', document.id)
		.maybeSingle();
	if (error) throw error;
	if (!data || data.updated_at !== document.updatedAt) {
		throw new CheckpointConflictError(document.id);
	}
}

function writtenDocument(
	data: unknown,
	fallback: { id: string; content: string }
): CheckpointDocument {
	const document = asRecord(asRecord(data)?.document);
	return {
		id: typeof document?.id === 'string' ? document.id : fallback.id,
		content: fallback.content,
		updatedAt: typeof document?.updated_at === 'string' ? document.updated_at : null
	};
}

// Capture writes these titles into START HERE, so archived records stay out: a title
// captured here reads as current work forever after (tasker 113).
async function loadEntities(projectId: string): Promise<PromptEntity[]> {
	const [documents, goals, plans, milestones, tasks] = await Promise.all([
		supabase
			.from('onto_documents')
			.select('id, title, type_key')
			.eq('project_id', projectId)
			.is('deleted_at', null)
			.is('archived_at', null)
			.neq('state_key', 'archived')
			.order('updated_at', { ascending: false })
			.limit(40),
		supabase
			.from('onto_goals')
			.select('id, name')
			.eq('project_id', projectId)
			.is('deleted_at', null)
			.is('archived_at', null)
			.limit(10),
		supabase
			.from('onto_plans')
			.select('id, name')
			.eq('project_id', projectId)
			.is('deleted_at', null)
			.is('archived_at', null)
			.limit(20),
		supabase
			.from('onto_milestones')
			.select('id, title')
			.eq('project_id', projectId)
			.is('deleted_at', null)
			.is('archived_at', null)
			.limit(20),
		supabase
			.from('onto_tasks')
			.select('id, title')
			.eq('project_id', projectId)
			.is('deleted_at', null)
			.is('archived_at', null)
			.order('updated_at', { ascending: false })
			.limit(60)
	]);
	return [
		...(documents.data ?? [])
			.filter((doc) => doc.type_key !== 'document.context.project')
			.map((doc) => ({ type: 'document', id: doc.id, title: doc.title ?? null })),
		...(goals.data ?? []).map((goal) => ({
			type: 'goal',
			id: goal.id,
			title: goal.name ?? null
		})),
		...(plans.data ?? []).map((plan) => ({
			type: 'plan',
			id: plan.id,
			title: plan.name ?? null
		})),
		...(milestones.data ?? []).map((milestone) => ({
			type: 'milestone',
			id: milestone.id,
			title: milestone.title ?? null
		})),
		...(tasks.data ?? []).map((task) => ({
			type: 'task',
			id: task.id,
			title: task.title ?? null
		}))
	];
}

async function supersedeRuns(userId: string, runIds: string[], supersededBy: string | null) {
	for (const runId of runIds) {
		const { data, error } = await supabase
			.from('agent_runs')
			.update({
				status: 'cancelled',
				error: supersededBy
					? `superseded: replaced by newer Start Here proposal ${supersededBy}`
					: 'superseded: the Start Here document changed after this proposal was staged',
				completed_at: new Date().toISOString()
			})
			.eq('id', runId)
			.eq('user_id', userId)
			.eq('status', 'proposal_ready')
			.select('*')
			.maybeSingle();
		if (error || !data) continue;
		try {
			await syncInboxItemForAgentRun({
				supabase,
				run: data as unknown as Record<string, unknown>
			});
		} catch (syncError) {
			console.warn(
				`⚠️ Failed to sync AI Inbox item for superseded Start Here proposal ${runId}:`,
				syncError instanceof Error ? syncError.message : syncError
			);
		}
	}
}

export function createSupabaseCheckpointPorts(options?: {
	completeJson?: CheckpointCapturePorts['completeJson'];
	signal?: AbortSignal;
	/** Tests and scripts: replace the knowledge gate / identity seam. */
	knowledge?: Partial<Pick<ChatKnowledgePorts, 'decider' | 'resolveIdentity'>>;
}): CheckpointCapturePorts {
	const watermarks = new Map<string, { at: string | null }>();
	// What loadProject decided for each chat and project, checked again at every document write.
	const audiences = new Map<string, CheckpointAudience>();
	const audienceKey = (session: { id: string; projectId: string }) =>
		`${session.id}:${session.projectId}`;
	/**
	 * Last check before a document write. A shared project's thinking log is never written, and
	 * its START HERE only from the owner's chat. No audience on record means no write.
	 */
	function assertMayWrite(
		session: { id: string; projectId: string },
		document: 'thinking log' | 'START HERE'
	): void {
		const audience = audiences.get(audienceKey(session));
		const allowed =
			audience === 'solo' || (audience === 'shared_owner' && document === 'START HERE');
		if (!allowed) {
			throw new Error(
				`Checkpoint capture may not write the ${document} of project ${session.projectId} (audience: ${audience ?? 'not loaded'})`
			);
		}
	}
	const completeJson =
		options?.completeJson ?? createCheckpointCompleteJson({ signal: options?.signal });

	/** Pages the chat's web tools returned between the watermark and the batch's last message. */
	async function loadWebPages(sessionId: string, throughAt: string): Promise<ChatWebPage[]> {
		const watermarkAt = watermarks.get(sessionId)?.at ?? null;
		let query = supabase
			.from('chat_tool_executions')
			.select('tool_name, result, created_at')
			.eq('session_id', sessionId)
			.eq('success', true)
			.in('tool_name', WEB_TOOL_NAMES)
			.lte('created_at', throughAt)
			.order('created_at', { ascending: true })
			.limit(WEB_TOOL_ROWS);
		if (watermarkAt) query = query.gt('created_at', watermarkAt);
		const { data, error } = await query;
		if (error) throw error;
		return uniqueWebPages(
			(data ?? []).flatMap((row) =>
				webPagesFromToolResult((row as { result: unknown }).result)
			)
		);
	}

	/**
	 * Keys of values the chat only saw through another member's grant, from every lens read in
	 * the session up to the batch's last message (not just since the watermark: the assistant
	 * may repeat a granted value later). The stored trace holds keys, never the values.
	 */
	async function loadGrantedValueKeys(
		sessionId: string,
		throughAt: string
	): Promise<Set<string>> {
		const { data, error } = await supabase
			.from('chat_tool_executions')
			.select('result')
			.eq('session_id', sessionId)
			.eq('success', true)
			.eq('tool_name', LENS_TOOL_NAME)
			.lte('created_at', throughAt)
			.order('created_at', { ascending: false })
			.limit(LENS_TOOL_ROWS);
		if (error) throw error;
		const keys = new Set<string>();
		for (const row of (data ?? []) as Array<{ result: unknown }>) {
			const result = row.result as { granted_value_keys?: unknown } | null;
			if (!Array.isArray(result?.granted_value_keys)) continue;
			for (const key of result.granted_value_keys) {
				if (typeof key === 'string') keys.add(key);
			}
		}
		return keys;
	}

	return {
		async loadSession({ sessionId, userId }) {
			const { data, error } = await supabase
				.from('chat_sessions')
				.select(
					'id, user_id, context_type, entity_id, title, auto_title, capture_watermark_at'
				)
				.eq('id', sessionId)
				.eq('user_id', userId)
				.maybeSingle();
			if (error) throw error;
			if (!data) return null;
			watermarks.set(data.id, { at: data.capture_watermark_at });
			return {
				id: data.id,
				userId: data.user_id,
				// The scope on the row is user-written; capture reads the project with the
				// service role and writes its thinking log and START HERE (paid model calls), so
				// it only follows a project the session's owner can edit.
				projectId: await accessibleSessionProjectId(supabase, data.user_id, data, 'write'),
				title: data.title?.trim() || data.auto_title?.trim() || null,
				// Capture attributes only Everything chats from their receipts.
				contextType: data.context_type ?? null
			};
		},

		async attributeProject(session, userMessages) {
			if (!globalCaptureUserIds().includes(session.userId.toLowerCase())) return null;
			const ids = userMessages.map((message) => message.id);
			const [messages, events] = await Promise.all([
				supabase.from('chat_messages').select('id, metadata').in('id', ids),
				supabase
					.from('chat_turn_events')
					.select('payload, created_at')
					.eq('session_id', session.id)
					.eq('event_type', 'context_selection')
					.order('created_at', { ascending: true })
					.limit(500)
			]);
			if (messages.error) throw messages.error;
			if (events.error) throw events.error;
			const clientTurns = new Map(
				(messages.data ?? []).map((row) => {
					const turn = (row.metadata as { client_turn_id?: unknown } | null)
						?.client_turn_id;
					return [row.id, typeof turn === 'string' ? turn : null] as const;
				})
			);
			return attributeGlobalTurns(
				receiptsForMessages(
					ids.map((id) => ({ id, clientTurnId: clientTurns.get(id) ?? null })),
					events.data ?? []
				)
			);
		},

		async loadTurnProjects(session, messages) {
			const userMessageIds = messages
				.filter((message) => message.role === 'user')
				.map((message) => message.id);
			if (userMessageIds.length === 0) return [];
			// Two reads for the whole batch: the turns behind the user messages, then every
			// successful tool call of those turns. Both tables outlive the sweep's three-day
			// window (tool calls are kept at least 30 days).
			const turns = await supabase
				.from('chat_turn_runs')
				.select('id, status, user_message_id, assistant_message_id')
				.eq('session_id', session.id)
				.in('user_message_id', userMessageIds);
			if (turns.error) throw turns.error;
			const turnRows = (turns.data ?? []).flatMap((turn) =>
				turn.user_message_id && FINISHED_TURN_STATUSES.has(turn.status)
					? [
							{
								id: turn.id,
								userMessageId: turn.user_message_id,
								assistantMessageId: turn.assistant_message_id ?? null
							}
						]
					: []
			);
			if (turnRows.length === 0) return [];
			const calls = await supabase
				.from('chat_tool_executions')
				.select('turn_run_id, tool_name, arguments, result, affected_entities')
				.eq('session_id', session.id)
				.eq('success', true)
				.in(
					'turn_run_id',
					turnRows.map((turn) => turn.id)
				)
				.order('created_at', { ascending: true })
				.limit(TURN_TOOL_CALL_ROWS);
			if (calls.error) throw calls.error;
			const rows = (calls.data ?? []) as Array<
				CheckpointToolCallRow & { turn_run_id: string | null }
			>;
			if (rows.length >= TURN_TOOL_CALL_ROWS) {
				console.warn(
					`⚠️ Checkpoint capture read ${rows.length} tool calls for chat ${session.id}, the most it reads; keeping every turn.`
				);
				return [];
			}
			const callsByTurn = new Map<string, CheckpointToolCallRow[]>();
			for (const row of rows) {
				if (!row.turn_run_id) continue;
				const list = callsByTurn.get(row.turn_run_id) ?? [];
				list.push(row);
				callsByTurn.set(row.turn_run_id, list);
			}
			return turnRows.map((turn) => ({
				userMessageId: turn.userMessageId,
				assistantMessageId: turn.assistantMessageId,
				projectIds: turnTouchedProjectIds(callsByTurn.get(turn.id) ?? [], session.projectId)
			}));
		},

		async loadMessages(session: CheckpointSession) {
			const watermarkAt = watermarks.get(session.id)?.at ?? null;
			let newQuery = supabase
				.from('chat_messages')
				.select('id, role, content, created_at')
				.eq('session_id', session.id)
				.in('role', ['user', 'assistant'])
				.order('created_at', { ascending: true })
				.order('id', { ascending: true })
				.limit(NEW_MESSAGE_BATCH);
			if (watermarkAt) newQuery = newQuery.gt('created_at', watermarkAt);
			const [fresh, prior] = await Promise.all([
				newQuery,
				watermarkAt
					? supabase
							.from('chat_messages')
							.select('id, role, content, created_at')
							.eq('session_id', session.id)
							.in('role', ['user', 'assistant'])
							.lte('created_at', watermarkAt)
							.order('created_at', { ascending: false })
							.limit(PRIOR_CONTEXT_MESSAGES)
					: Promise.resolve({ data: [], error: null })
			]);
			if (fresh.error) throw fresh.error;
			if (prior.error) throw prior.error;
			const toPrompt = (rows: unknown[] | null): PromptMessage[] =>
				((rows ?? []) as Array<Record<string, unknown>>).flatMap((row) =>
					typeof row.id === 'string' &&
					typeof row.created_at === 'string' &&
					typeof row.role === 'string'
						? [
								{
									id: row.id,
									role: row.role,
									content: typeof row.content === 'string' ? row.content : '',
									created_at: row.created_at
								}
							]
						: []
				);
			const newMessages = toPrompt(fresh.data);
			// Receipts up to the last message in this batch, so a capped batch and
			// its receipts cover the same stretch of the chat. Writes only, newest
			// first: read executions carry no receipt and filled the row cap in long
			// chats, so capture told the model "none" when saves had happened.
			const through = newMessages[newMessages.length - 1]?.created_at ?? null;
			let savedChanges: PromptSavedChange[] = [];
			if (through) {
				let receiptQuery = supabase
					.from('chat_tool_executions')
					.select('tool_name, tool_category, success, affected_entities, created_at')
					.eq('session_id', session.id)
					.eq('success', true)
					.or('tool_category.is.null,tool_category.neq.read')
					.lte('created_at', through)
					.order('created_at', { ascending: false })
					.limit(SAVED_CHANGE_ROWS);
				if (watermarkAt) receiptQuery = receiptQuery.gt('created_at', watermarkAt);
				const receipts = await receiptQuery;
				if (receipts.error) throw receipts.error;
				savedChanges = latestSavedChanges(
					(receipts.data ?? []) as Array<Record<string, unknown>>
				);
			}
			return {
				newMessages,
				priorMessages: toPrompt(prior.data).reverse(),
				savedChanges
			};
		},

		async loadProject(session) {
			const { data: project, error } = await supabase
				.from('onto_projects')
				.select('id, name, description, created_at, created_by')
				.eq('id', session.projectId)
				// The Workspace holds loose items and has no START HERE: never capture into it.
				.eq('kind', 'project')
				.is('deleted_at', null)
				.maybeSingle();
			if (error) throw error;
			if (!project) return null;
			const actorId = await ensureActorId(supabase, session.userId);
			// Decided before any document is read or created, so a teammate's chat in a shared
			// project touches neither. Global chats attributed to a project come through here too.
			const audience = await loadCheckpointAudience({
				projectId: session.projectId,
				actorId,
				createdBy: project.created_by
			});
			if (!audience) {
				// No audience on record, so the document writes below refuse too.
				audiences.delete(audienceKey(session));
				return { audience: 'unknown' };
			}
			audiences.set(audienceKey(session), audience);
			if (audience === 'shared_teammate') return { audience };
			const [ensured, timezone, thinkingLog, entities] = await Promise.all([
				ensureProjectStartHereDocument({
					supabase,
					projectId: session.projectId,
					actorId,
					projectName: project.name ?? null,
					projectDescription: project.description ?? null
				}),
				resolveUserCivilTimezone(supabase, session.userId),
				// A shared project's thinking log is never written, so it is not read either.
				audience === 'solo'
					? supabase
							.from('onto_documents')
							.select('id, content, updated_at')
							.eq('project_id', session.projectId)
							.eq('type_key', THINKING_LOG_TYPE_KEY)
							.is('deleted_at', null)
							.order('created_at', { ascending: true })
							.limit(1)
							.maybeSingle()
					: { data: null, error: null },
				loadEntities(session.projectId)
			]);
			if (!ensured.ok) throw new Error(ensured.error);
			if (ensured.skipped) return null;
			if (thinkingLog.error) throw thinkingLog.error;
			return {
				audience,
				name: project.name ?? null,
				createdAt: project.created_at ?? null,
				timezone: timezone ?? 'UTC',
				startHere: {
					id: ensured.document.id,
					content: ensured.document.content ?? '',
					updatedAt: ensured.document.updated_at ?? null
				},
				thinkingLog: thinkingLog.data
					? {
							id: thinkingLog.data.id,
							content: thinkingLog.data.content ?? '',
							updatedAt: thinkingLog.data.updated_at ?? null
						}
					: null,
				entities
			};
		},

		async loadPendingReview(session, startHere) {
			const { data, error } = await supabase
				.from('agent_runs')
				.select('id, change_set')
				.eq('user_id', session.userId)
				.eq('project_id', session.projectId)
				.eq('label', START_HERE_CAPTURE_RUN_LABEL)
				.eq('status', 'proposal_ready')
				.order('created_at', { ascending: false })
				.limit(10);
			if (error) throw error;
			const runs = data ?? [];
			// The newest proposal still describes the document only while its
			// "before" matches the current authored body.
			const newest = asRecord(runs[0]?.change_set);
			const change = asRecord(Array.isArray(newest?.changes) ? newest.changes[0] : null);
			const before = asRecord(change?.before);
			const after = asRecord(change?.after);
			const applies =
				newest?.status === 'pending' &&
				change?.op === 'onto.document.update' &&
				(change.entity_id === startHere.id || after?.document_id === startHere.id) &&
				typeof before?.content === 'string' &&
				typeof after?.content === 'string' &&
				stripStartHereManagedRegions(before.content) ===
					stripStartHereManagedRegions(startHere.content);
			return {
				runIds: runs.map((run) => run.id),
				effectiveContent: applies
					? preserveCurrentStartHereManagedRegions(
							startHere.content,
							after!.content as string
						)
					: null
			};
		},

		completeJson,

		async captureKnowledge({ session, newMessages, priorMessages, throughMessageId }) {
			if (!chatKnowledgeCaptureEnabled()) return null;
			const through = newMessages.find((message) => message.id === throughMessageId);
			let webPages: ChatWebPage[] = [];
			try {
				webPages = through ? await loadWebPages(session.id, through.created_at) : [];
			} catch (error) {
				// Without the page list, web facts can't cite a page and are dropped; user facts still count.
				console.warn(
					`⚠️ Knowledge capture could not read web results for ${session.id}:`,
					error instanceof Error ? error.message : error
				);
			}
			let grantedValueKeys: Set<string>;
			try {
				grantedValueKeys = through
					? await loadGrantedValueKeys(session.id, through.created_at)
					: new Set();
			} catch (error) {
				// Fail closed: without the keys a granted value could be copied, so capture nothing.
				console.warn(
					`⚠️ Knowledge capture could not read shared-project reads for ${session.id}:`,
					error instanceof Error ? error.message : error
				);
				return null;
			}
			return runChatKnowledgeCapture(
				{
					db: supabase as never,
					decider:
						options?.knowledge && 'decider' in options.knowledge
							? (options.knowledge.decider ?? null)
							: getKnowledgeGate(),
					completeJson: (params) => completeJson(params),
					...(options?.knowledge?.resolveIdentity
						? { resolveIdentity: options.knowledge.resolveIdentity }
						: {})
				},
				{
					session: { id: session.id, userId: session.userId, title: session.title },
					newMessages,
					priorMessages,
					webPages,
					throughMessageId,
					grantedValueKeys
				}
			);
		},

		async saveThinkingLog({ session, document, content }) {
			assertMayWrite(session, 'thinking log');
			if (document) await assertUnchanged(document);
			const result = document
				? await runGatewayWriteOp({
						admin: supabase,
						userId: session.userId,
						scope: documentScope(session.projectId),
						op: 'onto.document.update',
						args: {
							document_id: document.id,
							content,
							update_strategy: 'replace',
							allow_large_deletion: true
						},
						chatSessionId: session.id,
						changeChannel: 'buildos'
					})
				: await runGatewayWriteOp({
						admin: supabase,
						userId: session.userId,
						scope: documentScope(session.projectId),
						op: 'onto.document.create',
						args: {
							project_id: session.projectId,
							title: THINKING_LOG_TITLE,
							type_key: THINKING_LOG_TYPE_KEY,
							description: 'Your own words from project chats, newest first.',
							content
						},
						chatSessionId: session.id,
						changeChannel: 'buildos'
					});
			if (!result.ok)
				throw new Error(
					`Thinking log write failed: ${result.error?.message ?? 'unknown error'}`
				);
			return writtenDocument(result.data, {
				id: document?.id ?? result.entityId ?? '',
				content
			});
		},

		async saveStartHere({ session, document, content }) {
			assertMayWrite(session, 'START HERE');
			await assertUnchanged(document);
			const result = await runGatewayWriteOp({
				admin: supabase,
				userId: session.userId,
				scope: documentScope(session.projectId),
				op: 'onto.document.update',
				args: {
					document_id: document.id,
					content,
					update_strategy: 'replace',
					allow_large_deletion: true
				},
				chatSessionId: session.id,
				// BuildOS saved this from the chat on its own; the person did not ask for the write.
				changeChannel: 'buildos'
			});
			if (!result.ok)
				throw new Error(
					`START HERE write failed: ${result.error?.message ?? 'unknown error'}`
				);
			return writtenDocument(result.data, { id: document.id, content });
		},

		async stageStartHereReview({ session, document, content, rationale, supersedeRunIds }) {
			assertMayWrite(session, 'START HERE');
			const staged = await stageGatewayWriteOp({
				admin: supabase,
				userId: session.userId,
				scope: {
					mode: 'read_write',
					project_ids: [session.projectId],
					allowed_ops: ['onto.document.update']
				},
				op: 'onto.document.update',
				args: {
					document_id: document.id,
					content,
					update_strategy: 'replace',
					allow_large_deletion: true
				},
				rationale
			});
			if (!staged.ok) throw new Error(staged.error.message);
			const runId = randomUUID();
			const now = new Date().toISOString();
			const change: ProposedChange = {
				...staged.change,
				id: randomUUID(),
				rationale,
				decision: 'pending'
			};
			const changeSet: ChangeSet = {
				run_id: runId,
				status: 'pending',
				changes: [change],
				created_at: now
			};
			const metrics = { tokens: 0, cost_usd: 0, tool_calls: 0, duration_ms: 0 };
			const goal =
				'Review the START HERE changes that would remove or reword existing lines.';
			const result: RunResult = {
				run_id: runId,
				label: START_HERE_CAPTURE_RUN_LABEL,
				status: 'proposal_ready',
				summary: goal,
				answer: 'Additions were saved automatically; these edits change existing lines.',
				entities_touched: [],
				proposed_changes: changeSet,
				metrics
			};
			const row: AgentRunInsert = {
				id: runId,
				user_id: session.userId,
				trigger: 'chat',
				parent_session_id: session.id,
				depth: 0,
				label: START_HERE_CAPTURE_RUN_LABEL,
				goal,
				instructions:
					'Created by chat checkpoint capture. Additions already applied; review these removals and rewordings.',
				expected_output: 'A reviewed update to the project START HERE document.',
				context_type: 'project',
				project_id: session.projectId,
				review_required: true,
				status: 'proposal_ready',
				scope_mode: 'read_write',
				allowed_ops: ['onto.document.update'],
				change_set: changeSet as unknown as Json,
				budgets: {},
				result: result as unknown as Json,
				metrics: metrics as unknown as Json,
				completed_at: now
			};
			const { error } = await supabase.from('agent_runs').insert(row);
			if (error) throw error;
			try {
				await syncInboxItemForAgentRun({
					supabase,
					run: row as unknown as Record<string, unknown>
				});
			} catch (syncError) {
				console.warn(
					`⚠️ Failed to sync AI Inbox item for Start Here proposal ${runId}:`,
					syncError instanceof Error ? syncError.message : syncError
				);
			}
			await supersedeRuns(session.userId, supersedeRunIds, runId);
			return runId;
		},

		async supersedeStartHereReviews({ session, runIds }) {
			await supersedeRuns(session.userId, runIds, null);
		},

		async finishCheckpoint(record: CheckpointRecord) {
			if (record.userMessageCount > 0) {
				const { error } = await supabase.from('chat_capture_checkpoints').insert({
					session_id: record.sessionId,
					user_id: record.userId,
					project_id: record.projectId,
					trigger: record.trigger,
					status: record.status,
					through_message_id: record.throughMessageId,
					through_message_at: record.throughMessageAt,
					user_message_count: record.userMessageCount,
					thinking_log_document_id: record.thinkingLog?.documentId ?? null,
					thinking_log_entry: record.thinkingLog?.entry ?? null,
					start_here_document_id: record.startHere?.documentId ?? null,
					start_here_before: record.startHere?.beforeContent ?? null,
					start_here_after_updated_at: record.startHere?.afterUpdatedAt ?? null,
					applied_sections: record.startHere?.appliedSections ?? [],
					review_run_id: record.review?.runId ?? null,
					review_sections: record.review?.sections ?? [],
					details: {
						audience: record.audience,
						left_out_elsewhere: record.leftOutElsewhere,
						skipped: record.skipped,
						invariant_violations: record.invariantViolations,
						dropped_links: record.droppedLinks,
						restated_additions: record.restatedAdditions,
						log_passages: record.thinkingLog?.passageCount ?? 0,
						error: record.error,
						knowledge: record.knowledge
					}
				});
				if (error) throw error;
			}
			const { error } = await supabase
				.from('chat_sessions')
				.update({
					capture_watermark_message_id: record.throughMessageId,
					capture_watermark_at: record.throughMessageAt
				})
				.eq('id', record.sessionId);
			if (error) throw error;
		}
	};
}
