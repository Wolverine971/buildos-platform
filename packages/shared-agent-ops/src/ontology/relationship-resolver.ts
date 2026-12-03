// packages/shared-agent-ops/src/ontology/relationship-resolver.ts
/**
 * Resolves connections into containment and semantic edge plans.
 */

import type { EntityKind, RelationshipToken, RelationshipType } from './edge-direction';
import { normalizeEdgeDirection, VALID_RELS } from './edge-direction';
import { normalizeRelationshipToken } from './edge-relationship-resolver';
import {
	buildContainmentEdges,
	containmentEdgeToParent,
	type ContainmentEdge,
	type ParentRef
} from './containment-organizer';
import {
	REFERENCE_TARGET_KINDS,
	SUPPORTS_GOAL_KINDS,
	TARGETS_MILESTONE_KINDS,
	TASK_DISALLOWS_PROJECT_FALLBACK_KINDS,
	getAllowedParents,
	isContainmentRel,
	selectPreferredParents
} from './relationship-policy';

export type ConnectionRef = {
	kind: EntityKind;
	id: string;
	intent?: 'containment' | 'semantic';
	rel?: RelationshipToken;
};

export type ConnectionOptions = {
	allowProjectFallback?: boolean;
	allowMultiParent?: boolean;
	mode?: 'replace' | 'merge';
	explicitKinds?: EntityKind[];
	skipContainment?: boolean;
	/**
	 * Replace mode only: the parent kinds this request is changing. Existing home links of
	 * every other kind are kept. "Set this task's goal" passes ['goal'] so the task keeps its
	 * plan. Leave unset when the request carries the full parent list.
	 */
	onlyReplaceKinds?: EntityKind[];
};

export type ResolvedSemanticEdge = {
	rel: RelationshipType;
	direction?: 'outgoing' | 'incoming';
	targets?: ParentRef[];
	mode?: 'replace' | 'merge';
	props?: Record<string, unknown> | ((target: ParentRef) => Record<string, unknown>);
};

export type ChildContainmentPlan = {
	child: { kind: EntityKind; id: string };
	parent: ParentRef;
	mode: 'replace' | 'merge';
};

export type RelationshipPlan = {
	entityContainment?: {
		parents: ParentRef[];
		allowProjectFallback: boolean;
		allowMultiParent: boolean;
		mode: 'replace' | 'merge';
	};
	entitySemantic: ResolvedSemanticEdge[];
	entityProjectEdge?: { rel: RelationshipType; mode: 'ensure' | 'remove' };
	childContainment: ChildContainmentPlan[];
};

export type PlannedRelationshipEdge = {
	project_id: string;
	src_kind: EntityKind;
	src_id: string;
	dst_kind: EntityKind;
	dst_id: string;
	rel: RelationshipType;
	props: Record<string, unknown>;
};

export type PlannedContainmentMutation = {
	type: 'containment';
	child: { kind: EntityKind; id: string };
	/** Exact merge input. Null means replacement semantics do not require a CAS guard. */
	expectedEdges: ContainmentEdge[] | null;
	desiredEdges: ContainmentEdge[];
};

export type PlannedRelationshipReference = {
	kind: EntityKind;
	id: string;
};

export type PlannedSemanticMutation = {
	type: 'semantic';
	entity: { kind: EntityKind; id: string };
	rel: RelationshipType;
	direction: 'outgoing' | 'incoming';
	mode: 'replace' | 'merge';
	desiredEdges: PlannedRelationshipEdge[];
};

export type PlannedProjectEdgeMutation = {
	type: 'project_edge';
	entity: { kind: EntityKind; id: string };
	rel: RelationshipType;
	mode: 'remove';
};

/**
 * Serializable write plan produced after relationship intent is resolved.
 * It contains no callbacks or policy decisions, so it can be consumed by the
 * current application applier and, later, by one database transaction.
 */
export type RelationshipMutationPlan = {
	references: PlannedRelationshipReference[];
	entityContainment: PlannedContainmentMutation | null;
	semantic: PlannedSemanticMutation[];
	projectEdges: PlannedProjectEdgeMutation[];
	childContainment: PlannedContainmentMutation[];
};

function entityKey(entity: { kind: EntityKind; id: string }): string {
	return `${entity.kind}:${entity.id}`;
}

function mergeParents(existing: ParentRef[], additions: ParentRef[]): ParentRef[] {
	const merged = new Map<string, ParentRef>();
	for (const parent of existing) {
		merged.set(entityKey(parent), parent);
	}
	for (const parent of additions) {
		const key = entityKey(parent);
		if (!merged.has(key)) merged.set(key, parent);
	}
	return Array.from(merged.values());
}

export function buildSemanticMutationEdges(params: {
	projectId: string;
	entity: { kind: EntityKind; id: string };
	spec: ResolvedSemanticEdge;
}): PlannedRelationshipEdge[] {
	const { projectId, entity, spec } = params;
	const direction = spec.direction ?? 'outgoing';

	return (spec.targets ?? []).map((target) => {
		const extraProps =
			typeof spec.props === 'function' ? spec.props(target) : (spec.props ?? {});
		const props = { is_primary: target.is_primary ?? false, ...extraProps };

		if (direction === 'outgoing') {
			return {
				project_id: projectId,
				src_kind: entity.kind,
				src_id: entity.id,
				dst_kind: target.kind,
				dst_id: target.id,
				rel: spec.rel,
				props
			};
		}

		return {
			project_id: projectId,
			src_kind: target.kind,
			src_id: target.id,
			dst_kind: entity.kind,
			dst_id: entity.id,
			rel: spec.rel,
			props
		};
	});
}

export function buildRelationshipMutationPlan(params: {
	projectId: string;
	entity: { kind: EntityKind; id: string };
	resolved: RelationshipPlan;
	options?: ConnectionOptions;
	references?: ParentRef[];
	existingContainmentByChild?: ReadonlyMap<string, ContainmentEdge[]>;
	/**
	 * Children (by "kind:id") whose existing list above dropped links to soft-deleted
	 * parents. Their merge goes out without the compare-and-swap guard, because the database
	 * rejects a guard that names a deleted parent.
	 */
	childrenWithDroppedParents?: ReadonlySet<string>;
}): RelationshipMutationPlan {
	const {
		projectId,
		entity,
		resolved,
		options,
		references: rawReferences = [],
		existingContainmentByChild = new Map(),
		childrenWithDroppedParents = new Set<string>()
	} = params;
	const skipContainment = options?.skipContainment ?? false;
	let entityContainment: PlannedContainmentMutation | null = null;
	const childContainment: PlannedContainmentMutation[] = [];
	const references = Array.from(
		new Map(
			rawReferences.map((reference) => [
				entityKey(reference),
				{ kind: reference.kind, id: reference.id }
			])
		).values()
	);

	// Goal or milestone parents that lose the single home slot are kept as
	// supports_goal / targets_milestone links instead of being dropped.
	const demotedParents: Array<{
		rel: RelationshipType;
		direction: 'outgoing' | 'incoming';
		target: ParentRef;
	}> = [];

	if (!skipContainment && resolved.entityContainment) {
		const containment = resolved.entityContainment;
		const keptKinds = keptParentKinds(containment.mode, options);
		const existingEdges: ContainmentEdge[] =
			containment.mode === 'merge' || keptKinds
				? (existingContainmentByChild.get(entityKey(entity)) ?? [])
				: [];
		// Merge keeps its compare-and-swap guard. A kept-kinds replace stays a plain replace
		// (no guard): its existing list holds live parents only, and the database rejects a
		// guard that names a soft-deleted parent.
		const expectedEdges =
			containment.mode === 'merge' && !childrenWithDroppedParents.has(entityKey(entity))
				? existingEdges
				: null;
		const existingParents: ParentRef[] = existingEdges
			.map(containmentEdgeToParent)
			.filter((parent: ParentRef) => !keptKinds || keptKinds(parent.kind));
		const parents = mergeParents(existingParents, containment.parents);
		const desiredEdges = buildContainmentEdges({
			projectId,
			childKind: entity.kind,
			childId: entity.id,
			parents,
			allowProjectFallback: containment.allowProjectFallback,
			allowMultiParent: containment.allowMultiParent
		});

		entityContainment = {
			type: 'containment',
			child: entity,
			expectedEdges,
			desiredEdges
		};

		const homes = new Set(desiredEdges.map((edge) => `${edge.src_kind}:${edge.src_id}`));
		for (const parent of parents) {
			if (homes.has(entityKey(parent))) continue;
			if (parent.kind === 'goal' && SUPPORTS_GOAL_KINDS.has(entity.kind)) {
				demotedParents.push({
					rel: 'supports_goal',
					direction: 'outgoing',
					target: { kind: parent.kind, id: parent.id }
				});
			} else if (parent.kind === 'milestone' && entity.kind === 'task') {
				// Only task -> milestone targets_milestone has a database write path today
				// (onto_apply_task_update_relationship_plan_atomic).
				demotedParents.push({
					rel: 'targets_milestone',
					direction: 'outgoing',
					target: { kind: parent.kind, id: parent.id }
				});
			}
		}
	}

	// Other children's goal homes that lose the slot to this entity: kept as
	// child supports_goal goal, rooted at the child (the database accepts any live root).
	const childDemotions: PlannedSemanticMutation[] = [];

	if (!skipContainment) {
		for (const childPlan of resolved.childContainment) {
			const childKey = entityKey(childPlan.child);
			const existingChildEdges: ContainmentEdge[] =
				childPlan.mode === 'merge' ? (existingContainmentByChild.get(childKey) ?? []) : [];
			const expectedEdges =
				childPlan.mode === 'merge' && !childrenWithDroppedParents.has(childKey)
					? existingChildEdges
					: null;
			const existingParents = existingChildEdges.map(containmentEdgeToParent);
			const parents = mergeParents(existingParents, [childPlan.parent]);
			const desiredEdges = buildContainmentEdges({
				projectId,
				childKind: childPlan.child.kind,
				childId: childPlan.child.id,
				parents,
				allowProjectFallback: true,
				allowMultiParent: options?.allowMultiParent ?? false
			});

			childContainment.push({
				type: 'containment',
				child: childPlan.child,
				expectedEdges,
				desiredEdges
			});

			// This entity lost the child's home slot (e.g. the plan already sits under a
			// milestone): keep a goal link as child supports_goal this goal.
			const isHome = desiredEdges.some(
				(edge) => edge.src_kind === entity.kind && edge.src_id === entity.id
			);
			if (!isHome) {
				const child = { kind: childPlan.child.kind, id: childPlan.child.id };
				// Only supports_goal: an incoming targets_milestone has no database write path.
				if (entity.kind === 'goal' && SUPPORTS_GOAL_KINDS.has(child.kind)) {
					demotedParents.push({
						rel: 'supports_goal',
						direction: 'incoming',
						target: child
					});
				}
			}

			if (SUPPORTS_GOAL_KINDS.has(childPlan.child.kind)) {
				const homes = new Set(
					desiredEdges.map((edge) => `${edge.src_kind}:${edge.src_id}`)
				);
				const lostGoals = parents.filter(
					(parent) =>
						parent.kind === 'goal' &&
						!homes.has(entityKey(parent)) &&
						!(parent.kind === entity.kind && parent.id === entity.id)
				);
				if (lostGoals.length > 0) {
					const child = { kind: childPlan.child.kind, id: childPlan.child.id };
					childDemotions.push({
						type: 'semantic',
						entity: child,
						rel: 'supports_goal',
						direction: 'outgoing',
						mode: 'merge',
						desiredEdges: buildSemanticMutationEdges({
							projectId,
							entity: child,
							spec: {
								rel: 'supports_goal',
								direction: 'outgoing',
								targets: lostGoals.map((goal) => ({
									kind: goal.kind,
									id: goal.id
								})),
								mode: 'merge'
							}
						})
					});
				}
			}
		}
	}

	const semanticSpecs = withDemotedParents(resolved.entitySemantic, demotedParents);
	const entitySemantic = semanticSpecs.map(
		(spec): PlannedSemanticMutation => ({
			type: 'semantic',
			entity,
			rel: spec.rel,
			direction: spec.direction ?? 'outgoing',
			mode: spec.mode ?? 'replace',
			desiredEdges: buildSemanticMutationEdges({ projectId, entity, spec })
		})
	);
	const semantic = [...entitySemantic, ...childDemotions];

	const projectEdges: PlannedProjectEdgeMutation[] = resolved.entityProjectEdge
		? [
				{
					type: 'project_edge',
					entity,
					rel: resolved.entityProjectEdge.rel,
					mode: 'remove'
				}
			]
		: [];

	return { references, entityContainment, semantic, projectEdges, childContainment };
}

/**
 * In replace mode with `onlyReplaceKinds`, existing parents of other kinds are kept.
 * Returns a predicate for "keep this existing parent", or null when nothing is kept.
 */
function keptParentKinds(
	mode: 'replace' | 'merge',
	options?: ConnectionOptions
): ((kind: EntityKind) => boolean) | null {
	if (mode !== 'replace' || !options?.onlyReplaceKinds) return null;
	const replaced = new Set<EntityKind>(options.onlyReplaceKinds);
	return (kind) => !replaced.has(kind);
}

function withDemotedParents(
	specs: ResolvedSemanticEdge[],
	demoted: Array<{
		rel: RelationshipType;
		direction: 'outgoing' | 'incoming';
		target: ParentRef;
	}>
): ResolvedSemanticEdge[] {
	if (demoted.length === 0) return specs;
	const result = specs.map((spec) => ({ ...spec, targets: [...(spec.targets ?? [])] }));
	for (const { rel, direction, target } of demoted) {
		let spec = result.find(
			(candidate) =>
				candidate.rel === rel && (candidate.direction ?? 'outgoing') === direction
		);
		if (!spec) {
			spec = { rel, direction, targets: [], mode: 'merge' };
			result.push(spec);
		}
		const targets = spec.targets ?? [];
		if (
			!targets.some((existing) => existing.kind === target.kind && existing.id === target.id)
		) {
			targets.push(target);
		}
		spec.targets = targets;
	}
	return result;
}

function dedupeConnections(
	entity: { kind: EntityKind; id: string },
	connections: ConnectionRef[]
): ConnectionRef[] {
	const deduped = new Map<string, ConnectionRef>();
	for (const connection of connections) {
		if (!connection?.kind || !connection.id) continue;
		if (connection.kind === entity.kind && connection.id === entity.id) continue;
		const key = `${connection.kind}:${connection.id}`;
		if (!deduped.has(key)) {
			deduped.set(key, connection);
			continue;
		}
		const existing = deduped.get(key);
		if (!existing) continue;
		if ((existing.rel || existing.intent) && !(connection.rel || connection.intent)) continue;
		deduped.set(key, connection);
	}
	return Array.from(deduped.values());
}

function addSemanticEdge(
	semantic: Map<string, ResolvedSemanticEdge>,
	rel: RelationshipType,
	direction: 'outgoing' | 'incoming',
	target: ParentRef
): void {
	const key = `${rel}:${direction}`;
	const existing = semantic.get(key);
	if (!existing) {
		semantic.set(key, {
			rel,
			direction,
			targets: [target],
			mode: 'replace'
		});
		return;
	}

	const targets = existing.targets ?? [];
	if (
		!targets.some(
			(existingTarget) =>
				existingTarget.kind === target.kind && existingTarget.id === target.id
		)
	) {
		targets.push(target);
		existing.targets = targets;
	}
}

function ensureSemanticRel(
	semantic: Map<string, ResolvedSemanticEdge>,
	rel: RelationshipType,
	direction: 'outgoing' | 'incoming'
): void {
	const key = `${rel}:${direction}`;
	if (semantic.has(key)) return;
	semantic.set(key, { rel, direction, targets: [], mode: 'replace' });
}

function inferReferenceDirection(
	entity: { kind: EntityKind; id: string },
	connection: ConnectionRef
): { direction: 'outgoing' | 'incoming'; target: ParentRef } {
	const entityIsTarget =
		REFERENCE_TARGET_KINDS.has(entity.kind) ||
		(entity.kind === 'document' && connection.kind !== 'document');

	if (entityIsTarget) {
		return {
			direction: 'incoming',
			target: { kind: connection.kind, id: connection.id }
		};
	}

	return {
		direction: 'outgoing',
		target: { kind: connection.kind, id: connection.id }
	};
}

function resolveExplicitSemanticEdge(
	entity: { kind: EntityKind; id: string },
	connection: ConnectionRef
): {
	normalizedEdge: NonNullable<ReturnType<typeof normalizeEdgeDirection>>;
	rawRelToken: string;
} | null {
	if (!connection.rel) return null;

	const rawRelToken = normalizeRelationshipToken(connection.rel);
	if (!rawRelToken || !VALID_RELS.includes(rawRelToken)) {
		return null;
	}

	const normalizedEdge = normalizeEdgeDirection({
		src_kind: entity.kind,
		src_id: entity.id,
		dst_kind: connection.kind,
		dst_id: connection.id,
		rel: rawRelToken
	});

	if (!normalizedEdge) {
		return null;
	}

	return { normalizedEdge, rawRelToken };
}

function addExplicitSemantic(
	entity: { kind: EntityKind; id: string },
	connection: ConnectionRef,
	semantic: Map<string, ResolvedSemanticEdge>
): void {
	const resolved = resolveExplicitSemanticEdge(entity, connection);
	if (!resolved) return;

	const { normalizedEdge, rawRelToken } = resolved;

	if (normalizedEdge.rel === 'references' && rawRelToken === 'references') {
		const { direction, target } = inferReferenceDirection(entity, connection);
		addSemanticEdge(semantic, normalizedEdge.rel, direction, target);
		return;
	}

	const direction = normalizedEdge.src_id === entity.id ? 'outgoing' : 'incoming';
	const target =
		direction === 'outgoing'
			? { kind: normalizedEdge.dst_kind, id: normalizedEdge.dst_id }
			: { kind: normalizedEdge.src_kind, id: normalizedEdge.src_id };

	addSemanticEdge(semantic, normalizedEdge.rel, direction, target);
}

export function resolveConnections(params: {
	entity: { kind: EntityKind; id: string };
	connections?: ConnectionRef[];
	options?: ConnectionOptions;
}): RelationshipPlan {
	const { entity, connections = [], options } = params;
	const allowMultiParent = options?.allowMultiParent ?? false;
	const mode: 'replace' | 'merge' = options?.mode ?? 'replace';
	const allowProjectFallback = options?.allowProjectFallback ?? true;
	const explicitKinds = new Set(options?.explicitKinds ?? []);

	const dedupedConnections = dedupeConnections(entity, connections);
	const hasTaskStructuralConnection =
		entity.kind === 'task' &&
		dedupedConnections.some((connection) =>
			TASK_DISALLOWS_PROJECT_FALLBACK_KINDS.has(connection.kind)
		);

	const allowedParents = getAllowedParents(entity.kind);
	const parentCandidates: ParentRef[] = [];

	for (const connection of dedupedConnections) {
		if (connection.intent === 'semantic') continue;
		if (connection.rel && !isContainmentRel(connection.rel)) continue;
		if (!allowedParents.includes(connection.kind)) continue;
		if (connection.kind === entity.kind && allowedParents.includes(connection.kind)) {
			continue;
		}
		parentCandidates.push({ kind: connection.kind, id: connection.id });
	}

	const selectedParents = selectPreferredParents({
		childKind: entity.kind,
		parents: parentCandidates,
		allowMultiParent
	});
	const selectedParentKinds = new Set(selectedParents.map((parent) => parent.kind));

	const childContainmentMap = new Map<string, ChildContainmentPlan>();
	const semantic = new Map<string, ResolvedSemanticEdge>();

	for (const connection of dedupedConnections) {
		const isExplicitSemantic = Boolean(connection.rel && !isContainmentRel(connection.rel));
		const isExplicitContainment = Boolean(connection.intent === 'containment');

		if (isExplicitSemantic) {
			addExplicitSemantic(entity, connection, semantic);
			continue;
		}

		if (!isExplicitContainment && connection.intent === 'semantic') {
			// Explicit semantic intent without rel falls back to references when possible.
			if (
				REFERENCE_TARGET_KINDS.has(connection.kind) ||
				REFERENCE_TARGET_KINDS.has(entity.kind)
			) {
				const { direction, target } = inferReferenceDirection(entity, connection);
				addSemanticEdge(semantic, 'references', direction, target);
			}
			continue;
		}

		const childAllowedParents = getAllowedParents(connection.kind);
		const isChildContainment = childAllowedParents.includes(entity.kind);
		if (isChildContainment) {
			const key = `${connection.kind}:${connection.id}`;
			childContainmentMap.set(key, {
				child: { kind: connection.kind, id: connection.id },
				parent: { kind: entity.kind, id: entity.id },
				mode: 'merge'
			});
			continue;
		}

		if (entity.kind === 'task' && connection.kind === 'task') {
			addSemanticEdge(semantic, 'depends_on', 'outgoing', {
				kind: connection.kind,
				id: connection.id
			});
			continue;
		}

		if (SUPPORTS_GOAL_KINDS.has(entity.kind) && connection.kind === 'goal') {
			if (!selectedParentKinds.has('goal')) {
				addSemanticEdge(semantic, 'supports_goal', 'outgoing', {
					kind: connection.kind,
					id: connection.id
				});
			}
			continue;
		}

		if (TARGETS_MILESTONE_KINDS.has(entity.kind) && connection.kind === 'milestone') {
			if (!selectedParentKinds.has('milestone')) {
				addSemanticEdge(semantic, 'targets_milestone', 'outgoing', {
					kind: connection.kind,
					id: connection.id
				});
			}
			continue;
		}

		if (connection.kind === 'document' || entity.kind === 'document') {
			if (connection.kind === 'project' || entity.kind === 'project') {
				continue;
			}
			if (connection.kind === 'document' && entity.kind === 'document') {
				continue;
			}
			const { direction, target } = inferReferenceDirection(entity, connection);
			addSemanticEdge(semantic, 'references', direction, target);
			continue;
		}

		if (connection.kind === 'source' || entity.kind === 'source') {
			if (connection.kind === 'project' || entity.kind === 'project') {
				continue;
			}
			const { direction, target } = inferReferenceDirection(entity, connection);
			addSemanticEdge(semantic, 'references', direction, target);
			continue;
		}
	}

	if (explicitKinds.has('goal') && SUPPORTS_GOAL_KINDS.has(entity.kind)) {
		ensureSemanticRel(semantic, 'supports_goal', 'outgoing');
	}
	if (explicitKinds.has('milestone') && TARGETS_MILESTONE_KINDS.has(entity.kind)) {
		ensureSemanticRel(semantic, 'targets_milestone', 'outgoing');
	}

	const entityContainment = {
		parents: parentCandidates,
		allowProjectFallback: allowProjectFallback && !hasTaskStructuralConnection,
		allowMultiParent,
		mode
	};

	return {
		entityContainment,
		entitySemantic: Array.from(semantic.values()),
		childContainment: Array.from(childContainmentMap.values())
	};
}
