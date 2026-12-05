// apps/worker/src/workers/chat/checkpoint/checkpointCapture.ts
//
// Chat checkpoint capture (tasker/95). Runs after chat turns, never inside one:
// a scheduler sweep enqueues it once a session crosses a size or turn
// threshold or goes idle. Each run reads only the messages after the session's
// watermark, so each message is captured once.
//
// Three outputs per checkpoint:
// - Thinking log: the user's own words, near-verbatim, dated, newest first.
//   It applies automatically because it is the user's own content.
// - START HERE: the model rewrites the doc's real sections. Code applies the
//   additions and the Current state snapshot now; removed or reworded lines
//   wait in one reviewable proposal per project. Managed fences, unique
//   headings, valid links and code-owned decision dates are enforced here.
//   Current state and Decisions change only on cited evidence.
// - Knowledge (tasker 164): important facts about named people and orgs go to the user's
//   private knowledge graph (knowledgeCapture.ts). It is user-level, so it also runs for chats
//   with no project (global, Workspace), and it runs last so a retry never repeats it.
//
// A run that fails after the thinking log is saved is retried over the same
// messages (the watermark moves only at the end), so the log write recognises
// the entry its earlier attempt wrote and does not add it twice.
//
// Shared projects (CheckpointAudience): chats are private per person; a shared project's
// documents are not. With teammates on the project there is no thinking log entry for
// anyone, and START HERE is fed only by the owner's chats. A teammate's chat writes nothing
// to the documents and costs no document model calls. Knowledge is private, so it still runs.
//
// Turns that worked somewhere else (2026-12-05): a project chat can read and act in other
// projects without moving there. A turn whose tool calls touched only other projects' records
// is not filed under this project: its messages are left out of both document prompts. This is
// decided from what the tool calls touched, never from the words. The watermark still moves
// past those messages, and they are filed nowhere else yet.
import {
	START_HERE_AUTHORED_SECTION_NAMES,
	START_HERE_SECTION_MAX_CHARS,
	type StartHereSectionBody,
	applyStartHereSectionBodies,
	checkStartHereCaptureInvariants,
	joinStartHereSectionBlocks,
	planStartHereCheckpointRewrites,
	readStartHereDocumentSections,
	splitStartHereSectionBlocks,
	standardStartHereSectionName,
	stripStartHereManagedRegions,
	stripStartHereScaffolding
} from '@buildos/shared-agent-ops/ontology/start-here';
import { resolveEntityReferences } from '@buildos/shared-agent-ops/utils/entity-reference-parser';
import {
	type PromptEntity,
	type PromptMessage,
	type PromptSavedChange,
	type PromptSection,
	SAVED_CHANGE_PROMPT_LIMIT,
	START_HERE_SYNTHESIS_SYSTEM_PROMPT,
	THINKING_LOG_SYSTEM_PROMPT,
	applySectionEdit,
	buildStartHereSynthesisPrompt,
	buildThinkingLogPrompt,
	normalizeSynthesisReply,
	normalizeThinkingLogReply,
	restatedAdditions,
	savedChangeId
} from './capturePrompts';
import {
	buildThinkingLogDocument,
	buildThinkingLogEntry,
	faithfulPassage,
	passageFidelity,
	prependThinkingLogEntry
} from '@buildos/shared-agent-ops/ontology/thinking-log';
import type { ChatKnowledgeReceipt } from './knowledgeCapture';
import { attributesFromReceipts } from './globalAttribution';

export type CheckpointTrigger = 'threshold' | 'idle' | 'close' | 'backfill' | 'manual';

export type CheckpointSession = {
	id: string;
	userId: string;
	projectId: string | null;
	title: string | null;
	/**
	 * The chat's kind (`chat_sessions.context_type`). Only Everything chats are attributed to
	 * a project from their turns' receipts (globalAttribution.ts); absent means the caller
	 * predates the field.
	 */
	contextType?: string | null;
};

export type CheckpointDocument = { id: string; content: string; updatedAt: string | null };

/**
 * Who else can read what capture writes into this project's documents.
 * - solo: nobody else is on the project. Thinking log and START HERE as always.
 * - shared_owner: the project has teammates and this is its owner's chat. START HERE only.
 * - shared_teammate: the project has teammates and this is a teammate's chat. Nothing is
 *   written to the documents.
 */
export type CheckpointAudience = 'solo' | 'shared_owner' | 'shared_teammate';

export type CheckpointProject = {
	audience: 'solo' | 'shared_owner';
	name: string | null;
	createdAt: string | null;
	timezone: string;
	startHere: CheckpointDocument;
	thinkingLog: CheckpointDocument | null;
	entities: PromptEntity[];
};

/** A teammate's chat in a shared project: the documents are not loaded and not written. */
export type CheckpointProjectSkip = { audience: 'shared_teammate' };

/**
 * Who is on the project could not be read. Nothing is written and nothing is recorded, so the
 * next sweep tries the same messages again.
 */
export type CheckpointProjectUnknown = { audience: 'unknown' };

/**
 * What one turn of the chat touched, read off its stored tool calls (never off its words).
 */
export type CheckpointTurnProjects = {
	userMessageId: string;
	/** The reply the turn stored, when the turn names one. */
	assistantMessageId: string | null;
	/**
	 * The projects of the records the turn's tool calls read or changed. Empty when the turn
	 * touched no record.
	 */
	projectIds: string[];
};

export type PendingStartHereReview = {
	/** Unreviewed START HERE proposals for the project; all are replaced by a new one. */
	runIds: string[];
	/** The newest proposal's content when it still applies to the current doc. */
	effectiveContent: string | null;
};

export type CheckpointRecord = {
	sessionId: string;
	userId: string;
	projectId: string | null;
	trigger: CheckpointTrigger;
	status: 'noop' | 'captured' | 'failed';
	throughMessageId: string;
	throughMessageAt: string;
	userMessageCount: number;
	/** New messages kept out of the documents because their turn worked only in other projects. */
	leftOutElsewhere: number;
	/** Who could read the project's documents when this ran; null when no project was loaded. */
	audience: CheckpointAudience | null;
	thinkingLog: { documentId: string; entry: string; passageCount: number } | null;
	startHere: {
		documentId: string;
		beforeContent: string;
		afterUpdatedAt: string | null;
		appliedSections: string[];
	} | null;
	review: { runId: string; sections: string[] } | null;
	/** What the knowledge output wrote (or why not); null when it did not run. */
	knowledge: ChatKnowledgeReceipt | null;
	skipped: Array<{ heading: string; reason: string }>;
	invariantViolations: string[];
	droppedLinks: number;
	/** Additions dropped because the model marked them as restating an existing line. */
	restatedAdditions: number;
	error: string | null;
};

export type CheckpointCapturePorts = {
	loadSession(params: { sessionId: string; userId: string }): Promise<CheckpointSession | null>;
	/**
	 * Messages after the session's watermark, and a few before it for context,
	 * oldest first, plus the project records the chat's tools saved over the new
	 * messages (write receipts).
	 */
	loadMessages(session: CheckpointSession): Promise<{
		newMessages: PromptMessage[];
		priorMessages: PromptMessage[];
		savedChanges: PromptSavedChange[];
	}>;
	/**
	 * Project chats only: what each turn behind these messages touched. A turn missing from the
	 * answer is kept, and so is every turn when this is absent or throws: a turn is left out
	 * only on positive evidence that it worked somewhere else.
	 */
	loadTurnProjects?(
		session: CheckpointSession & { projectId: string },
		messages: readonly PromptMessage[]
	): Promise<CheckpointTurnProjects[]>;
	/**
	 * The project and who can read its documents, or null when it is gone. Covers project
	 * chats and global chats attributed to a project alike.
	 */
	loadProject(
		session: CheckpointSession & { projectId: string }
	): Promise<CheckpointProject | CheckpointProjectSkip | CheckpointProjectUnknown | null>;
	loadPendingReview(
		session: CheckpointSession & { projectId: string },
		startHere: CheckpointDocument
	): Promise<PendingStartHereReview>;
	completeJson(params: {
		systemPrompt: string;
		userPrompt: string;
		userId: string;
		operation: 'thinking_log' | 'start_here_synthesis' | 'knowledge';
		/** The chat and project the call is for, so its cost log links to both. */
		sessionId?: string;
		projectId?: string;
	}): Promise<unknown>;
	saveThinkingLog(params: {
		session: CheckpointSession & { projectId: string };
		document: CheckpointDocument | null;
		content: string;
	}): Promise<CheckpointDocument>;
	saveStartHere(params: {
		session: CheckpointSession & { projectId: string };
		document: CheckpointDocument;
		content: string;
	}): Promise<CheckpointDocument>;
	stageStartHereReview(params: {
		session: CheckpointSession & { projectId: string };
		document: CheckpointDocument;
		content: string;
		rationale: string;
		supersedeRunIds: string[];
	}): Promise<string>;
	supersedeStartHereReviews(params: {
		session: CheckpointSession & { projectId: string };
		runIds: string[];
	}): Promise<void>;
	/**
	 * The knowledge output (knowledgeCapture.ts) over the same new messages. Absent or switched
	 * off: no knowledge output. Never throws; a failure is recorded in its receipt.
	 */
	captureKnowledge?(params: {
		session: CheckpointSession;
		newMessages: PromptMessage[];
		priorMessages: PromptMessage[];
		throughMessageId: string;
	}): Promise<ChatKnowledgeReceipt | null>;
	/** Persist the checkpoint and advance the session watermark to its last message. */
	finishCheckpoint(record: CheckpointRecord): Promise<void>;
	/**
	 * Global sessions only: the one project these user messages were clearly about, from the
	 * turns' Jev receipts (globalAttribution.ts), or null to skip as before.
	 */
	attributeProject?(
		session: CheckpointSession,
		userMessages: readonly PromptMessage[]
	): Promise<string | null>;
};

export type CheckpointOutcome =
	| { status: 'skipped'; reason: 'session_not_found' | 'nothing_new' | 'audience_unknown' }
	| { status: 'noop' | 'captured'; record: CheckpointRecord };

const CUSTOM_SECTION_PROMPT_MAX_CHARS = 4000;
const RECENT_LOG_ENTRY_HEADINGS = 5;

function civilParts(instant: Date, timezone: string) {
	const parts = new Intl.DateTimeFormat('en-CA', {
		timeZone: timezone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23'
	}).formatToParts(instant);
	const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
	return {
		date: `${get('year')}-${get('month')}-${get('day')}`,
		time: `${get('hour')}:${get('minute')}`
	};
}

function validInstant(value: string | null | undefined): Date | null {
	if (!value) return null;
	const instant = new Date(value);
	return Number.isFinite(instant.getTime()) ? instant : null;
}

/** "3:51 PM" in the user's timezone. */
function civilClock(instant: Date, timezone: string): string {
	return new Intl.DateTimeFormat('en-US', {
		timeZone: timezone,
		hour: 'numeric',
		minute: '2-digit'
	}).format(instant);
}

function headingKey(heading: string): string {
	return heading.replace(/\s+/g, ' ').trim().toLowerCase();
}

function comparable(value: string): string {
	return value.replace(/\s+/g, ' ').trim();
}

/** Preamble and title text outside the authored sections, shown read-only. */
function outsideSectionsText(content: string): string {
	const authored = stripStartHereManagedRegions(content);
	const firstSection = /^##[ \t]+/m.exec(authored);
	const preamble = firstSection ? authored.slice(0, firstSection.index) : authored;
	return stripStartHereScaffolding(preamble.replace(/^#\s+.*$/m, '')).trim();
}

/** How much of two entries' words must match for them to be the same entry (see below). */
const SAME_ENTRY_FIDELITY = 0.9;

/**
 * The entry an earlier attempt of this capture already wrote, verbatim from the log, or
 * null when the log holds none.
 *
 * The log keeps the user's words, not message ids, so the earlier entry is recognised by
 * what code stamped on it (the date in its heading and the time on its source line, both
 * taken from the last logged message) and by its text: the same passages, or nearly the
 * same, because the model's light cleanup can differ a little between attempts. "Nearly"
 * uses the bar a cleaned passage must clear against its own message, in both directions.
 * A miss only repeats an entry, and a false match only skips words the log already has.
 */
export function findLoggedThinkingEntry(params: {
	content: string;
	/** The entry about to be written (buildThinkingLogEntry). */
	entry: string;
	date: string;
	time: string;
}): string | null {
	const body = (entry: string) => entry.split('\n\n').slice(2).join('\n\n').trim();
	const wanted = body(params.entry);
	if (!wanted) return null;
	const log = params.content.replace(/\r\n?/g, '\n');
	const starts = [...log.matchAll(/^##[ \t]+/gm)].map((match) => match.index ?? 0);
	for (let index = 0; index < starts.length; index++) {
		const existing = log.slice(starts[index], starts[index + 1] ?? log.length).trim();
		const [heading = '', source = ''] = existing.split('\n\n');
		if (!heading.startsWith(`## ${params.date} · `)) continue;
		if (!source.trim().endsWith(`· ${params.time}_`)) continue;
		const logged = body(existing);
		if (!logged) continue;
		if (
			logged === wanted ||
			(passageFidelity(wanted, logged) >= SAME_ENTRY_FIDELITY &&
				passageFidelity(logged, wanted) >= SAME_ENTRY_FIDELITY)
		) {
			return existing;
		}
	}
	return null;
}

function recentLogHeadings(content: string | null | undefined): string[] {
	if (!content) return [];
	return [...content.matchAll(/^##[ \t]+(.+?)[ \t]*$/gm)]
		.slice(0, RECENT_LOG_ENTRY_HEADINGS)
		.map((match) => match[1] ?? '');
}

/**
 * The messages of every turn that worked only in other projects: the turn touched at least one
 * record, and none of the records it touched is in this project. A turn that touched nothing,
 * or touched this project at all, is not in the answer.
 *
 * A left-out turn takes its user message and its reply with it. The reply is the message the
 * turn names; when it names none, it is the assistant messages that follow the user message,
 * up to the next user message.
 */
export function messagesOfTurnsElsewhere(params: {
	projectId: string;
	/** The chat's messages in order, oldest first. */
	messages: readonly PromptMessage[];
	turns: readonly CheckpointTurnProjects[];
}): Set<string> {
	const home = params.projectId.toLowerCase();
	// A retried turn can have more than one row for the same user message: they count together.
	const byUserMessage = new Map<string, { projects: Set<string>; replies: Set<string> }>();
	for (const turn of params.turns) {
		const entry = byUserMessage.get(turn.userMessageId) ?? {
			projects: new Set<string>(),
			replies: new Set<string>()
		};
		for (const id of turn.projectIds) entry.projects.add(id.toLowerCase());
		if (turn.assistantMessageId) entry.replies.add(turn.assistantMessageId);
		byUserMessage.set(turn.userMessageId, entry);
	}
	const leftOut = new Set<string>();
	for (const [userMessageId, turn] of byUserMessage) {
		if (turn.projects.size === 0 || turn.projects.has(home)) continue;
		leftOut.add(userMessageId);
		if (turn.replies.size > 0) {
			for (const id of turn.replies) leftOut.add(id);
			continue;
		}
		const at = params.messages.findIndex((message) => message.id === userMessageId);
		for (let next = at + 1; at >= 0 && next < params.messages.length; next++) {
			const message = params.messages[next]!;
			if (message.role === 'user') break;
			leftOut.add(message.id);
		}
	}
	return leftOut;
}

/**
 * What a project chat's capture may file under its own project: the loaded messages without
 * the turns that worked only in other projects, and the saved changes without the records that
 * sit in another project. If what the turns touched cannot be read, every message is kept.
 */
async function filedUnderThisProject(
	ports: CheckpointCapturePorts,
	session: CheckpointSession & { projectId: string },
	loaded: {
		newMessages: PromptMessage[];
		priorMessages: PromptMessage[];
		savedChanges: PromptSavedChange[];
	}
): Promise<typeof loaded> {
	const home = session.projectId.toLowerCase();
	// A record saved into another project is not this project's news, whichever turn saved it.
	const savedChanges = loaded.savedChanges.filter(
		(change) => !change.projectId || change.projectId.toLowerCase() === home
	);
	let leftOut = new Set<string>();
	if (ports.loadTurnProjects) {
		const messages = [...loaded.priorMessages, ...loaded.newMessages];
		try {
			leftOut = messagesOfTurnsElsewhere({
				projectId: session.projectId,
				messages,
				turns: await ports.loadTurnProjects(session, messages)
			});
		} catch (error) {
			console.warn(
				`⚠️ Checkpoint capture could not read what the turns of chat ${session.id} touched; keeping every message:`,
				error instanceof Error ? error.message : error
			);
		}
	}
	const kept = (message: PromptMessage) => !leftOut.has(message.id);
	return {
		newMessages: loaded.newMessages.filter(kept),
		priorMessages: loaded.priorMessages.filter(kept),
		savedChanges
	};
}

export async function runChatCheckpointCapture(
	ports: CheckpointCapturePorts,
	input: { sessionId: string; userId: string; trigger: CheckpointTrigger; now?: Date }
): Promise<CheckpointOutcome> {
	const session = await ports.loadSession({ sessionId: input.sessionId, userId: input.userId });
	if (!session) return { status: 'skipped', reason: 'session_not_found' };
	const { newMessages, priorMessages, savedChanges } = await ports.loadMessages(session);
	const last = newMessages[newMessages.length - 1];
	if (!last) return { status: 'skipped', reason: 'nothing_new' };
	// A backfill replays an older chat: its log entry and decisions are dated to
	// when the user said it, and today's Current state snapshot is left alone
	// (an old chat cannot know the current state).
	const backfill = input.trigger === 'backfill';
	const now = (backfill ? validInstant(last.created_at) : null) ?? input.now ?? new Date();

	const userMessages = newMessages.filter(
		(message) => message.role === 'user' && message.content.trim().length > 0
	);
	const record: CheckpointRecord = {
		sessionId: session.id,
		userId: session.userId,
		projectId: session.projectId,
		trigger: input.trigger,
		status: 'noop',
		throughMessageId: last.id,
		throughMessageAt: last.created_at,
		userMessageCount: userMessages.length,
		leftOutElsewhere: 0,
		audience: null,
		thinkingLog: null,
		startHere: null,
		review: null,
		knowledge: null,
		skipped: [],
		invariantViolations: [],
		droppedLinks: 0,
		restatedAdditions: 0,
		error: null
	};
	// Knowledge runs for every session with new user words, project or not, just before the
	// checkpoint is saved: every earlier step that can fail (and be retried) is done by then.
	const finish = async () => {
		if (userMessages.length && ports.captureKnowledge) {
			record.knowledge = await ports.captureKnowledge({
				session,
				newMessages,
				priorMessages,
				throughMessageId: last.id
			});
			if (record.knowledge?.fact_ids.length) record.status = 'captured';
		}
		await ports.finishCheckpoint(record);
	};
	// A global chat feeds a project only when its new turns were clearly about that one project.
	// Calendar and daily brief chats carry the same receipts but are never attributed.
	const projectId =
		session.projectId ??
		(userMessages.length &&
		ports.attributeProject &&
		attributesFromReceipts(session.contextType)
			? await ports.attributeProject(session, userMessages)
			: null);
	record.projectId = projectId;
	if (userMessages.length === 0 || !projectId) {
		await finish();
		return { status: record.status === 'captured' ? 'captured' : 'noop', record };
	}
	const projectSession = { ...session, projectId };
	// A project chat files only the turns that worked here. An Everything chat has no project
	// of its own (its batch was attributed as a whole above), so nothing is left out of it.
	const filed = session.projectId
		? await filedUnderThisProject(ports, projectSession, {
				newMessages,
				priorMessages,
				savedChanges
			})
		: { newMessages, priorMessages, savedChanges };
	record.leftOutElsewhere = newMessages.length - filed.newMessages.length;
	const filedIds = new Set(filed.newMessages.map((message) => message.id));
	const filedUserMessages = userMessages.filter((message) => filedIds.has(message.id));
	if (filedUserMessages.length === 0) {
		// Every turn with user words worked somewhere else: nothing is filed here. No project
		// read, no document model call, no write. finish() still saves private knowledge (it
		// belongs to the person, not to a project) and moves the watermark past these
		// messages, the same way a teammate's chat is skipped below.
		await finish();
		return { status: record.status === 'captured' ? 'captured' : 'noop', record };
	}
	const project = await ports.loadProject(projectSession);
	if (!project) {
		// The project may be hard-deleted while its session still points at it; that id
		// would break the checkpoint row's foreign key and fail every retry.
		record.projectId = null;
		await finish();
		return { status: record.status === 'captured' ? 'captured' : 'noop', record };
	}
	if (project.audience === 'unknown') {
		// Who can read the project's documents could not be checked, so nothing is written and
		// no model is called. No checkpoint is saved and the watermark stays where it is: the
		// next sweep picks these messages up again, and the owner's words are not lost.
		return { status: 'skipped', reason: 'audience_unknown' };
	}
	record.audience = project.audience;
	if (project.audience === 'shared_teammate') {
		// Chats are private per person; a shared project's documents are not. A teammate's
		// chat is not copied into them: no model calls, no log entry, no START HERE change and
		// no review card. finish() still saves private knowledge and moves the watermark, so
		// the sweep does not pick these messages up again.
		await finish();
		return { status: record.status === 'captured' ? 'captured' : 'noop', record };
	}
	// With teammates on the project, the owner's words are not copied into the thinking log
	// either (teammates could read them), so that model call is not made at all.
	const logsThinking = project.audience === 'solo';

	const timezone = project.timezone;
	const today = civilParts(now, timezone).date;
	const createdAt = validInstant(project.createdAt);
	const stamp = (message: PromptMessage) => {
		const instant = validInstant(message.created_at);
		if (!instant) return null;
		const parts = civilParts(instant, timezone);
		return `${parts.date} ${parts.time}`;
	};

	const pending = await ports.loadPendingReview(projectSession, project.startHere);
	const current = project.startHere.content;
	const effective = pending.effectiveContent ?? current;
	const effectiveSections = readStartHereDocumentSections(effective);
	const lockedHeadings: string[] = [];
	let nextBlockId = 1;
	const promptSections: PromptSection[] = effectiveSections.map((section) => {
		const body = stripStartHereScaffolding(section.body);
		const maxChars = section.standard
			? START_HERE_SECTION_MAX_CHARS[section.standard]
			: CUSTOM_SECTION_PROMPT_MAX_CHARS;
		const editable =
			body.length <= maxChars && !(backfill && section.standard === 'Current state');
		if (!editable) lockedHeadings.push(section.heading);
		return {
			heading: section.heading,
			editable,
			blocks: splitStartHereSectionBlocks(body).map((markdown) => ({
				id: `b${nextBlockId++}`,
				markdown
			}))
		};
	});
	if (backfill) lockedHeadings.push('Current state');
	const missingStandardSections = START_HERE_AUTHORED_SECTION_NAMES.filter(
		(name) =>
			!(backfill && name === 'Current state') &&
			!effectiveSections.some((section) => section.standard === name)
	);

	const [logReply, synthesisReply] = await Promise.all([
		logsThinking
			? ports.completeJson({
					systemPrompt: THINKING_LOG_SYSTEM_PROMPT,
					userPrompt: buildThinkingLogPrompt({
						projectName: project.name,
						recentEntryHeadings: recentLogHeadings(project.thinkingLog?.content),
						newMessages: filed.newMessages,
						stamp
					}),
					userId: session.userId,
					operation: 'thinking_log',
					sessionId: session.id,
					projectId
				})
			: null,
		ports.completeJson({
			systemPrompt: START_HERE_SYNTHESIS_SYSTEM_PROMPT,
			userPrompt: buildStartHereSynthesisPrompt({
				projectName: project.name,
				today,
				projectCreated: createdAt ? civilParts(createdAt, timezone).date : null,
				sections: promptSections,
				missingStandardSections,
				outsideText: outsideSectionsText(effective),
				entities: project.entities,
				priorMessages: filed.priorMessages,
				newMessages: filed.newMessages,
				savedChanges: filed.savedChanges,
				stamp
			}),
			userId: session.userId,
			operation: 'start_here_synthesis',
			sessionId: session.id,
			projectId
		})
	]);

	// --- Thinking log -------------------------------------------------------
	const log = normalizeThinkingLogReply(logReply);
	const userById = new Map(filedUserMessages.map((message) => [message.id, message]));
	const passages = log.passages
		.map((passage) => ({ message: userById.get(passage.messageId), text: passage.text }))
		.filter(
			(passage): passage is { message: PromptMessage; text: string } =>
				passage.message !== undefined
		)
		.sort((left, right) => left.message.created_at.localeCompare(right.message.created_at))
		.map((passage) => ({
			message: passage.message,
			text: faithfulPassage(passage.text, passage.message.content)
		}));
	if (logsThinking && passages.length > 0) {
		const lastPassage = validInstant(passages[passages.length - 1]!.message.created_at) ?? now;
		const date = civilParts(lastPassage, timezone).date;
		const time = civilClock(lastPassage, timezone);
		const entry = buildThinkingLogEntry({
			date,
			time,
			topic: log.topic,
			chatTitle: session.title,
			passages: passages.map((passage) => passage.text)
		});
		// A retry after a failure further down reads these same messages again. The
		// entry its earlier attempt saved is kept as it is (and stays undoable).
		const alreadyLogged = project.thinkingLog
			? findLoggedThinkingEntry({ content: project.thinkingLog.content, entry, date, time })
			: null;
		if (alreadyLogged && project.thinkingLog) {
			record.thinkingLog = {
				documentId: project.thinkingLog.id,
				entry: alreadyLogged,
				passageCount: passages.length
			};
		} else {
			const content = project.thinkingLog
				? prependThinkingLogEntry(project.thinkingLog.content, entry)
				: buildThinkingLogDocument(project.name, entry);
			const saved = await ports.saveThinkingLog({
				session: projectSession,
				document: project.thinkingLog,
				content
			});
			record.thinkingLog = { documentId: saved.id, entry, passageCount: passages.length };
		}
	}

	// --- START HERE -----------------------------------------------------------
	const synthesis = normalizeSynthesisReply(synthesisReply);
	// Tasker 96 Finding 10: Current state changes only on cited evidence, a user
	// message from this stretch of the chat or a saved change. Assistant
	// messages carry no ids in the prompt, so a status read the assistant gave
	// ("Blueprint: not started") cannot be cited as news.
	//
	// Decisions are a permanent record that saves without review, so they need the
	// user's own word: a cited user message. A saved change shows work was done, not
	// that the user decided something, and an assistant suggestion is not a decision.
	const userMessageIds = new Set(filedUserMessages.map((message) => message.id));
	const citable = new Set([
		...userMessageIds,
		...filed.savedChanges
			.slice(0, SAVED_CHANGE_PROMPT_LIMIT)
			.map((_, index) => savedChangeId(index))
	]);
	const evidenceSkips: Array<{ heading: string; reason: string }> = [];
	synthesis.edits = synthesis.edits.filter((edit) => {
		const section = standardStartHereSectionName(edit.heading);
		const accepted =
			section === 'Current state' ? citable : section === 'Decisions' ? userMessageIds : null;
		if (!accepted || edit.evidence.some((id) => accepted.has(id))) return true;
		evidenceSkips.push({ heading: edit.heading, reason: 'no_evidence' });
		return false;
	});
	const knownEntities = new Set(project.entities.map((entity) => `${entity.type}:${entity.id}`));
	knownEntities.add(`project:${projectId}`);
	const isKnown = (type: string, id: string) => knownEntities.has(`${type}:${id}`);
	const sectionsByKey = new Map(
		promptSections.map((section) => [headingKey(section.heading), section])
	);
	const documentIds = new Set(
		promptSections.flatMap((section) => section.blocks.map((block) => block.id))
	);
	const rewrites: StartHereSectionBody[] = synthesis.edits.map((edit) => {
		record.restatedAdditions += restatedAdditions(edit, documentIds);
		const blocks = applySectionEdit(
			sectionsByKey.get(headingKey(edit.heading))?.blocks ?? [],
			edit,
			documentIds
		).map((markdown) => {
			const resolved = resolveEntityReferences(markdown, isKnown);
			record.droppedLinks += resolved.dropped.length;
			return resolved.markdown;
		});
		return { heading: edit.heading, markdown: joinStartHereSectionBlocks(blocks) };
	});
	// The model edited the doc as it would read with any pending proposal
	// approved. Plan that desired doc against the REAL doc: every addition lands
	// now (including a pending proposal's), and only removed or reworded lines
	// wait for review.
	const desired = applyStartHereSectionBodies(effective, rewrites);
	const currentBodies = new Map(
		readStartHereDocumentSections(current).map((section) => [
			headingKey(section.heading),
			section.body
		])
	);
	const plan = planStartHereCheckpointRewrites({
		content: current,
		rewrites: readStartHereDocumentSections(desired)
			.filter(
				(section) =>
					comparable(
						stripStartHereScaffolding(
							currentBodies.get(headingKey(section.heading)) ?? ''
						)
					) !== comparable(stripStartHereScaffolding(section.body))
			)
			.map((section) => ({ heading: section.heading, markdown: section.body })),
		today,
		lockedHeadings
	});
	record.skipped = [...evidenceSkips, ...plan.skipped];

	const autoBodies: StartHereSectionBody[] = plan.plans.flatMap((section) =>
		section.autoMarkdown === null
			? []
			: [{ heading: section.heading, markdown: section.autoMarkdown }]
	);
	let startHereDoc = project.startHere;
	let afterAuto = current;
	if (autoBodies.length > 0) {
		const next = applyStartHereSectionBodies(current, autoBodies);
		const violations = checkStartHereCaptureInvariants(current, next);
		record.invariantViolations.push(...violations);
		if (violations.length === 0 && next !== current) {
			startHereDoc = await ports.saveStartHere({
				session: projectSession,
				document: project.startHere,
				content: next
			});
			afterAuto = next;
			record.startHere = {
				documentId: project.startHere.id,
				beforeContent: current,
				afterUpdatedAt: startHereDoc.updatedAt,
				appliedSections: autoBodies.map((body) => body.heading)
			};
		}
	}

	// Reviewed part: one proposal per project, written onto the real doc so the
	// managed fences keep their current bytes. It replaces any older proposal,
	// whose remaining changes it carries.
	const reviewSections = plan.plans.filter((section) => section.reviewMarkdown !== null);
	const reviewContent = applyStartHereSectionBodies(
		afterAuto,
		reviewSections.map((section) => ({
			heading: section.heading,
			markdown: section.reviewMarkdown!
		}))
	);
	const reviewViolations = checkStartHereCaptureInvariants(afterAuto, reviewContent);
	record.invariantViolations.push(...reviewViolations);
	if (reviewViolations.length === 0 && comparable(reviewContent) !== comparable(afterAuto)) {
		const rationaleByHeading = new Map(
			synthesis.edits.map((edit) => [headingKey(edit.heading), edit.rationale])
		);
		const rationale = [
			...reviewSections.map(
				(section) =>
					`${section.heading}: ${rationaleByHeading.get(headingKey(section.heading)) ?? 'Carried from the earlier unreviewed proposal.'}`
			),
			pending.effectiveContent !== null
				? 'Includes the earlier unreviewed START HERE proposal, which this one replaces.'
				: null,
			synthesis.outsideNote ? `Outside the sections: ${synthesis.outsideNote}` : null
		]
			.filter((line): line is string => Boolean(line))
			.join('\n');
		const runId = await ports.stageStartHereReview({
			session: projectSession,
			document: { ...startHereDoc, content: afterAuto },
			content: reviewContent,
			rationale,
			supersedeRunIds: pending.runIds
		});
		record.review = { runId, sections: reviewSections.map((section) => section.heading) };
	} else if (afterAuto !== current && pending.runIds.length > 0) {
		// The doc changed under the older proposal and nothing is left to review.
		await ports.supersedeStartHereReviews({ session: projectSession, runIds: pending.runIds });
	}

	record.status = record.thinkingLog || record.startHere || record.review ? 'captured' : 'noop';
	await finish();
	return { status: record.status === 'captured' ? 'captured' : 'noop', record };
}
