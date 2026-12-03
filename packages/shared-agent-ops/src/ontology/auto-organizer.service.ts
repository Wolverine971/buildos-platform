// packages/shared-agent-ops/src/ontology/auto-organizer.service.ts
/**
 * Auto-organizes ontology edges for a single entity based on relationship inputs.
 *
 * Centralizes edge validation, creation, and deletion for containment + semantic links.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json, JsonObject } from '@buildos/shared-types';
import type { EntityKind, RelationshipType } from './edge-direction';
import {
	applyContainmentEdges,
	fetchContainmentEdges,
	normalizeParentRefs,
	type ContainmentEdge,
	type ParentRef
} from './containment-organizer';
import {
	buildRelationshipMutationPlan,
	buildSemanticMutationEdges,
	resolveConnections,
	type ConnectionOptions,
	type ConnectionRef,
	type PlannedSemanticMutation,
	type RelationshipMutationPlan
} from './relationship-resolver';

export const ENTITY_TABLES = {
	project: 'onto_projects',
	plan: 'onto_plans',
	task: 'onto_tasks',
	goal: 'onto_goals',
	milestone: 'onto_milestones',
	document: 'onto_documents',
	risk: 'onto_risks',
	requirement: 'onto_requirements',
	metric: 'onto_metrics',
	source: 'onto_sources',
	event: 'onto_events'
} as const satisfies Record<EntityKind, keyof Database['public']['Tables']>;

type Supabase = SupabaseClient<Database>;

export class AutoOrganizeError extends Error {
	readonly status: number;

	constructor(message: string, status = 400) {
		super(message);
		this.name = 'AutoOrganizeError';
		this.status = status;
	}
}

export type SemanticEdgeSpec = {
	rel: RelationshipType;
	direction?: 'outgoing' | 'incoming';
	targets?: ParentRef[];
	mode?: 'replace' | 'merge';
	props?: Record<string, unknown> | ((target: ParentRef) => Record<string, unknown>);
};

export type AutoOrganizeRequest = {
	supabase: Supabase;
	projectId: string;
	entity: { kind: EntityKind; id: string };
	/** The caller already validated every reference in this exact request. */
	referencesValidated?: boolean;
	containment?: {
		parents?: ParentRef[];
		allowProjectFallback?: boolean;
	};
	semantic?: SemanticEdgeSpec[];
	projectEdge?: {
		rel: RelationshipType;
		mode?: 'ensure' | 'remove';
	};
};

export type AutoOrganizeConnectionsRequest = {
	supabase: Supabase;
	projectId: string;
	entity: { kind: EntityKind; id: string };
	connections?: ConnectionRef[];
	options?: ConnectionOptions;
	/** Skip duplicate validation after a pre-insert/pre-update validation guard. */
	referencesValidated?: boolean;
};

export function toParentRefs(input?: {
	parent?: ParentRef | null;
	parents?: ParentRef[] | null;
}): ParentRef[] {
	return normalizeParentRefs(input);
}

export async function assertEntityRefsInProject(params: {
	supabase: Supabase;
	projectId: string;
	refs: ParentRef[];
	allowProject?: boolean;
}): Promise<void> {
	const { supabase, projectId, refs, allowProject = true } = params;
	const refsByKind = new Map<
		Exclude<EntityKind, 'project'>,
		{ table: (typeof ENTITY_TABLES)[Exclude<EntityKind, 'project'>]; ids: string[] }
	>();

	for (const ref of refs) {
		if (ref.kind === 'project') {
			if (!allowProject) {
				throw new AutoOrganizeError('Project cannot be used as a parent here', 400);
			}
			if (ref.id !== projectId) {
				throw new AutoOrganizeError('parent project_id must match project_id', 400);
			}
			continue;
		}

		const table = ENTITY_TABLES[ref.kind];
		if (!table) {
			throw new AutoOrganizeError(`Unsupported entity kind: ${ref.kind}`, 400);
		}
		const kind = ref.kind as Exclude<EntityKind, 'project'>;
		const group = refsByKind.get(kind);
		if (!group) {
			refsByKind.set(kind, { table, ids: [ref.id] });
		} else if (!group.ids.includes(ref.id)) {
			group.ids.push(ref.id);
		}
	}

	const validationResults = await Promise.all(
		Array.from(refsByKind, async ([kind, group]) => {
			const { data, error } = await supabase
				.from(group.table)
				.select('id')
				.eq('project_id', projectId)
				.is('deleted_at', null)
				.in('id', group.ids);

			return { kind, ids: group.ids, data, error };
		})
	);

	for (const result of validationResults) {
		if (result.error) {
			throw new AutoOrganizeError(result.error.message, 500);
		}

		const foundIds = new Set((result.data ?? []).map((row) => row.id));
		if (result.ids.some((id) => !foundIds.has(id))) {
			throw new AutoOrganizeError(`${result.kind} not found`, 404);
		}
	}
}

async function applySemanticEdges(params: {
	supabase: Supabase;
	projectId: string;
	entity: { kind: EntityKind; id: string };
	spec: SemanticEdgeSpec;
	referencesValidated?: boolean;
}): Promise<void> {
	const { supabase, projectId, entity, spec, referencesValidated = false } = params;
	const direction = spec.direction ?? 'outgoing';
	const targets = spec.targets ?? [];
	const mode = spec.mode ?? 'replace';

	if (!referencesValidated) {
		await assertEntityRefsInProject({
			supabase,
			projectId,
			refs: targets,
			allowProject: false
		});
	}

	await applyPlannedSemanticMutation({
		supabase,
		mutation: {
			type: 'semantic',
			entity,
			rel: spec.rel,
			direction,
			mode,
			desiredEdges: buildSemanticMutationEdges({ projectId, entity, spec })
		}
	});
}

async function applyPlannedSemanticMutation(params: {
	supabase: Supabase;
	mutation: PlannedSemanticMutation;
}): Promise<void> {
	const { supabase, mutation } = params;

	if (mutation.mode === 'replace') {
		const deleteQuery = supabase.from('onto_edges').delete();
		const { error } =
			mutation.direction === 'outgoing'
				? await deleteQuery
						.eq('src_kind', mutation.entity.kind)
						.eq('src_id', mutation.entity.id)
						.eq('rel', mutation.rel)
				: await deleteQuery
						.eq('dst_kind', mutation.entity.kind)
						.eq('dst_id', mutation.entity.id)
						.eq('rel', mutation.rel);

		if (error) {
			throw new AutoOrganizeError(error.message, 500);
		}
	}

	if (mutation.desiredEdges.length === 0) return;

	const edges = mutation.desiredEdges.map((edge) => ({
		...edge,
		props: edge.props as JsonObject
	}));
	const { error } = await supabase.from('onto_edges').insert(edges);
	if (error) {
		throw new AutoOrganizeError(error.message, 500);
	}
}

async function ensureProjectEdge(params: {
	supabase: Supabase;
	projectId: string;
	entity: { kind: EntityKind; id: string };
	rel: RelationshipType;
}): Promise<void> {
	// Project membership is now implied by the entity project_id FK. Treat legacy
	// "ensure" requests as cleanup so older callers stop reintroducing direct
	// project edges.
	await removeProjectEdge(params);
}

async function removeProjectEdge(params: {
	supabase: Supabase;
	projectId: string;
	entity: { kind: EntityKind; id: string };
	rel: RelationshipType;
}): Promise<void> {
	const { supabase, projectId, entity, rel } = params;
	const { error } = await supabase
		.from('onto_edges')
		.delete()
		.eq('src_kind', 'project')
		.eq('src_id', projectId)
		.eq('dst_kind', entity.kind)
		.eq('dst_id', entity.id)
		.eq('rel', rel);

	if (error) {
		throw new AutoOrganizeError(error.message, 500);
	}
}

export async function autoOrganizeEntityEdges(request: AutoOrganizeRequest): Promise<void> {
	const {
		supabase,
		projectId,
		entity,
		containment,
		semantic,
		projectEdge,
		referencesValidated = false
	} = request;

	if (containment?.parents) {
		if (!referencesValidated) {
			await assertEntityRefsInProject({
				supabase,
				projectId,
				refs: containment.parents,
				allowProject: true
			});
		}

		await applyContainmentEdges({
			supabase,
			projectId,
			childKind: entity.kind,
			childId: entity.id,
			parents: containment.parents,
			allowProjectFallback: containment.allowProjectFallback ?? true
		});
	}

	if (projectEdge?.mode === 'ensure') {
		await ensureProjectEdge({ supabase, projectId, entity, rel: projectEdge.rel });
	} else if (projectEdge?.mode === 'remove') {
		await removeProjectEdge({ supabase, projectId, entity, rel: projectEdge.rel });
	}

	if (semantic?.length) {
		for (const spec of semantic) {
			await applySemanticEdges({
				supabase,
				projectId,
				entity,
				spec,
				referencesValidated
			});
		}
	}
}

function entityKey(entity: { kind: EntityKind; id: string }): string {
	return `${entity.kind}:${entity.id}`;
}

async function fetchExistingContainmentForPlan(params: {
	supabase: Supabase;
	entity: { kind: EntityKind; id: string };
	resolved: ReturnType<typeof resolveConnections>;
	options?: ConnectionOptions;
}): Promise<{
	edgesByChild: Map<string, ContainmentEdge[]>;
	childrenWithDroppedParents: Set<string>;
}> {
	const { supabase, entity, resolved, options } = params;
	if (options?.skipContainment) {
		return { edgesByChild: new Map(), childrenWithDroppedParents: new Set() };
	}

	const children = new Map<string, { kind: EntityKind; id: string }>();
	const keepsOtherKinds =
		resolved.entityContainment?.mode === 'replace' && Boolean(options?.onlyReplaceKinds);
	if (resolved.entityContainment?.mode === 'merge' || keepsOtherKinds) {
		children.set(entityKey(entity), entity);
	}
	for (const childPlan of resolved.childContainment) {
		if (childPlan.mode === 'merge') {
			children.set(entityKey(childPlan.child), childPlan.child);
		}
	}

	const entries = await Promise.all(
		Array.from(children, async ([key, child]) => {
			const edges = await fetchContainmentEdges({
				supabase,
				childKind: child.kind,
				childId: child.id
			});
			// Existing parents are re-sent as desired (and merge guard) edges; the database
			// rejects soft-deleted ones, so keep live parents only. The dropped link is then
			// replaced, as a plain replace always did.
			const liveEdges = await keepLiveParentEdges(supabase, edges);
			return [key, liveEdges, liveEdges.length < edges.length] as const;
		})
	);

	return {
		edgesByChild: new Map(entries.map(([key, edges]) => [key, edges] as const)),
		childrenWithDroppedParents: new Set(
			entries.filter(([, , dropped]) => dropped).map(([key]) => key)
		)
	};
}

const PARENT_TABLES: Partial<Record<EntityKind, string>> = {
	goal: 'onto_goals',
	milestone: 'onto_milestones',
	plan: 'onto_plans',
	task: 'onto_tasks',
	risk: 'onto_risks'
};

async function keepLiveParentEdges(
	supabase: Supabase,
	edges: ContainmentEdge[]
): Promise<ContainmentEdge[]> {
	if (edges.length === 0) return edges;
	const idsByKind = new Map<EntityKind, string[]>();
	for (const edge of edges) {
		const ids = idsByKind.get(edge.src_kind) ?? [];
		ids.push(edge.src_id);
		idsByKind.set(edge.src_kind, ids);
	}

	const live = new Set<string>();
	await Promise.all(
		Array.from(idsByKind, async ([kind, ids]) => {
			const table = PARENT_TABLES[kind];
			if (!table) {
				for (const id of ids) live.add(`${kind}:${id}`);
				return;
			}
			// Every parent table has id + deleted_at; one table type serves the query.
			const { data, error } = await supabase
				.from(table as 'onto_goals')
				.select('id')
				.in('id', ids)
				.is('deleted_at', null);
			if (error) throw new Error(error.message);
			for (const row of (data ?? []) as Array<{ id: string }>) live.add(`${kind}:${row.id}`);
		})
	);

	return edges.filter((edge) => live.has(`${edge.src_kind}:${edge.src_id}`));
}

export async function applyRelationshipMutationPlan(params: {
	supabase: Supabase;
	projectId: string;
	plan: RelationshipMutationPlan;
}): Promise<void> {
	const { supabase, projectId, plan } = params;
	const { error } = await supabase.rpc('onto_apply_relationship_plan_atomic', {
		p_project_id: projectId,
		p_plan: plan as unknown as Json
	});

	if (!error) return;
	throw relationshipMutationErrorFromDatabase(error) ?? new AutoOrganizeError(error.message, 500);
}

export function relationshipMutationErrorFromDatabase(error: {
	message: string;
}): AutoOrganizeError | null {
	const referenceMatch = /^relationship_reference_not_found:([a-z_]+)$/.exec(error.message);
	if (referenceMatch?.[1]) {
		return new AutoOrganizeError(`${referenceMatch[1]} not found`, 404);
	}

	switch (error.message) {
		case 'relationship_containment_conflict':
			return new AutoOrganizeError(
				'Relationship containment changed; retry the request',
				409
			);
		case 'relationship_plan_access_denied':
			return new AutoOrganizeError('Access denied', 403);
		case 'relationship_plan_project_not_found':
			return new AutoOrganizeError('Project not found', 404);
		case 'relationship_containment_child_not_found':
			return new AutoOrganizeError('Relationship child not found', 404);
		default:
			return null;
	}
}

export async function prepareRelationshipMutationPlan(
	request: AutoOrganizeConnectionsRequest
): Promise<RelationshipMutationPlan> {
	const {
		supabase,
		projectId,
		entity,
		connections = [],
		options,
		referencesValidated = false
	} = request;

	if (connections.length > 0 && !referencesValidated) {
		await assertEntityRefsInProject({
			supabase,
			projectId,
			refs: connections,
			allowProject: true
		});
	}

	const plan = resolveConnections({ entity, connections, options });
	const existing = await fetchExistingContainmentForPlan({
		supabase,
		entity,
		resolved: plan,
		options
	});
	const mutationPlan = buildRelationshipMutationPlan({
		projectId,
		entity,
		resolved: plan,
		options,
		references: connections,
		existingContainmentByChild: existing.edgesByChild,
		childrenWithDroppedParents: existing.childrenWithDroppedParents
	});
	return mutationPlan;
}

export async function autoOrganizeConnections(
	request: AutoOrganizeConnectionsRequest
): Promise<void> {
	const { supabase, projectId } = request;
	const mutationPlan = await prepareRelationshipMutationPlan(request);
	await applyRelationshipMutationPlan({ supabase, projectId, plan: mutationPlan });
}
