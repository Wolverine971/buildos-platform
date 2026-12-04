// packages/shared-agent-ops/src/ontology/graph-dead-ends.test.ts
//
// Links to a deleted or archived item stay in onto_edges (restore brings them back; the
// 30-day purge removes them). These check that the graph and the chat/connector relationship
// reads skip them, and keep links whose other end they cannot judge.
import { describe, expect, it } from 'vitest';
import { withoutDeadEnds } from './project-graph-loader';
import { deadEnds } from '../gateway/op-execution-gateway.relationships';
import type { ToolExecutionContext } from '../gateway/op-execution-gateway.types';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const edge = (srcKind: string, src: string, dstKind: string, dst: string) =>
	({
		id: `${src}-${dst}`,
		src_kind: srcKind,
		src_id: src,
		dst_kind: dstKind,
		dst_id: dst
	}) as never;

describe('withoutDeadEnds (project graph)', () => {
	it('drops a link to a deleted goal, keeps live ones and kinds it did not load', () => {
		const live = id(1);
		const deleted = id(2);
		const task = id(3);
		const edges = [
			edge('goal', live, 'task', task),
			edge('goal', deleted, 'task', task),
			edge('task', task, 'metric', id(9))
		];
		const out = withoutDeadEnds(edges, { goal: [{ id: live }], task: [{ id: task }] });
		expect(out.map((e: { src_id: string }) => e.src_id)).toEqual([live, task]);
	});

	it('keeps every edge of a kind whose list may have been cut off at the row cap', () => {
		const rows = Array.from({ length: 1000 }, (_, n) => ({ id: id(n + 10) }));
		const edges = [edge('task', id(5000), 'goal', id(1))];
		expect(withoutDeadEnds(edges, { task: rows })).toHaveLength(1);
	});
});

function fakeAdmin(liveByTable: Record<string, string[]>) {
	const calls: Array<{ table: string; filters: string[] }> = [];
	const context = {
		admin: {
			from(table: string) {
				const filters: string[] = [];
				calls.push({ table, filters });
				let ids: string[] = [];
				const builder = {
					select: () => builder,
					in: (_column: string, values: string[]) => {
						ids = values;
						return builder;
					},
					is: (column: string) => {
						filters.push(`${column} is null`);
						return builder;
					},
					neq: (column: string, value: string) => {
						filters.push(`${column} != ${value}`);
						return builder;
					},
					then: (resolve: (value: unknown) => void) =>
						resolve({
							data: ids
								.filter((x) => (liveByTable[table] ?? []).includes(x))
								.map((x) => ({ id: x })),
							error: null
						})
				};
				return builder;
			}
		}
	} as unknown as ToolExecutionContext;
	return { context, calls };
}

describe('deadEnds (chat and connector relationship reads)', () => {
	it('marks deleted, archived and archived-doc ends dead, and leaves projects alone', async () => {
		const { context, calls } = fakeAdmin({
			onto_goals: [id(1)],
			onto_documents: [id(3)]
		});
		const dead = await deadEnds(context, [
			{ kind: 'goal', id: id(1) },
			{ kind: 'goal', id: id(2) },
			{ kind: 'document', id: id(3) },
			{ kind: 'document', id: id(4) },
			{ kind: 'project', id: id(5) }
		]);
		expect([...dead].sort()).toEqual([`document:${id(4)}`, `goal:${id(2)}`]);
		const docCall = calls.find((call) => call.table === 'onto_documents');
		expect(docCall?.filters).toEqual([
			'deleted_at is null',
			'archived_at is null',
			'state_key != archived'
		]);
		expect(calls.some((call) => call.table === 'onto_projects')).toBe(false);
	});
});
