import { describe, expect, it } from 'vitest';
import { arms, provider, runCase } from '../scripts/flash-chat/compare';
import { scenarios } from '../scripts/flash-chat/fixture';

// Drive the actual streaming client, including usage settlement, entirely in memory.
function scriptedFetch(reportedModel: string, state = 'done', cost: number | undefined = 0.001) {
	let round = 0;
	return async (_: RequestInfo | URL, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body));
		expect(body.provider).toMatchObject({
			only: [provider],
			allow_fallbacks: false,
			zdr: true,
			data_collection: 'deny'
		});
		expect(body.models).toBeUndefined();
		expect(body.stream).toBe(true);
		const fn = round === 0 ? { name: 'list_onto_tasks', arguments: '{}' } : null;
		const lastTool = body.messages.filter((m: { role: string }) => m.role === 'tool').at(-1);
		const update =
			round === 1
				? {
						name: 'update_onto_task',
						arguments: JSON.stringify({
							task_id: JSON.parse(lastTool.content).tasks[0].id,
							state_key: state
						})
					}
				: null;
		const call = fn ?? update;
		round++;
		const frame = {
			id: 'gen-fixture',
			model: reportedModel,
			provider: 'DeepInfra',
			choices: [
				{
					index: 0,
					finish_reason: call ? 'tool_calls' : 'stop',
					delta: call
						? {
								tool_calls: [
									{
										id: 'call-' + round,
										index: 0,
										type: 'function',
										function: call
									}
								]
							}
						: { content: 'The launch checklist is done.' }
				}
			],
			usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost }
		};
		return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n', {
			headers: { 'content-type': 'text/event-stream' }
		});
	};
}
const singleEdit = scenarios.find((s) => s.id === 'single-edit')!;
describe('paired Flash evaluation', () => {
	it.each(arms)(
		'accepts the exact snapshot and totals the three real-format receipts for $model',
		async (arm) => {
			const result = await runCase(arm, singleEdit, 'test-key', scriptedFetch(arm.canonical));
			expect(result.failures).toEqual([]);
			expect(result.passed).toBe(true);
			expect(result.requests).toBe(3);
			expect(result.costUsd).toBeCloseTo(0.003);
			expect(result.answers).toHaveLength(1);
		}
	);
	it('keeps wrong writes and wrong-model receipts out of the pass count', async () => {
		const result = await runCase(
			arms[1],
			singleEdit,
			'test-key',
			scriptedFetch(arms[0].canonical, 'blocked')
		);
		expect(result.passed).toBe(false);
		expect(result.failures).toContain('Turn 1 saved different edits than requested');
		expect(result.failures).toContain('Missing or unexpected provider/model receipt');
	});
});
