// apps/web/src/lib/services/ontology/relationship-resolver.test.ts
import { describe, it, expect } from 'vitest';
import type { ContainmentEdge } from '@buildos/shared-agent-ops/ontology/containment-organizer';
import { buildRelationshipMutationPlan, resolveConnections } from './relationship-resolver';

describe('resolveConnections task fallback behavior', () => {
	const entity = { kind: 'task' as const, id: 'task-1' };

	it('keeps project fallback when task only references a document', () => {
		const plan = resolveConnections({
			entity,
			connections: [{ kind: 'document', id: 'doc-1' }]
		});

		expect(plan.entityContainment?.allowProjectFallback).toBe(true);
	});

	it('keeps project fallback when task only connects to a risk', () => {
		const plan = resolveConnections({
			entity,
			connections: [{ kind: 'risk', id: 'risk-1' }]
		});

		expect(plan.entityContainment?.allowProjectFallback).toBe(true);
		expect(plan.childContainment).toHaveLength(1);
		expect(plan.childContainment[0]?.child.kind).toBe('risk');
	});

	it('disables project fallback when task connects to a plan', () => {
		const plan = resolveConnections({
			entity,
			connections: [{ kind: 'plan', id: 'plan-1' }]
		});

		expect(plan.entityContainment?.allowProjectFallback).toBe(false);
	});

	it('disables project fallback and creates dependency for task-to-task', () => {
		const plan = resolveConnections({
			entity,
			connections: [{ kind: 'task', id: 'task-2' }]
		});

		expect(plan.entityContainment?.allowProjectFallback).toBe(false);
		const semanticRels = plan.entitySemantic.map((edge) => edge.rel);
		expect(semanticRels).toContain('depends_on');
	});
});

describe('resolveConnections project reference safeguards', () => {
	it('does not infer references for project-document connections', () => {
		const plan = resolveConnections({
			entity: { kind: 'document' as const, id: 'doc-1' },
			connections: [{ kind: 'project', id: 'project-1' }]
		});

		expect(plan.entitySemantic).toHaveLength(0);
		expect(plan.entityProjectEdge).toBeUndefined();
	});

	it('does not infer references for project-source connections', () => {
		const plan = resolveConnections({
			entity: { kind: 'source' as const, id: 'source-1' },
			connections: [{ kind: 'project', id: 'project-1' }]
		});

		expect(plan.entitySemantic).toHaveLength(0);
		expect(plan.entityProjectEdge).toBeUndefined();
	});
});

describe('resolveConnections deprecated relationship aliases', () => {
	it('preserves blocked_by semantics as incoming blocks', () => {
		const plan = resolveConnections({
			entity: { kind: 'task' as const, id: 'task-1' },
			connections: [{ kind: 'task', id: 'task-2', rel: 'blocked_by' }]
		});

		expect(plan.entitySemantic).toContainEqual(
			expect.objectContaining({
				rel: 'blocks',
				direction: 'incoming',
				targets: [{ kind: 'task', id: 'task-2' }]
			})
		);
	});

	it('preserves referenced_by semantics as incoming references', () => {
		const plan = resolveConnections({
			entity: { kind: 'task' as const, id: 'task-1' },
			connections: [{ kind: 'document', id: 'doc-1', rel: 'referenced_by' }]
		});

		expect(plan.entitySemantic).toContainEqual(
			expect.objectContaining({
				rel: 'references',
				direction: 'incoming',
				targets: [{ kind: 'document', id: 'doc-1' }]
			})
		);
	});
});

describe('buildRelationshipMutationPlan', () => {
	it('materializes goal relationship intent into explicit serializable edge mutations', () => {
		const entity = { kind: 'goal' as const, id: 'goal-1' };
		const resolved = resolveConnections({
			entity,
			connections: [
				{ kind: 'plan', id: 'plan-1' },
				{ kind: 'document', id: 'doc-1' }
			],
			options: { mode: 'replace' }
		});

		const plan = buildRelationshipMutationPlan({
			projectId: 'project-1',
			entity,
			resolved,
			options: { mode: 'replace' },
			references: [
				{ kind: 'plan', id: 'plan-1' },
				{ kind: 'document', id: 'doc-1' },
				{ kind: 'plan', id: 'plan-1' }
			],
			existingContainmentByChild: new Map([
				[
					'plan:plan-1',
					[
						{
							project_id: 'project-1',
							src_kind: 'milestone' as const,
							src_id: 'milestone-1',
							dst_kind: 'plan' as const,
							dst_id: 'plan-1',
							rel: 'has_plan' as const,
							props: { is_primary: true }
						}
					]
				]
			])
		});

		expect(plan.references).toEqual([
			{ kind: 'plan', id: 'plan-1' },
			{ kind: 'document', id: 'doc-1' }
		]);
		expect(plan.entityContainment).toEqual({
			type: 'containment',
			child: entity,
			expectedEdges: null,
			desiredEdges: []
		});
		expect(plan.childContainment).toEqual([
			{
				type: 'containment',
				child: { kind: 'plan', id: 'plan-1' },
				expectedEdges: [
					{
						project_id: 'project-1',
						src_kind: 'milestone',
						src_id: 'milestone-1',
						dst_kind: 'plan',
						dst_id: 'plan-1',
						rel: 'has_plan',
						props: { is_primary: true }
					}
				],
				desiredEdges: [
					{
						project_id: 'project-1',
						src_kind: 'milestone',
						src_id: 'milestone-1',
						dst_kind: 'plan',
						dst_id: 'plan-1',
						rel: 'has_plan',
						props: { is_primary: true }
					}
				]
			}
		]);
		expect(plan.semantic).toEqual([
			{
				type: 'semantic',
				entity,
				rel: 'references',
				direction: 'outgoing',
				mode: 'replace',
				desiredEdges: [
					{
						project_id: 'project-1',
						src_kind: 'goal',
						src_id: 'goal-1',
						dst_kind: 'document',
						dst_id: 'doc-1',
						rel: 'references',
						props: { is_primary: false }
					}
				]
			},
			// plan-1 keeps its milestone home, so the goal link is kept as supports_goal
			// instead of being dropped.
			{
				type: 'semantic',
				entity,
				rel: 'supports_goal',
				direction: 'incoming',
				mode: 'merge',
				desiredEdges: [
					{
						project_id: 'project-1',
						src_kind: 'plan',
						src_id: 'plan-1',
						dst_kind: 'goal',
						dst_id: 'goal-1',
						rel: 'supports_goal',
						props: { is_primary: false }
					}
				]
			}
		]);
		expect(JSON.parse(JSON.stringify(plan))).toEqual(plan);
	});

	it('evaluates semantic props callbacks before the write boundary', () => {
		const entity = { kind: 'task' as const, id: 'task-1' };
		const plan = buildRelationshipMutationPlan({
			projectId: 'project-1',
			entity,
			resolved: {
				entitySemantic: [
					{
						rel: 'references',
						direction: 'incoming',
						mode: 'merge',
						targets: [{ kind: 'document', id: 'doc-1' }],
						props: (target) => ({ source_id: target.id })
					}
				],
				childContainment: []
			}
		});

		expect(plan.semantic[0]?.desiredEdges).toEqual([
			{
				project_id: 'project-1',
				src_kind: 'document',
				src_id: 'doc-1',
				dst_kind: 'task',
				dst_id: 'task-1',
				rel: 'references',
				props: { is_primary: false, source_id: 'doc-1' }
			}
		]);
		expect(JSON.parse(JSON.stringify(plan))).toEqual(plan);
	});
});

describe('buildRelationshipMutationPlan keeps parents it was not asked to change', () => {
	const project = 'project-1';
	const task = { kind: 'task' as const, id: 'task-1' };
	const planHome = {
		project_id: project,
		src_kind: 'plan' as const,
		src_id: 'plan-1',
		dst_kind: 'task' as const,
		dst_id: 'task-1',
		rel: 'has_task' as const,
		props: { is_primary: true }
	};
	const goalHome = { ...planHome, src_kind: 'goal' as const, src_id: 'goal-old' };

	function setGoal(goalId: string | null, existing: ContainmentEdge[]) {
		const options = {
			mode: 'replace' as const,
			explicitKinds: ['goal' as const],
			onlyReplaceKinds: ['goal' as const]
		};
		const connections = goalId ? [{ kind: 'goal' as const, id: goalId }] : [];
		return buildRelationshipMutationPlan({
			projectId: project,
			entity: task,
			resolved: resolveConnections({ entity: task, connections, options }),
			options,
			references: connections,
			existingContainmentByChild: new Map([['task:task-1', existing]])
		});
	}

	it('setting a goal keeps the plan as home and stores the goal as supports_goal', () => {
		const plan = setGoal('goal-1', [planHome]);

		expect(plan.entityContainment?.desiredEdges).toEqual([planHome]);
		// Stays a plain replace: no guard naming parents (a deleted one would be rejected).
		expect(plan.entityContainment?.expectedEdges).toBeNull();
		const supports = plan.semantic.find((m) => m.rel === 'supports_goal');
		expect(supports?.mode).toBe('replace');
		expect(supports?.desiredEdges.map((e) => [e.src_id, e.dst_id])).toEqual([
			['task-1', 'goal-1']
		]);
	});

	it('clearing the goal keeps the plan and removes only goal links', () => {
		const plan = setGoal(null, [planHome]);

		expect(plan.entityContainment?.desiredEdges).toEqual([planHome]);
		const supports = plan.semantic.find((m) => m.rel === 'supports_goal');
		expect(supports?.mode).toBe('replace');
		expect(supports?.desiredEdges).toEqual([]);
	});

	it('changing the goal of a task whose home is a goal swaps the goal', () => {
		const plan = setGoal('goal-new', [goalHome]);

		expect(plan.entityContainment?.desiredEdges.map((e) => [e.src_kind, e.src_id])).toEqual([
			['goal', 'goal-new']
		]);
	});

	it('a full parent list still replaces everything (no onlyReplaceKinds)', () => {
		const options = { mode: 'replace' as const };
		const resolved = resolveConnections({ entity: task, connections: [], options });
		const plan = buildRelationshipMutationPlan({
			projectId: project,
			entity: task,
			resolved,
			options,
			existingContainmentByChild: new Map([['task:task-1', [planHome]]])
		});

		expect(plan.entityContainment?.expectedEdges).toBeNull();
		expect(plan.entityContainment?.desiredEdges).toEqual([]);
	});

	it('a full parent list with a plan and a goal keeps the plan home and the goal link', () => {
		const options = { mode: 'replace' as const };
		const connections = [
			{ kind: 'goal' as const, id: 'goal-1' },
			{ kind: 'plan' as const, id: 'plan-1' }
		];
		const plan = buildRelationshipMutationPlan({
			projectId: project,
			entity: task,
			resolved: resolveConnections({ entity: task, connections, options }),
			options,
			references: connections
		});

		expect(plan.entityContainment?.desiredEdges.map((e) => [e.src_kind, e.src_id])).toEqual([
			['plan', 'plan-1']
		]);
		const supports = plan.semantic.find((m) => m.rel === 'supports_goal');
		expect(supports?.desiredEdges.map((e) => [e.src_id, e.dst_id])).toEqual([
			['task-1', 'goal-1']
		]);
	});

	it('a plan that keeps its milestone home does not get an aims link it cannot save', () => {
		const planEntity = { kind: 'plan' as const, id: 'plan-1' };
		const options = { mode: 'replace' as const };
		const connections = [
			{ kind: 'milestone' as const, id: 'ms-1' },
			{ kind: 'goal' as const, id: 'goal-1' }
		];
		const plan = buildRelationshipMutationPlan({
			projectId: project,
			entity: planEntity,
			resolved: resolveConnections({ entity: planEntity, connections, options }),
			options,
			references: connections
		});

		expect(plan.entityContainment?.desiredEdges.map((e) => e.src_kind)).toEqual(['milestone']);
		expect(plan.semantic.some((m) => m.rel === 'targets_milestone')).toBe(false);
		expect(plan.semantic.find((m) => m.rel === 'supports_goal')?.desiredEdges).toHaveLength(1);
	});

	it('a milestone connected to a task that sits in a plan adds no incoming aims link', () => {
		const milestone = { kind: 'milestone' as const, id: 'ms-1' };
		const options = { mode: 'replace' as const };
		const connections = [{ kind: 'task' as const, id: 'task-1' }];
		const plan = buildRelationshipMutationPlan({
			projectId: project,
			entity: milestone,
			resolved: resolveConnections({ entity: milestone, connections, options }),
			options,
			references: connections,
			existingContainmentByChild: new Map([['task:task-1', [planHome]]])
		});

		expect(plan.semantic.some((m) => m.rel === 'targets_milestone')).toBe(false);
	});

	it("a plan taking a task's home keeps the task's old goal as supports_goal", () => {
		const planEntity = { kind: 'plan' as const, id: 'plan-1' };
		const options = { mode: 'replace' as const };
		const connections = [{ kind: 'task' as const, id: 'task-1' }];
		const plan = buildRelationshipMutationPlan({
			projectId: project,
			entity: planEntity,
			resolved: resolveConnections({ entity: planEntity, connections, options }),
			options,
			references: connections,
			existingContainmentByChild: new Map([['task:task-1', [goalHome]]])
		});

		expect(plan.childContainment[0]?.desiredEdges.map((e) => [e.src_kind, e.src_id])).toEqual([
			['plan', 'plan-1']
		]);
		const kept = plan.semantic.find(
			(m) => m.rel === 'supports_goal' && m.entity.kind === 'task'
		);
		expect(kept).toMatchObject({ entity: task, direction: 'outgoing', mode: 'merge' });
		expect(kept?.desiredEdges.map((e) => [e.src_id, e.dst_id])).toEqual([
			['task-1', 'goal-old']
		]);
	});

	it('a child whose deleted parent was dropped goes out without the guard', () => {
		const planEntity = { kind: 'plan' as const, id: 'plan-1' };
		const options = { mode: 'replace' as const };
		const connections = [{ kind: 'task' as const, id: 'task-1' }];
		const plan = buildRelationshipMutationPlan({
			projectId: project,
			entity: planEntity,
			resolved: resolveConnections({ entity: planEntity, connections, options }),
			options,
			references: connections,
			existingContainmentByChild: new Map([['task:task-1', []]]),
			childrenWithDroppedParents: new Set(['task:task-1'])
		});

		expect(plan.childContainment[0]?.expectedEdges).toBeNull();
		expect(plan.childContainment[0]?.desiredEdges.map((e) => e.src_id)).toEqual(['plan-1']);
	});

	it('a milestone that loses to a plan is kept as targets_milestone', () => {
		const options = { mode: 'replace' as const };
		const connections = [
			{ kind: 'milestone' as const, id: 'ms-1' },
			{ kind: 'plan' as const, id: 'plan-1' }
		];
		const plan = buildRelationshipMutationPlan({
			projectId: project,
			entity: task,
			resolved: resolveConnections({ entity: task, connections, options }),
			options,
			references: connections
		});

		expect(plan.entityContainment?.desiredEdges.map((e) => e.src_kind)).toEqual(['plan']);
		const aims = plan.semantic.find((m) => m.rel === 'targets_milestone');
		expect(aims?.desiredEdges.map((e) => [e.src_id, e.dst_id])).toEqual([['task-1', 'ms-1']]);
	});
});
