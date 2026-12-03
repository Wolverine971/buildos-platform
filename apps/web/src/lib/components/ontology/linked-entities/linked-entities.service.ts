// apps/web/src/lib/components/ontology/linked-entities/linked-entities.service.ts
/**
 * Service layer for LinkedEntities component API interactions.
 *
 * Performance optimizations:
 * - fetchLinkedEntities now skips available entities by default (includeAvailable=false)
 * - fetchAvailableEntities is a new lazy-load function called only when user clicks "Add"
 * - This reduces initial modal load from 8+ queries to just 1 edge query
 *
 * Documentation: /apps/web/docs/features/ontology/LINKED_ENTITIES_COMPONENT.md
 */

import type {
	EntityKind,
	LinkedEntitiesApiResponse,
	LinkedEntitiesResult,
	LinkedEntity,
	AvailableEntity
} from './linked-entities.types';
import { getRelationship } from './linked-entities.types';
import { interpretLink, type LinkInput } from '$lib/services/ontology/link-meaning';
import { CONTAINMENT_RELS } from '$lib/services/ontology/containment-organizer';
import { logOntologyClientError } from '$lib/utils/ontology-client-logger';

type ParentRef = {
	kind: EntityKind;
	id: string;
	is_primary?: boolean;
	/** Set for links that are not the home: the task/plan supports this goal or aims at this milestone. */
	rel?: 'supports_goal' | 'targets_milestone';
};

// Children whose parents are sent as a labelled `connections` list, so "supports" and
// "aims at" links stay what they are instead of competing for the home slot.
const CONNECTIONS_CHILD_KINDS = new Set<EntityKind>(['task', 'plan']);

const PARENTING_RULES: Record<string, { childKind: EntityKind; parentKind: EntityKind }> = {
	'plan-task': { childKind: 'task', parentKind: 'plan' },
	'task-plan': { childKind: 'task', parentKind: 'plan' },
	'goal-task': { childKind: 'task', parentKind: 'goal' },
	'task-goal': { childKind: 'task', parentKind: 'goal' },
	'goal-plan': { childKind: 'plan', parentKind: 'goal' },
	'plan-goal': { childKind: 'plan', parentKind: 'goal' },
	'milestone-plan': { childKind: 'plan', parentKind: 'milestone' },
	'plan-milestone': { childKind: 'plan', parentKind: 'milestone' },
	'goal-milestone': { childKind: 'milestone', parentKind: 'goal' },
	'milestone-goal': { childKind: 'milestone', parentKind: 'goal' }
};

// Every kind of home a child can already have. Missing one here means the picker sends a
// parent list without it and the server deletes that link (the 2026-12-03 bug).
const ALLOWED_PARENTS_BY_CHILD: Partial<Record<EntityKind, EntityKind[]>> = {
	task: ['plan', 'milestone', 'goal'],
	plan: ['milestone', 'goal'],
	milestone: ['goal'],
	requirement: ['milestone', 'goal'],
	event: ['task']
};

const PARENT_ENDPOINTS: Partial<Record<EntityKind, string>> = {
	task: '/api/onto/tasks',
	plan: '/api/onto/plans',
	milestone: '/api/onto/milestones'
};

interface InFlightLinkedEntityRequest {
	promise: Promise<LinkedEntitiesApiResponse>;
	controller: AbortController;
	consumers: Set<symbol>;
	settled: boolean;
}

const inFlightLinkedEntityRequests = new Map<string, InFlightLinkedEntityRequest>();

function abortError(signal: AbortSignal): unknown {
	return signal.reason ?? new DOMException('The operation was aborted', 'AbortError');
}

function consumeLinkedEntityRequest(
	requestKey: string,
	request: InFlightLinkedEntityRequest,
	signal?: AbortSignal
): Promise<LinkedEntitiesApiResponse> {
	if (signal?.aborted) return Promise.reject(abortError(signal));

	const consumer = Symbol(requestKey);
	request.consumers.add(consumer);

	return new Promise((resolve, reject) => {
		let finished = false;

		const release = (abortIfLast: boolean) => {
			if (!request.consumers.delete(consumer)) return;

			if (abortIfLast && request.consumers.size === 0 && !request.settled) {
				// Remove the abandoned request before aborting. A transport may ignore abort, and a
				// later consumer must start a fresh request rather than reuse abandoned work.
				if (inFlightLinkedEntityRequests.get(requestKey) === request) {
					inFlightLinkedEntityRequests.delete(requestKey);
				}
				request.controller.abort();
			}
		};

		const finish = (
			settle: (
				value: LinkedEntitiesApiResponse | PromiseLike<LinkedEntitiesApiResponse>
			) => void,
			value: LinkedEntitiesApiResponse
		) => {
			if (finished) return;
			finished = true;
			signal?.removeEventListener('abort', handleAbort);
			release(false);
			settle(value);
		};

		const fail = (reason: unknown) => {
			if (finished) return;
			finished = true;
			signal?.removeEventListener('abort', handleAbort);
			release(false);
			reject(reason);
		};

		const handleAbort = () => {
			if (finished || !signal) return;
			finished = true;
			signal.removeEventListener('abort', handleAbort);
			release(true);
			reject(abortError(signal));
		};

		signal?.addEventListener('abort', handleAbort, { once: true });
		request.promise.then((value) => finish(resolve, value), fail);
	});
}

/**
 * Fetch linked entities for a source entity.
 * By default, skips fetching available entities for performance.
 *
 * @param sourceId - Source entity ID
 * @param sourceKind - Source entity kind
 * @param projectId - Project context
 * @param options.includeAvailable - Whether to fetch available entities (default: false)
 */
export async function fetchLinkedEntities(
	sourceId: string,
	sourceKind: EntityKind,
	projectId: string,
	options: { includeAvailable?: boolean; signal?: AbortSignal } = {}
): Promise<LinkedEntitiesApiResponse> {
	const { includeAvailable = false, signal } = options;
	if (signal?.aborted) throw abortError(signal);

	const requestKey = `${projectId}:${sourceKind}:${sourceId}:${includeAvailable}`;
	let request = inFlightLinkedEntityRequests.get(requestKey);

	if (!request) {
		const controller = new AbortController();
		const uncachedRequest = fetchLinkedEntitiesUncached(
			sourceId,
			sourceKind,
			projectId,
			includeAvailable,
			controller.signal
		);
		const newRequest: InFlightLinkedEntityRequest = {
			controller,
			consumers: new Set(),
			settled: false,
			promise: uncachedRequest
		};
		newRequest.promise = uncachedRequest.finally(() => {
			newRequest.settled = true;
			if (inFlightLinkedEntityRequests.get(requestKey) === newRequest) {
				inFlightLinkedEntityRequests.delete(requestKey);
			}
		});
		request = newRequest;
		inFlightLinkedEntityRequests.set(requestKey, newRequest);
	}

	return consumeLinkedEntityRequest(requestKey, request, signal);
}

async function fetchLinkedEntitiesUncached(
	sourceId: string,
	sourceKind: EntityKind,
	projectId: string,
	includeAvailable: boolean,
	signal: AbortSignal
): Promise<LinkedEntitiesApiResponse> {
	const params = new URLSearchParams({
		sourceId,
		sourceKind,
		projectId,
		includeAvailable: includeAvailable.toString()
	});

	const response = await fetch(`/api/onto/edges/linked?${params}`, { signal });

	if (!response.ok) {
		const error = await response
			.json()
			.catch(() => ({ error: 'Failed to fetch linked entities' }));
		void logOntologyClientError(error, {
			endpoint: '/api/onto/edges/linked',
			method: 'GET',
			projectId,
			entityType: 'edge',
			operation: 'edges_fetch_linked',
			metadata: { sourceId, sourceKind, includeAvailable }
		});
		throw new Error(error.error || 'Failed to fetch linked entities');
	}

	const result = await response.json();
	return result.data;
}

/**
 * Fetch available entities for linking - called lazily when user clicks "Add".
 * This is a performance optimization - only fetches entities for the specific kind needed.
 *
 * @param sourceId - Source entity ID
 * @param sourceKind - Source entity kind
 * @param projectId - Project context
 * @param targetKind - Kind of entities to fetch
 * @param linkedIds - IDs of already-linked entities (to mark isLinked)
 */
export async function fetchAvailableEntities(
	sourceId: string,
	sourceKind: EntityKind,
	projectId: string,
	targetKind: EntityKind,
	linkedIds: string[],
	options: { signal?: AbortSignal } = {}
): Promise<AvailableEntity[]> {
	const params = new URLSearchParams({
		sourceId,
		sourceKind,
		projectId,
		targetKind,
		linkedIds: linkedIds.join(',')
	});

	const response = await fetch(`/api/onto/edges/available?${params}`, {
		signal: options.signal
	});

	if (!response.ok) {
		const error = await response
			.json()
			.catch(() => ({ error: 'Failed to fetch available entities' }));
		void logOntologyClientError(error, {
			endpoint: '/api/onto/edges/available',
			method: 'GET',
			projectId,
			entityType: 'edge',
			operation: 'edges_fetch_available',
			metadata: { sourceId, sourceKind, targetKind }
		});
		throw new Error(error.error || 'Failed to fetch available entities');
	}

	const result = await response.json();
	return result.data?.entities || [];
}

function flattenLinkedEntities(
	linked: LinkedEntitiesResult
): Array<{ kind: EntityKind; entity: LinkedEntity }> {
	// Defensive: handle undefined properties gracefully
	const entries: Array<[EntityKind, LinkedEntity[]]> = [
		['task', linked.tasks ?? []],
		['plan', linked.plans ?? []],
		['goal', linked.goals ?? []],
		['milestone', linked.milestones ?? []],
		['document', linked.documents ?? []],
		['risk', linked.risks ?? []],
		['event', linked.events ?? []],
		['requirement', linked.requirements ?? []]
	];

	const flattened: Array<{ kind: EntityKind; entity: LinkedEntity }> = [];
	for (const [kind, entities] of entries) {
		for (const entity of entities) {
			flattened.push({ kind, entity });
		}
	}

	return flattened;
}

async function fetchExistingParents(
	childKind: EntityKind,
	childId: string,
	projectId: string
): Promise<ParentRef[]> {
	const allowedParents = ALLOWED_PARENTS_BY_CHILD[childKind] ?? [];
	if (allowedParents.length === 0) return [];

	const result = await fetchLinkedEntities(childId, childKind, projectId, {
		includeAvailable: false
	});

	// The server treats this list as the full set: home links plus the goals the child
	// supports and the milestones it aims at. Leaving any out deletes it.
	const parents: ParentRef[] = [];
	for (const { kind, entity } of flattenLinkedEntities(result.linkedEntities)) {
		if (!allowedParents.includes(kind)) continue;
		const link = interpretLink(linkedEdge(childId, childKind, entity, kind));
		if (link.meaning === 'home' && link.child.id === childId) {
			parents.push({ kind, id: entity.id });
		} else if (!CONNECTIONS_CHILD_KINDS.has(childKind)) {
			continue;
		} else if (link.meaning === 'supports_goal' && link.work.id === childId) {
			parents.push({ kind, id: entity.id, rel: 'supports_goal' });
		} else if (
			link.meaning === 'aims_at_milestone' &&
			link.work.id === childId &&
			childKind === 'task'
		) {
			// Only task -> milestone aims links have a database write path.
			parents.push({ kind, id: entity.id, rel: 'targets_milestone' });
		}
	}

	return parents;
}

/** Rebuild the stored link between the entity a popup is about and one linked entity. */
function linkedEdge(
	entityId: string,
	entityKind: EntityKind,
	linked: LinkedEntity,
	linkedKind: EntityKind
): LinkInput {
	return linked.edge_direction === 'outgoing'
		? {
				src_kind: entityKind,
				src_id: entityId,
				dst_kind: linkedKind,
				dst_id: linked.id,
				rel: linked.edge_rel
			}
		: {
				src_kind: linkedKind,
				src_id: linked.id,
				dst_kind: entityKind,
				dst_id: entityId,
				rel: linked.edge_rel
			};
}

function mergeParents(existing: ParentRef[], additions: ParentRef[]): ParentRef[] {
	const merged = new Map<string, ParentRef>();
	for (const parent of existing) {
		merged.set(`${parent.kind}:${parent.id}`, parent);
	}
	for (const parent of additions) {
		const key = `${parent.kind}:${parent.id}`;
		if (!merged.has(key)) {
			merged.set(key, parent);
		}
	}
	return Array.from(merged.values());
}

async function updateEntityParents(
	childKind: EntityKind,
	childId: string,
	parents: ParentRef[],
	projectId?: string
): Promise<void> {
	const endpoint = PARENT_ENDPOINTS[childKind];
	if (!endpoint) {
		throw new Error(`Unsupported parent update for ${childKind}`);
	}

	const body = CONNECTIONS_CHILD_KINDS.has(childKind)
		? {
				connections: parents.map(({ kind, id, rel }) => (rel ? { kind, id, rel } : { kind, id }))
			}
		: { parents: parents.map(({ kind, id }) => ({ kind, id })) };

	const response = await fetch(`${endpoint}/${childId}`, {
		method: 'PATCH',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body)
	});

	if (!response.ok) {
		const error = await response.json().catch(() => ({ error: 'Failed to update links' }));
		void logOntologyClientError(error, {
			endpoint: `${endpoint}/${childId}`,
			method: 'PATCH',
			projectId,
			entityType: childKind,
			entityId: childId,
			operation: 'edges_update_parents'
		});
		throw new Error(error.error || 'Failed to update links');
	}
}

async function addParentsToChild(params: {
	childKind: EntityKind;
	childId: string;
	parentKind: EntityKind;
	parentIds: string[];
	projectId: string;
}): Promise<void> {
	const { childKind, childId, parentKind, parentIds, projectId } = params;
	const existingParents = await fetchExistingParents(childKind, childId, projectId);
	const newParents = parentIds.map((id) => ({ kind: parentKind, id }));
	const mergedParents = mergeParents(existingParents, newParents);
	await updateEntityParents(childKind, childId, mergedParents, projectId);
}

/**
 * Create edge relationships between entities.
 */
export async function createEdges(
	sourceId: string,
	sourceKind: EntityKind,
	targetIds: string[],
	targetKind: EntityKind
): Promise<{ created: number }> {
	const rel = getRelationship(sourceKind, targetKind);

	const edges = targetIds.map((targetId) => ({
		src_kind: sourceKind,
		src_id: sourceId,
		dst_kind: targetKind,
		dst_id: targetId,
		rel
	}));

	const response = await fetch('/api/onto/edges', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ edges })
	});

	if (!response.ok) {
		const error = await response.json().catch(() => ({ error: 'Failed to create links' }));
		void logOntologyClientError(error, {
			endpoint: '/api/onto/edges',
			method: 'POST',
			entityType: 'edge',
			operation: 'edges_create',
			metadata: { sourceId, sourceKind, targetKind }
		});
		throw new Error(error.error || 'Failed to create links');
	}

	const result = await response.json();
	return result.data;
}

export async function linkEntities(params: {
	sourceId: string;
	sourceKind: EntityKind;
	targetIds: string[];
	targetKind: EntityKind;
	projectId: string;
}): Promise<{ created: number }> {
	const { sourceId, sourceKind, targetIds, targetKind, projectId } = params;
	const rule = PARENTING_RULES[`${sourceKind}-${targetKind}`];

	if (!rule) {
		return createEdges(sourceId, sourceKind, targetIds, targetKind);
	}

	if (rule.childKind === sourceKind) {
		await addParentsToChild({
			childKind: rule.childKind,
			childId: sourceId,
			parentKind: rule.parentKind,
			parentIds: targetIds,
			projectId
		});
		return { created: targetIds.length };
	}

	const tasks = targetIds.map((targetId) =>
		addParentsToChild({
			childKind: rule.childKind,
			childId: targetId,
			parentKind: rule.parentKind,
			parentIds: [sourceId],
			projectId
		})
	);

	await Promise.all(tasks);
	return { created: targetIds.length };
}

/**
 * Delete an edge by ID.
 */
export async function deleteEdge(edgeId: string): Promise<void> {
	const response = await fetch(`/api/onto/edges/${edgeId}`, {
		method: 'DELETE'
	});

	if (!response.ok) {
		const error = await response.json().catch(() => ({ error: 'Failed to remove link' }));
		void logOntologyClientError(error, {
			endpoint: `/api/onto/edges/${edgeId}`,
			method: 'DELETE',
			entityType: 'edge',
			entityId: edgeId,
			operation: 'edges_delete'
		});
		throw new Error(error.error || 'Failed to remove link');
	}
}

export async function unlinkEntity(params: {
	sourceId: string;
	sourceKind: EntityKind;
	linkedEntity: LinkedEntity;
	linkedKind: EntityKind;
	projectId: string;
}): Promise<void> {
	const { sourceId, sourceKind, linkedEntity, linkedKind, projectId } = params;
	const link = interpretLink(linkedEdge(sourceId, sourceKind, linkedEntity, linkedKind));

	// Only home links of kinds with a parent endpoint go through the parent list;
	// everything else (docs, supports, events, ...) is one plain edge delete.
	// A home stored under an old name (e.g. "has") is outside the server's parent list,
	// so the parent update would leave it in place: delete that row directly.
	const isCurrentHomeName = CONTAINMENT_RELS.includes(
		linkedEntity.edge_rel as (typeof CONTAINMENT_RELS)[number]
	);
	if (
		link.meaning !== 'home' ||
		!isCurrentHomeName ||
		!PARENT_ENDPOINTS[link.child.kind as EntityKind]
	) {
		return deleteEdge(linkedEntity.edge_id);
	}

	const childKind = link.child.kind as EntityKind;
	const childId = link.child.id;
	const parentId = link.parent.id;
	const parentKind = link.parent.kind as EntityKind;

	const existingParents = await fetchExistingParents(childKind, childId, projectId);
	const remainingParents = existingParents.filter(
		(parent) => !(parent.kind === parentKind && parent.id === parentId)
	);

	await updateEntityParents(childKind, childId, remainingParents, projectId);
}

/**
 * Filter available entities by search query.
 */
export function filterEntities(entities: AvailableEntity[], query: string): AvailableEntity[] {
	if (!query.trim()) return entities;

	const lowerQuery = query.toLowerCase();
	return entities.filter((entity) => {
		const name = (entity.name || entity.title || '').toLowerCase();
		return name.includes(lowerQuery);
	});
}
