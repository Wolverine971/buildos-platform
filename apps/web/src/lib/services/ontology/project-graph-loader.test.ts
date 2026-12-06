// apps/web/src/lib/services/ontology/project-graph-loader.test.ts
import { describe, it, expect } from 'vitest';
import { loadMultipleProjectGraphs, loadProjectGraphData } from './project-graph-loader';

type TableData = Record<string, { list?: any[]; single?: any } | any[] | null>;

function createMockSupabase(tableData: TableData) {
	const calls: string[] = [];
	const selectCalls: Array<{ table: string; columns: string | undefined }> = [];

	const supabase = {
		from(table: string) {
			calls.push(table);
			const entry = tableData[table];
			const listData = Array.isArray(entry) ? entry : (entry?.list ?? entry ?? []);
			const singleData = Array.isArray(entry)
				? (entry[0] ?? null)
				: (entry?.single ?? entry ?? null);
			const response = Promise.resolve({ data: listData, error: null });

			const builder: any = {
				select: (columns?: string) => {
					selectCalls.push({ table, columns });
					return builder;
				},
				eq: () => builder,
				neq: () => builder,
				is: () => builder,
				in: () => builder,
				single: () => Promise.resolve({ data: singleData, error: null }),
				maybeSingle: () => Promise.resolve({ data: singleData, error: null }),
				then: response.then.bind(response),
				catch: response.catch.bind(response),
				finally: response.finally.bind(response)
			};

			return builder;
		},
		__calls: calls,
		__selectCalls: selectCalls
	};

	return supabase;
}

describe('loadProjectGraphData', () => {
	it('skips unrequested entity kinds when entityKinds is provided', async () => {
		const supabase = createMockSupabase({
			onto_projects: { single: { id: 'proj-1', state_key: 'active' } },
			onto_tasks: [{ id: 'task-1', project_id: 'proj-1' }],
			onto_edges: []
		});

		const result = await loadProjectGraphData(supabase as never, 'proj-1', {
			entityKinds: ['task']
		});

		expect(result.tasks).toHaveLength(1);
		expect(result.plans).toHaveLength(0);
		expect(result.goals).toHaveLength(0);
		expect(result.edges).toHaveLength(0);

		expect(supabase.__calls).toContain('onto_projects');
		expect(supabase.__calls).toContain('onto_tasks');
		expect(supabase.__calls).toContain('onto_edges');
		expect(supabase.__calls).not.toContain('onto_plans');
		expect(supabase.__calls).not.toContain('onto_goals');
	});

	it('filters out completed tasks and edges when excludeCompletedTasks is true', async () => {
		const supabase = createMockSupabase({
			onto_projects: { single: { id: 'proj-1', state_key: 'active' } },
			onto_tasks: [
				{ id: 'task-1', project_id: 'proj-1', state_key: 'done' },
				{ id: 'task-2', project_id: 'proj-1', state_key: 'in_progress' },
				{ id: 'task-3', project_id: 'proj-1', state_key: 'completed' },
				{
					id: 'task-4',
					project_id: 'proj-1',
					state_key: 'todo',
					completed_at: '2026-04-16T15:00:00.000Z'
				}
			],
			onto_goals: [{ id: 'goal-1', project_id: 'proj-1' }],
			onto_edges: [
				{
					id: 'edge-1',
					project_id: 'proj-1',
					src_id: 'task-1',
					src_kind: 'task',
					dst_id: 'goal-1',
					dst_kind: 'goal',
					rel: 'rel',
					created_at: '2023-01-01T00:00:00Z'
				},
				{
					id: 'edge-2',
					project_id: 'proj-1',
					src_id: 'task-2',
					src_kind: 'task',
					dst_id: 'goal-1',
					dst_kind: 'goal',
					rel: 'rel',
					created_at: '2023-01-01T00:00:00Z'
				},
				{
					id: 'edge-3',
					project_id: 'proj-1',
					src_id: 'task-3',
					src_kind: 'task',
					dst_id: 'goal-1',
					dst_kind: 'goal',
					rel: 'rel',
					created_at: '2023-01-01T00:00:00Z'
				},
				{
					id: 'edge-4',
					project_id: 'proj-1',
					src_id: 'task-4',
					src_kind: 'task',
					dst_id: 'goal-1',
					dst_kind: 'goal',
					rel: 'rel',
					created_at: '2023-01-01T00:00:00Z'
				}
			]
		});

		const result = await loadProjectGraphData(supabase as never, 'proj-1', {
			excludeCompletedTasks: true
		});

		expect(result.tasks.map((t: any) => t.id)).toEqual(['task-2']);
		expect(result.edges.map((e: any) => e.id)).toEqual(['edge-2']);
	});

	it('uses explicit graph projections without document content or internal vectors', async () => {
		const supabase = createMockSupabase({
			onto_projects: { single: { id: 'proj-1', state_key: 'active' } },
			onto_documents: [{ id: 'doc-1', project_id: 'proj-1', title: 'Doc' }],
			onto_edges: []
		});

		await loadProjectGraphData(supabase as never, 'proj-1');

		for (const call of supabase.__selectCalls) {
			expect(call.columns).toBeTruthy();
			expect(call.columns).not.toBe('*');
			expect(call.columns).not.toContain('search_vector');
		}

		const documentSelect = supabase.__selectCalls.find(
			(call) => call.table === 'onto_documents'
		)?.columns;
		expect(documentSelect).toBeTruthy();
		expect(documentSelect?.split(',')).not.toContain('content');

		const projectSelect = supabase.__selectCalls.find(
			(call) => call.table === 'onto_projects'
		)?.columns;
		expect(projectSelect?.split(',')).not.toContain('icon_svg');
	});
});

describe('loadMultipleProjectGraphs', () => {
	it('groups entities by project id', async () => {
		const supabase = createMockSupabase({
			onto_projects: [
				{ id: 'proj-1', state_key: 'active' },
				{ id: 'proj-2', state_key: 'active' }
			],
			onto_tasks: [
				{ id: 'task-1', project_id: 'proj-1' },
				{ id: 'task-2', project_id: 'proj-2' }
			],
			onto_edges: []
		});

		const graphs = await loadMultipleProjectGraphs(supabase as never, ['proj-1', 'proj-2']);

		expect(graphs.get('proj-1')?.tasks.map((t: any) => t.id)).toEqual(['task-1']);
		expect(graphs.get('proj-2')?.tasks.map((t: any) => t.id)).toEqual(['task-2']);
	});

	it('filters completed tasks per project when excludeCompletedTasks is true', async () => {
		const supabase = createMockSupabase({
			onto_projects: [{ id: 'proj-1', state_key: 'active' }],
			onto_tasks: [
				{ id: 'task-1', project_id: 'proj-1', state_key: 'done' },
				{ id: 'task-2', project_id: 'proj-1', state_key: 'in_progress' },
				{ id: 'task-3', project_id: 'proj-1', state_key: 'complete' },
				{
					id: 'task-4',
					project_id: 'proj-1',
					state_key: 'todo',
					completed_at: '2026-04-16T15:00:00.000Z'
				}
			],
			onto_goals: [{ id: 'goal-1', project_id: 'proj-1' }],
			onto_edges: [
				{
					id: 'edge-1',
					project_id: 'proj-1',
					src_id: 'task-1',
					src_kind: 'task',
					dst_id: 'goal-1',
					dst_kind: 'goal',
					rel: 'rel',
					created_at: '2023-01-01T00:00:00Z'
				},
				{
					id: 'edge-2',
					project_id: 'proj-1',
					src_id: 'task-2',
					src_kind: 'task',
					dst_id: 'goal-1',
					dst_kind: 'goal',
					rel: 'rel',
					created_at: '2023-01-01T00:00:00Z'
				},
				{
					id: 'edge-3',
					project_id: 'proj-1',
					src_id: 'task-3',
					src_kind: 'task',
					dst_id: 'goal-1',
					dst_kind: 'goal',
					rel: 'rel',
					created_at: '2023-01-01T00:00:00Z'
				},
				{
					id: 'edge-4',
					project_id: 'proj-1',
					src_id: 'task-4',
					src_kind: 'task',
					dst_id: 'goal-1',
					dst_kind: 'goal',
					rel: 'rel',
					created_at: '2023-01-01T00:00:00Z'
				}
			]
		});

		const graphs = await loadMultipleProjectGraphs(supabase as never, ['proj-1'], {
			excludeCompletedTasks: true
		});

		expect(graphs.get('proj-1')?.tasks.map((t: any) => t.id)).toEqual(['task-2']);
		expect(graphs.get('proj-1')?.edges.map((e: any) => e.id)).toEqual(['edge-2']);
	});
});
