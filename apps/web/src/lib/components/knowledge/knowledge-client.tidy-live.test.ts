// apps/web/src/lib/components/knowledge/knowledge-client.tidy-live.test.ts
//
// knowledgeApi.tidyLive reads the tidy-up run as a stream of steps (tasker 174).
//   failure                                              trigger
//   a step split across two network chunks is lost       frames are reassembled before parsing
//   the wait screen never learns the run failed          an error event rejects with its words
//   a refusal before the stream reads as a parse error   a plain JSON refusal is handled as one
//   the stream ends early and the screen waits forever   no "done" event rejects
import { afterEach, describe, expect, it, vi } from 'vitest';
import { knowledgeApi } from './knowledge-client';

const ID = '44444444-4444-4444-8444-444444444444';
const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

function streamed(chunks: string[]) {
	const encoder = new TextEncoder();
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		}
	});
	return new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}

afterEach(() => vi.unstubAllGlobals());

describe('knowledgeApi.tidyLive', () => {
	it('reports each step in order, even when one arrives in two pieces, then resolves', async () => {
		const scan = frame({ type: 'progress', step: 'scan', organizations: 1145, found: 32 });
		const gather = frame({ type: 'progress', step: 'gather', state: 'start', names: 1145 });
		const done = frame({
			type: 'done',
			data: { proposal: { looked_at: 65 }, cost_usd: 0.002, runs_left: 29 }
		});
		const fetchMock = vi.fn(async () =>
			streamed([
				scan.slice(0, 20),
				scan.slice(20) + gather.slice(0, 9),
				gather.slice(9),
				done
			])
		);
		vi.stubGlobal('fetch', fetchMock);
		const seen: unknown[] = [];
		const result = await knowledgeApi.tidyLive(ID, (progress) => seen.push(progress));
		expect(fetchMock).toHaveBeenCalledWith(
			`/api/knowledge/entities/${ID}/tidy?stream=1`,
			expect.objectContaining({ method: 'POST' })
		);
		expect(seen).toEqual([
			{ type: 'progress', step: 'scan', organizations: 1145, found: 32 },
			{ type: 'progress', step: 'gather', state: 'start', names: 1145 }
		]);
		expect(result).toEqual({ proposal: { looked_at: 65 }, cost_usd: 0.002, runs_left: 29 });
	});

	it("rejects with the server's own words when the run fails", async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				streamed([
					frame({ type: 'progress', step: 'scan', organizations: 3, found: 0 }),
					frame({
						type: 'error',
						status: 429,
						message: "You have used today's 30 tidy-ups."
					})
				])
			)
		);
		await expect(knowledgeApi.tidyLive(ID, () => undefined)).rejects.toThrow(
			"You have used today's 30 tidy-ups."
		);
	});

	it('rejects when the stream ends without an answer', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				streamed([frame({ type: 'progress', step: 'scan', organizations: 3, found: 0 })])
			)
		);
		await expect(knowledgeApi.tidyLive(ID, () => undefined)).rejects.toThrow(
			'Nothing was changed'
		);
	});

	it('a refusal before the run starts is a plain error, not a stream', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(
						JSON.stringify({
							success: false,
							error: 'Tidy up works on your own organizations.'
						}),
						{
							status: 400,
							headers: { 'content-type': 'application/json' }
						}
					)
			)
		);
		await expect(knowledgeApi.tidyLive(ID, () => undefined)).rejects.toThrow(
			'Tidy up works on your own organizations.'
		);
	});
});
