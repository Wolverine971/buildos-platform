// packages/shared-agent-ops/src/ontology/auto-organizer.keep-kinds.test.ts
// "Set this task's goal" keeps the task's plan, but only a live plan: the database rejects a
// relationship plan that names a soft-deleted parent (review finding, 2026-12-03).
import { describe, expect, it } from 'vitest';
import { prepareRelationshipMutationPlan } from './auto-organizer.service';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const TASK = '22222222-2222-4222-8222-222222222222';

function fakeSupabase(livePlanIds: string[]) {
	const planHome = {
		project_id: PROJECT,
		src_kind: 'plan',
		src_id: 'plan-1',
		dst_kind: 'task',
		dst_id: TASK,
		rel: 'has_task',
		props: { is_primary: true }
	};
	const rows: Record<string, unknown[]> = {
		onto_edges: [planHome],
		onto_plans: livePlanIds.map((id) => ({ id }))
	};
	const query = (table: string) => {
		const builder = {
			select: () => builder,
			eq: () => builder,
			in: () => builder,
			is: () => builder,
			then: (resolve: (value: { data: unknown[]; error: null }) => unknown) =>
				Promise.resolve({ data: rows[table] ?? [], error: null }).then(resolve)
		};
		return builder;
	};
	return { from: query } as never;
}

async function setGoal(livePlanIds: string[]) {
	return prepareRelationshipMutationPlan({
		supabase: fakeSupabase(livePlanIds),
		projectId: PROJECT,
		entity: { kind: 'task', id: TASK },
		connections: [{ kind: 'goal', id: 'goal-1' }],
		options: { mode: 'replace', explicitKinds: ['goal'], onlyReplaceKinds: ['goal'] },
		referencesValidated: true
	});
}

describe('prepareRelationshipMutationPlan with onlyReplaceKinds', () => {
	it('keeps a live plan home and stores the goal as supports_goal', async () => {
		const plan = await setGoal(['plan-1']);

		expect(plan.entityContainment?.expectedEdges).toBeNull();
		expect(plan.entityContainment?.desiredEdges.map((e) => e.src_id)).toEqual(['plan-1']);
		expect(
			plan.semantic.find((m) => m.rel === 'supports_goal')?.desiredEdges.map((e) => e.dst_id)
		).toEqual(['goal-1']);
	});

	it('drops a soft-deleted plan home so the save is accepted and the goal becomes home', async () => {
		const plan = await setGoal([]);

		expect(plan.entityContainment?.desiredEdges.map((e) => [e.src_kind, e.src_id])).toEqual([
			['goal', 'goal-1']
		]);
		expect(JSON.stringify(plan)).not.toContain('plan-1');
	});
});
