// apps/web/src/lib/types/agent-session.ts
// One outside agent's work in one project, as seen when its line on the live panel is
// opened: what it said it was doing, then what it read and
// changed, in order. Built by $lib/server/agent-session.service from the calls BuildOS
// already records. Anyone on the project may open it; what the agent said it was
// doing (report_agent_status) is only ever shown to the agent's own person.

export interface AgentSessionItem {
	type: string;
	id: string;
	title: string | null;
}

/** A run of the same kind of call in a row: "Updated 17 tasks", "Read the project status". */
export interface AgentSessionStep {
	id: string;
	at: string;
	endAt: string;
	kind: 'read' | 'write' | 'status';
	text: string;
	/** The items it touched, up to three; `more` counts the rest. */
	items: AgentSessionItem[];
	more: number;
	/** True for a change that removed its item: there is nothing to open. */
	gone: boolean;
	failed: number;
}

export interface AgentSessionSaid {
	text: string;
	at: string;
	done: boolean;
}

/** Calls with no gap longer than 20 minutes. */
export interface AgentSession {
	id: string;
	startedAt: string;
	endedAt: string;
	calls: number;
	failed: number;
	/** "Read 13 docs", "Updated 18 tasks": distinct items, biggest first. */
	counts: string[];
	/** Oldest first. */
	steps: AgentSessionStep[];
	/** The newest line the agent reported in this session. */
	said: AgentSessionSaid | null;
	/** Calls that read something, and calls that changed something (failed ones aside). */
	reads: number;
	changes: number;
	/** The session cut into equal slices, oldest first: how much it read and changed in each. */
	beats: AgentSessionBeat[];
}

export interface AgentSessionBeat {
	reads: number;
	changes: number;
}

export interface AgentSessionPayload {
	agent: {
		id: string;
		name: string;
		/** "On your computer" for an agent set up on a machine; null when unknown. */
		where: string | null;
	};
	/** The person the agent works for. `mine` when that is the viewer. */
	owner: { name: string; mine: boolean };
	project: { id: string; name: string };
	lastCallAt: string | null;
	/** Called in the last two minutes, or said it is working within the last half hour. */
	live: boolean;
	/** The newest line it reported in the last day, from any session. */
	said: AgentSessionSaid | null;
	/** The last day, newest first. */
	sessions: AgentSession[];
}
