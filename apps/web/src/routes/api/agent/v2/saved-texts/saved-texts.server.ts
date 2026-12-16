// apps/web/src/routes/api/agent/v2/saved-texts/saved-texts.server.ts
//
// Tasker 178: the browser's view of a chat's saved texts (long messages the chat keeps
// readable), and "Save to project", which copies one into a normal document by code.
//
// Reads use the person's own client, so row security decides what they can see: a saved text
// is private to the person whose chat it is. The only admin write is recording the new
// document on the saved-text row (the table is server-write only).
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
	ChatSavedTextLabelStatus,
	ChatSavedTextSourceKind,
	Database,
	Json
} from '@buildos/shared-types';
import {
	resolveEffectiveProjectId,
	type AgenticChatProjectFocusInput
} from '@buildos/agentic-chat-runtime/context';
import { ensureWorkspaceProjectId } from '@buildos/shared-agent-ops/ontology/ontology-projects.service';
import { logCreateAsync } from '$lib/services/async-activity-logger';
import {
	createOrMergeDocumentVersion,
	toDocumentSnapshot
} from '$lib/services/ontology/versioning.service';
import {
	addDocumentToTree,
	deleteDocumentInTree
} from '$lib/services/ontology/doc-structure.service';
import { logOntologyApiError } from '$lib/server/ontology-api-error-logging';
import { queueProjectLoopBurstAsync } from '$lib/server/project-loop-burst.service';
import { createLogger } from '$lib/utils/logger';
import type {
	ChatSavedTextDestination,
	ChatSavedTextEntry,
	ChatSavedTextSaveResponse
} from '$lib/components/agent/chat-saved-texts';

const logger = createLogger('AgenticChat:SavedTextsApi');

type Client = SupabaseClient<Database>;

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Postgres and PostgREST codes for a table or column the database does not have yet. The
 * table ships in a migration that may not be applied where this code runs; that reads as
 * "the feature is off", never as an error.
 */
const MISSING_SCHEMA_CODES = new Set(['42P01', 'PGRST205', '42703', 'PGRST204']);

export function isMissingSchemaError(error: unknown): boolean {
	const code = (error as { code?: unknown } | null)?.code;
	return typeof code === 'string' && MISSING_SCHEMA_CODES.has(code);
}

export type OwnedChatSession = {
	id: string;
	user_id: string;
	context_type: string;
	entity_id: string | null;
	agent_metadata: Json | null;
};

/** The chat, only when it belongs to this person. Another person's chat reads as missing. */
export async function loadOwnedChatSession(
	supabase: Client,
	sessionId: string,
	userId: string
): Promise<OwnedChatSession | null> {
	const { data, error } = await supabase
		.from('chat_sessions')
		.select('id, user_id, context_type, entity_id, agent_metadata')
		.eq('id', sessionId)
		.eq('user_id', userId)
		.maybeSingle();
	if (error) throw error;
	return (data as OwnedChatSession | null) ?? null;
}

const SAVED_TEXT_VIEW_COLUMNS =
	'id, message_id, ordinal, label, label_status, source_kind, file_names, saved_document_id';

type SavedTextViewRow = {
	id: string;
	message_id: string;
	ordinal: number;
	label: string | null;
	label_status: string;
	source_kind: string;
	file_names: string[] | null;
	saved_document_id: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Every saved text of one chat, as the screen needs it. `missing` is true when the table is
 * not there yet. The message's client turn id lets the live bubble (which keeps its client
 * id) find its line; a saved document that was deleted since is left out.
 */
export async function loadSavedTextEntries(
	supabase: Client,
	sessionId: string,
	userId: string
): Promise<{ missing: boolean; entries: ChatSavedTextEntry[] }> {
	const { data, error } = await supabase
		.from('chat_saved_texts')
		.select(SAVED_TEXT_VIEW_COLUMNS)
		.eq('session_id', sessionId)
		.eq('user_id', userId)
		.order('ordinal', { ascending: true });
	if (error) {
		if (isMissingSchemaError(error)) return { missing: true, entries: [] };
		throw error;
	}
	const rows = (data ?? []) as unknown as SavedTextViewRow[];
	if (rows.length === 0) return { missing: false, entries: [] };

	const messageIds = rows.map((row) => row.message_id);
	const documentIds = rows
		.map((row) => row.saved_document_id)
		.filter((id): id is string => typeof id === 'string');
	const [messagesResult, documentsResult] = await Promise.all([
		supabase
			.from('chat_messages')
			.select('id, metadata')
			.eq('session_id', sessionId)
			.in('id', messageIds),
		documentIds.length > 0
			? supabase
					.from('onto_documents')
					.select('id')
					.in('id', documentIds)
					.is('deleted_at', null)
			: Promise.resolve({ data: [] as { id: string }[], error: null })
	]);
	if (messagesResult.error) throw messagesResult.error;
	const turnIdByMessage = new Map<string, string>();
	for (const message of messagesResult.data ?? []) {
		const metadata = isRecord(message.metadata) ? message.metadata : null;
		const turnId = metadata?.client_turn_id;
		if (typeof turnId === 'string' && turnId) turnIdByMessage.set(message.id, turnId);
	}
	// A document read that fails only hides the Open link; the next tap re-checks.
	const liveDocuments = new Set(
		(documentsResult.error ? [] : (documentsResult.data ?? [])).map((doc) => doc.id)
	);

	return {
		missing: false,
		entries: rows.map((row) => ({
			id: row.id,
			message_id: row.message_id,
			client_turn_id: turnIdByMessage.get(row.message_id) ?? null,
			ordinal: row.ordinal,
			label: row.label,
			label_status: row.label_status as ChatSavedTextLabelStatus,
			source_kind: row.source_kind as ChatSavedTextSourceKind,
			file_names: Array.isArray(row.file_names) ? row.file_names : [],
			saved_document_id:
				row.saved_document_id && liveDocuments.has(row.saved_document_id)
					? row.saved_document_id
					: null
		}))
	};
}

const WORKSPACE_DESTINATION: ChatSavedTextDestination = {
	kind: 'workspace',
	project_id: null,
	name: 'Workspace',
	shared: false
};

/**
 * Where "Save to project" puts the copy: the chat's project when it has one and the person
 * can write to it, otherwise their Workspace. `project_id` is null for a Workspace that has
 * not been looked up yet.
 */
export async function resolveSavedTextDestination(
	supabase: Client,
	session: OwnedChatSession
): Promise<ChatSavedTextDestination> {
	const metadata = isRecord(session.agent_metadata) ? session.agent_metadata : null;
	const focus = metadata && isRecord(metadata.focus) ? metadata.focus : null;
	const projectId = resolveEffectiveProjectId({
		contextType: session.context_type,
		entityId: session.entity_id,
		projectFocus: focus as AgenticChatProjectFocusInput | null
	});
	if (!projectId || !UUID_PATTERN.test(projectId)) return WORKSPACE_DESTINATION;

	const { data: canWrite, error: accessError } = await supabase.rpc(
		'current_actor_has_project_member_access',
		{ p_project_id: projectId, p_required_access: 'write' }
	);
	if (accessError || canWrite !== true) return WORKSPACE_DESTINATION;

	const { data: project, error: projectError } = await supabase
		.from('onto_projects')
		.select('id, name, kind')
		.eq('id', projectId)
		.is('deleted_at', null)
		.maybeSingle();
	if (projectError || !project) return WORKSPACE_DESTINATION;
	if (project.kind === 'workspace') {
		return { ...WORKSPACE_DESTINATION, project_id: project.id };
	}

	const { count } = await supabase
		.from('onto_project_members')
		.select('id', { count: 'exact', head: true })
		.eq('project_id', project.id)
		.is('removed_at', null);
	return {
		kind: 'project',
		project_id: project.id,
		name: project.name ?? null,
		shared: (count ?? 0) > 1
	};
}

/** The document title: the label, or the file name, or "Pasted text" with the date. */
export function savedTextDocumentTitle(row: {
	label: string | null;
	file_names: string[] | null;
	created_at: string;
}): string {
	const label = row.label?.trim();
	if (label) return label;
	const file = (row.file_names ?? []).find((name) => name.trim())?.trim();
	if (file) return file;
	const date = new Date(row.created_at);
	const when = Number.isNaN(date.getTime())
		? null
		: date.toLocaleDateString('en-US', {
				month: 'short',
				day: 'numeric',
				year: 'numeric',
				timeZone: 'UTC'
			});
	return when ? `Pasted text, ${when}` : 'Pasted text';
}

type SavedTextRow = {
	id: string;
	session_id: string;
	user_id: string;
	message_id: string;
	label: string | null;
	file_names: string[] | null;
	saved_document_id: string | null;
	created_at: string;
};

type LiveDocument = { id: string; project_id: string; title: string };

async function liveDocument(supabase: Client, documentId: string): Promise<LiveDocument | null> {
	const { data } = await supabase
		.from('onto_documents')
		.select('id, project_id, title')
		.eq('id', documentId)
		.is('deleted_at', null)
		.maybeSingle();
	return (data as LiveDocument | null) ?? null;
}

export type SaveSavedTextResult =
	| { ok: true; value: ChatSavedTextSaveResponse }
	| { ok: false; status: 404 | 500; message: string };

const NOT_FOUND: SaveSavedTextResult = {
	ok: false,
	status: 404,
	message: 'Saved text not found'
};

const SAVE_ENDPOINT = '/api/agent/v2/saved-texts/[id]/save-to-project';

/** Same words the document create route uses when the first version is not recorded. */
export const SAVED_TEXT_VERSION_WARNING =
	'The document was created, but its first version could not be recorded in history.';

type CreatedDocument = Database['public']['Tables']['onto_documents']['Row'];

/**
 * Copies one saved text, exactly as the message stores it, into a normal document: the same
 * insert, first version, document tree, activity log and project review nudge as the
 * document create route, through the person's own client. No model call, no mention
 * notifications, and no markdown normalizing (the copy is exact).
 *
 * Safe to repeat, and safe when two requests race (two tabs, a retry): the document is
 * recorded on the saved-text row with a compare-and-set on `saved_document_id`. The request
 * that loses the race deletes the copy it just made, the way a person deleting it would,
 * and returns the winner's document.
 */
export async function saveSavedTextToProject(params: {
	supabase: Client;
	/** Only for recording the new document on the saved-text row (server-write table). */
	admin: Client;
	userId: string;
	savedTextId: string;
	/** The request asked not to nudge the project review (the create route's rule). */
	skipProjectLoopBurst?: boolean;
}): Promise<SaveSavedTextResult> {
	const { supabase, admin, userId, savedTextId } = params;
	const logContext = {
		supabase,
		endpoint: SAVE_ENDPOINT,
		method: 'POST',
		userId,
		entityType: 'document'
	};

	const { data: rowData, error: rowError } = await supabase
		.from('chat_saved_texts')
		.select(
			'id, session_id, user_id, message_id, label, file_names, saved_document_id, created_at'
		)
		.eq('id', savedTextId)
		.eq('user_id', userId)
		.maybeSingle();
	if (rowError) {
		if (isMissingSchemaError(rowError)) return NOT_FOUND;
		throw rowError;
	}
	const row = rowData as SavedTextRow | null;
	if (!row || row.user_id !== userId) return NOT_FOUND;

	const session = await loadOwnedChatSession(supabase, row.session_id, userId);
	if (!session) return NOT_FOUND;
	const destination = await resolveSavedTextDestination(supabase, session);

	if (row.saved_document_id) {
		const existing = await liveDocument(supabase, row.saved_document_id);
		if (existing) {
			return { ok: true, value: { document: existing, destination, already_saved: true } };
		}
	}
	// The value this request read; the compare-and-set below only replaces exactly this.
	const expectedDocumentId = row.saved_document_id;

	const { data: message, error: messageError } = await supabase
		.from('chat_messages')
		.select('id, content')
		.eq('id', row.message_id)
		.eq('session_id', row.session_id)
		.maybeSingle();
	if (messageError) throw messageError;
	if (!message || typeof message.content !== 'string') return NOT_FOUND;
	const content = message.content;

	const { data: actorId, error: actorError } = await supabase.rpc('ensure_actor_for_user', {
		p_user_id: userId
	});
	if (actorError || !actorId) throw actorError ?? new Error('Could not resolve the person');

	// The person's Workspace, the same lookup loose notes use (created on first use).
	const projectId = destination.project_id ?? (await ensureWorkspaceProjectId(supabase as never));
	const resolvedDestination = { ...destination, project_id: projectId };

	// A copy made by an earlier tap whose row write did not land: reuse it.
	const { data: earlier } = await supabase
		.from('onto_documents')
		.select('id, project_id, title')
		.eq('project_id', projectId)
		.contains('props', { saved_from_chat: { saved_text_id: row.id } })
		.is('deleted_at', null)
		.limit(1)
		.maybeSingle();
	if (earlier) {
		const settled = await settleSavedDocument({
			supabase,
			admin,
			userId,
			actorId,
			projectId,
			savedTextId: row.id,
			expectedDocumentId,
			document: earlier as LiveDocument
		});
		return {
			ok: true,
			value: { document: settled, destination: resolvedDestination, already_saved: true }
		};
	}

	const title = savedTextDocumentTitle(row);
	const { data: document, error: insertError } = await supabase
		.from('onto_documents')
		.insert({
			project_id: projectId,
			title,
			type_key: 'document.default',
			state_key: 'draft',
			content,
			props: {
				body_markdown: content,
				saved_from_chat: { session_id: row.session_id, saved_text_id: row.id }
			},
			created_by: actorId
		})
		.select('*')
		.single();
	if (insertError || !document) {
		const error = insertError ?? new Error('The document was not created');
		await logOntologyApiError({
			...logContext,
			error,
			projectId,
			operation: 'saved_text_document_create',
			tableName: 'onto_documents'
		});
		throw error;
	}
	const created = document as CreatedDocument;

	// History and the doc tree, as the document create route does. Neither may lose the
	// document itself: it is saved already. A missing first version is told to the person.
	let versionWarning: string | null = null;
	const [versionResult, treeResult] = await Promise.allSettled([
		createOrMergeDocumentVersion({
			supabase,
			documentId: created.id,
			actorId,
			snapshot: toDocumentSnapshot(created),
			changeSource: 'form'
		}),
		addDocumentToTree(
			supabase,
			projectId,
			created.id,
			{ title: created.title ?? null, description: null },
			actorId
		)
	]);
	if (versionResult.status === 'rejected') {
		versionWarning = SAVED_TEXT_VERSION_WARNING;
		await logOntologyApiError({
			...logContext,
			error: versionResult.reason,
			projectId,
			entityId: created.id,
			operation: 'saved_text_document_version_create',
			tableName: 'onto_document_versions',
			metadata: { nonFatal: false, surfacedToUser: true }
		});
	}
	if (treeResult.status === 'rejected') {
		await logOntologyApiError({
			...logContext,
			error: treeResult.reason,
			projectId,
			entityType: 'project',
			entityId: created.id,
			operation: 'saved_text_doc_tree_add',
			metadata: { nonFatal: true }
		});
	}

	const createdDocument: LiveDocument = {
		id: created.id,
		project_id: projectId,
		title: created.title ?? title
	};
	const settled = await settleSavedDocument({
		supabase,
		admin,
		userId,
		actorId,
		projectId,
		savedTextId: row.id,
		expectedDocumentId,
		document: createdDocument
	});
	if (settled.id !== created.id) {
		// Another request saved this text first; this copy was removed again.
		return {
			ok: true,
			value: { document: settled, destination: resolvedDestination, already_saved: true }
		};
	}

	// The person made this document with a button, not the chat: no chat session id, as the
	// document create route does for requests that do not come from the chat.
	logCreateAsync(
		supabase,
		projectId,
		'document',
		created.id,
		{ title: created.title, type_key: created.type_key, state_key: created.state_key },
		userId,
		'form'
	);
	if (!params.skipProjectLoopBurst) {
		queueProjectLoopBurstAsync({
			projectId,
			userId,
			source: 'document_create',
			entityType: 'document',
			entityId: created.id,
			action: 'created'
		});
	}

	return {
		ok: true,
		value: {
			document: createdDocument,
			destination: resolvedDestination,
			already_saved: false,
			version_warning: versionWarning
		}
	};
}

/**
 * Records `document` on the saved-text row, but only when the row still holds the value this
 * request read (compare-and-set). Admin write: the table has no update policy, so it is
 * scoped here to this row and this person.
 *
 * - Recorded, or the row write itself failed (logged; a later tap finds the copy by its
 *   props): returns `document`.
 * - Another request recorded a different live document first: deletes `document` the way a
 *   person deleting it would (soft delete with its tree entry) and returns the winner's.
 */
async function settleSavedDocument(params: {
	supabase: Client;
	admin: Client;
	userId: string;
	actorId: string;
	projectId: string;
	savedTextId: string;
	expectedDocumentId: string | null;
	document: LiveDocument;
}): Promise<LiveDocument> {
	const { supabase, admin, userId, savedTextId, document } = params;
	try {
		let update = admin
			.from('chat_saved_texts')
			.update({ saved_document_id: document.id })
			.eq('id', savedTextId)
			.eq('user_id', userId);
		update = params.expectedDocumentId
			? update.eq('saved_document_id', params.expectedDocumentId)
			: update.is('saved_document_id', null);
		const { data, error } = await update.select('id');
		if (error) throw error;
		if (Array.isArray(data) && data.length > 0) return document;
	} catch (error) {
		logger.warn('Could not record the saved document on a saved chat text', {
			error,
			savedTextId,
			documentId: document.id
		});
		return document;
	}

	// Lost the race: someone else's write landed between this request's read and its write.
	const { data: current } = await admin
		.from('chat_saved_texts')
		.select('saved_document_id')
		.eq('id', savedTextId)
		.eq('user_id', userId)
		.maybeSingle();
	const winnerId = (current as { saved_document_id: string | null } | null)?.saved_document_id;
	if (!winnerId || winnerId === document.id) return document;
	const winner = await liveDocument(supabase, winnerId);
	if (!winner) return document;

	try {
		const { data: fresh } = await supabase
			.from('onto_documents')
			.select('updated_at')
			.eq('id', document.id)
			.maybeSingle();
		await deleteDocumentInTree(
			supabase,
			params.projectId,
			document.id,
			{
				mode: 'cascade',
				permanent: false,
				expectedUpdatedAt: (fresh as { updated_at: string } | null)?.updated_at ?? ''
			},
			params.actorId
		);
	} catch (error) {
		await logOntologyApiError({
			supabase,
			error,
			endpoint: SAVE_ENDPOINT,
			method: 'POST',
			userId,
			projectId: params.projectId,
			entityType: 'document',
			entityId: document.id,
			operation: 'saved_text_duplicate_delete',
			metadata: { nonFatal: true }
		});
	}
	return winner;
}
