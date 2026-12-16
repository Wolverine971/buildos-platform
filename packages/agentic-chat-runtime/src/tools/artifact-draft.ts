// packages/agentic-chat-runtime/src/tools/artifact-draft.ts
//
// `draft_artifact` (2026-12-16): write an interactive page for a project, or change one.
//
// The chat model only says what the page is for (a short brief) or what to change. It never
// writes or reads the page text: its own output is too small for a page, and long code
// inside a tool argument is where low-cost models break. A separate writer call writes the
// page as plain text against fixed rules, and this tool checks it before anyone sees it.
//
// Nothing here writes. The page goes on a card as a draft, shown live in a locked frame; the
// person's click on the web saves it (apps/web/src/lib/server/proposal-cards). The page text
// and its data are stored beside the card, never in the stream.
//
// The worker reads with a service-role client, so the access checks here (project access,
// the chat-session scope on an earlier draft, the project match on a saved artifact) are the
// only barrier: keep them.
import {
	ARTIFACT_CARD_DETAILS_FIELD,
	ARTIFACT_DATA_SOURCES,
	ARTIFACT_REQUEST_MAX,
	ARTIFACT_TOOL_NAME,
	artifactTextHash,
	buildProposalCardEnvelopeV1,
	buildProposalCardNonCardResultV1,
	parseArtifactCardDetails,
	parseProposalCardEnvelope,
	type ArtifactCardDetailsV1,
	type ArtifactDataSource,
	type ArtifactProposalPayloadV1,
	type ProposalCardNonCardResultV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import {
	ARTIFACT_EDITOR_RULES,
	ARTIFACT_LIMITS,
	ARTIFACT_WRITER_RULES,
	applyArtifactEdits,
	artifactEditorUserMessage,
	artifactRewriteUserMessage,
	artifactWriterUserMessage,
	extractArtifactPage,
	lintArtifactBody,
	outlineArtifactBody
} from '@buildos/shared-agent-ops/artifacts';
import { AgenticChatToolAccessDeniedError } from './access-port';
import { buildArtifactProjectData } from './artifact-data';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import type { ProposalToolResultV1 } from './proposal-reads';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** No new writer call starts after this long: the host cuts the tool off at three minutes. */
const WRITE_BUDGET_MS = 100_000;

/** One plain-text completion for the page writer, however the host makes it. */
export type ArtifactWriterPortV1 = (input: {
	systemPrompt: string;
	userPrompt: string;
	signal?: AbortSignal;
}) => Promise<{ text: string; model: string | null }>;

export interface SharedDraftArtifactArgs {
	/** A new page: its title. A change: only to rename it. */
	title?: string;
	/** A new page: what it is for, who reads it, what it shows. */
	brief?: string;
	/** A new page: build it on this project's numbers, or on nothing. */
	data?: ArtifactDataSource;
	/** A change: the draft id or artifact id of the page to change. */
	based_on?: string;
	/** A change: what to change. */
	change?: string;
	project_id?: string;
}

type ArtifactResult = ProposalToolResultV1<ArtifactProposalPayloadV1> & {
	[ARTIFACT_CARD_DETAILS_FIELD]?: ArtifactCardDetailsV1;
};

type Base = {
	title: string;
	body: string;
	dataJson: string;
	dataSource: ArtifactDataSource;
	/** The saved artifact this page is, when it has been saved and is still there. */
	artifactId: string | null;
	version: number | null;
	/** The draft card it was read from, when it came from one. */
	cardId: string | null;
};

function blocked(reasonCode: string, message: string): ProposalCardNonCardResultV1 {
	return buildProposalCardNonCardResultV1({
		kind: 'artifact',
		status: 'blocked',
		reasonCode,
		message
	});
}

function cleanText(value: unknown, max: number): string {
	return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** The card envelope in a stored tool result, however the storage layer nested it. */
function findCardRecord(value: unknown, depth = 0): Record<string, unknown> | null {
	if (depth > 3 || !isRecord(value)) return null;
	if (value.card_rail && value.client_action) return value;
	return findCardRecord(value.result, depth + 1) ?? findCardRecord(value.data, depth + 1);
}

async function canWrite(
	context: AgenticChatSharedReadContextV1,
	projectId: string
): Promise<boolean> {
	try {
		await context.access.assertProjectAccess(projectId, 'write');
		return true;
	} catch (error) {
		if (error instanceof AgenticChatToolAccessDeniedError) return false;
		throw error;
	}
}

type SavedHead = {
	title: string;
	version: number;
	body: string;
	dataJson: string;
	dataSource: ArtifactDataSource;
};

/** The current version of a saved artifact in this project, or null when it is not there. */
async function loadSavedArtifact(
	context: AgenticChatSharedReadContextV1,
	artifactId: string,
	projectId: string
): Promise<SavedHead | null> {
	let artifactQuery = context.client
		.from('onto_artifacts')
		.select('id, project_id, title, head_version, deleted_at')
		.eq('id', artifactId)
		.limit(1);
	if (context.signal) artifactQuery = artifactQuery.abortSignal(context.signal);
	const artifact = await artifactQuery;
	if (artifact.error) throw new Error(`Could not load the artifact: ${artifact.error.message}`);
	const row = (artifact.data ?? [])[0];
	if (!row || row.deleted_at || row.project_id.toLowerCase() !== projectId) return null;
	let versionQuery = context.client
		.from('onto_artifact_versions')
		.select('number, title, body, data, data_source')
		.eq('artifact_id', row.id)
		.eq('number', row.head_version)
		.limit(1);
	if (context.signal) versionQuery = versionQuery.abortSignal(context.signal);
	const version = await versionQuery;
	if (version.error) throw new Error(`Could not load the artifact: ${version.error.message}`);
	const head = (version.data ?? [])[0];
	if (!head) return null;
	return {
		title: head.title,
		version: head.number,
		body: head.body,
		dataJson: JSON.stringify(head.data ?? {}),
		dataSource: head.data_source === 'project' ? 'project' : 'none'
	};
}

/**
 * The page a change starts from: an earlier draft card of THIS chat, or a saved artifact of
 * THIS project. A draft that was saved since counts as that artifact, so the change becomes
 * its next version.
 */
async function loadBase(
	context: AgenticChatSharedReadContextV1,
	basedOn: string,
	projectId: string
): Promise<Base | null> {
	if (context.chatSessionId) {
		let query = context.client
			.from('chat_tool_executions')
			.select('id, result')
			.eq('id', basedOn)
			.eq('session_id', context.chatSessionId)
			.eq('tool_name', ARTIFACT_TOOL_NAME)
			.limit(1);
		if (context.signal) query = query.abortSignal(context.signal);
		const { data, error } = await query;
		if (error) throw new Error(`Could not load the earlier draft: ${error.message}`);
		const stored = findCardRecord((data ?? [])[0]?.result);
		const card = stored ? parseProposalCardEnvelope(stored) : null;
		if (stored && card?.kind === 'artifact') {
			const payload = card.client_action.payload as ArtifactProposalPayloadV1;
			const details = parseArtifactCardDetails(stored[ARTIFACT_CARD_DETAILS_FIELD], payload);
			if (!details || payload.project.id !== projectId) return null;
			const receipt = card.card_resolution?.receipt as
				| { artifact_id?: unknown; version?: unknown }
				| null
				| undefined;
			// Saved (and not undone): the draft IS a version of that artifact. Not saved: it
			// is still a draft of whatever it was drafted for.
			const wasSaved =
				card.card_resolution?.outcome === 'applied' &&
				card.card_undo?.outcome !== 'undone' &&
				typeof receipt?.artifact_id === 'string' &&
				typeof receipt.version === 'number';
			const savedId = wasSaved
				? (receipt!.artifact_id as string).toLowerCase()
				: payload.artifact_id;
			const savedVersion = wasSaved ? (receipt!.version as number) : payload.base_version;
			// Only while that artifact is still in the project; otherwise this is a new page.
			const live = savedId ? await loadSavedArtifact(context, savedId, projectId) : null;
			return {
				title: details.title,
				body: details.body,
				dataJson: details.data_json,
				dataSource: payload.data_source,
				artifactId: live && savedId ? savedId : null,
				version: live ? (savedVersion ?? live.version) : null,
				cardId: card.card_id
			};
		}
	}
	const saved = await loadSavedArtifact(context, basedOn, projectId);
	if (!saved) return null;
	return {
		title: saved.title,
		body: saved.body,
		dataJson: saved.dataJson,
		dataSource: saved.dataSource,
		artifactId: basedOn,
		version: saved.version,
		cardId: null
	};
}

type Written = { title: string; body: string; notes: string[] } | { problems: string[] };

function checked(title: string, body: string): Written {
	const lint = lintArtifactBody(body);
	return lint.blocking.length ? { problems: lint.blocking } : { title, body, notes: lint.notes };
}

/** A new page: one try, and one more with the problems spelled out. */
async function writeNew(
	writer: ArtifactWriterPortV1,
	input: { brief: string; data: Record<string, unknown> | null; signal?: AbortSignal },
	startedAt: number
): Promise<Written> {
	let problems: string[] = [];
	for (let attempt = 1; attempt <= 2; attempt++) {
		if (attempt > 1 && Date.now() - startedAt > WRITE_BUDGET_MS) break;
		const reply = await writer({
			systemPrompt: ARTIFACT_WRITER_RULES,
			userPrompt: artifactWriterUserMessage({
				brief: input.brief,
				data: input.data,
				...(problems.length ? { problems } : {})
			}),
			signal: input.signal
		});
		const page = extractArtifactPage(reply.text);
		if (!page.ok) {
			problems = page.problems;
			continue;
		}
		const result = checked(page.title, page.body);
		if (!('problems' in result)) return result;
		problems = result.problems;
	}
	return { problems };
}

/**
 * A change: small find-and-replace edits first (seconds), once more with what did not match,
 * then a full rewrite as the net.
 */
async function writeChange(
	writer: ArtifactWriterPortV1,
	input: {
		base: Base;
		request: string;
		data: Record<string, unknown> | null;
		signal?: AbortSignal;
	},
	startedAt: number
): Promise<Written> {
	let problems: string[] = [];
	for (let attempt = 1; attempt <= 2; attempt++) {
		if (attempt > 1 && Date.now() - startedAt > WRITE_BUDGET_MS) break;
		const reply = await writer({
			systemPrompt: ARTIFACT_EDITOR_RULES,
			userPrompt: artifactEditorUserMessage({
				request: input.request,
				body: input.base.body,
				data: input.data,
				...(problems.length ? { problems } : {})
			}),
			signal: input.signal
		});
		const edit = applyArtifactEdits(input.base.body, reply.text);
		if (!edit.ok) {
			problems = edit.problems;
			continue;
		}
		const result = checked(input.base.title, edit.body);
		if (!('problems' in result)) return result;
		problems = result.problems;
	}
	if (Date.now() - startedAt > WRITE_BUDGET_MS) return { problems };
	const reply = await writer({
		systemPrompt: ARTIFACT_WRITER_RULES,
		userPrompt: artifactRewriteUserMessage({
			request: input.request,
			body: input.base.body,
			data: input.data
		}),
		signal: input.signal
	});
	const page = extractArtifactPage(reply.text);
	if (!page.ok) return { problems: page.problems };
	return checked(page.title || input.base.title, page.body);
}

function parseData(dataJson: string): Record<string, unknown> | null {
	try {
		const parsed: unknown = JSON.parse(dataJson);
		return isRecord(parsed) && Object.keys(parsed).length ? parsed : null;
	} catch {
		return null;
	}
}

/**
 * Blocked (no card) when the project cannot be edited, the page to change is not found, the
 * writer is unavailable, or two tries did not give a usable page. Otherwise a card with the
 * draft, and the page text beside it.
 */
export async function draftArtifact(
	context: AgenticChatSharedReadContextV1,
	args: SharedDraftArtifactArgs
): Promise<ArtifactResult> {
	const proposal = context.proposal;
	if (!proposal || !UUID_PATTERN.test(proposal.toolExecutionId)) {
		throw new Error(`${ARTIFACT_TOOL_NAME} is only available where chat can show its card.`);
	}
	const projectArg = args?.project_id ?? context.focusProjectId ?? null;
	if (typeof projectArg !== 'string' || !UUID_PATTERN.test(projectArg)) {
		throw new Error('project_id is required here: the project the page is for.');
	}
	const projectId = projectArg.toLowerCase();
	const basedOnArg = typeof args?.based_on === 'string' ? args.based_on.trim() : '';
	if (basedOnArg && !UUID_PATTERN.test(basedOnArg)) {
		throw new Error('based_on must be the draft_id or artifact_id of an earlier page.');
	}
	const basedOn = basedOnArg ? basedOnArg.toLowerCase() : null;
	const brief = cleanText(args?.brief, ARTIFACT_REQUEST_MAX);
	const change = cleanText(args?.change, ARTIFACT_REQUEST_MAX);
	const titleArg = cleanText(args?.title, ARTIFACT_LIMITS.titleChars);
	if (basedOn && !change)
		throw new Error('change is required with based_on: say what to change.');
	if (!basedOn && (!titleArg || !brief)) {
		throw new Error(
			'A new page needs a title and a brief: what it is for, who reads it and what it shows.'
		);
	}
	const dataArg = args?.data ?? 'project';
	if (!(ARTIFACT_DATA_SOURCES as readonly string[]).includes(dataArg)) {
		throw new Error("data must be 'project' or 'none'.");
	}

	if (!context.artifactWriter) {
		return blocked(
			'writer_unavailable',
			'Pages cannot be written right now. Tell the user in plain words; do not try another tool.'
		);
	}
	if (!(await canWrite(context, projectId))) {
		return blocked(
			'project_not_writable',
			'The user can’t add to this project, so a page could not be saved there. Tell the user in plain words. Nothing was written.'
		);
	}
	let projectQuery = context.client
		.from('onto_projects')
		.select('id, name, archived_at, deleted_at, merged_into_project_id')
		.eq('id', projectId)
		.limit(1);
	if (context.signal) projectQuery = projectQuery.abortSignal(context.signal);
	const projectRead = await projectQuery;
	if (projectRead.error)
		throw new Error(`Could not load the project: ${projectRead.error.message}`);
	const project = (projectRead.data ?? [])[0];
	if (!project || project.deleted_at || project.archived_at || project.merged_into_project_id) {
		return blocked(
			'project_unavailable',
			'That project is archived or gone, so a page cannot be saved there. Nothing was written.'
		);
	}

	const startedAt = Date.now();
	let base: Base | null = null;
	let dataJson: string;
	let dataSource: ArtifactDataSource;
	if (basedOn) {
		base = await loadBase(context, basedOn, projectId);
		if (!base) {
			return blocked(
				'base_not_found',
				'That page was not found in this chat or this project. Use the draft_id or artifact_id from the earlier draft_artifact result. Nothing was written.'
			);
		}
		dataJson = base.dataJson;
		dataSource = base.dataSource;
	} else if (dataArg === 'project') {
		dataJson = JSON.stringify(await buildArtifactProjectData(context, projectId));
		dataSource = 'project';
	} else {
		dataJson = '{}';
		dataSource = 'none';
	}
	const data = parseData(dataJson);

	const written = base
		? await writeChange(
				context.artifactWriter,
				{ base, request: change, data, signal: context.signal },
				startedAt
			)
		: await writeNew(
				context.artifactWriter,
				{ brief, data, signal: context.signal },
				startedAt
			);
	if ('problems' in written) {
		return blocked(
			'page_not_usable',
			`The page writer did not produce a usable page (${written.problems.slice(0, 3).join(' ')}). Tell the user it did not work this time and offer to try again${base ? ' or to describe the change differently' : ''}. Nothing was written.`
		);
	}
	if (base && written.body === base.body) {
		return buildProposalCardNonCardResultV1({
			kind: 'artifact',
			status: 'no_change',
			reasonCode: 'page_unchanged',
			message:
				'The change left the page exactly as it was. Ask the user what should be different. Nothing was written.'
		});
	}

	const title = (
		base ? titleArg || written.title || base.title : titleArg || written.title
	).slice(0, ARTIFACT_LIMITS.titleChars);
	const writtenAt = proposal.now?.() ?? new Date();
	const cardId = proposal.toolExecutionId.toLowerCase();
	const revision = Boolean(base?.artifactId && base.version);
	const sections = outlineArtifactBody(written.body);
	const payload: ArtifactProposalPayloadV1 = {
		version: 1,
		project: { id: projectId, name: project.name },
		title,
		mode: revision ? 'revision' : 'new',
		draft_id: cardId,
		artifact_id: revision ? base!.artifactId : null,
		base_version: revision ? base!.version : null,
		base_card_id: base?.cardId ?? null,
		request: base ? change : brief,
		data_source: dataSource,
		body_hash: artifactTextHash(written.body),
		data_hash: artifactTextHash(dataJson),
		body_chars: written.body.length,
		sections,
		notes: written.notes,
		written_at: writtenAt.toISOString()
	};
	const details: ArtifactCardDetailsV1 = {
		version: 1,
		title,
		body: written.body,
		data_json: dataJson
	};
	const envelope = buildProposalCardEnvelopeV1({
		kind: 'artifact',
		cardId,
		sessionId: proposal.sessionId,
		proposedAt: writtenAt,
		payload,
		message: `The artifact “${title}” is ready on a card (${sections.length} sections) and the user can see it now. It is a draft: ${
			revision
				? `saving it makes version ${(base!.version ?? 0) + 1} of the artifact`
				: 'it is not in the project until the user clicks Save to project'
		}. Say in one short sentence what it shows and that they can ask for changes. Do not describe it section by section and do not write HTML in your reply. To change it later, call draft_artifact with based_on "${cardId}".`
	});
	return { ...envelope, [ARTIFACT_CARD_DETAILS_FIELD]: details };
}
