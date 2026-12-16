// packages/shared-types/src/background-work.ts
//
// The catalog of everything BuildOS does in the background, classified once.
//
// Every kind of background work has one entry here, whatever starts it and wherever
// it runs. The worker, the "what is happening on this project" view and any future
// scheduler read the same entry, so a job is named, weighed and shown the same way
// everywhere. A new queue job type that is not listed here (or under
// RETIRED_JOB_TYPES) fails background-work.test.ts: classify it before it ships.
//
// The five questions each entry answers:
//   weight      how heavy is it?          agent work, a quick AI helper, or plumbing
//   triggers    what starts it?           a person, an edit, the clock, another job,
//                                         or a check the system set for itself
//   purpose     what is it for?           chat, review, research, cleanup, ...
//   writes      what does it leave?       changes, proposals for review, or nothing
//   visibility  should a person see it?   live while it runs, a "just happened" line,
//                                         or never
//
// An agent on someone's own machine, a scheduled agent or a recurring check is a new
// entry (or a new trigger on an existing one), not a new system. Scheduled jobs
// (2026-12-03) are the Background agent kind started by the clock ('schedule') or as a
// one-time check-back ('check_later'); outside agents are their own kind with
// runsOn 'outside'.

export type BackgroundWorkWeight =
	/** Real agent work: several steps, takes a while, changes or proposes changes. */
	| 'agent'
	/** One quick model call that fills something in. */
	| 'helper'
	/** No judgment: keeps search, calendars, notices and summaries in sync. */
	| 'plumbing';

export type BackgroundWorkTrigger =
	/** Someone asked: a message, a button, a hand-off from chat. */
	| 'person'
	/** A reaction to something changing: an edit, an upload, a new project. */
	| 'edit'
	/** The clock: nightly, hourly, or a schedule a person saved. */
	| 'schedule'
	/** Another job finished and this one follows it. */
	| 'follow_up'
	/**
	 * A check-back someone set to run once, later: "look at this again Friday". A
	 * one-time scheduled job (agent_operatives.schedule_frequency = 'once'), set from
	 * chat or the agent editor.
	 */
	| 'check_later';

export type BackgroundWorkPurpose =
	| 'chat'
	/** Hand-off work a person delegated. */
	| 'task'
	/** Judging the state of a project and proposing fixes. */
	| 'review'
	/** Looking things up, on the web or in documents. */
	| 'research'
	/** Tidying: merging, refiling, bringing stale things up to date. */
	| 'cleanup'
	/** Saving what was said or learned so it is there next time. */
	| 'memory'
	/** Reading something new that came in: a task, an image, a voice note. */
	| 'intake'
	| 'brief'
	/** Keeping copies in step: search, calendar, notices. */
	| 'sync';

export type BackgroundWorkWrites =
	/** Changes the project (or account) directly. */
	| 'direct'
	/** Leaves a proposal for a person to accept. */
	| 'proposes'
	| 'both'
	/** Nothing a person would notice. */
	| 'none';

export type BackgroundWorkVisibility =
	/** Shown while it runs, on the project's tile and in its header. */
	| 'live'
	/** Too quick to watch: one "just happened" line afterwards. */
	| 'trail'
	| 'hidden';

/**
 * Where the project a job works on can be found.
 *  - `metadata`: a key on the queue row's metadata (the first one present wins).
 *  - `chat_session`: metadata.sessionId is a chat; the chat's project.
 *  - `document`: metadata.documentId is a document; the document's project.
 *  - `consolidation_run`: metadata.runId is a document merge; its project.
 *  - `own_record`: the work has its own table with a project column, read directly.
 *  - `ai_usage_log`: not a queue job; each model call is logged with its project.
 *  - `none`: it belongs to a person, not a project.
 */
export type BackgroundWorkProjectSource =
	| { from: 'metadata'; keys: readonly string[] }
	| { from: 'chat_session' }
	| { from: 'document' }
	| { from: 'consolidation_run' }
	| { from: 'own_record'; table: string }
	| { from: 'ai_usage_log'; operation: string }
	| { from: 'none' };

export interface BackgroundWorkKind {
	/** Stable name for this kind of work. Never shown to people. */
	key: string;
	/** Queue job types that carry it. Empty when it is not a queue job (a sweep). */
	jobTypes: readonly string[];
	/** What a person would call it. */
	name: string;
	/** One line while it runs: "Reviewing this project". */
	doing: string;
	/** One line after it ran once: "Reviewed this project". */
	did: string;
	/** After it ran `count` times in a short window; defaults to `did`. */
	didMany?: (count: number) => string;
	weight: BackgroundWorkWeight;
	/** Everything that can start it, most common first. */
	triggers: readonly BackgroundWorkTrigger[];
	purpose: BackgroundWorkPurpose;
	writes: BackgroundWorkWrites;
	visibility: BackgroundWorkVisibility;
	/** Calls a language model (embeddings and speech do not count as judgment). */
	usesAi: boolean;
	scope: 'project' | 'person';
	project: BackgroundWorkProjectSource;
	/**
	 * Where the work runs: on BuildOS's own servers (the default), or on an outside
	 * agent such as Claude Code on someone's machine that works through the BuildOS
	 * connector. A job an outside agent picks up later is the same kind with this set.
	 */
	runsOn?: 'buildos' | 'outside';
}

/** Where a kind of work runs; BuildOS unless the kind says otherwise. */
export function backgroundWorkRunsOn(kind: BackgroundWorkKind): 'buildos' | 'outside' {
	return kind.runsOn ?? 'buildos';
}

const META_PROJECT = { from: 'metadata', keys: ['projectId', 'project_id'] } as const;

export const BACKGROUND_WORK: readonly BackgroundWorkKind[] = [
	// ---------------------------------------------------------------- Agent work
	{
		key: 'chat_reply',
		jobTypes: ['agentic_chat_turn'],
		name: 'Chat reply',
		doing: 'Answering in chat',
		did: 'Answered in chat',
		weight: 'agent',
		triggers: ['person'],
		purpose: 'chat',
		writes: 'both',
		visibility: 'live',
		usesAi: true,
		scope: 'project',
		project: { from: 'own_record', table: 'chat_turn_runs' }
	},
	{
		key: 'background_agent',
		// Hand-offs from chat, the "start work" button, and scheduled jobs: saved agents
		// on a daily or weekly timer, or a one-time check-back (agent_operatives).
		jobTypes: ['agent_run'],
		name: 'Background agent',
		doing: 'Working on a task you handed off',
		did: 'Finished a task you handed off',
		weight: 'agent',
		triggers: ['person', 'schedule', 'check_later'],
		purpose: 'task',
		writes: 'both',
		visibility: 'live',
		usesAi: true,
		scope: 'project',
		project: { from: 'own_record', table: 'agent_runs' }
	},
	{
		key: 'project_review',
		// The Complete Project Audit rides the same job type (metadata.mode).
		jobTypes: ['buildos_project_loop'],
		name: 'Project Review',
		doing: 'Reviewing this project',
		did: 'Reviewed this project',
		weight: 'agent',
		triggers: ['schedule', 'edit', 'person'],
		purpose: 'review',
		writes: 'proposes',
		visibility: 'live',
		usesAi: true,
		scope: 'project',
		project: { from: 'own_record', table: 'project_loop_runs' }
	},
	{
		key: 'project_audit',
		jobTypes: [],
		name: 'Complete Project Audit',
		doing: 'Auditing this project',
		did: 'Audited this project',
		weight: 'agent',
		triggers: ['schedule', 'person'],
		purpose: 'review',
		writes: 'proposes',
		visibility: 'live',
		usesAi: true,
		scope: 'project',
		project: { from: 'own_record', table: 'project_audits' }
	},
	{
		key: 'outside_agent',
		// Not a queue job: an agent outside BuildOS (Claude Code, Codex) calling the
		// BuildOS connector. Read from its calls, one card per agent per project.
		jobTypes: [],
		name: 'Outside agent',
		doing: 'Working in this project from outside BuildOS',
		did: 'Worked in this project from outside BuildOS',
		weight: 'agent',
		triggers: ['person'],
		purpose: 'task',
		writes: 'both',
		visibility: 'live',
		usesAi: true,
		scope: 'project',
		project: { from: 'own_record', table: 'agent_call_tool_executions' },
		runsOn: 'outside'
	},
	{
		key: 'chat_memory',
		jobTypes: ['capture_chat_checkpoint'],
		name: 'Save the chat into project memory',
		doing: 'Saving a chat into project memory',
		did: 'Saved a chat into project memory',
		didMany: (count) => `Saved ${count} chats into project memory`,
		weight: 'agent',
		triggers: ['follow_up'],
		purpose: 'memory',
		writes: 'both',
		visibility: 'live',
		usesAi: true,
		scope: 'project',
		project: { from: 'chat_session' }
	},
	{
		key: 'out_of_date_check',
		jobTypes: ['freshness_radar_scan'],
		name: 'Out-of-date check',
		doing: 'Checking whether this project is out of date',
		did: 'Checked whether this project is out of date',
		weight: 'agent',
		triggers: ['follow_up'],
		purpose: 'cleanup',
		writes: 'both',
		visibility: 'live',
		usesAi: true,
		scope: 'project',
		project: { from: 'chat_session' }
	},
	{
		key: 'merge_documents',
		jobTypes: ['consolidation_run'],
		name: 'Merge overlapping documents',
		doing: 'Looking for documents to merge',
		did: 'Looked for documents to merge',
		weight: 'agent',
		triggers: ['person'],
		purpose: 'cleanup',
		writes: 'proposes',
		visibility: 'live',
		usesAi: true,
		scope: 'project',
		project: { from: 'consolidation_run' }
	},
	{
		key: 'table_fill',
		jobTypes: ['table_ai_fill'],
		name: 'Fill a table column',
		doing: 'Filling a table column',
		did: 'Filled a table column',
		weight: 'agent',
		triggers: ['person'],
		purpose: 'research',
		writes: 'direct',
		visibility: 'live',
		usesAi: true,
		scope: 'project',
		project: { from: 'document' }
	},

	// ------------------------------------------------------------ Quick AI helpers
	{
		key: 'task_details',
		jobTypes: ['extract_task_entities'],
		name: 'Read people, dates and links out of a task',
		doing: 'Reading people, dates and links out of a task',
		did: 'Read a task for people, dates and links',
		didMany: (count) => `Read ${count} tasks for people, dates and links`,
		weight: 'helper',
		triggers: ['edit'],
		purpose: 'intake',
		writes: 'direct',
		visibility: 'trail',
		usesAi: true,
		scope: 'project',
		project: META_PROJECT
	},
	{
		key: 'chat_title',
		jobTypes: ['classify_chat_session'],
		name: 'Title the chat and update the next step',
		doing: 'Titling a chat and updating the next step',
		did: 'Titled a chat and updated the next step',
		didMany: (count) => `Titled ${count} chats and updated the next step`,
		weight: 'helper',
		triggers: ['follow_up'],
		purpose: 'memory',
		writes: 'direct',
		visibility: 'trail',
		usesAi: true,
		scope: 'project',
		project: { from: 'chat_session' }
	},
	{
		// Tasker 178. A saved text is private to the person whose chat it is, even in a
		// shared project, so this is never shown on a project.
		key: 'saved_text_label',
		jobTypes: ['label_chat_saved_text'],
		name: 'Name a long message saved for the chat',
		doing: 'Naming a long message saved for a chat',
		did: 'Named a long message saved for a chat',
		didMany: (count) => `Named ${count} long messages saved for chats`,
		weight: 'helper',
		triggers: ['follow_up'],
		purpose: 'memory',
		writes: 'direct',
		visibility: 'hidden',
		usesAi: true,
		scope: 'person',
		project: { from: 'none' }
	},
	{
		key: 'document_summary',
		// A sweep every five minutes, not a queue job.
		jobTypes: [],
		name: 'Summarize changed documents',
		doing: 'Summarizing a changed document',
		did: 'Summarized a changed document',
		didMany: (count) => `Summarized ${count} changed documents`,
		weight: 'helper',
		triggers: ['edit'],
		purpose: 'memory',
		writes: 'direct',
		visibility: 'trail',
		usesAi: true,
		scope: 'project',
		project: { from: 'ai_usage_log', operation: 'document_digest' }
	},
	{
		key: 'tile_emoji',
		jobTypes: ['pick_project_emoji'],
		name: 'Pick the tile emoji',
		doing: 'Picking the tile emoji',
		did: 'Picked the tile emoji',
		weight: 'helper',
		triggers: ['edit'],
		purpose: 'intake',
		writes: 'direct',
		visibility: 'trail',
		usesAi: true,
		scope: 'project',
		project: META_PROJECT
	},
	{
		key: 'workspace_homes',
		jobTypes: ['workspace_suggest'],
		name: 'Suggest where loose notes belong',
		doing: 'Working out where loose notes belong',
		did: 'Suggested where loose notes belong',
		weight: 'helper',
		triggers: ['edit', 'person'],
		purpose: 'cleanup',
		writes: 'proposes',
		visibility: 'trail',
		usesAi: true,
		scope: 'project',
		project: { from: 'metadata', keys: ['workspaceProjectId'] }
	},
	{
		key: 'link_filer',
		jobTypes: ['link_filer'],
		name: 'File new work where it belongs',
		doing: 'Filing new work where it belongs',
		did: 'Filed new work where it belongs',
		weight: 'helper',
		triggers: ['edit'],
		purpose: 'cleanup',
		writes: 'direct',
		visibility: 'trail',
		usesAi: true,
		scope: 'project',
		project: { from: 'metadata', keys: ['projectId'] }
	},
	{
		key: 'image_text',
		jobTypes: ['extract_onto_asset_ocr'],
		name: 'Read the text in an uploaded image',
		doing: 'Reading the text in an uploaded image',
		did: 'Read the text in an uploaded image',
		didMany: (count) => `Read the text in ${count} uploaded images`,
		weight: 'helper',
		triggers: ['edit'],
		purpose: 'intake',
		writes: 'direct',
		visibility: 'trail',
		usesAi: true,
		scope: 'project',
		project: META_PROJECT
	},

	// -------------------------------------------------------------------- Plumbing
	{
		key: 'search_index',
		jobTypes: ['embed_onto_entity'],
		name: 'Update search',
		doing: 'Updating search',
		did: 'Updated search',
		weight: 'plumbing',
		triggers: ['edit'],
		purpose: 'sync',
		writes: 'none',
		visibility: 'hidden',
		usesAi: false,
		scope: 'project',
		project: META_PROJECT
	},
	{
		key: 'name_tags',
		jobTypes: ['knowledge_doc_mentions'],
		name: 'Tag names in a document',
		doing: 'Tagging names in a document',
		did: 'Tagged names in a document',
		weight: 'plumbing',
		triggers: ['follow_up'],
		purpose: 'sync',
		writes: 'direct',
		visibility: 'hidden',
		usesAi: false,
		scope: 'project',
		project: { from: 'document' }
	},
	{
		key: 'start_here',
		jobTypes: ['build_project_context_snapshot'],
		name: 'Rebuild START HERE',
		doing: 'Rebuilding START HERE',
		did: 'Rebuilt START HERE',
		weight: 'plumbing',
		triggers: ['follow_up', 'edit'],
		purpose: 'memory',
		writes: 'direct',
		visibility: 'hidden',
		usesAi: false,
		scope: 'project',
		project: META_PROJECT
	},
	{
		key: 'activity_notice',
		jobTypes: ['project_activity_batch_flush'],
		name: 'Send teammates an activity notice',
		doing: 'Sending teammates an activity notice',
		did: 'Sent teammates an activity notice',
		weight: 'plumbing',
		triggers: ['edit'],
		purpose: 'sync',
		writes: 'none',
		visibility: 'hidden',
		usesAi: false,
		scope: 'project',
		project: META_PROJECT
	},
	{
		key: 'calendar_copy',
		jobTypes: ['sync_calendar'],
		name: 'Copy events to Google Calendar',
		doing: 'Copying events to Google Calendar',
		did: 'Copied events to Google Calendar',
		weight: 'plumbing',
		triggers: ['edit'],
		purpose: 'sync',
		writes: 'none',
		visibility: 'hidden',
		usesAi: false,
		scope: 'project',
		project: META_PROJECT
	},

	// ------------------------------------------- Belongs to a person, not a project
	{
		key: 'daily_brief',
		jobTypes: ['generate_daily_brief', 'run_cycle'],
		name: 'Daily brief',
		doing: 'Writing your daily brief',
		did: 'Wrote your daily brief',
		weight: 'agent',
		triggers: ['schedule', 'person'],
		purpose: 'brief',
		writes: 'direct',
		visibility: 'live',
		usesAi: true,
		scope: 'person',
		project: { from: 'none' }
	},
	{
		key: 'brief_audio',
		jobTypes: ['generate_brief_audio'],
		name: 'Read the brief aloud',
		doing: 'Recording your brief',
		did: 'Recorded your brief',
		weight: 'helper',
		triggers: ['follow_up'],
		purpose: 'brief',
		writes: 'direct',
		visibility: 'hidden',
		usesAi: true,
		scope: 'person',
		project: { from: 'none' }
	},
	{
		key: 'voice_note',
		jobTypes: ['transcribe_voice_note'],
		name: 'Turn a voice note into text',
		doing: 'Turning a voice note into text',
		did: 'Turned a voice note into text',
		weight: 'helper',
		triggers: ['person'],
		purpose: 'intake',
		writes: 'direct',
		visibility: 'hidden',
		usesAi: true,
		scope: 'person',
		project: { from: 'none' }
	},
	{
		key: 'people_research',
		jobTypes: ['knowledge_enrich', 'knowledge_locate'],
		name: 'Research a person or company',
		doing: 'Researching a person or company',
		did: 'Researched a person or company',
		weight: 'agent',
		triggers: ['person'],
		purpose: 'research',
		writes: 'both',
		visibility: 'live',
		usesAi: true,
		scope: 'person',
		project: { from: 'none' }
	},
	{
		key: 'library',
		jobTypes: ['libri_ingest', 'libri_research', 'libri_maintenance'],
		name: 'Book library work',
		doing: 'Working in the book library',
		did: 'Worked in the book library',
		weight: 'agent',
		triggers: ['person', 'schedule'],
		purpose: 'research',
		writes: 'direct',
		visibility: 'hidden',
		usesAi: true,
		scope: 'person',
		project: { from: 'none' }
	},
	{
		key: 'messages',
		jobTypes: ['send_notification', 'send_sms', 'schedule_daily_sms'],
		name: 'Send notifications and texts',
		doing: 'Sending a notification',
		did: 'Sent a notification',
		weight: 'plumbing',
		triggers: ['follow_up', 'schedule'],
		purpose: 'sync',
		writes: 'none',
		visibility: 'hidden',
		usesAi: false,
		scope: 'person',
		project: { from: 'none' }
	},
	{
		key: 'data_export',
		jobTypes: ['user_data_export'],
		name: 'Build a "download my data" file',
		doing: 'Building your data download',
		did: 'Built your data download',
		weight: 'plumbing',
		triggers: ['person'],
		purpose: 'sync',
		writes: 'none',
		visibility: 'hidden',
		usesAi: false,
		scope: 'person',
		project: { from: 'none' }
	}
];

/**
 * Queue job types that still exist in the database's list but have no code behind
 * them. Listed so the test can tell "retired" from "someone forgot to classify it".
 */
export const RETIRED_JOB_TYPES: readonly string[] = [
	'generate_phases',
	'process_brain_dump',
	'send_email',
	'update_recurring_tasks',
	'cleanup_old_data',
	'onboarding_analysis',
	'other',
	'generate_brief_email',
	'process_onto_braindump',
	'buildos_homework',
	'buildos_tree_agent',
	'generate_project_icon',
	'admin_question_tree',
	'about_you_refresh',
	'libri_derive'
];

const KIND_BY_JOB_TYPE: ReadonlyMap<string, BackgroundWorkKind> = new Map(
	BACKGROUND_WORK.flatMap((kind) => kind.jobTypes.map((jobType) => [jobType, kind] as const))
);
const KIND_BY_KEY: ReadonlyMap<string, BackgroundWorkKind> = new Map(
	BACKGROUND_WORK.map((kind) => [kind.key, kind] as const)
);

export function backgroundWorkForJobType(jobType: string): BackgroundWorkKind | undefined {
	return KIND_BY_JOB_TYPE.get(jobType);
}

export function backgroundWorkByKey(key: string): BackgroundWorkKind | undefined {
	return KIND_BY_KEY.get(key);
}

/** The "just happened" line for `count` runs of one kind. */
export function backgroundWorkDid(kind: BackgroundWorkKind, count: number): string {
	return count > 1 && kind.didMany ? kind.didMany(count) : kind.did;
}

/** The project id a queue row carries in its own metadata, when the kind keeps it there. */
export function projectIdFromJobMetadata(
	kind: BackgroundWorkKind,
	metadata: unknown
): string | null {
	if (kind.project.from !== 'metadata') return null;
	if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
	const record = metadata as Record<string, unknown>;
	for (const key of kind.project.keys) {
		const value = record[key];
		if (typeof value === 'string' && value.trim()) return value.trim();
	}
	return null;
}
