// apps/web/src/lib/server/live-work.service.test.ts
import { describe, expect, it } from 'vitest';
import {
	assembleLiveWork,
	presenceHidden,
	PRESENCE_WINDOW_MS,
	type LiveWorkRows
} from './live-work.service';

const NOW = Date.parse('2026-12-03T15:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const DJ = { user: 'user-dj', actor: 'actor-dj' };
const PHIL = { user: 'user-phil', actor: 'actor-phil' };
const SHARED = 'project-shared';
const SOLO = 'project-solo';

function rows(partial: Partial<LiveWorkRows>): LiveWorkRows {
	return {
		members: [
			{ project_id: SHARED, actor_id: DJ.actor, name: 'DJ Wayne', user_id: DJ.user },
			{ project_id: SHARED, actor_id: PHIL.actor, name: 'Phil Stone', user_id: PHIL.user },
			{ project_id: SOLO, actor_id: DJ.actor, name: 'DJ Wayne', user_id: DJ.user }
		],
		presence: [],
		runs: [],
		turns: [],
		touches: [],
		automatic: [],
		...partial
	};
}

const run = (over: Partial<LiveWorkRows['runs'][number]>): LiveWorkRows['runs'][number] => ({
	id: 'run-1',
	project_id: SHARED,
	user_id: DJ.user,
	label: 'Draft the December update for investors',
	status: 'running',
	created_at: ago(120_000),
	started_at: ago(110_000),
	updated_at: ago(5_000),
	completed_at: null,
	...over
});

const asDj = { viewerUserId: DJ.user, viewerActorId: DJ.actor, now: NOW };
const asPhil = { viewerUserId: PHIL.user, viewerActorId: PHIL.actor, now: NOW };

describe('assembleLiveWork', () => {
	it('shows your own agent in full and lets you open it', () => {
		const project = assembleLiveWork(rows({ runs: [run({})] }), asDj)[SHARED]!;
		expect(project.working).toBe(1);
		expect(project.cards[0]).toMatchObject({
			who: 'Draft the December update for investors',
			mine: true,
			state: 'working',
			open: { kind: 'agent_run', runId: 'run-1' }
		});
	});

	it('shows a teammate only that your agent is working, never its label, and nothing to open', () => {
		const project = assembleLiveWork(rows({ runs: [run({})] }), asPhil)[SHARED]!;
		const card = project.cards[0]!;
		expect(card.who).toBe('DJ’s agent');
		expect(card.doing).toBe('Working in this project');
		expect(card.open).toBeNull();
		expect(card.mine).toBe(false);
		expect(JSON.stringify(project)).not.toContain('December');
		expect(project.working).toBe(1);
	});

	it('counts "needs you" only for the person the agent is waiting on', () => {
		const data = rows({ runs: [run({ status: 'proposal_ready' })] });
		const mine = assembleLiveWork(data, asDj)[SHARED]!;
		expect(mine.needsYou).toBe(1);
		expect(mine.working).toBe(0);
		expect(mine.cards[0]!.state).toBe('needs_you');

		const theirs = assembleLiveWork(data, asPhil)[SHARED]!;
		expect(theirs.needsYou).toBe(0);
		expect(theirs.working).toBe(1);
		expect(theirs.cards[0]).toMatchObject({
			state: 'waiting',
			doing: 'Waiting on DJ to review'
		});
	});

	it('keeps finished work to its owner', () => {
		const data = rows({
			runs: [run({ status: 'completed', completed_at: ago(600_000) })]
		});
		expect(assembleLiveWork(data, asDj)[SHARED]!.cards[0]!.state).toBe('done');
		expect(assembleLiveWork(data, asPhil)[SHARED]).toBeUndefined();
	});

	it('shows teammates who are here, never yourself, and drops stale check-ins', () => {
		const data = rows({
			presence: [
				{ project_id: SHARED, actor_id: DJ.actor, last_seen_at: ago(5_000), item: null },
				{
					project_id: SHARED,
					actor_id: PHIL.actor,
					last_seen_at: ago(20_000),
					item: { type: 'document', id: 'doc-1', title: 'Content calendar' }
				}
			]
		});
		const project = assembleLiveWork(data, asDj)[SHARED]!;
		expect(project.people).toEqual([{ actorId: PHIL.actor, name: 'Phil Stone' }]);
		expect(project.cards).toHaveLength(1);
		expect(project.cards[0]).toMatchObject({
			kind: 'person',
			state: 'here',
			doing: 'Looking at doc “Content calendar”'
		});
		expect(project.working).toBe(0);

		const stale = rows({
			presence: [
				{
					project_id: SHARED,
					actor_id: PHIL.actor,
					last_seen_at: ago(PRESENCE_WINDOW_MS + 1_000),
					item: null
				}
			]
		});
		expect(assembleLiveWork(stale, asDj)[SHARED]).toBeUndefined();
	});

	it('never shows work by someone who is not on the project', () => {
		const data = rows({
			runs: [run({ project_id: SOLO, user_id: PHIL.user })],
			presence: [
				{ project_id: SOLO, actor_id: PHIL.actor, last_seen_at: ago(1_000), item: null }
			],
			touches: [
				{
					caller_id: 'caller-1',
					caller_name: 'Claude Code',
					user_id: PHIL.user,
					project_id: SOLO,
					at: ago(1_000),
					doing: 'Looking at the task list',
					item: null
				}
			]
		});
		expect(assembleLiveWork(data, asDj)[SOLO]).toBeUndefined();
	});

	it('folds a connected agent to its newest call and names whose it is', () => {
		const touch = {
			caller_id: 'caller-1',
			caller_name: 'Claude Code',
			user_id: PHIL.user,
			project_id: SHARED,
			item: null
		};
		const data = rows({
			touches: [
				{ ...touch, at: ago(60_000), doing: 'Looking at the task list' },
				{ ...touch, at: ago(8_000), doing: 'Updating task “Book the venue”' }
			]
		});
		const project = assembleLiveWork(data, asDj)[SHARED]!;
		expect(project.cards).toHaveLength(1);
		expect(project.cards[0]).toMatchObject({
			who: 'Phil’s Claude Code',
			runsOn: 'Claude Code',
			doing: 'Updating task “Book the venue”',
			state: 'working'
		});
		expect(assembleLiveWork(data, asPhil)[SHARED]!.cards[0]!.who).toBe('Your Claude Code');
	});

	it('shows your chat by its title, a teammate’s without it, and one card per chat', () => {
		const turn = {
			session_id: 'session-1',
			project_id: SHARED,
			user_id: DJ.user,
			title: 'Reorganize the docs'
		};
		const data = rows({
			turns: [
				{ ...turn, id: 'turn-1', started_at: ago(300_000), last_seen_at: ago(250_000) },
				{ ...turn, id: 'turn-2', started_at: ago(40_000), last_seen_at: ago(4_000) }
			]
		});
		const mine = assembleLiveWork(data, asDj)[SHARED]!;
		expect(mine.cards).toHaveLength(1);
		expect(mine.cards[0]).toMatchObject({
			who: 'Reorganize the docs',
			state: 'working',
			open: { kind: 'chat', sessionId: 'session-1' }
		});
		const theirs = assembleLiveWork(data, asPhil)[SHARED]!;
		expect(theirs.cards[0]).toMatchObject({ who: 'DJ’s BuildOS chat', open: null });
		expect(JSON.stringify(theirs)).not.toContain('Reorganize');
	});

	it('marks your own stalled chat as lost contact and hides a teammate’s', () => {
		const data = rows({
			turns: [
				{
					id: 'turn-1',
					session_id: 'session-1',
					project_id: SHARED,
					user_id: DJ.user,
					started_at: ago(400_000),
					last_seen_at: ago(200_000),
					title: null
				}
			]
		});
		expect(assembleLiveWork(data, asDj)[SHARED]!.cards[0]!.state).toBe('lost_contact');
		expect(assembleLiveWork(data, asPhil)[SHARED]).toBeUndefined();
	});

	it('puts what needs you first, then working agents, then people', () => {
		const data = rows({
			runs: [
				run({ id: 'run-a' }),
				run({ id: 'run-b', status: 'needs_input', label: 'Plan the launch' })
			],
			presence: [
				{ project_id: SHARED, actor_id: PHIL.actor, last_seen_at: ago(3_000), item: null }
			],
			automatic: [
				{
					id: 'review-1',
					kind: 'review',
					project_id: SHARED,
					status: 'running',
					created_at: ago(30_000),
					started_at: ago(20_000),
					updated_at: ago(2_000),
					finished_at: null,
					suggestion_count: 0
				}
			]
		});
		const project = assembleLiveWork(data, asDj)[SHARED]!;
		expect(project.cards.map((card) => card.state)).toEqual([
			'needs_you',
			'working',
			'working',
			'here'
		]);
		expect(project).toMatchObject({ working: 2, needsYou: 1 });
		expect(project.cards.find((card) => card.kind === 'automatic')?.who).toBe('Project Review');
	});
});

describe('background jobs from the queue', () => {
	const job = (
		over: Partial<NonNullable<LiveWorkRows['background']>[number]>
	): NonNullable<LiveWorkRows['background']>[number] => ({
		id: 'job-1',
		kind: 'chat_memory',
		project_id: SHARED,
		user_id: DJ.user,
		running: true,
		started_at: ago(4_000),
		finished_at: null,
		...over
	});

	it('shows agent work while it runs, to you and (by owner) to a teammate', () => {
		const data = rows({ background: [job({})] });
		const mine = assembleLiveWork(data, asDj)[SHARED]!;
		expect(mine.working).toBe(1);
		expect(mine.cards[0]).toMatchObject({
			kind: 'background',
			who: 'Saving a chat into project memory',
			doing: 'BuildOS · for you',
			state: 'working',
			open: null
		});
		expect(assembleLiveWork(data, asPhil)[SHARED]!.cards[0]!.doing).toBe('BuildOS · for DJ');
	});

	it('never shows a quick helper as running, and never shows plumbing at all', () => {
		const data = rows({
			background: [
				job({ id: 'a', kind: 'task_details' }),
				job({ id: 'b', kind: 'search_index' }),
				job({ id: 'c', kind: 'search_index', running: false, finished_at: ago(60_000) })
			]
		});
		expect(assembleLiveWork(data, asDj)[SHARED]).toBeUndefined();
	});

	it('folds finished helpers into one "just happened" line per kind, newest time kept', () => {
		const done = (id: string, secondsAgo: number) =>
			job({
				id,
				kind: 'task_details',
				running: false,
				started_at: ago(secondsAgo * 1000 + 1_000),
				finished_at: ago(secondsAgo * 1000)
			});
		const data = rows({ background: [done('a', 600), done('b', 120), done('c', 300)] });
		const project = assembleLiveWork(data, asDj)[SHARED]!;
		expect(project.cards).toHaveLength(1);
		expect(project.cards[0]).toMatchObject({
			state: 'done',
			who: 'Read 3 tasks for people, dates and links',
			lastSeenAt: ago(120_000)
		});
		expect(project.working).toBe(0);
	});

	it('keeps a teammate\u2019s finished helpers out of your trail, but shows sweeps nobody started', () => {
		const data = rows({
			background: [
				job({
					id: 'a',
					kind: 'task_details',
					user_id: PHIL.user,
					running: false,
					finished_at: ago(30_000)
				}),
				job({
					id: 'b',
					kind: 'document_summary',
					user_id: null,
					running: false,
					finished_at: ago(40_000)
				}),
				job({
					id: 'c',
					kind: 'document_summary',
					user_id: null,
					running: false,
					finished_at: ago(90_000)
				})
			]
		});
		const project = assembleLiveWork(data, asDj)[SHARED]!;
		expect(project.cards.map((card) => card.who)).toEqual(['Summarized 2 changed documents']);
	});

	it('drops jobs by people who are not on the project and leftovers still marked running', () => {
		const data = rows({
			background: [
				job({ id: 'a', project_id: SOLO, user_id: PHIL.user }),
				job({ id: 'b', started_at: ago(3 * 3_600_000) })
			]
		});
		expect(assembleLiveWork(data, asDj)[SOLO]).toBeUndefined();
		expect(assembleLiveWork(data, asDj)[SHARED]).toBeUndefined();
	});
});

describe('presenceHidden', () => {
	it('is on only when the preference is exactly true', () => {
		expect(presenceHidden({ hide_presence: true })).toBe(true);
		expect(presenceHidden({ hide_presence: 'yes' })).toBe(false);
		expect(presenceHidden({})).toBe(false);
		expect(presenceHidden(null)).toBe(false);
		expect(presenceHidden([])).toBe(false);
	});
});
