// apps/web/src/lib/server/project-team.service.test.ts
import { describe, expect, it } from 'vitest';
import {
	agentDisplayName,
	agentKeyForLog,
	groupActivity,
	isReadOp,
	keepForViews,
	readItem,
	readLabel,
	summarizeSince,
	type TeamLogRow,
	type TeamReadRow
} from './project-team.service';

const PROJECT = 'p-cadre';
const CHILD = 'p-content-ops';
const DJ = 'actor-dj';
const PHIL = 'actor-phil';

function log(overrides: Partial<TeamLogRow>): TeamLogRow {
	return {
		id: `log-${Math.random()}`,
		project_id: PROJECT,
		entity_type: 'document',
		entity_id: 'doc-1',
		action: 'created',
		changed_by: null,
		changed_by_actor_id: DJ,
		change_source: 'api',
		external_agent_caller_id: null,
		created_at: '2026-12-02T20:36:00Z',
		title: 'Doc',
		...overrides
	};
}

function read(overrides: Partial<TeamReadRow & { actorId: string | null }>) {
	return {
		caller_id: 'phil-claude',
		user_id: 'u-phil',
		project_id: PROJECT,
		created_at: '2026-12-02T20:10:00Z',
		label: 'the project status',
		entity_type: null,
		entity_id: null,
		actorId: PHIL,
		...overrides
	};
}

const context = {
	resolveActor: (row: Pick<TeamLogRow, 'changed_by' | 'changed_by_actor_id'>) =>
		row.changed_by_actor_id,
	actorName: (id: string | null) =>
		id === DJ ? 'DJ Wayne' : id === PHIL ? 'Phillip Velayo' : 'Someone',
	agentName: (key: string | null) =>
		key === 'buildos' ? 'BuildOS assistant' : key ? 'Codex' : null,
	projectName: (id: string) => (id === CHILD ? 'Cadre Content Operations' : null),
	viewerActorId: DJ,
	sinceMs: Date.parse('2026-12-02T18:11:00Z')
};

describe('agentKeyForLog', () => {
	it('names the connected agent, the BuildOS assistant, or the person', () => {
		expect(
			agentKeyForLog({ change_source: 'agent_call', external_agent_caller_id: 'c1' })
		).toBe('caller:c1');
		expect(
			agentKeyForLog({ change_source: 'agent_call', external_agent_caller_id: null })
		).toBe('buildos');
		expect(agentKeyForLog({ change_source: 'chat', external_agent_caller_id: null })).toBe(
			'buildos'
		);
		expect(agentKeyForLog({ change_source: 'api', external_agent_caller_id: null })).toBeNull();
	});

	it('trusts the channel the row recorded', () => {
		// A person's click that ran through the agent write path (Undo, a check-in answer).
		expect(
			agentKeyForLog({
				change_source: 'agent_call',
				change_channel: 'person',
				external_agent_caller_id: null
			})
		).toBeNull();
		expect(
			agentKeyForLog({
				change_source: 'agent_call',
				change_channel: 'agent_run',
				external_agent_caller_id: null
			})
		).toBe('buildos');
	});
});

describe('agentDisplayName', () => {
	it('prefers the client name, then a known provider, then the key', () => {
		expect(
			agentDisplayName({
				provider: 'claude',
				caller_key: 'oauth:x',
				metadata: { client: 'Claude' }
			})
		).toBe('Claude');
		expect(
			agentDisplayName({
				provider: 'codex-cli',
				caller_key: 'codex-cli:local:codex-all',
				metadata: {}
			})
		).toBe('Codex');
		expect(
			agentDisplayName({
				provider: 'codex-cli',
				caller_key: 'codex-cli:local:codex-all-projects',
				metadata: { installation_name: 'Codex-all-projects' }
			})
		).toBe('Codex');
		expect(
			agentDisplayName({
				provider: 'claude',
				caller_key: 'oauth:y',
				metadata: { client: 'Claude Code' }
			})
		).toBe('Claude Code');
		expect(
			agentDisplayName({
				provider: 'acme',
				caller_key: 'acme:installation:my-bot',
				metadata: null
			})
		).toBe('my bot');
	});
});

describe('isReadOp', () => {
	it('treats get, list, search and status reads as looks', () => {
		expect(isReadOp('onto.project.status.get')).toBe(true);
		expect(isReadOp('onto.search')).toBe(true);
		expect(isReadOp('onto.task.create')).toBe(false);
	});
});

describe('groupActivity', () => {
	it('folds a burst of agent creates into one line with titles', () => {
		const rows = Array.from({ length: 10 }, (_, index) =>
			log({
				id: `d${index}`,
				entity_id: `doc-${index}`,
				title: `Dossier ${index}`,
				change_source: 'agent_call',
				external_agent_caller_id: 'codex',
				created_at: `2026-12-02T20:${String(36 - index).padStart(2, '0')}:00Z`
			})
		);
		const lines = groupActivity(rows, [], context);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatchObject({
			verb: 'created',
			count: 10,
			agentName: 'Codex',
			entityId: null,
			isNew: true
		});
		expect(lines[0]!.titles).toEqual(['Dossier 0', 'Dossier 1', 'Dossier 2']);
	});

	it('splits on a different hand, agent, or a gap over 45 minutes', () => {
		const lines = groupActivity(
			[
				log({ id: 'a', created_at: '2026-12-02T20:40:00Z', entity_id: 'x' }),
				log({
					id: 'b',
					created_at: '2026-12-02T20:39:00Z',
					entity_id: 'y',
					change_source: 'chat'
				}),
				log({ id: 'c', created_at: '2026-12-02T19:00:00Z', entity_id: 'z' })
			],
			[],
			context
		);
		expect(lines.map((line) => line.id)).toEqual(['a', 'b', 'c']);
		expect(lines[1]!.agentName).toBe('BuildOS assistant');
	});

	it('does not mark your own hand edits as new, and counts each item once', () => {
		const lines = groupActivity(
			[
				log({ id: 'a', action: 'updated', created_at: '2026-12-02T20:40:00Z' }),
				log({ id: 'b', action: 'updated', created_at: '2026-12-02T20:39:00Z' })
			],
			[],
			context
		);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatchObject({ count: 1, isNew: false, entityId: 'doc-1' });
	});

	it('adds agent reads as "looked" lines naming what was read', () => {
		const lines = groupActivity(
			[
				log({
					id: 'child',
					project_id: CHILD,
					changed_by_actor_id: PHIL,
					entity_type: 'task'
				})
			],
			[
				read({ created_at: '2026-12-02T20:10:00Z', label: 'the project status' }),
				read({
					created_at: '2026-12-02T20:09:00Z',
					label: 'doc “App features”',
					entity_type: 'document',
					entity_id: 'doc-9'
				}),
				read({ created_at: '2026-12-02T20:08:00Z', label: 'the project status' })
			],
			context
		);
		const looked = lines.find((line) => line.verb === 'looked');
		expect(looked).toMatchObject({
			actorId: PHIL,
			count: 2,
			titles: ['the project status', 'doc “App features”'],
			entityId: null,
			isNew: true,
			quiet: false
		});
		expect(lines.find((line) => line.id === 'child')?.projectName).toBe(
			'Cadre Content Operations'
		);
	});

	it('lets a look at one item open it', () => {
		const [looked] = groupActivity(
			[],
			[
				read({
					label: 'task “Book the venue”',
					entity_type: 'task',
					entity_id: 'task-7'
				})
			],
			context
		);
		expect(looked).toMatchObject({ count: 1, entityType: 'task', entityId: 'task-7' });
	});

	it('marks an agent\u2019s reads while it was editing as quiet, not gone', () => {
		const lines = groupActivity(
			[
				log({
					id: 'edit',
					change_source: 'agent_call',
					external_agent_caller_id: 'codex',
					created_at: '2026-12-02T20:37:00Z'
				})
			],
			[
				read({ caller_id: 'codex', actorId: DJ, created_at: '2026-12-02T20:30:00Z' }),
				read({ caller_id: 'codex', actorId: DJ, created_at: '2026-12-02T10:00:00Z' })
			],
			context
		);
		expect(lines.map((line) => [line.verb, line.quiet])).toEqual([
			['created', false],
			['looked', true],
			['looked', false]
		]);
	});

	it('skips link (edge) rows', () => {
		expect(groupActivity([log({ entity_type: 'edge' })], [], context)).toEqual([]);
	});
});

describe('summarizeSince', () => {
	it('counts others’ and agents’ changes, new comments and joins since the last visit', () => {
		const since = summarizeSince({
			sinceAt: '2026-12-02T18:11:00Z',
			logs: [
				log({
					entity_id: 'd1',
					change_source: 'agent_call',
					external_agent_caller_id: 'codex'
				}),
				log({
					entity_id: 'd1',
					action: 'updated',
					change_source: 'agent_call',
					external_agent_caller_id: 'codex'
				}),
				log({ entity_id: 't1', entity_type: 'task', changed_by_actor_id: PHIL }),
				log({ entity_id: 'mine', change_source: 'api' }),
				log({
					entity_id: 'old',
					changed_by_actor_id: PHIL,
					created_at: '2026-12-01T00:00:00Z'
				})
			],
			resolveActor: context.resolveActor,
			viewerActorId: DJ,
			comments: [
				{ created_by: PHIL, created_at: '2026-12-02T20:00:00Z' },
				{ created_by: DJ, created_at: '2026-12-02T20:00:00Z' }
			],
			members: [
				{ actorId: DJ, name: 'DJ Wayne', joinedAt: '2026-01-10T00:00:00Z' },
				{ actorId: PHIL, name: 'Phillip Velayo', joinedAt: '2026-12-02T19:55:00Z' }
			],
			windowStart: '2026-11-02T00:00:00Z'
		});
		expect(since).toEqual({
			at: '2026-12-02T18:11:00Z',
			edits: 3,
			byType: { document: 1, task: 1 },
			newComments: 1,
			windowLimited: false,
			joined: ['Phillip Velayo']
		});
	});

	it('says so when the last visit predates the loaded window', () => {
		const since = summarizeSince({
			sinceAt: '2026-09-01T00:00:00Z',
			logs: [log({ changed_by_actor_id: PHIL })],
			resolveActor: context.resolveActor,
			viewerActorId: DJ,
			comments: [],
			members: [],
			windowStart: '2026-11-02T00:00:00Z'
		});
		expect(since).toMatchObject({ edits: 1, windowLimited: true });
	});

	it('returns null on a first visit', () => {
		expect(
			summarizeSince({
				sinceAt: null,
				logs: [],
				resolveActor: context.resolveActor,
				viewerActorId: DJ,
				comments: [],
				members: [],
				windowStart: '2026-11-02T00:00:00Z'
			})
		).toBeNull();
	});
});

describe('readLabel and readItem', () => {
	it('names one item by its title, and project reads in plain words', () => {
		expect(readLabel('onto.task.get', { type: 'task', title: 'Book the venue' })).toBe(
			'task “Book the venue”'
		);
		expect(readLabel('onto.document.get', { type: 'document', title: null })).toBe('a doc');
		expect(readLabel('onto.project.status.get', null)).toBe('the project status');
		expect(readLabel('onto.document.tree.get', null)).toBe('the doc tree');
		expect(readLabel('onto.task.list', null)).toBe('the task list');
		expect(readLabel('onto.task.search', null)).toBe('a search of tasks');
		expect(readLabel('onto.project.get', null)).toBe('the project');
	});

	it('finds the item from the recorded entity or a document_id argument', () => {
		expect(readItem({ entity_kind: 'task', entity_id: 't1' })).toEqual({
			entity_type: 'task',
			entity_id: 't1'
		});
		expect(readItem({ entity_kind: 'project', entity_id: 'p1', document_id: 'd1' })).toEqual({
			entity_type: 'document',
			entity_id: 'd1'
		});
		expect(readItem({ entity_kind: 'project', entity_id: 'p1' })).toBeNull();
	});
});

describe('keepForViews', () => {
	it('keeps the everyone view plus each person\u2019s own recent rows', () => {
		const rows = [
			...Array.from({ length: 10 }, (_, index) => ({ id: `dj-${index}`, who: DJ })),
			{ id: 'phil-0', who: PHIL }
		];
		const kept = keepForViews(rows, (row) => row.who, {
			everyone: () => true,
			everyoneLimit: 3,
			personLimit: 5
		});
		expect(kept.map((row) => row.id)).toEqual([
			'dj-0',
			'dj-1',
			'dj-2',
			'dj-3',
			'dj-4',
			'phil-0'
		]);
	});
});

describe('archived tasks', () => {
	it('reads as archived, separate from edits in the same burst', () => {
		const at = (minute: number) => `2026-12-03T00:${String(minute).padStart(2, '0')}:00Z`;
		const rows = [
			...[1, 2, 3].map((n) =>
				log({
					entity_type: 'task',
					entity_id: `old-${n}`,
					action: 'archived',
					external_agent_caller_id: 'openclaw',
					change_source: 'agent_call',
					created_at: at(40 + n),
					title: `Old task ${n}`
				})
			),
			log({
				entity_type: 'task',
				entity_id: 'kept',
				action: 'updated',
				external_agent_caller_id: 'openclaw',
				change_source: 'agent_call',
				created_at: at(41),
				title: 'Kept task'
			})
		];
		const lines = groupActivity(rows, [], context);
		const archived = lines.find((line) => line.verb === 'archived');
		expect(archived).toMatchObject({ count: 3, entityType: 'task' });
		expect(lines.find((line) => line.verb === 'updated')).toMatchObject({ count: 1 });
	});
});
