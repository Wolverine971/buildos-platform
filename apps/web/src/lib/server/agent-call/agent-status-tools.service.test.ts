// apps/web/src/lib/server/agent-call/agent-status-tools.service.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const recorded = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('@buildos/shared-agent-ops/gateway/write-audit.service', () => ({
	recordToolExecutionSuccess: vi.fn(async (params: Record<string, unknown>) => {
		recorded.push(params);
	})
}));

import {
	AGENT_STATUS_MAX_CHARS,
	AGENT_STATUS_OP,
	cleanAgentStatus,
	executeAgentStatusTool
} from './agent-status-tools.service';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

/** An admin client where the user's actor is a member of `memberOf`. */
function admin(memberOf: string[], lastReportAt: string | null = null) {
	return {
		from(table: string) {
			const filters: Record<string, unknown> = {};
			const query: any = {
				select: () => query,
				eq: (column: string, value: unknown) => {
					filters[column] = value;
					return query;
				},
				is: () => query,
				order: () => query,
				limit: () => query,
				maybeSingle: async () => {
					if (table === 'agent_call_tool_executions')
						return {
							data: lastReportAt ? { created_at: lastReportAt } : null,
							error: null
						};
					if (table === 'onto_actors') return { data: { id: 'actor-1' }, error: null };
					if (table === 'onto_project_members')
						return {
							data: memberOf.includes(filters.project_id as string)
								? { project_id: filters.project_id }
								: null,
							error: null
						};
					return { data: null, error: null };
				}
			};
			return query;
		}
	};
}

const base = {
	userId: 'user-1',
	callerId: 'caller-1',
	callSessionId: 'session-1',
	scope: { mode: 'read_write' as const }
};

beforeEach(() => {
	recorded.length = 0;
});

describe('report spacing', () => {
	it('skips a line sent moments after the last one, but always records done', async () => {
		const justNow = new Date(Date.now() - 5_000).toISOString();
		const skipped = await executeAgentStatusTool({
			...base,
			admin: admin([PROJECT], justNow),
			arguments: { project_id: PROJECT, status: 'Still going' }
		});
		expect(skipped).toMatchObject({ ok: true, shown: false });
		expect(recorded).toHaveLength(0);
		const done = await executeAgentStatusTool({
			...base,
			admin: admin([PROJECT], justNow),
			arguments: { project_id: PROJECT, status: 'Tests pass', done: true }
		});
		expect(done).toMatchObject({ ok: true, shown: true });
		expect(recorded).toHaveLength(1);
	});
});

describe('cleanAgentStatus', () => {
	it('folds whitespace, refuses empty text and caps the length', () => {
		expect(cleanAgentStatus('  Fixing\n the   login bug ')).toBe('Fixing the login bug');
		expect(cleanAgentStatus('   ')).toBeNull();
		expect(cleanAgentStatus(42)).toBeNull();
		const long = cleanAgentStatus('x'.repeat(500))!;
		expect(long.length).toBe(AGENT_STATUS_MAX_CHARS);
		expect(long.endsWith('…')).toBe(true);
	});
});

describe('executeAgentStatusTool', () => {
	it('records the line as one call in a project the person is on', async () => {
		const result = await executeAgentStatusTool({
			...base,
			admin: admin([PROJECT]),
			arguments: { project_id: PROJECT, status: 'Running the tests', done: false }
		});
		expect(result.ok).toBe(true);
		expect(recorded).toHaveLength(1);
		expect(recorded[0]).toMatchObject({
			op: AGENT_STATUS_OP,
			callerId: 'caller-1',
			callSessionId: 'session-1',
			args: { project_id: PROJECT, status: 'Running the tests', done: false }
		});
	});

	it('refuses a project the person is not on, or one outside the connection', async () => {
		const notMember = await executeAgentStatusTool({
			...base,
			admin: admin([PROJECT]),
			arguments: { project_id: OTHER, status: 'Peeking' }
		});
		expect(notMember.ok).toBe(false);
		const outsideScope = await executeAgentStatusTool({
			...base,
			scope: { mode: 'read_write', project_ids: [OTHER] },
			admin: admin([PROJECT]),
			arguments: { project_id: PROJECT, status: 'Peeking' }
		});
		expect(outsideScope.ok).toBe(false);
		expect(recorded).toHaveLength(0);
	});

	it('refuses bad arguments before reading anything', async () => {
		for (const args of [
			{ project_id: 'nope', status: 'x' },
			{ project_id: PROJECT, status: '' },
			{ project_id: PROJECT, status: 'x', done: 'yes' }
		]) {
			const result = await executeAgentStatusTool({
				...base,
				admin: admin([PROJECT]),
				arguments: args
			});
			expect(result.ok).toBe(false);
		}
		expect(recorded).toHaveLength(0);
	});
});
