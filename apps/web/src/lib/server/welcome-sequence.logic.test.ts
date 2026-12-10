// apps/web/src/lib/server/welcome-sequence.logic.test.ts
import { describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', () => ({ env: { PRIVATE_EMAIL_LINK_SECRET: 'test-secret' } }));

import { buildWelcomeEmailContent } from './welcome-sequence.content';
import {
	determineNextWelcomeAction,
	getWelcomeBacklogSkip,
	hasReturnedForSecondSession,
	isOutsideWelcomeWindow,
	pickWelcomeTopic,
	topicForSentEmail,
	WELCOME_SEQUENCE_WINDOW_DAYS,
	type WelcomeSequenceProductState,
	type WelcomeSequenceProgress,
	type WelcomeSequenceStep,
	type WelcomeTopic
} from './welcome-sequence.logic';

function createProgress(overrides: Partial<WelcomeSequenceProgress> = {}): WelcomeSequenceProgress {
	return {
		startedAt: '2026-03-01T10:00:00.000Z',
		status: 'active',
		sentAt: {},
		skippedAt: {},
		...overrides
	};
}

function createState(
	overrides: Partial<WelcomeSequenceProductState> = {}
): WelcomeSequenceProductState {
	return {
		userId: 'user-123',
		email: 'user@example.com',
		name: 'Alex Builder',
		createdAt: '2026-03-01T10:00:00.000Z',
		timezone: 'UTC',
		onboardingIntent: 'plan',
		onboardingCompleted: false,
		projectCount: 0,
		latestProjectId: null,
		joinedProjectId: null,
		joinedProjectName: null,
		emailDailyBriefEnabled: false,
		smsChannelEnabled: false,
		calendarConnected: false,
		lastVisit: null,
		...overrides
	};
}

describe('welcome sequence logic', () => {
	const DAY0 = new Date('2026-03-01T10:30:00.000Z');
	const DAY1 = new Date('2026-03-02T10:30:00.000Z');
	const DAY3 = new Date('2026-03-04T10:30:00.000Z');
	const DAY9 = new Date('2026-03-10T10:30:00.000Z');
	const sentThrough = (...steps: WelcomeSequenceStep[]) =>
		createProgress({
			sentAt: Object.fromEntries(steps.map((step) => [step, '2026-03-01T10:01:00.000Z']))
		});

	it('gives invited friends the shorter joined-only thread until they have a project', () => {
		const joined = { joinedProjectId: 'project-joined', joinedProjectName: 'Spring Launch' };
		// No day 0 email: the invite email and the welcome screen cover it. It is skipped, so the
		// thread still moves on to day 1.
		expect(determineNextWelcomeAction(createProgress(), createState(joined), DAY0)).toEqual({
			action: 'skip',
			step: 'email_1',
			reason: 'joined_thread_quiet_day'
		});
		const skippedDay0 = createProgress({ skippedAt: { email_1: '2026-03-01T10:01:00.000Z' } });
		expect(determineNextWelcomeAction(skippedDay0, createState(joined), DAY0)).toMatchObject({
			action: 'wait',
			step: 'email_2'
		});
		// Day 1: let your AI catch you up on the project.
		expect(determineNextWelcomeAction(skippedDay0, createState(joined), DAY1)).toMatchObject({
			action: 'send',
			step: 'email_2',
			branchKey: 'joined_project'
		});
		// Day 3: quiet, so day 1's "connect your AI" is not repeated.
		expect(
			determineNextWelcomeAction(
				createProgress({
					skippedAt: { email_1: '2026-03-01T10:01:00.000Z' },
					sentAt: { email_2: '2026-03-02T10:31:00.000Z' }
				}),
				createState({ ...joined, topicsSent: ['connect_agent'] }),
				DAY3
			)
		).toEqual({ action: 'skip', step: 'email_3', reason: 'joined_thread_quiet_day' });
		// Their AI is already connected: day 1 has nothing to ask.
		expect(
			determineNextWelcomeAction(
				skippedDay0,
				createState({ ...joined, agentConnected: true }),
				DAY1
			)
		).toMatchObject({ action: 'skip', step: 'email_2', reason: 'nothing_new_to_suggest' });
		// Once they start their own project they get the regular thread.
		expect(
			determineNextWelcomeAction(
				createProgress(),
				createState({ ...joined, projectCount: 1, latestProjectId: 'project-1' }),
				DAY0
			)
		).toMatchObject({ action: 'send', step: 'email_1', branchKey: 'connect_agent' });
	});

	it('only offers a joined friend the daily brief and the check-in once', () => {
		const joined = createState({ joinedProjectId: 'j1', joinedProjectName: 'Spring Launch' });
		expect(pickWelcomeTopic('email_4', joined, DAY9)).toBe('daily_brief');
		expect(pickWelcomeTopic('email_4', { ...joined, emailDailyBriefEnabled: true }, DAY9)).toBeNull();
		expect(pickWelcomeTopic('email_4', { ...joined, smsChannelEnabled: true }, DAY9)).toBeNull();
		// An older thread already sent the brief on day 3.
		expect(pickWelcomeTopic('email_4', { ...joined, topicsSent: ['daily_brief'] }, DAY9)).toBeNull();
		expect(pickWelcomeTopic('email_5', joined, DAY9)).toBe('joined_check_in');
		expect(
			pickWelcomeTopic('email_5', { ...joined, topicsSent: ['joined_check_in'] }, DAY9)
		).toBeNull();
	});

	it('asks someone who never started a project what they are working on, then offers their AI', () => {
		expect(determineNextWelcomeAction(createProgress(), createState(), DAY0)).toMatchObject({
			step: 'email_1',
			branchKey: 'start_project'
		});
		expect(
			determineNextWelcomeAction(
				sentThrough('email_1'),
				createState({ topicsSent: ['start_project'] }),
				DAY1
			)
		).toMatchObject({ step: 'email_2', branchKey: 'connect_agent' });
		// Nothing else fits someone with no project, so the middle emails are skipped...
		expect(
			determineNextWelcomeAction(
				sentThrough('email_1', 'email_2'),
				createState({ topicsSent: ['start_project', 'connect_agent'] }),
				DAY3
			)
		).toMatchObject({ action: 'skip', step: 'email_3', reason: 'nothing_new_to_suggest' });
		// ...and the last one is a personal note.
		expect(
			determineNextWelcomeAction(
				sentThrough('email_1', 'email_2', 'email_3', 'email_4'),
				createState({ topicsSent: ['start_project', 'connect_agent'] }),
				DAY9
			)
		).toMatchObject({ step: 'email_5', branchKey: 'check_in' });
	});

	it('never asks someone who already made a project to start one', () => {
		const state = createState({ projectCount: 2, latestProjectId: 'project-1' });
		expect(pickWelcomeTopic('email_1', state, DAY0)).toBe('connect_agent');
		expect(
			pickWelcomeTopic('email_2', { ...state, topicsSent: ['connect_agent'] }, DAY1)
		).toBe('invite_people');
	});

	it('asks what changed only when the project has gone quiet', () => {
		const base = createState({
			projectCount: 1,
			latestProjectId: 'project-1',
			agentConnected: true
		});
		expect(
			pickWelcomeTopic('email_3', { ...base, latestProjectUpdatedAt: '2026-03-01T12:00:00.000Z' }, DAY3)
		).toBe('update_project');
		// Edited yesterday: they are already updating it.
		expect(
			pickWelcomeTopic('email_3', { ...base, latestProjectUpdatedAt: '2026-03-03T12:00:00.000Z' }, DAY3)
		).toBe('invite_people');
	});

	it('never suggests a daily brief or calendar they already have', () => {
		const everythingButSetup = createState({
			projectCount: 1,
			latestProjectId: 'project-1',
			latestProjectUpdatedAt: '2026-03-04T09:00:00.000Z',
			agentConnected: true,
			hasInvitedSomeone: true
		});
		expect(pickWelcomeTopic('email_4', everythingButSetup, DAY3)).toBe('daily_brief');
		expect(
			pickWelcomeTopic('email_4', { ...everythingButSetup, emailDailyBriefEnabled: true }, DAY3)
		).toBe('calendar');
		expect(
			pickWelcomeTopic('email_4', { ...everythingButSetup, smsChannelEnabled: true }, DAY3)
		).toBe('calendar');
		expect(
			pickWelcomeTopic(
				'email_4',
				{ ...everythingButSetup, emailDailyBriefEnabled: true, calendarConnected: true },
				DAY3
			)
		).toBeNull();
	});

	it('leaves fully set-up people alone until the last personal note', () => {
		const active = createState({
			projectCount: 3,
			latestProjectId: 'project-1',
			// They keep updating their project, so "what changed?" never fires.
			latestProjectUpdatedAt: '2026-03-10T09:00:00.000Z',
			agentConnected: true,
			hasInvitedSomeone: true,
			emailDailyBriefEnabled: true,
			calendarConnected: true
		});
		for (const step of ['email_1', 'email_2', 'email_3', 'email_4'] as const) {
			expect(pickWelcomeTopic(step, active, DAY3)).toBeNull();
		}
		expect(pickWelcomeTopic('email_5', active, DAY9)).toBe('check_in');
	});

	it('walks the five example people from the thread map day by day', () => {
		const days: [WelcomeSequenceStep, Date][] = [
			['email_1', DAY0],
			['email_2', DAY1],
			['email_3', DAY3],
			['email_4', new Date('2026-03-07T10:30:00.000Z')],
			['email_5', DAY9]
		];
		const walk = (state: Partial<WelcomeSequenceProductState>) => {
			const sent: WelcomeTopic[] = [];
			return days.map(([step, now]) => {
				const topic = pickWelcomeTopic(step, createState({ ...state, topicsSent: [...sent] }), now);
				if (topic) sent.push(topicForSentEmail(step, topic) ?? topic);
				return topic;
			});
		};
		const project = { projectCount: 1, latestProjectId: 'p1', latestProjectName: 'Book launch' };
		const editsDaily = { latestProjectUpdatedAt: '2026-03-10T09:00:00.000Z' };
		expect(walk({})).toEqual(['start_project', 'connect_agent', null, null, 'check_in']);
		expect(
			walk({ ...project, projectCount: 2, latestProjectUpdatedAt: '2026-03-01T10:00:00.000Z' })
		).toEqual(['connect_agent', 'invite_people', 'update_project', 'daily_brief', 'calendar']);
		expect(walk({ joinedProjectId: 'j1', joinedProjectName: 'Spring Launch' })).toEqual([
			null,
			'joined_project',
			null,
			'daily_brief',
			'joined_check_in'
		]);
		// A joined friend whose AI is already connected hears from the thread twice.
		expect(
			walk({ joinedProjectId: 'j1', joinedProjectName: 'Spring Launch', agentConnected: true })
		).toEqual([null, null, null, 'daily_brief', 'joined_check_in']);
		expect(walk({ ...project, ...editsDaily, agentConnected: true })).toEqual([
			'invite_people',
			'daily_brief',
			'calendar',
			null,
			'check_in'
		]);
		expect(
			walk({
				...project,
				...editsDaily,
				agentConnected: true,
				hasInvitedSomeone: true,
				emailDailyBriefEnabled: true,
				calendarConnected: true
			})
		).toEqual([null, null, null, null, 'check_in']);
	});

	it('maps emails sent before the thread onto its topics so nothing repeats', () => {
		expect(topicForSentEmail('email_1', 'welcome')).toBe('start_project');
		expect(topicForSentEmail('email_2', 'already_created_project')).toBe('update_project');
		expect(topicForSentEmail('email_4', 'follow_through_missing')).toBe('daily_brief');
		expect(topicForSentEmail('email_5', 'general_check_in')).toBe('check_in');
		expect(topicForSentEmail('email_2', 'joined_project')).toBe('connect_agent');
		expect(topicForSentEmail('email_1', 'joined_project')).toBe('joined_project');
		expect(topicForSentEmail('email_5', 'joined_check_in')).toBe('joined_check_in');
		expect(topicForSentEmail('email_3', 'invite_people')).toBe('invite_people');
		expect(topicForSentEmail('email_3', 'something_else')).toBeNull();
	});

	it('adds a "you have been back" line to the check-in for returning people', () => {
		const progress = createProgress({
			sentAt: {
				email_1: '2026-03-01T10:01:00.000Z',
				email_3: '2026-03-04T10:01:00.000Z'
			}
		});
		const state = createState({
			projectCount: 1,
			latestProjectId: 'project-123',
			onboardingCompleted: true,
			lastVisit: '2026-03-02T00:30:00.000Z'
		});

		expect(hasReturnedForSecondSession(progress, state)).toBe(true);

		const email = buildWelcomeEmailContent(
			'email_5',
			progress,
			state,
			'https://build-os.com',
			'check_in'
		);

		expect(email.branchKey).toBe('check_in');
		expect(email.ctaUrl).toBe('https://build-os.com/projects/project-123');
		expect(email.body).toContain("You've been back in BuildOS");
		expect(email.body).toContain('Just reply to this email.');
	});

	it('keeps plain-text greetings unescaped while escaping HTML greetings', () => {
		const email = buildWelcomeEmailContent(
			'email_1',
			createProgress(),
			createState({
				name: "D'Angelo Builder"
			}),
			'https://build-os.com'
		);

		expect(email.body).toContain("Hi D'Angelo,");
		expect(email.body).not.toContain('D&#39;Angelo');
		expect(email.html).toContain('<p>Hi D&#39;Angelo,</p>');
	});
});

describe('welcome sequence backlog guard', () => {
	it('derives the window from the last step day plus the lateness allowance', () => {
		expect(WELCOME_SEQUENCE_WINDOW_DAYS).toBe(12);
		expect(
			isOutsideWelcomeWindow('2026-03-01T10:00:00.000Z', new Date('2026-03-13T10:00:00.000Z'))
		).toBe(false);
		expect(
			isOutsideWelcomeWindow('2026-03-01T10:00:00.000Z', new Date('2026-03-13T10:00:01.000Z'))
		).toBe(true);
	});

	it('lets an on-time step through to the normal decision', () => {
		const progress = createProgress({ sentAt: { email_1: '2026-03-01T10:01:00.000Z' } });

		expect(getWelcomeBacklogSkip(progress, new Date('2026-03-02T10:30:00.000Z'))).toBeNull();
	});

	it('keeps a step held from Friday evening to Monday morning sendable', () => {
		// Thursday 17:30 signup: email_2 falls due Friday 17:30, first send window is Monday 09:00.
		const progress = createProgress({
			startedAt: '2026-03-05T17:30:00.000Z',
			sentAt: { email_1: '2026-03-05T17:31:00.000Z' }
		});

		expect(getWelcomeBacklogSkip(progress, new Date('2026-03-09T09:00:00.000Z'))).toBeNull();
	});

	it('skips a step that is more than three days overdue', () => {
		const progress = createProgress({ sentAt: { email_1: '2026-03-01T10:01:00.000Z' } });

		expect(getWelcomeBacklogSkip(progress, new Date('2026-03-05T10:30:00.000Z'))).toEqual({
			action: 'skip',
			step: 'email_2',
			reason: 'step_overdue'
		});
	});

	it('skips the welcome itself for a signup past the window', () => {
		expect(
			getWelcomeBacklogSkip(createProgress(), new Date('2026-09-01T10:00:00.000Z'))
		).toEqual({
			action: 'skip',
			step: 'email_1',
			reason: 'outside_welcome_window'
		});
	});

	it('fails closed when the start time cannot be read', () => {
		expect(
			getWelcomeBacklogSkip(
				createProgress({ startedAt: 'not-a-date' }),
				new Date('2026-03-01T10:00:00.000Z')
			)
		).toMatchObject({ action: 'skip', step: 'email_1', reason: 'outside_welcome_window' });
	});

	it('leaves finished sequences alone', () => {
		expect(
			getWelcomeBacklogSkip(
				createProgress({ status: 'completed' }),
				new Date('2026-09-01T10:00:00.000Z')
			)
		).toBeNull();
	});
});
