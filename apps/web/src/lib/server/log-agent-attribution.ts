// apps/web/src/lib/server/log-agent-attribution.ts
// Who did a logged change, when an agent did it: which agent (Codex, Claude Code,
// ChatGPT...), whose agent it is, and the name its owner gave the connection.
// Shared by the project change history and the per-item history so both say
// "Your Codex (Codex-all-projects) added" instead of "via agent call".
import { agentDisplayName } from '$lib/server/project-team.service';

export interface AgentCallerRow {
	id: string;
	user_id: string | null;
	provider: string | null;
	caller_key: string;
	metadata: unknown;
}

export interface AgentAttribution {
	/** What the agent is: "Codex", "Claude Code", "ChatGPT". */
	kind: string;
	/** The name the owner gave this connection, when it adds something ("Codex-all-projects"). */
	connectionName: string | null;
	ownerUserId: string | null;
	ownerName: string | null;
	ownerIsViewer: boolean;
	/** The full actor phrase: "Your Codex (Codex-all-projects)", "Phil Velayo's Claude". */
	label: string;
	provider: string | null;
}

function metadataText(metadata: unknown, key: string): string | null {
	if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
	const value = (metadata as Record<string, unknown>)[key];
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function possessive(name: string): string {
	return /s$/i.test(name) ? `${name}'` : `${name}'s`;
}

export function describeAgentCaller(
	caller: AgentCallerRow,
	options: { ownerName: string | null; viewerUserId?: string | null }
): AgentAttribution {
	const named = agentDisplayName(caller);
	const setupName =
		metadataText(caller.metadata, 'installation_name') ??
		metadataText(caller.metadata, 'display_name');
	const hasClientName = Boolean(
		metadataText(caller.metadata, 'client_name') ?? metadataText(caller.metadata, 'client')
	);
	// A custom key ("test", "Codex 9takes Update") has no product name, only the name its
	// owner typed: call it an agent and show that name, not "Your test".
	const productUnknown =
		!hasClientName && setupName !== null && setupName.toLowerCase() === named.toLowerCase();
	const kind = productUnknown ? 'agent' : named;
	const connectionName =
		setupName && setupName.toLowerCase() !== kind.toLowerCase() ? setupName : null;
	const ownerIsViewer = Boolean(
		options.viewerUserId && caller.user_id && options.viewerUserId === caller.user_id
	);
	const owner = ownerIsViewer
		? 'Your'
		: options.ownerName
			? possessive(options.ownerName)
			: "Someone's";
	const label = `${owner} ${kind}${connectionName ? ` (${connectionName})` : ''}`;

	return {
		kind,
		connectionName,
		ownerUserId: caller.user_id,
		ownerName: options.ownerName,
		ownerIsViewer,
		label,
		provider: caller.provider ?? null
	};
}

/** A caller id on the log that no longer resolves (the key was deleted). */
export const DELETED_AGENT_LABEL = 'A removed agent';

/**
 * Loads the agent callers behind a set of logs, plus their owners' names, keyed by caller id.
 * Uses the admin client: callers belong to other users and aren't readable through RLS.
 */
export async function loadAgentAttributions(
	admin: any,
	callerIds: string[],
	viewerUserId?: string | null
): Promise<Map<string, AgentAttribution>> {
	const result = new Map<string, AgentAttribution>();
	const ids = Array.from(new Set(callerIds.filter(Boolean)));
	if (ids.length === 0) return result;

	const { data: callers, error } = await admin
		.from('external_agent_callers')
		.select('id, user_id, provider, caller_key, metadata')
		.in('id', ids);
	if (error) {
		console.warn('[Agent attribution] Failed to load agent callers:', error);
		return result;
	}

	const ownerIds = Array.from(
		new Set(
			((callers ?? []) as AgentCallerRow[])
				.map((caller) => caller.user_id)
				.filter((id): id is string => Boolean(id))
		)
	);
	const ownerNames = new Map<string, string>();
	if (ownerIds.length > 0) {
		const { data: actors, error: actorsError } = await admin
			.from('onto_actors')
			.select('user_id, name')
			.in('user_id', ownerIds);
		if (actorsError) {
			console.warn('[Agent attribution] Failed to load agent owners:', actorsError);
		}
		for (const actor of actors ?? []) {
			if (actor.user_id && actor.name?.trim())
				ownerNames.set(actor.user_id, actor.name.trim());
		}
	}

	for (const caller of (callers ?? []) as AgentCallerRow[]) {
		result.set(
			caller.id,
			describeAgentCaller(caller, {
				ownerName: caller.user_id ? (ownerNames.get(caller.user_id) ?? null) : null,
				viewerUserId
			})
		);
	}
	return result;
}

/**
 * The "via ..." note for a log row, or null when the actor already says it all.
 * BuildOS's own chat writes through the agent gateway and gets stamped
 * `agent_call`; its chat session id is what tells it apart from an outside agent.
 */
export function logSourceLabel(log: {
	change_source: string | null;
	chat_session_id?: string | null;
	external_agent_caller_id?: string | null;
}): string | null {
	if (log.external_agent_caller_id) return null;
	if (log.change_source === 'link_filer') return 'BuildOS';
	if (log.chat_session_id || log.change_source === 'chat') return 'BuildOS chat';
	if (log.change_source === 'brain_dump') return 'brain dump';
	if (log.change_source === 'agent_call') return 'an unnamed agent';
	return null;
}
