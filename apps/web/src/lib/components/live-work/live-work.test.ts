// apps/web/src/lib/components/live-work/live-work.test.ts
import { describe, expect, it } from 'vitest';
import type { LiveWorkCard, LiveWorkProject } from '$lib/types/live-work';
import { liveAgents } from './live-work.svelte';

const card = (over: Partial<LiveWorkCard>): LiveWorkCard => ({
	id: 'x',
	kind: 'connected_agent',
	projectId: 'p1',
	who: 'Phil’s Claude',
	actorId: 'a-phil',
	actorName: 'Phil Velayo',
	mine: false,
	runsOn: 'Claude',
	doing: 'Looking at tasks',
	item: null,
	state: 'working',
	startedAt: null,
	lastSeenAt: '2026-12-06T19:30:00Z',
	open: null,
	...over
});
const project = (cards: LiveWorkCard[]): LiveWorkProject => ({
	working: cards.length,
	needsYou: 0,
	people: [],
	cards
});

describe('liveAgents (2026-12-06)', () => {
	it('counts one agent in two projects once, freshest project first', () => {
		const agents = liveAgents({
			cadre: project([
				card({ id: 'connected_agent:cadre:c1', agentKey: 'connected_agent:c1' })
			]),
			content: project([
				card({
					id: 'connected_agent:content:c1',
					agentKey: 'connected_agent:c1',
					projectId: 'content',
					lastSeenAt: '2026-12-06T19:31:00Z'
				})
			])
		});
		expect(agents).toHaveLength(1);
		expect(agents[0]!.projectIds).toEqual(['content', 'cadre']);
		expect(agents[0]!.card.projectId).toBe('content');
	});

	it('leaves out people, finished work and changes, and puts what needs you first', () => {
		const agents = liveAgents({
			p1: project([
				card({ id: 'person:p1:a', kind: 'person', state: 'here' }),
				card({ id: 'change:1', kind: 'change', state: 'done' }),
				card({ id: 'agent_run:done', kind: 'agent_run', state: 'done' }),
				card({ id: 'agent_run:1', kind: 'agent_run', mine: true }),
				card({ id: 'agent_run:2', kind: 'agent_run', mine: true, state: 'needs_you' })
			])
		});
		expect(agents.map((agent) => agent.key)).toEqual(['agent_run:2', 'agent_run:1']);
		expect(agents[0]!.needsYou).toBe(true);
	});
});
