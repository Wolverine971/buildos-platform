// apps/web/src/lib/components/agent/chat-address.ts
//
// One way to say what a chat is about.
//
// A page names the thing (an id, or a whole view) and this file turns it into the launch
// props the chat window already understands. Nothing here reads the database or the page:
// the "where does this id sit" lookup happens in /api/agent/v2/address, and these functions
// only decide which chat opens for the answer.
//
//   openContextChat({ id: task.id, kind: 'task' })   a chat about that task
//   openContextChat({ view: 'calendar' })            a chat about the calendar

import type { ChatContextType, ProjectFocus } from '@buildos/shared-types';
import type { KnowledgeFocusRef, KnowledgeKind } from '@buildos/shared-agent-ops/knowledge';
import type { PlaceKind, WhereItSits } from '@buildos/shared-agent-ops/ontology/where-it-sits';
import type { AutoInitProjectConfig } from './agent-chat-shell-router.svelte';

/** What a chat button points at: one record (its kind is optional), or a whole view. */
export type ChatAddress = { id: string; kind?: PlaceKind } | { view: ChatView };

export type ChatView = 'everything' | 'calendar';

/**
 * The chat window's own launch props (same names as AgentChatModal's), so a host can spread
 * them straight onto the window.
 */
export type ChatLaunch = {
	contextType: ChatContextType;
	entityId?: string;
	autoInitProject?: AutoInitProjectConfig;
	initialProjectFocus?: ProjectFocus;
	initialKnowledgeFocus?: KnowledgeFocusRef;
	initialDraft?: string;
};

/** Two facts the "where does this sit" lookup does not return. The address endpoint reads them. */
export type PlaceFacts = {
	/** The project is the person's Workspace (the home of loose notes and tasks). */
	isWorkspace?: boolean;
	/** What a knowledge entry is: a person, an organization and so on. */
	knowledgeKind?: KnowledgeKind;
};

/** What the event decision needs. Today has these on screen; the lookup has them for an id. */
export type EventChatFacts = {
	/** The id a calendar chat opens on. */
	eventId: string | null;
	title: string | null;
	/** "2:30 PM", when the caller shows one. Only used in the draft text. */
	timeLabel?: string | null;
	project: { id: string; name: string | null } | null;
	/** The task this event is time for. */
	linkedTask: {
		id: string;
		title: string | null;
		projectId: string;
		projectName: string | null;
	} | null;
};

// Every kind the lookup can return, written as a record so a new kind fails the type check
// here until it is given a place below.
const PLACE_KIND_SET: Record<PlaceKind, true> = {
	project: true,
	goal: true,
	milestone: true,
	plan: true,
	task: true,
	document: true,
	risk: true,
	requirement: true,
	event: true,
	knowledge_entry: true,
	daily_brief: true
};

export const CHAT_VIEWS: readonly ChatView[] = ['everything', 'calendar'];

// A structured format check (ids only), not a reading of language.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPlaceKind(value: unknown): value is PlaceKind {
	return typeof value === 'string' && Object.hasOwn(PLACE_KIND_SET, value);
}

export function isChatAddressId(value: unknown): value is string {
	return typeof value === 'string' && UUID.test(value);
}

/**
 * Reads an address that arrived from outside typed code (an event's detail, a query string).
 * Anything that is not a well formed address is null, so a button wired as
 * `onclick={openContextChat}` (which hands over the click event) still means "no address".
 */
export function readChatAddress(value: unknown): ChatAddress | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const raw = value as Record<string, unknown>;
	if (typeof raw.view === 'string') {
		const view = CHAT_VIEWS.find((known) => known === raw.view);
		return view ? { view } : null;
	}
	if (!isChatAddressId(raw.id)) return null;
	return isPlaceKind(raw.kind) ? { id: raw.id, kind: raw.kind } : { id: raw.id };
}

// ---------------------------------------------------------------------------
// The launches

/** The Everything chat, exactly as the Workspace header's chat button opens it. */
function everythingLaunch(): ChatLaunch {
	return { contextType: 'global' };
}

/** A project's own chat, exactly as a project card's chat button opens it. */
function projectLaunch(projectId: string, projectName: string): ChatLaunch {
	return {
		contextType: 'project',
		entityId: projectId,
		autoInitProject: { projectId, projectName, showActionSelector: false }
	};
}

/**
 * A project chat pointed at one thing in it. The window is handed the focus and makes the
 * project chat itself, which is why the kind stays 'global' here (the app shell has always
 * launched a task's chat this way).
 */
function focusLaunch(focus: ProjectFocus): ChatLaunch {
	return { contextType: 'global', initialProjectFocus: focus };
}

/** Pure. The chat for a whole view. */
export function launchPropsForView(view: ChatView): ChatLaunch {
	return view === 'calendar' ? { contextType: 'calendar' } : everythingLaunch();
}

/**
 * Pure. The chat for a calendar event:
 *   1. it is time for a task: that task's chat
 *   2. it belongs to a project: that project's chat, with a line naming the event
 *   3. otherwise: a calendar chat opened on the event
 *
 * Today and the address lookup both come through here, so there is one copy of this choice.
 */
export function launchPropsForEvent(event: EventChatFacts): ChatLaunch {
	const { linkedTask, project } = event;
	if (linkedTask) {
		return focusLaunch({
			focusType: 'task',
			focusEntityId: linkedTask.id,
			focusEntityName: linkedTask.title || 'Untitled Task',
			projectId: linkedTask.projectId,
			projectName: linkedTask.projectName || 'Project'
		});
	}

	const title = event.title ?? 'this event';
	const time = event.timeLabel ?? null;
	if (project) {
		const when = time === null ? '' : ` at ${time}`;
		const where = project.name ? ` (${project.name})` : '';
		return {
			contextType: 'project',
			entityId: project.id,
			initialDraft: `Let's talk about "${title}"${when}${where}.`
		};
	}
	return {
		contextType: 'calendar',
		...(event.eventId ? { entityId: event.eventId } : {}),
		initialDraft:
			time === null
				? `Let's talk about my event "${title}".`
				: `Let's talk about my ${time} event "${title}".`
	};
}

function eventFactsFromPlace(place: WhereItSits): EventChatFacts {
	const home = place.homeProject;
	// The lookup puts the task an event is time for last in its chain.
	const owner = place.chain.at(-1);
	return {
		eventId: place.id,
		title: place.title,
		project: home ? { id: home.id, name: home.name } : null,
		linkedTask:
			home && owner?.kind === 'task'
				? { id: owner.id, title: owner.title, projectId: home.id, projectName: home.name }
				: null
	};
}

/**
 * Pure. Turns "what this id is and where it sits" into the chat that should open for it.
 *
 * Null only when the answer cannot name a chat: a knowledge entry whose type is unknown, or a
 * work item with no home project (the lookup never returns one, so this is bad data).
 */
export function launchPropsForPlace(place: WhereItSits, facts: PlaceFacts = {}): ChatLaunch | null {
	const home = place.homeProject;
	switch (place.kind) {
		case 'project':
			return facts.isWorkspace ? everythingLaunch() : projectLaunch(place.id, place.title);

		case 'task':
		case 'goal':
		case 'plan':
		case 'milestone':
		case 'risk':
		case 'requirement':
		// A folder is a document that holds other documents: same chat as any document.
		case 'document':
			if (!home) return null;
			return focusLaunch({
				focusType: place.kind,
				focusEntityId: place.id,
				focusEntityName: place.title,
				projectId: home.id,
				projectName: home.name
			});

		case 'event':
			return launchPropsForEvent(eventFactsFromPlace(place));

		case 'knowledge_entry':
			if (!facts.knowledgeKind) return null;
			return {
				contextType: 'global',
				initialKnowledgeFocus: {
					entity_id: place.id,
					name: place.title,
					kind: facts.knowledgeKind
				}
			};

		case 'daily_brief':
			return { contextType: 'daily_brief', entityId: place.id };
	}
}

// ---------------------------------------------------------------------------
// "Is this the chat that is already parked?"

function projectOfLaunch(launch: ChatLaunch): string | null {
	if (launch.autoInitProject?.projectId) return launch.autoInitProject.projectId;
	if (launch.contextType === 'project' && launch.entityId) return launch.entityId;
	return launch.initialProjectFocus?.projectId ?? null;
}

/** 'general' is the Everything chat under another name. */
const chatKind = (launch: ChatLaunch): ChatContextType =>
	launch.contextType === 'general' ? 'global' : launch.contextType;

/**
 * Pure. True when the chat minimized in the app shell is about the same thing as `wanted`,
 * so it comes back instead of a second chat starting.
 *
 * `focus` is what the parked chat reported when it was minimized (the project, or the one item
 * in it; null outside a project). `launch` is what it was opened with, or null when it was an
 * earlier chat brought back from History (then only a project or item can be matched).
 *
 * Same rule the shell has always used for the page's own button: one item matches on kind,
 * project and id; a project matches a project-wide chat. Outside a project the two must have
 * been opened the same way (calendar, the same event, the same brief, the same person).
 */
export function parkedChatMatchesLaunch(
	parked: { focus: ProjectFocus | null; launch: ChatLaunch | null },
	wanted: ChatLaunch
): boolean {
	const item = wanted.initialProjectFocus;
	if (item && item.focusType !== 'project-wide') {
		return (
			parked.focus?.focusType === item.focusType &&
			parked.focus.projectId === item.projectId &&
			parked.focus.focusEntityId === item.focusEntityId
		);
	}
	const projectId = projectOfLaunch(wanted);
	if (projectId) {
		return parked.focus?.focusType === 'project-wide' && parked.focus.projectId === projectId;
	}
	if (parked.focus !== null || parked.launch === null) return false;
	return (
		projectOfLaunch(parked.launch) === null &&
		chatKind(parked.launch) === chatKind(wanted) &&
		(parked.launch.entityId ?? null) === (wanted.entityId ?? null) &&
		(parked.launch.initialKnowledgeFocus?.entity_id ?? null) ===
			(wanted.initialKnowledgeFocus?.entity_id ?? null)
	);
}
