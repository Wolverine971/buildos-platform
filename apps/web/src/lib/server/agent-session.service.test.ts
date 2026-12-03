// apps/web/src/lib/server/agent-session.service.test.ts
import { describe, expect, it } from 'vitest';
import {
	agentSessionLive,
	agentWhere,
	latestSaid,
	assembleAgentSessions,
	verbOf,
	type AgentSessionCallRow
} from './agent-session.service';

const T0 = Date.parse('2026-12-02T20:09:00Z');
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();

let seq = 0;
function call(
	over: Partial<AgentSessionCallRow> & { op: string; min: number }
): AgentSessionCallRow {
	const { min, ...rest } = over;
	seq += 1;
	return { id: `c${seq}`, failed: false, at: at(min), item: null, ...rest };
}
const task = (id: string, title: string) => ({ type: 'task', id, title });
const doc = (id: string, title: string) => ({ type: 'document', id, title });

describe('verbOf', () => {
	it('reads the op namespace: reads, writes and status reports', () => {
		expect(verbOf('onto.document.get')).toBe('read');
		expect(verbOf('onto.project.status.get')).toBe('read');
		expect(verbOf('onto.task.update')).toBe('updated');
		expect(verbOf('onto.document.create')).toBe('created');
		expect(verbOf('onto.document.tree.move')).toBe('moved');
		expect(verbOf('onto.edge.link')).toBe('linked');
		expect(verbOf('agent.status.report')).toBe('said');
	});
});

describe('assembleAgentSessions', () => {
	it('folds a run of the same kind of call into one step, with counts of distinct items', () => {
		const rows = [
			call({ op: 'onto.project.status.get', min: 0 }),
			call({ op: 'onto.project.status.get', min: 1 }),
			call({ op: 'onto.task.update', min: 4, item: task('t1', 'Send the outreach drafts') }),
			call({ op: 'onto.task.update', min: 4.5, item: task('t2', 'Request indexing') }),
			call({ op: 'onto.task.update', min: 5, item: task('t1', 'Send the outreach drafts') }),
			call({ op: 'onto.document.get', min: 15, item: doc('d1', 'START HERE') }),
			call({ op: 'onto.document.update', min: 16, item: doc('d1', 'START HERE') })
		];
		const [session] = assembleAgentSessions(rows);
		expect(session!.calls).toBe(7);
		expect(session!.steps.map((step) => step.text)).toEqual([
			'Read the project status',
			'Updated 2 tasks',
			'Read doc “START HERE”',
			'Updated doc “START HERE”'
		]);
		expect(session!.steps[1]!.items.map((item) => item.id)).toEqual(['t1', 't2']);
		expect(session!.counts).toEqual(['Updated 2 tasks', 'Read 1 doc', 'Updated 1 doc']);
	});

	it('starts a new session after a 20 minute pause, newest first', () => {
		const rows = [
			call({ op: 'onto.task.get', min: 0, item: task('t1', 'A') }),
			call({ op: 'onto.task.get', min: 50, item: task('t1', 'A') }),
			call({ op: 'onto.task.get', min: 60, item: task('t2', 'B') })
		];
		const sessions = assembleAgentSessions(rows);
		expect(sessions.map((session) => [session.startedAt, session.calls])).toEqual([
			[at(50), 2],
			[at(0), 1]
		]);
	});

	it('shows what the agent said, keeps it out of the call count, and notes failures', () => {
		const rows = [
			call({
				op: 'agent.status.report',
				min: 0,
				said: 'Writing instructor bios',
				done: false
			}),
			call({ op: 'onto.document.create', min: 1, item: doc('d1', 'Bio: Steve') }),
			call({ op: 'onto.document.create', min: 2, failed: true }),
			call({ op: 'onto.task.delete', min: 3, failed: true })
		];
		const [session] = assembleAgentSessions(rows);
		expect(session!.said).toEqual({ text: 'Writing instructor bios', at: at(0), done: false });
		expect(session!.calls).toBe(3);
		expect(session!.failed).toBe(2);
		expect(session!.steps.map((step) => [step.kind, step.text])).toEqual([
			['status', 'Writing instructor bios'],
			['write', 'Added doc “Bio: Steve” · 1 failed'],
			['write', 'Tried to remove a task']
		]);
	});

	it('folds a run of different reads into one line', () => {
		const rows = [
			call({ op: 'onto.project.get', min: 0 }),
			call({ op: 'onto.project.status.get', min: 0.1 }),
			call({ op: 'onto.document.get', min: 0.2, item: doc('d1', 'START HERE') }),
			call({ op: 'onto.project.graph.get', min: 0.3 }),
			call({ op: 'onto.document.get', min: 0.4, item: doc('d2', 'Pricing') }),
			call({ op: 'onto.task.search', min: 0.5 }),
			call({ op: 'onto.document.get', min: 0.6, item: doc('d1', 'START HERE') })
		];
		const [session] = assembleAgentSessions(rows);
		expect(session!.steps.map((step) => step.text)).toEqual([
			'Read 2 docs, the project, the project status and the project map, and searched tasks'
		]);
	});

	it('says searches and links in plain words, and marks removed items as gone', () => {
		const rows = [
			call({ op: 'onto.task.search', min: 0 }),
			call({ op: 'onto.edge.link', min: 1 }),
			call({ op: 'onto.edge.link', min: 1.5 }),
			call({ op: 'onto.task.delete', min: 2, item: task('t9', 'Old idea') })
		];
		const [session] = assembleAgentSessions(rows);
		expect(session!.steps.map((step) => step.text)).toEqual([
			'Searched tasks',
			'Linked 2 connections',
			'Removed task “Old idea”'
		]);
		expect(session!.steps[2]!.gone).toBe(true);
	});
});

describe('agentSessionLive', () => {
	const NOW = T0 + 40 * 60_000;
	it('is live after a call in the last two minutes, or a fresh line not marked done', () => {
		const recentCall = assembleAgentSessions([call({ op: 'onto.task.get', min: 39 })]);
		expect(agentSessionLive(recentCall, NOW)).toBe(true);
		const saying = assembleAgentSessions([
			call({ op: 'agent.status.report', min: 20, said: 'Running tests', done: false })
		]);
		expect(agentSessionLive(saying, NOW)).toBe(true);
		const finished = assembleAgentSessions([
			call({ op: 'agent.status.report', min: 30, said: 'Tests pass', done: true })
		]);
		expect(agentSessionLive(finished, NOW)).toBe(false);
		expect(agentSessionLive([], NOW)).toBe(false);
		// The line came before a 20 minute gap; a later call started a new session.
		const splitBySilence = assembleAgentSessions([
			call({ op: 'agent.status.report', min: 15, said: 'Fixing login', done: false }),
			call({ op: 'onto.task.get', min: 36 })
		]);
		expect(splitBySilence).toHaveLength(2);
		expect(agentSessionLive(splitBySilence, NOW)).toBe(true);
		expect(latestSaid(splitBySilence)).toMatchObject({ text: 'Fixing login', done: false });
	});
});

describe('agentWhere', () => {
	it('says an agent set up on a machine runs on your computer', () => {
		expect(agentWhere('codex-cli:local:codex-all-projects')).toBe('On your computer');
		expect(agentWhere('openclaw:workspace:cadre-claude')).toBeNull();
		expect(agentWhere('oauth:bo_cl_abc')).toBeNull();
	});
});
