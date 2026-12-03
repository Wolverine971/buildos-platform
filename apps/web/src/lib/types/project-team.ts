// apps/web/src/lib/types/project-team.ts
// The overview's Team section: who is on a project, what their agents did there,
// what changed, and the latest comments. Built by $lib/server/project-team.service.

/** One agent acting for a member: a connected app, or BuildOS's own assistant. */
export interface ProjectTeamAgent {
	/** `caller:<id>` for a connected agent, `buildos` for the BuildOS assistant. */
	key: string;
	name: string;
	/** Edits on this project (and its sub-projects the viewer is on) in the window. */
	edits: number;
	lastEditAt: string | null;
	/** When it last read something here. Only connected agents record reads. */
	lastLookAt: string | null;
}

export interface ProjectTeamMember {
	actorId: string;
	name: string;
	role: string;
	isMe: boolean;
	joinedAt: string | null;
	/** When they last opened this project in BuildOS. */
	lastOpenedAt: string | null;
	/** They have the project open right now (never set on your own row). */
	hereNow: boolean;
	/** Edits they made themselves (not through an agent) in the window. */
	ownEdits: number;
	agents: ProjectTeamAgent[];
	/** Only on your own row: connected agents that did nothing here. */
	idleAgentCount: number;
}

export type ProjectTeamVerb =
	| 'created'
	| 'updated'
	| 'deleted'
	| 'archived'
	| 'restored'
	| 'looked';

/** Consecutive changes by one person (or one of their agents) folded into one line. */
export interface ProjectTeamActivity {
	id: string;
	actorId: string | null;
	actorName: string;
	/** The agent that did it, when one did. */
	agentName: string | null;
	verb: ProjectTeamVerb;
	entityType: string;
	/** Distinct items touched. */
	count: number;
	/** Up to three item names, newest first. */
	titles: string[];
	/** Set when the line is about exactly one item, so it can open. */
	entityId: string | null;
	projectId: string;
	/** Set when the change happened in a sub-project. */
	projectName: string | null;
	at: string;
	isNew: boolean;
	/** An agent's reads while it was also editing: left out of the everyone view. */
	quiet: boolean;
}

export interface ProjectTeamComment {
	id: string;
	/** The thread's first comment; marks the thread read. */
	rootId: string;
	authorActorId: string;
	authorName: string;
	body: string;
	entityType: string;
	entityId: string;
	/** Null for a team update (a comment on the project itself). */
	entityTitle: string | null;
	projectId: string;
	projectName: string | null;
	createdAt: string;
	unread: boolean;
}

export interface ProjectTeamSince {
	/** The viewer's previous visit. */
	at: string;
	edits: number;
	/** Counts by item type, e.g. { document: 31, task: 18 }. */
	byType: Record<string, number>;
	newComments: number;
	/** The visit predates the loaded window, so counts cover only that window. */
	windowLimited: boolean;
	joined: string[];
}

export interface ProjectTeamPayload {
	projectId: string;
	/** More than one person on the project. */
	shared: boolean;
	viewerActorId: string;
	windowDays: number;
	members: ProjectTeamMember[];
	activity: ProjectTeamActivity[];
	comments: ProjectTeamComment[];
	unreadComments: number;
	/** Null on a first visit, or when nothing changed since. */
	since: ProjectTeamSince | null;
	/** Sources that failed to load; the section still renders the rest. */
	degraded: string[];
}
