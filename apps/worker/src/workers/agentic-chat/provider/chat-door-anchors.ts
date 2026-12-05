// apps/worker/src/workers/agentic-chat/provider/chat-door-anchors.ts
//
// Door anchors (tasker 176, 2026-12-05). A chat opened from a calendar event or from the daily
// brief has no project of its own, so it runs the Everything finder (chat-workspace-finder.ts).
// What it was opened on still says where to look first:
//   - a calendar event: the event's project, and the task the event belongs to;
//   - the daily brief: the projects the brief covers.
//
// Everything here is read from the turn's structured context data (the loader's
// `calendar_view.opened_event`, `frame.owner_task` and `project_briefs` /
// `mentioned_entities`), never from prompt or message text. Older prepared turns do not carry
// these fields: a missing or malformed one simply yields no anchor.
//
// Authority. The turn input is not trusted for access. An anchor only points the finder:
//   - a project id is used only when it is among the projects the finder's own access-checked
//     card load returned (findWorkspaceContext drops every other id);
//   - a record is read scoped to its project, and only once that project is being looked
//     inside, so an id that sits anywhere else loads nothing.
import {
	type ContextFinderProjectV1,
	type ContextFinderReadClient,
	loadContextFinderProject,
	loadContextFinderRecordsById
} from '@buildos/agentic-chat-runtime/context-finder';

/** Chat kinds that are opened on something other than a project (their "door"). */
export const DOOR_CONTEXT_TYPES: ReadonlySet<string> = new Set(['calendar', 'daily_brief']);

/**
 * Most projects a door hands the finder, and most the finder keeps from the previous turn
 * (`loadPreviousFocus`): the two share one list, so they share one limit.
 */
export const CHAT_FOCUS_PROJECTS_MAX = 3;

export type ChatDoorRecord = { kind: 'task'; id: string; project_id: string };

export type ChatDoorAnchors = {
	/** Projects to look inside, in the door's own order. */
	projectIds: readonly string[];
	/** Records that are always among the ones ranked when their project is looked inside. */
	records: readonly ChatDoorRecord[];
};

// A structured format check (ids only), not a reading of language.
const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function record(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function uuid(value: unknown): string | null {
	return typeof value === 'string' && UUID_TEXT.test(value.trim())
		? value.trim().toLowerCase()
		: null;
}

function calendarAnchors(data: Record<string, unknown>): ChatDoorAnchors | null {
	const opened = record(record(data.calendar_view)?.opened_event);
	const projectId = uuid(opened?.project_id);
	if (!projectId) return null;
	// The task the event was made for. The loader's frame names it only when it is live and in
	// the event's own project; the event's own owner fields are read when the frame is absent.
	const frameTask = record(record(data.frame)?.owner_task);
	const taskId =
		(frameTask?.kind === 'task' ? uuid(frameTask.id) : null) ??
		(opened?.owner_entity_type === 'task' ? uuid(opened.owner_entity_id) : null);
	return {
		projectIds: [projectId],
		records: taskId ? [{ kind: 'task', id: taskId, project_id: projectId }] : []
	};
}

function dailyBriefAnchors(data: Record<string, unknown>): ChatDoorAnchors | null {
	const projectIds: string[] = [];
	const add = (value: unknown) => {
		const id = uuid(record(value)?.project_id);
		if (id && !projectIds.includes(id)) projectIds.push(id);
	};
	// The brief's own parts first (one per project, in the brief's order), then the projects
	// of the items it mentions. The items themselves are not anchors: the finder ranks them
	// like any other record once it looks inside their project.
	for (const key of ['project_briefs', 'mentioned_entities'] as const) {
		const rows = data[key];
		if (Array.isArray(rows)) for (const row of rows) add(row);
	}
	return projectIds.length
		? { projectIds: projectIds.slice(0, CHAT_FOCUS_PROJECTS_MAX), records: [] }
		: null;
}

/**
 * What the chat was opened on, from the admitted context the server loaded. Null for every
 * other chat kind and whenever the data is not there, so those turns are unchanged.
 */
export function doorAnchorsFromContextPayload(
	contextType: unknown,
	contextPayload: unknown
): ChatDoorAnchors | null {
	if (typeof contextType !== 'string' || !DOOR_CONTEXT_TYPES.has(contextType)) return null;
	const data = record(record(contextPayload)?.data);
	if (!data) return null;
	return contextType === 'calendar' ? calendarAnchors(data) : dailyBriefAnchors(data);
}

/**
 * The previous turn's focused projects with the door's projects after them: one list, one
 * limit. The thread comes first because a follow-up usually continues it; on a chat's first
 * turn the door's projects are all there is. No anchor: the list comes back as it was.
 */
export function withDoorProjects(
	previousFocus: readonly string[],
	anchors: ChatDoorAnchors | null | undefined
): string[] {
	if (!anchors?.projectIds.length) return [...previousFocus];
	return [...new Set([...previousFocus, ...anchors.projectIds])].slice(
		0,
		CHAT_FOCUS_PROJECTS_MAX
	);
}

/**
 * One project as the finder loads it, plus any door record of that project the load's own
 * limits left out (a large project lists only its most recently updated tasks), read by id.
 * The read is scoped to the project, and a record already loaded costs nothing. A failed
 * extra read leaves the project as it loaded; a cancelled one throws.
 */
export async function loadProjectWithDoorRecords(
	client: ContextFinderReadClient,
	projectId: string,
	signal: AbortSignal,
	anchors: ChatDoorAnchors | null | undefined
): Promise<ContextFinderProjectV1> {
	const project = await loadContextFinderProject(client, projectId, signal);
	const wanted = (anchors?.records ?? []).filter(
		(anchor) => anchor.project_id === projectId.toLowerCase()
	);
	if (!wanted.length) return project;
	const loaded = new Set(project.tasks.map((row) => String(row.id).toLowerCase()));
	const missing = wanted.filter((anchor) => !loaded.has(anchor.id));
	if (!missing.length) return project;
	try {
		const extra = await loadContextFinderRecordsById(client, projectId, missing, signal);
		const tasks = (extra?.tasks ?? []).filter(
			(row) => !loaded.has(String(row.id).toLowerCase())
		);
		// After the listed tasks, so every other record keeps the place it had in the ranking.
		return tasks.length ? { ...project, tasks: [...project.tasks, ...tasks] } : project;
	} catch (error) {
		if (signal.aborted) throw error;
		return project;
	}
}

/** The ids of the door's records, for the ranking's "never drop these" set. */
export function doorRecordIds(anchors: ChatDoorAnchors | null | undefined): Set<string> {
	return new Set((anchors?.records ?? []).map((anchor) => anchor.id));
}
