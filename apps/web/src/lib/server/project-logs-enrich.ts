// apps/web/src/lib/server/project-logs-enrich.ts
// Enriches onto_project_logs rows with entity names, actor names, and external
// agent caller names for display. Extracted from /api/onto/projects/[id]/logs
// so cross-project readers (e.g. the /today "what changed" feed) can reuse it.
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import {
	DELETED_AGENT_LABEL,
	loadAgentAttributions,
	logSourceLabel
} from '$lib/server/log-agent-attribution';

export interface ProjectLogRowForEnrich {
	id: string;
	entity_type: string;
	entity_id: string;
	action: string;
	before_data: any;
	after_data: any;
	changed_by: string | null;
	changed_by_actor_id?: string | null;
	external_agent_caller_id?: string | null;
	agent_call_session_id?: string | null;
	chat_session_id?: string | null;
	created_at: string;
	change_source: string | null;
	/** Who the change came through, when the row recorded it (2026-12-04). */
	change_channel?: string | null;
	agent_run_id?: string | null;
}

export type EnrichedProjectLog<T extends ProjectLogRowForEnrich> = T & {
	entity_name: string;
	changed_by_name: string | null;
	external_agent_caller_name: string | null;
	external_agent_provider: string | null;
	actor_display_name: string | null;
	actor_type: 'external_agent' | 'user';
	/** What the agent is ("Codex", "Claude Code"), when an outside agent made the change. */
	agent_kind: string | null;
	/** The name the owner gave that agent's connection ("Codex-all-projects"), if it adds anything. */
	agent_connection_name: string | null;
	/** Who owns the agent. */
	agent_owner_name: string | null;
	agent_owner_is_viewer: boolean;
	/** "BuildOS chat", "brain dump"... for the "via" note; null when the actor says it all. */
	source_label: string | null;
};

/**
 * Enrich log entries with entity names for display.
 * Pass the viewer's user id so their own agents read "Your Codex".
 */
export async function enrichLogsForDisplay<T extends ProjectLogRowForEnrich>(
	supabase: any,
	logs: T[],
	options: { viewerUserId?: string | null } = {}
): Promise<EnrichedProjectLog<T>[]> {
	if (logs.length === 0) return [];

	// Group entity IDs by type for batch fetching
	const entityIdsByType: Record<string, Set<string>> = {};
	for (const log of logs) {
		if (!entityIdsByType[log.entity_type]) {
			entityIdsByType[log.entity_type] = new Set();
		}
		entityIdsByType[log.entity_type]!.add(log.entity_id);
	}

	// Fetch entity names in parallel
	const entityNames: Record<string, Record<string, string>> = {};
	const fetchPromises: Promise<void>[] = [];

	const tableMapping: Record<string, { table: string; nameField: string }> = {
		task: { table: 'onto_tasks', nameField: 'title' },
		goal: { table: 'onto_goals', nameField: 'name' },
		plan: { table: 'onto_plans', nameField: 'name' },
		milestone: { table: 'onto_milestones', nameField: 'title' },
		risk: { table: 'onto_risks', nameField: 'title' },
		project: { table: 'onto_projects', nameField: 'name' },
		note: { table: 'onto_documents', nameField: 'title' },
		document: { table: 'onto_documents', nameField: 'title' },
		event: { table: 'onto_events', nameField: 'title' },
		requirement: { table: 'onto_requirements', nameField: 'title' },
		source: { table: 'onto_sources', nameField: 'title' },
		edge: { table: 'onto_edges', nameField: 'rel' }
	};

	const actorIds = Array.from(
		new Set(
			logs.map((log) => log.changed_by_actor_id).filter((id): id is string => Boolean(id))
		)
	);

	const actorsById = new Map<string, { name: string | null; email: string | null }>();
	if (actorIds.length > 0) {
		const { data: actors } = await supabase
			.from('onto_actors')
			// Names only: the signed-in client can't read actor emails (Tasker 158).
			.select('id, name')
			.in('id', actorIds);

		for (const actor of actors || []) {
			actorsById.set(actor.id, { name: actor.name, email: null });
		}
	}

	const userIdsForActors = Array.from(
		new Set(
			logs
				.filter((log) => !log.changed_by_actor_id && log.changed_by)
				.map((log) => log.changed_by as string)
		)
	);

	const actorByUserId = new Map<string, { name: string | null; email: string | null }>();
	if (userIdsForActors.length > 0) {
		const { data: actorRows } = await supabase
			.from('onto_actors')
			.select('user_id, name')
			.in('user_id', userIdsForActors);

		for (const actor of actorRows || []) {
			if (actor.user_id) {
				actorByUserId.set(actor.user_id, { name: actor.name, email: null });
			}
		}
	}

	const externalAgentIds = logs
		.map((log) => log.external_agent_caller_id)
		.filter((id): id is string => Boolean(id));
	const agentsById =
		externalAgentIds.length > 0
			? await loadAgentAttributions(
					createAdminSupabaseClient(),
					externalAgentIds,
					options.viewerUserId
				)
			: new Map();

	for (const [entityType, ids] of Object.entries(entityIdsByType)) {
		const mapping = tableMapping[entityType];
		if (!mapping) continue;

		const idsArray = Array.from(ids);
		fetchPromises.push(
			supabase
				.from(mapping.table)
				.select(`id, ${mapping.nameField}`)
				.in('id', idsArray)
				.then(({ data }: { data: any[] | null }) => {
					entityNames[entityType] = {};
					for (const entity of data || []) {
						entityNames[entityType][entity.id] =
							entity[mapping.nameField] || 'Untitled';
					}
				})
		);
	}

	await Promise.all(fetchPromises);

	// Enrich logs with entity + actor names
	return logs.map((log) => {
		const userActorName = resolveActorName(log, actorsById, actorByUserId);
		const agent = log.external_agent_caller_id
			? agentsById.get(log.external_agent_caller_id)
			: undefined;
		const agentLabel =
			agent?.label ?? (log.external_agent_caller_id ? DELETED_AGENT_LABEL : null);

		return {
			...log,
			entity_name: entityNames[log.entity_type]?.[log.entity_id] || getNameFromLogData(log),
			changed_by_name: userActorName,
			external_agent_caller_name: agent
				? (agent.connectionName ?? agent.kind)
				: (agentLabel ?? null),
			external_agent_provider: agent?.provider ?? null,
			actor_display_name: agentLabel ?? userActorName ?? null,
			actor_type: agentLabel ? ('external_agent' as const) : ('user' as const),
			agent_kind: agent?.kind ?? null,
			agent_connection_name: agent?.connectionName ?? null,
			agent_owner_name: agent?.ownerName ?? null,
			agent_owner_is_viewer: agent?.ownerIsViewer ?? false,
			source_label: logSourceLabel(log)
		};
	});
}

function resolveActorName(
	log: { changed_by_actor_id?: string | null; changed_by: string | null },
	actorsById: Map<string, { name: string | null; email: string | null }>,
	actorByUserId: Map<string, { name: string | null; email: string | null }>
): string | null {
	if (log.changed_by_actor_id && actorsById.has(log.changed_by_actor_id)) {
		const actor = actorsById.get(log.changed_by_actor_id);
		return actor?.name || actor?.email || null;
	}

	if (log.changed_by && actorByUserId.has(log.changed_by)) {
		const actor = actorByUserId.get(log.changed_by);
		return actor?.name || actor?.email || null;
	}

	return log.changed_by || null;
}

/**
 * Try to extract entity name from the log's before/after data
 */
function getNameFromLogData(log: {
	before_data: any;
	after_data: any;
	entity_type: string;
}): string {
	const data = log.after_data || log.before_data;
	if (!data || typeof data !== 'object') {
		return `${log.entity_type} (deleted)`;
	}

	// Try common name fields
	return data.title || data.name || data.rel || `${log.entity_type}`;
}
