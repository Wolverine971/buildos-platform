// packages/shared-agent-ops/src/ops/async-activity-logger.channel.test.ts
//
// Every change log row says who the change came through (2026-12-04), so no reader
// has to guess from which id happens to be set.
import { describe, expect, it, vi } from 'vitest';
import { logActivitiesAsync, logActivityAsync, logUpdateAsync } from './async-activity-logger';

function db() {
	const insert = vi.fn().mockResolvedValue({ error: null });
	return { client: { from: vi.fn(() => ({ insert })) } as never, insert };
}

const base = {
	projectId: 'p-1',
	entityType: 'task' as const,
	entityId: 't-1',
	action: 'updated' as const,
	changedBy: 'u-1'
};

async function channelOf(extra: Record<string, unknown>) {
	const { client, insert } = db();
	await logActivityAsync(client, { ...base, ...extra } as never);
	const row = insert.mock.calls[0][0];
	return { change_channel: row.change_channel, agent_run_id: row.agent_run_id };
}

describe('change log channel', () => {
	it('stores the channel worked out from the ids and the source', async () => {
		expect(await channelOf({ changeSource: 'api' })).toEqual({
			change_channel: 'person',
			agent_run_id: null
		});
		expect(await channelOf({ changeSource: 'agent_call', chatSessionId: 'c-1' })).toEqual({
			change_channel: 'chat',
			agent_run_id: null
		});
		expect(
			await channelOf({ changeSource: 'agent_call', externalAgentCallerId: 'caller-1' })
		).toEqual({ change_channel: 'connector', agent_run_id: null });
		expect(await channelOf({ changeSource: 'agent_call', agentRunId: 'run-1' })).toEqual({
			change_channel: 'agent_run',
			agent_run_id: 'run-1'
		});
	});

	it('lets a worker or a click name the channel outright', async () => {
		// BuildOS fixed it on its own; the chat session only says what triggered it.
		expect(
			await channelOf({
				changeSource: 'agent_call',
				chatSessionId: 'c-1',
				changeChannel: 'buildos'
			})
		).toEqual({ change_channel: 'buildos', agent_run_id: null });
		expect(await channelOf({ changeSource: 'agent_call', changeChannel: 'person' })).toEqual({
			change_channel: 'person',
			agent_run_id: null
		});
	});

	it('stores nothing rather than a guess', async () => {
		expect(await channelOf({ changeSource: 'agent_call' })).toEqual({
			change_channel: null,
			agent_run_id: null
		});
	});

	it('carries the channel through the helpers and the bulk insert', async () => {
		const one = db();
		await logUpdateAsync(
			one.client,
			'p-1',
			'task',
			't-1',
			{ title: 'a' },
			{ title: 'b' },
			'u-1',
			'agent_call',
			undefined,
			{ agentRunId: 'run-9' }
		);
		expect(one.insert.mock.calls[0][0]).toMatchObject({
			change_channel: 'agent_run',
			agent_run_id: 'run-9'
		});
		const many = db();
		await logActivitiesAsync(many.client, {
			logs: [
				{ ...base, changeSource: 'form' },
				{ ...base, changeSource: 'link_filer', chatSessionId: 'c-1' }
			]
		} as never);
		expect(
			many.insert.mock.calls[0][0].map(
				(row: { change_channel: string }) => row.change_channel
			)
		).toEqual(['person', 'buildos']);
	});
});
