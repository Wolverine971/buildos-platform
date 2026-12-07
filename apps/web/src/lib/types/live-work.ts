// apps/web/src/lib/types/live-work.ts
// What is happening on a project right now: people who have it open and agents
// working in it. Every source (people, background agents, chat, connected agents,
// automatic work) is turned into the same card by $lib/server/live-work, and every
// screen (Projects tiles, the project header, the Team section) reads only the card.
// An agent on someone's own machine later becomes one more source: only `runsOn` changes.

export type LiveWorkKind =
	| 'person'
	| 'agent_run'
	| 'chat'
	| 'connected_agent'
	/** Project Review passes and Complete Project Audits. */
	| 'automatic'
	/** Any other background job, named by the catalog in @buildos/shared-types. */
	| 'background'
	/** The viewer's own scheduled job (a saved agent on a timer), before it runs. */
	| 'scheduled_job'
	/** What a person or their agent changed in the last hour: "Phil finished 3 tasks". */
	| 'change';

export type LiveWorkState =
	/** A person has the project open. */
	| 'here'
	| 'working'
	/** Blocked on the viewer: an answer or a review. Only ever set on the viewer's own work. */
	| 'needs_you'
	/** Blocked on someone else, or queued. */
	| 'waiting'
	/** Stopped checking in while still marked running. */
	| 'lost_contact'
	| 'done'
	| 'failed'
	/** Set to run later: a scheduled job's next run. Only ever the viewer's own. */
	| 'upcoming';

/** How the viewer opens a card. On the viewer's own work, and on any outside agent's. */
export type LiveWorkOpen =
	| { kind: 'agent_run'; runId: string }
	| { kind: 'chat'; sessionId: string }
	/** A scheduled job opens its editor in the AI Inbox's Automations tab. */
	| { kind: 'scheduled_job'; jobId: string }
	/**
	 * An outside agent opens its session: what it read and changed here. Anyone on the
	 * project can open it; only the agent's own person sees what it said.
	 */
	| { kind: 'agent_session'; projectId: string; agentId: string }
	/** A review that found things opens them in the AI Inbox's Suggestions tab. */
	| { kind: 'suggestions' };

export interface LiveWorkItem {
	type: string;
	id: string;
	title: string | null;
}

export interface LiveWorkCard {
	/** Stable across polls: `<kind>:<source id>`. */
	id: string;
	/**
	 * The same agent working in two projects has one key here, so it is counted once
	 * ("1 agent working", not 2). Falls back to `id` when left out.
	 */
	agentKey?: string;
	kind: LiveWorkKind;
	projectId: string;
	/** The line's subject: "Phil", "Your agent", "Phil's Claude", "Project Review". */
	who: string;
	/** The person, or the person the agent works for. Null for automatic work. */
	actorId: string | null;
	actorName: string | null;
	/** The viewer's own presence or work. */
	mine: boolean;
	/** Where it runs: "BuildOS", "Claude Code". Empty for a person. */
	runsOn: string;
	/** One plain line. Teammates get a short label, never the prompt, steps or result. */
	doing: string;
	/**
	 * What your outside agent says it is doing outside BuildOS ("Fixing the login bug"),
	 * from report_agent_status. Only ever on your own agent's card.
	 */
	said?: string | null;
	/** The item being read or changed, when known. */
	item: LiveWorkItem | null;
	state: LiveWorkState;
	startedAt: string | null;
	/** Last sign of life: a check-in, a lease renewal, a call. For 'upcoming', when it runs. */
	lastSeenAt: string | null;
	open: LiveWorkOpen | null;
}

export interface LiveWorkPerson {
	actorId: string;
	name: string;
}

export interface LiveWorkProject {
	/** Agents working or waiting here (people are counted separately). */
	working: number;
	/** The viewer's own work that is blocked on them. */
	needsYou: number;
	/** Other people who have the project open. Never includes the viewer. */
	people: LiveWorkPerson[];
	/** Live cards first (needs you, working, waiting, people), then recent finished work. */
	cards: LiveWorkCard[];
}

export interface LiveWorkPayload {
	/** Server time of this read. */
	at: string;
	/** Only projects with something to show. */
	projects: Record<string, LiveWorkProject>;
	/**
	 * The viewer's own work that belongs to no project and is running now: the daily
	 * brief, researching a person or company. Never anyone else's.
	 */
	personal: LiveWorkCard[];
	/** The viewer's projects that have other people on them. */
	shared: string[];
	/** The viewer chose not to show teammates when they are in a project. */
	hidden: boolean;
	/** Sources that failed to load; the rest still renders. */
	degraded: string[];
}

export const EMPTY_LIVE_WORK_PROJECT: LiveWorkProject = Object.freeze({
	working: 0,
	needsYou: 0,
	people: [],
	cards: []
}) as LiveWorkProject;
