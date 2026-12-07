// apps/web/src/lib/server/live-work.service.test.ts
import { describe, expect, it } from 'vitest';
import {
	assembleLiveWork,
	assemblePersonalWork,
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

	it('a line about one task opens that task; a line about several opens nothing', () => {
		const done = { running: false, finished_at: ago(60_000) };
		const one = assembleLiveWork(
			rows({
				background: [
					job({
						id: 'a',
						kind: 'task_details',
						...done,
						item: { type: 'task', id: 't1' }
					}),
					job({
						id: 'b',
						kind: 'task_details',
						...done,
						item: { type: 'task', id: 't1' }
					})
				]
			}),
			asDj
		)[SHARED]!;
		expect(one.cards[0]).toMatchObject({ item: { type: 'task', id: 't1', title: null } });
		const two = assembleLiveWork(
			rows({
				background: [
					job({
						id: 'a',
						kind: 'task_details',
						...done,
						item: { type: 'task', id: 't1' }
					}),
					job({
						id: 'b',
						kind: 'task_details',
						...done,
						item: { type: 'task', id: 't2' }
					})
				]
			}),
			asDj
		)[SHARED]!;
		expect(two.cards[0]!.item).toBeNull();
	});

	it('a teammate’s running table fill shows, but opens nothing', () => {
		const data = rows({
			background: [
				job({
					kind: 'table_fill',
					user_id: PHIL.user,
					item: { type: 'document', id: 'd1' }
				})
			]
		});
		const forDj = assembleLiveWork(data, asDj)[SHARED]!.cards[0]!;
		expect(forDj).toMatchObject({ who: 'Filling a table column', item: null, open: null });
		const forPhil = assembleLiveWork(data, asPhil)[SHARED]!.cards[0]!;
		expect(forPhil.item).toEqual({ type: 'document', id: 'd1', title: null });
	});

	it('chat memory opens its chat for the chat’s owner only', () => {
		const data = rows({ background: [job({ session_id: 'chat-1' })] });
		expect(assembleLiveWork(data, asDj)[SHARED]!.cards[0]!.open).toEqual({
			kind: 'chat',
			sessionId: 'chat-1'
		});
		expect(assembleLiveWork(data, asPhil)[SHARED]!.cards[0]!.open).toBeNull();
	});

	it('a finished review that found things opens its owner’s Suggestions', () => {
		const review = {
			id: 'review-1',
			kind: 'review' as const,
			project_id: SHARED,
			status: 'completed',
			created_at: ago(300_000),
			started_at: ago(290_000),
			updated_at: ago(60_000),
			finished_at: ago(60_000),
			suggestion_count: 3,
			user_id: DJ.user
		};
		const card = (data: LiveWorkRows, viewer: typeof asDj) =>
			assembleLiveWork(data, viewer)[SHARED]!.cards.find((c) => c.kind === 'automatic')!;
		expect(card(rows({ automatic: [review] }), asDj).open).toEqual({ kind: 'suggestions' });
		expect(card(rows({ automatic: [review] }), asPhil).open).toBeNull();
		expect(
			card(rows({ automatic: [{ ...review, suggestion_count: 0 }] }), asDj).open
		).toBeNull();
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

describe('scheduled jobs (2026-12-03)', () => {
	const job = (
		over: Partial<NonNullable<LiveWorkRows['scheduled']>[number]>
	): NonNullable<LiveWorkRows['scheduled']>[number] => ({
		id: 'job-1',
		project_id: SHARED,
		user_id: DJ.user,
		label: 'Weekly pricing check',
		frequency: 'weekly',
		time_of_day: '09:00:00',
		day_of_week: 1,
		timezone: 'America/New_York',
		// Monday 2026-12-07 09:00 New York
		next_run_at: '2026-12-07T14:00:00.000Z',
		...over
	});

	it('shows your next run under Coming up, without counting it as working', () => {
		const project = assembleLiveWork(rows({ scheduled: [job({})] }), asDj)[SHARED]!;
		expect(project.working).toBe(0);
		expect(project.cards).toEqual([
			expect.objectContaining({
				id: 'scheduled_job:job-1',
				kind: 'scheduled_job',
				who: 'Weekly pricing check',
				state: 'upcoming',
				doing: 'Runs Mon, Dec 7, 9:00 AM · every Monday',
				lastSeenAt: '2026-12-07T14:00:00.000Z',
				open: { kind: 'scheduled_job', jobId: 'job-1' }
			})
		]);
	});

	it('never shows a teammate your schedule, and skips runs past this week', () => {
		const data = rows({
			scheduled: [job({}), job({ id: 'far', next_run_at: '2026-12-20T14:00:00.000Z' })]
		});
		expect(assembleLiveWork(data, asPhil)[SHARED]).toBeUndefined();
		expect(assembleLiveWork(data, asDj)[SHARED]!.cards.map((card) => card.id)).toEqual([
			'scheduled_job:job-1'
		]);
	});

	it('keeps a job queued a few minutes early under Coming up until its time', () => {
		// Queued at 15:00 for 15:04; next week's run is also saved on the job.
		const data = rows({
			runs: [run({ id: 'run-q', trigger: 'scheduled', status: 'queued', started_at: null })],
			scheduled: [
				job({ next_run_at: '2026-12-10T15:04:00.000Z' }),
				job({ next_run_at: '2026-12-03T15:04:00.000Z', run_id: 'run-q' })
			]
		});
		expect(assembleLiveWork(data, asDj)[SHARED]!.cards).toEqual([
			expect.objectContaining({
				id: 'scheduled_job:job-1',
				state: 'upcoming',
				doing: 'Runs Thu, Dec 3, 10:04 AM · every Monday'
			})
		]);
	});

	it('shows the queued run as waiting once its time has passed', () => {
		const data = rows({
			runs: [run({ id: 'run-q', trigger: 'scheduled', status: 'queued', started_at: null })],
			scheduled: [job({ next_run_at: '2026-12-03T14:59:00.000Z', run_id: 'run-q' })]
		});
		expect(assembleLiveWork(data, asDj)[SHARED]!.cards).toEqual([
			expect.objectContaining({
				id: 'agent_run:run-q',
				state: 'waiting',
				doing: 'Scheduled job · Waiting to start'
			})
		]);
	});

	it('names a running scheduled job as one, for its owner only', () => {
		const data = rows({ runs: [run({ trigger: 'scheduled' })] });
		expect(assembleLiveWork(data, asDj)[SHARED]!.cards[0]!.doing).toBe(
			'Scheduled job · Working'
		);
		expect(assembleLiveWork(data, asPhil)[SHARED]!.cards[0]!.doing).toBe(
			'Working in this project'
		);
	});
});

describe('changes in the last hour (2026-12-03)', () => {
	const change = (
		over: Partial<NonNullable<LiveWorkRows['changes']>[number]>
	): NonNullable<LiveWorkRows['changes']>[number] => ({
		id: 'log-1',
		project_id: SHARED,
		entity_type: 'task',
		entity_id: 'task-1',
		verb: 'finished',
		actor_id: PHIL.actor,
		agent: null,
		title: 'Book the venue',
		at: ago(4 * 60_000),
		...over
	});

	it('folds a teammate’s edits into one line per kind of change, newest time kept', () => {
		const data = rows({
			changes: [
				change({ id: 'log-3', entity_id: 'task-3', at: ago(2 * 60_000) }),
				change({ id: 'log-2', entity_id: 'task-2', at: ago(3 * 60_000) }),
				change({ id: 'log-1', entity_id: 'task-1' }),
				change({ id: 'log-4', entity_id: 'task-1', at: ago(5 * 60_000) }),
				change({
					id: 'log-5',
					verb: 'updated',
					entity_type: 'document',
					entity_id: 'doc-1',
					title: 'Pricing'
				})
			]
		});
		const cards = assembleLiveWork(data, asDj)[SHARED]!.cards;
		expect(cards.map((card) => [card.who, card.doing, card.state])).toEqual([
			['Phil Stone', 'Finished 3 tasks', 'done'],
			['Phil Stone', 'Updated doc “Pricing”', 'done']
		]);
		// The group keeps the id of its first change, so it does not jump as more join.
		expect(cards[0]!.id).toBe('change:log-4');
		expect(cards[0]!.lastSeenAt).toBe(ago(2 * 60_000));
		expect(cards[0]!.item).toBeNull();
		expect(cards[1]!.item).toEqual({ type: 'document', id: 'doc-1', title: 'Pricing' });
		// Edits are history: they never count as working.
		expect(assembleLiveWork(data, asDj)[SHARED]!.working).toBe(0);
	});

	it('leaves out your own edits and your BuildOS assistant’s, but keeps your connected agent’s', () => {
		const data = rows({
			changes: [
				change({ id: 'mine-hand', actor_id: DJ.actor }),
				change({
					id: 'mine-assistant',
					actor_id: DJ.actor,
					agent: { key: 'buildos', name: 'BuildOS assistant' }
				}),
				change({
					id: 'mine-claude',
					actor_id: DJ.actor,
					verb: 'created',
					entity_type: 'event',
					title: null,
					agent: { key: 'caller:c1', name: 'Claude Code' }
				})
			]
		});
		const cards = assembleLiveWork(data, asDj)[SHARED]!.cards;
		expect(cards.map((card) => [card.who, card.doing, card.runsOn, card.mine])).toEqual([
			['Your Claude Code', 'Added an event', 'Claude Code', true]
		]);
	});

	it('names a teammate’s agent, and drops old edits and people not on the project', () => {
		const data = rows({
			changes: [
				change({ id: 'a', agent: { key: 'buildos', name: 'BuildOS assistant' } }),
				change({ id: 'old', entity_id: 'task-9', at: ago(61 * 60_000) }),
				change({ id: 'stranger', actor_id: 'actor-stranger' }),
				change({ id: 'edge', entity_type: 'edge' }),
				change({ id: 'p', verb: 'updated', entity_type: 'project', title: 'Shared' })
			]
		});
		const cards = assembleLiveWork(data, asDj)[SHARED]!.cards;
		expect(cards.map((card) => [card.who, card.doing])).toEqual([
			['Phil’s BuildOS assistant', 'Finished task “Book the venue”'],
			['Phil Stone', 'Updated the project details']
		]);
		expect(cards[0]!.item).toEqual({ type: 'task', id: 'task-1', title: 'Book the venue' });
	});

	it('lists the last hour newest first, whoever did it', () => {
		const data = rows({
			runs: [run({ status: 'completed', completed_at: ago(30 * 60_000) })],
			changes: [change({ at: ago(60_000) })]
		});
		expect(assembleLiveWork(data, asDj)[SHARED]!.cards.map((card) => card.kind)).toEqual([
			'change',
			'agent_run'
		]);
	});
});

describe('what outside agents say they are doing (2026-12-03)', () => {
	const status = (
		over: Partial<NonNullable<LiveWorkRows['statuses']>[number]>
	): NonNullable<LiveWorkRows['statuses']>[number] => ({
		caller_id: 'caller-1',
		caller_name: 'Codex',
		user_id: DJ.user,
		project_id: SHARED,
		at: ago(10 * 60_000),
		said: 'Writing instructor bios from the interview notes',
		done: false,
		...over
	});

	it('keeps your agent working between calls while its line is fresh, and lets you open it', () => {
		const data = rows({ statuses: [status({})] });
		const card = assembleLiveWork(data, asDj)[SHARED]!.cards[0]!;
		expect(card).toMatchObject({
			who: 'Your Codex',
			doing: 'Working outside BuildOS',
			said: 'Writing instructor bios from the interview notes',
			state: 'working',
			open: { kind: 'agent_session', projectId: SHARED, agentId: 'caller-1' }
		});
		expect(assembleLiveWork(data, asDj)[SHARED]!.working).toBe(1);
	});

	it('never shows a teammate the line, but lets them open what it read and changed (2026-12-06)', () => {
		const data = rows({ statuses: [status({})] });
		const card = assembleLiveWork(data, asPhil)[SHARED]!.cards[0]!;
		expect(card).toMatchObject({
			who: 'DJ’s Codex',
			doing: 'Working in this project',
			said: null,
			open: { kind: 'agent_session', projectId: SHARED, agentId: 'caller-1' }
		});
	});

	it('gives the same agent one key in every project, so it is counted once', () => {
		const card = assembleLiveWork(rows({ statuses: [status({})] }), asDj)[SHARED]!.cards[0]!;
		expect(card.agentKey).toBe('connected_agent:caller-1');
	});

	it('uses the newest call for what it touches and still shows the line', () => {
		const data = rows({
			statuses: [status({})],
			touches: [
				{
					caller_id: 'caller-1',
					caller_name: 'Codex',
					user_id: DJ.user,
					project_id: SHARED,
					at: ago(20_000),
					doing: 'Updating doc “Instructors”',
					item: null
				}
			]
		});
		const cards = assembleLiveWork(data, asDj)[SHARED]!.cards;
		expect(cards).toHaveLength(1);
		expect(cards[0]).toMatchObject({
			doing: 'Updating doc “Instructors”',
			said: 'Writing instructor bios from the interview notes',
			lastSeenAt: ago(20_000)
		});
	});

	it('drops a stale line, and turns a done line into a finished entry for you only', () => {
		expect(
			assembleLiveWork(rows({ statuses: [status({ at: ago(31 * 60_000) })] }), asDj)[SHARED]
		).toBeUndefined();
		const done = rows({
			statuses: [status({ done: true, said: 'Tests pass', at: ago(5 * 60_000) })]
		});
		expect(assembleLiveWork(done, asDj)[SHARED]!.cards[0]).toMatchObject({
			state: 'done',
			doing: 'Finished',
			said: 'Tests pass'
		});
		expect(assembleLiveWork(done, asPhil)[SHARED]).toBeUndefined();
	});
});

describe('assemblePersonalWork', () => {
	it('shows your own running brief and research, never anyone else’s or a leftover', () => {
		const cards = assemblePersonalWork(
			[
				{
					id: 'a',
					job_type: 'generate_daily_brief',
					user_id: DJ.user,
					started_at: ago(20_000)
				},
				{ id: 'b', job_type: 'knowledge_enrich', user_id: DJ.user, started_at: ago(5_000) },
				{
					id: 'c',
					job_type: 'generate_daily_brief',
					user_id: PHIL.user,
					started_at: ago(5_000)
				},
				{
					id: 'd',
					job_type: 'transcribe_voice_note',
					user_id: DJ.user,
					started_at: ago(5_000)
				},
				{
					id: 'e',
					job_type: 'knowledge_locate',
					user_id: DJ.user,
					started_at: ago(3 * 3_600_000)
				}
			],
			{ viewerUserId: DJ.user, now: NOW }
		);
		expect(cards.map((card) => [card.id, card.who])).toEqual([
			['personal:b', 'Researching a person or company'],
			['personal:a', 'Writing your daily brief']
		]);
		expect(cards.every((card) => card.mine && card.state === 'working')).toBe(true);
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
