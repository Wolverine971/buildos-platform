// apps/web/src/lib/server/welcome-sequence.logic.ts
export const WELCOME_SEQUENCE_VERSION = '2026-12-05';
export const WELCOME_SEQUENCE_STEPS = [
	'email_1',
	'email_2',
	'email_3',
	'email_4',
	'email_5'
] as const;

export type WelcomeSequenceStep = (typeof WELCOME_SEQUENCE_STEPS)[number];

export interface WelcomeSequenceProgress {
	startedAt: string;
	status: 'active' | 'completed' | 'cancelled';
	sentAt: Partial<Record<WelcomeSequenceStep, string | null>>;
	skippedAt: Partial<Record<WelcomeSequenceStep, string | null>>;
}

export interface WelcomeSequenceProductState {
	userId: string;
	email: string;
	name: string | null;
	createdAt: string;
	timezone: string | null;
	onboardingIntent: string | null;
	onboardingCompleted: boolean;
	projectCount: number;
	latestProjectId: string | null;
	/** The latest project they joined but did not create (an invite or invite link). */
	joinedProjectId: string | null;
	joinedProjectName: string | null;
	emailDailyBriefEnabled: boolean;
	smsChannelEnabled: boolean;
	calendarConnected: boolean;
	lastVisit: string | null;
	/** Their most recently updated own project, for "what changed?" and "invite someone". */
	latestProjectName?: string | null;
	latestProjectUpdatedAt?: string | null;
	/** They have an AI app connected to BuildOS (a trusted agent connection). */
	agentConnected?: boolean;
	/** Someone else is in one of their projects, or they have sent an invite. */
	hasInvitedSomeone?: boolean;
	/** Topics this thread already sent them (from their sent welcome emails). */
	topicsSent?: WelcomeTopic[];
}

/**
 * What one email in the thread is about. Every send re-checks the person and picks the most
 * useful topic they have not done yet and have not been sent. Each topic goes out at most once.
 */
export const WELCOME_TOPICS = [
	'joined_project',
	'start_project',
	'connect_agent',
	'update_project',
	'invite_people',
	'daily_brief',
	'calendar',
	'check_in',
	'joined_check_in'
] as const;
export type WelcomeTopic = (typeof WELCOME_TOPICS)[number];

/** A project counts as quiet once nothing has changed in it for this long. */
export const PROJECT_QUIET_HOURS = 48;

export interface WelcomeStepAction {
	action: 'send' | 'skip' | 'wait' | 'complete';
	step?: WelcomeSequenceStep;
	branchKey?: string;
	reason: string;
}

const STEP_DAY_OFFSETS: Record<WelcomeSequenceStep, number> = {
	email_1: 0,
	email_2: 1,
	email_3: 3,
	email_4: 6,
	email_5: 9
};

const SEND_WINDOW_START_HOUR = 9;
const SEND_WINDOW_END_HOUR = 17;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Backlog guard: the longest a due step may wait and still be sent. Normal
 * operation holds a step until the next weekday 9am in the user's timezone,
 * at most about 2.7 days (due Friday just after 5pm, sent Monday 9am). A step
 * later than this means the cron was off or failing. Sending it would deliver
 * stale copy, often several steps back to back, so it is skipped instead.
 */
export const WELCOME_STEP_MAX_LATENESS_DAYS = 3;

/**
 * How long after signup a user may still enter or continue the welcome
 * sequence: the last step's day (email_5, day 9) plus the lateness allowance
 * above. Every step is stale by then. Older users are not enrolled, and any
 * pending steps are skipped, so they never receive a welcome email.
 */
export const WELCOME_SEQUENCE_WINDOW_DAYS =
	STEP_DAY_OFFSETS.email_5 + WELCOME_STEP_MAX_LATENESS_DAYS;

function safeTimezone(timezone: string | null | undefined): string {
	if (!timezone) {
		return 'UTC';
	}

	try {
		new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
		return timezone;
	} catch {
		return 'UTC';
	}
}

function addDays(isoTimestamp: string, days: number): Date {
	const next = new Date(isoTimestamp);
	next.setUTCDate(next.getUTCDate() + days);
	return next;
}

function getLocalHour(timezone: string, now: Date): number {
	const formatter = new Intl.DateTimeFormat('en-US', {
		timeZone: safeTimezone(timezone),
		hour12: false,
		hour: '2-digit'
	});
	return Number(formatter.format(now));
}

function isStepFinalized(progress: WelcomeSequenceProgress, step: WelcomeSequenceStep): boolean {
	return Boolean(progress.sentAt[step] || progress.skippedAt[step]);
}

export function hasReturnedForSecondSession(
	progress: WelcomeSequenceProgress,
	state: WelcomeSequenceProductState
): boolean {
	if (!state.lastVisit) {
		return false;
	}

	const startedAt = new Date(progress.startedAt).getTime();
	const lastVisit = new Date(state.lastVisit).getTime();
	if (Number.isNaN(startedAt) || Number.isNaN(lastVisit)) {
		return false;
	}

	return lastVisit - startedAt >= 12 * 60 * 60 * 1000;
}

export function isWithinWelcomeSendWindow(
	timezone: string | null | undefined,
	now: Date = new Date()
): boolean {
	const localHour = getLocalHour(safeTimezone(timezone), now);
	return localHour >= SEND_WINDOW_START_HOUR && localHour < SEND_WINDOW_END_HOUR;
}

export function isOutsideWelcomeWindow(startedAt: string, now: Date = new Date()): boolean {
	const startedAtMs = Date.parse(startedAt);
	// Fail closed: without a usable start time we cannot tell how late a step is.
	if (Number.isNaN(startedAtMs)) {
		return true;
	}

	return now.getTime() - startedAtMs > WELCOME_SEQUENCE_WINDOW_DAYS * DAY_MS;
}

/**
 * Send paths call this before determineNextWelcomeAction. It returns a skip for
 * the next pending step when the user is past the welcome window or the step is
 * more than WELCOME_STEP_MAX_LATENESS_DAYS overdue, and null when the normal
 * decision applies. It stays separate from determineNextWelcomeAction, which
 * the admin previews evaluate at a fixed clock.
 */
export function getWelcomeBacklogSkip(
	progress: WelcomeSequenceProgress,
	now: Date = new Date()
): WelcomeStepAction | null {
	if (progress.status !== 'active') {
		return null;
	}

	const step = WELCOME_SEQUENCE_STEPS.find((candidate) => !isStepFinalized(progress, candidate));
	if (!step) {
		return null;
	}

	if (isOutsideWelcomeWindow(progress.startedAt, now)) {
		return { action: 'skip', step, reason: 'outside_welcome_window' };
	}

	const dueAt = addDays(progress.startedAt, STEP_DAY_OFFSETS[step]);
	if (now.getTime() - dueAt.getTime() > WELCOME_STEP_MAX_LATENESS_DAYS * DAY_MS) {
		return { action: 'skip', step, reason: 'step_overdue' };
	}

	return null;
}

/** Invited in: they are in someone else's project and have none of their own yet. */
export function joinedOnly(state: WelcomeSequenceProductState): boolean {
	return state.projectCount === 0 && Boolean(state.joinedProjectId && state.joinedProjectName);
}

/**
 * Days the joined-only thread stays quiet. Day 0: the invite email and the welcome screen already
 * say hello. Day 3: day 1 already asked them to connect their AI.
 */
export const JOINED_THREAD_QUIET_STEPS: readonly WelcomeSequenceStep[] = ['email_1', 'email_3'];

/**
 * The shorter thread for someone who joined another person's project and has none of their own:
 * day 1 "Let your AI catch you up", day 6 the daily brief, day 9 "How's <project> going?".
 */
function pickJoinedOnlyTopic(
	step: WelcomeSequenceStep,
	state: WelcomeSequenceProductState,
	fresh: (topic: WelcomeTopic) => boolean
): WelcomeTopic | null {
	switch (step) {
		case 'email_2':
			return !state.agentConnected && fresh('connect_agent') ? 'joined_project' : null;
		case 'email_4':
			return !state.emailDailyBriefEnabled && !state.smsChannelEnabled && fresh('daily_brief')
				? 'daily_brief'
				: null;
		case 'email_5':
			return fresh('joined_check_in') && fresh('check_in') ? 'joined_check_in' : null;
		default:
			return null;
	}
}

/**
 * The topic a sent email covered, for emails sent before the thread existed too. Older branch
 * keys map onto the topic they asked about, so nobody is asked the same thing twice.
 */
export function topicForSentEmail(
	step: string | null | undefined,
	branchKey: string | null | undefined
): WelcomeTopic | null {
	if (!branchKey) return null;
	if ((WELCOME_TOPICS as readonly string[]).includes(branchKey)) {
		// The day 1 invited-friend email is the "connect your AI" email.
		return branchKey === 'joined_project' && step === 'email_2'
			? 'connect_agent'
			: (branchKey as WelcomeTopic);
	}
	switch (branchKey) {
		case 'welcome':
		case 'no_project':
			return 'start_project';
		case 'already_created_project':
		case 'reopen_project':
		case 'finish_setup':
			return 'update_project';
		case 'follow_through_missing':
			return 'daily_brief';
		case 'general_check_in':
		case 'returning_check_in':
			return 'check_in';
		default:
			return null;
	}
}

function projectIsQuiet(state: WelcomeSequenceProductState, now: Date): boolean {
	if (!state.latestProjectUpdatedAt) return true;
	const updated = Date.parse(state.latestProjectUpdatedAt);
	if (Number.isNaN(updated)) return true;
	return now.getTime() - updated >= PROJECT_QUIET_HOURS * 60 * 60 * 1000;
}

/**
 * The thread's brain: which topic this email should be about, or null when nothing useful is
 * left to suggest (the email is then skipped). Order matters: a project first, then their AI,
 * then keeping the project current, then the people they work with, then the morning brief and
 * calendar. Never suggests something they already have.
 */
export function pickWelcomeTopic(
	step: WelcomeSequenceStep,
	state: WelcomeSequenceProductState,
	now: Date = new Date()
): WelcomeTopic | null {
	const sent = new Set(state.topicsSent ?? []);
	const fresh = (topic: WelcomeTopic) => !sent.has(topic);
	const hasProject = state.projectCount > 0;

	// Invited in with nothing of their own: the shorter joined-only thread. Once they start a
	// project of their own, the regular ladder below takes over.
	if (joinedOnly(state)) return pickJoinedOnlyTopic(step, state, fresh);

	const ladder: [WelcomeTopic, boolean][] = [
		['start_project', !hasProject],
		['connect_agent', !state.agentConnected],
		// "What changed?" needs a few days of history and a project that has gone quiet.
		[
			'update_project',
			hasProject && step !== 'email_1' && step !== 'email_2' && projectIsQuiet(state, now)
		],
		['invite_people', hasProject && !state.hasInvitedSomeone],
		['daily_brief', hasProject && !state.emailDailyBriefEnabled && !state.smsChannelEnabled],
		['calendar', hasProject && !state.calendarConnected],
		// The last email is a personal note asking them to reply.
		['check_in', step === 'email_5']
	];
	for (const [topic, applies] of ladder) {
		if (applies && fresh(topic)) return topic;
	}
	return null;
}

export function determineNextWelcomeAction(
	progress: WelcomeSequenceProgress,
	state: WelcomeSequenceProductState,
	now: Date = new Date()
): WelcomeStepAction {
	if (progress.status === 'completed' || progress.status === 'cancelled') {
		return { action: 'complete', reason: `sequence_${progress.status}` };
	}

	for (const step of WELCOME_SEQUENCE_STEPS) {
		if (isStepFinalized(progress, step)) {
			continue;
		}

		const dueAt = addDays(progress.startedAt, STEP_DAY_OFFSETS[step]);
		if (dueAt.getTime() > now.getTime()) {
			return { action: 'wait', step, reason: `${step}_not_due` };
		}

		if (step !== 'email_1' && !isWithinWelcomeSendWindow(state.timezone, now)) {
			return { action: 'wait', step, reason: 'outside_send_window' };
		}

		const topic = pickWelcomeTopic(step, state, now);
		if (topic) return { action: 'send', step, branchKey: topic, reason: `topic_${topic}` };
		return {
			action: 'skip',
			step,
			reason:
				joinedOnly(state) && JOINED_THREAD_QUIET_STEPS.includes(step)
					? 'joined_thread_quiet_day'
					: 'nothing_new_to_suggest'
		};
	}

	return { action: 'complete', reason: 'all_steps_finalized' };
}
