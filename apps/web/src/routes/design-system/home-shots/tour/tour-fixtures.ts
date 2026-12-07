// apps/web/src/routes/design-system/home-shots/tour/tour-fixtures.ts
// Sample data for the homepage tour harness: one person's home screen (their day and their
// projects) and the "[your project]" project, before and after a chat moves the photographer
// task to Friday and plans launch week.
// Shaped like the app's own API answers so the real components draw it. Dates are relative to
// now (weekday words only on screen), so the shots never look stale.

import { WORKSPACE } from '$lib/components/landing/home-team-story';
import type { ProjectListSummary } from '$lib/components/projects/project-list';
import type { ProjectSignals } from '$lib/components/projects/desktop/desktop-signals';
import type {
	StructurePayload,
	StructureItem
} from '$lib/components/project/structure/structure-model';
import type { ProjectTeamPayload } from '$lib/types/project-team';
import type { CalendarItem } from '$lib/types/calendar-items';
import type { LooseItem, WorkspaceHome } from '$lib/components/workspace/workspace-model';
import type { TodayTask, WhatChangedFeed, WorkspaceTodayData } from '$lib/types/today';
import type { UserDashboardAnalytics } from '$lib/types/dashboard-analytics';

export const PROJECT_ID = '00000000-0000-4000-8000-0000000005a1';
export const PROJECT_NAME = '[your project]';
export const SESSION_ID = '00000000-0000-4000-8000-00000000c4a7';

export const YOU = '00000000-0000-4000-8000-00000000a001';
export const MAYA = '00000000-0000-4000-8000-00000000a002';
export const JORDAN = '00000000-0000-4000-8000-00000000a003';

const DAY = 86_400_000;
const now = Date.now();
const ago = (ms: number) => new Date(now - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;

/** Noon on the next `weekday` (0 Sunday .. 6 Saturday), at least two days out. */
function nextWeekday(weekday: number): string {
	const date = new Date();
	date.setHours(12, 0, 0, 0);
	let add = (weekday - date.getDay() + 7) % 7;
	if (add < 2) add += 7;
	date.setDate(date.getDate() + add);
	return date.toISOString();
}
function inDays(days: number): string {
	const date = new Date();
	date.setHours(12, 0, 0, 0);
	date.setDate(date.getDate() + days);
	return date.toISOString();
}
const dateOnly = (iso: string) => iso.slice(0, 10);

export const FRIDAY = nextWeekday(5);

// ---------- The project tiles on the home screen ----------

const projectIds: Record<string, string> = {
	'[your project]': PROJECT_ID,
	'[another project]': '00000000-0000-4000-8000-0000000005a2',
	'[side project]': '00000000-0000-4000-8000-0000000005a3',
	'[client work]': '00000000-0000-4000-8000-0000000005a4',
	'[personal]': '00000000-0000-4000-8000-0000000005a5'
};

const SECOND_EMOJI: Record<string, string> = {
	'[your project]': '🎉',
	'[another project]': '✍️',
	'[side project]': '🎧',
	'[client work]': '📈',
	'[personal]': '🌱'
};

const LAST_TOUCH: Record<string, number> = {
	moving: 2 * HOUR,
	shaping: 2 * DAY,
	quiet: 12 * DAY,
	parked: 40 * DAY
};

export const WORKSPACE_PROJECTS: ProjectListSummary[] = WORKSPACE.map((item, index) => {
	const signals: ProjectSignals = {
		last_touch_at: ago(LAST_TOUCH[item.pulse] ?? DAY),
		done_recent: item.pulse === 'moving' ? 3 : 0,
		...item.tasks
	};
	const open = Object.values(item.tasks).reduce((a, b) => a + b, 0);
	return {
		id: projectIds[item.name]!,
		name: item.name,
		kind: 'project',
		description: null,
		icon_svg: null,
		icon_concept: null,
		icon_generated_at: null,
		icon_generation_source: null,
		icon_generation_prompt: null,
		type_key: 'project.creative.launch',
		state_key: item.pulse === 'parked' ? 'paused' : 'active',
		props: {},
		facet_context: null,
		facet_scale: null,
		facet_stage: null,
		created_at: ago((30 + index * 9) * DAY),
		// Listed in WORKSPACE order: the first is the most recently touched.
		updated_at: ago((LAST_TOUCH[item.pulse] ?? DAY) + index * HOUR),
		task_count: open,
		goal_count: 1,
		plan_count: 1,
		document_count: 3 + index,
		owner_actor_id: YOU,
		access_role: 'owner',
		access_level: 'admin',
		is_shared: item.sharing !== 'private',
		next_step_short: null,
		next_step_long: null,
		next_step_source: null,
		next_step_updated_at: null,
		has_collaborators: item.sharing !== 'private',
		parent_project_id: null,
		signals,
		emoji: [item.emoji, SECOND_EMOJI[item.name] ?? '✨']
	} as unknown as ProjectListSummary;
});

export const SHOT_PROJECT = WORKSPACE_PROJECTS.find((project) => project.id === PROJECT_ID)!;

// ---------- The project: before and after the chat ----------

export type Stage = 'before' | 'after';

type TaskSeed = {
	id: string;
	title: string;
	state: 'todo' | 'in_progress' | 'done';
	due: string | null;
	createdBy: string;
	updatedAgo: number;
	description?: string;
	home?: string;
};

const T = (n: number) => `00000000-0000-4000-8000-0000000071${String(n).padStart(2, '0')}`;
export const TASK_IDS = {
	pricing: T(1),
	photographer: T(2),
	venue: T(3),
	email: T(4),
	landing: T(5),
	invites: T(6),
	teaser: T(7),
	walkthrough: T(8),
	dayof: T(9)
};
export const GOAL_ID = '00000000-0000-4000-8000-0000000072a1';
export const PLAN_ID = '00000000-0000-4000-8000-0000000073a1';
export const LAUNCH_WEEK_PLAN_ID = '00000000-0000-4000-8000-0000000073a2';
export const MILESTONE_ID = '00000000-0000-4000-8000-0000000074a1';
const DOC = (n: number) => `00000000-0000-4000-8000-0000000075${String(n).padStart(2, '0')}`;

function taskSeeds(stage: Stage): TaskSeed[] {
	const base: TaskSeed[] = [
		{
			id: TASK_IDS.pricing,
			title: 'Pricing page review',
			state: 'done',
			due: null,
			createdBy: JORDAN,
			updatedAgo: 3 * HOUR,
			home: PLAN_ID
		},
		{
			id: TASK_IDS.photographer,
			title: 'Book the launch photographer',
			state: 'todo',
			due: stage === 'after' ? FRIDAY : null,
			createdBy: YOU,
			updatedAgo: stage === 'after' ? 1 * MIN : 2 * DAY,
			home: PLAN_ID
		},
		{
			id: TASK_IDS.venue,
			title: 'Venue (Maya)',
			state: 'in_progress',
			due: null,
			createdBy: MAYA,
			updatedAgo: 5 * HOUR,
			home: PLAN_ID
		},
		{
			id: TASK_IDS.email,
			title: 'Launch email',
			state: 'in_progress',
			due: null,
			createdBy: YOU,
			updatedAgo: 4 * HOUR,
			home: PLAN_ID
		},
		{
			id: TASK_IDS.landing,
			title: 'Landing page copy',
			state: 'todo',
			due: null,
			createdBy: YOU,
			updatedAgo: 3 * DAY,
			home: PLAN_ID
		}
	];
	if (stage === 'before') return base;
	return [
		...base,
		{
			id: TASK_IDS.invites,
			title: 'Send launch invites',
			state: 'todo',
			due: null,
			createdBy: YOU,
			updatedAgo: 1 * MIN,
			home: LAUNCH_WEEK_PLAN_ID
		},
		{
			id: TASK_IDS.teaser,
			title: 'Post the launch teaser',
			state: 'todo',
			due: null,
			createdBy: YOU,
			updatedAgo: 1 * MIN,
			home: LAUNCH_WEEK_PLAN_ID
		},
		{
			id: TASK_IDS.walkthrough,
			title: 'Venue walkthrough with Maya',
			state: 'todo',
			due: null,
			createdBy: YOU,
			updatedAgo: 1 * MIN,
			home: LAUNCH_WEEK_PLAN_ID
		},
		{
			id: TASK_IDS.dayof,
			title: 'Launch day checklist',
			state: 'todo',
			due: null,
			createdBy: YOU,
			updatedAgo: 1 * MIN,
			home: LAUNCH_WEEK_PLAN_ID
		}
	];
}

export function projectTasks(stage: Stage) {
	return taskSeeds(stage).map((seed) => ({
		id: seed.id,
		project_id: PROJECT_ID,
		title: seed.title,
		description: seed.description ?? null,
		state_key: seed.state,
		type_key: 'task.execute',
		priority: null,
		props: {},
		due_at: seed.due,
		due_date: seed.due ? dateOnly(seed.due) : null,
		start_at: null,
		start_date: null,
		completed_at: seed.state === 'done' ? ago(seed.updatedAgo) : null,
		archived_at: null,
		deleted_at: null,
		created_by: seed.createdBy,
		created_at: ago(seed.updatedAgo + DAY),
		updated_at: ago(seed.updatedAgo)
	}));
}

const START_HERE_ID = DOC(1);

function documents() {
	const doc = (id: string, title: string, typeKey: string, updatedAgo: number) => ({
		id,
		project_id: PROJECT_ID,
		title,
		type_key: typeKey,
		state_key: 'draft',
		description: null,
		content: '',
		props: {},
		created_by: YOU,
		created_at: ago(updatedAgo + 5 * DAY),
		updated_at: ago(updatedAgo),
		archived_at: null,
		deleted_at: null
	});
	return [
		doc(START_HERE_ID, 'Start here', 'document.context.project', 6 * HOUR),
		doc(DOC(2), 'Launch plan', 'document.plan', 1 * DAY),
		doc(DOC(3), 'Pricing notes', 'document.notes', 3 * HOUR)
	];
}

function contextDocument(stage: Stage) {
	const content = [
		'## Status',
		stage === 'after'
			? 'Launch week is planned. The photographer is booked for Friday. Maya has the venue.'
			: 'Pricing page is live. Maya has the venue. The launch email draft is waiting for review.',
		'',
		'## What this is',
		'A small launch: one evening event, a launch email, and a new landing page.'
	].join('\n');
	return { ...documents()[0]!, content };
}

export function projectRecord() {
	return {
		id: PROJECT_ID,
		name: PROJECT_NAME,
		description:
			'One evening launch: venue, photographer, launch email, and the new pricing page.',
		icon_svg: null,
		icon_concept: null,
		icon_generated_at: null,
		icon_generation_source: null,
		icon_generation_prompt: null,
		state_key: 'active',
		type_key: 'project.creative.launch',
		next_step_short: 'Review the launch email draft',
		next_step_long: null,
		next_step_source: 'ai' as const,
		next_step_updated_at: ago(2 * HOUR),
		props: {},
		doc_structure: {
			version: 1,
			root: [
				{ id: START_HERE_ID, order: 0 },
				{ id: DOC(2), order: 1 },
				{ id: DOC(3), order: 2 }
			]
		},
		created_by: YOU,
		created_at: ago(30 * DAY),
		updated_at: ago(2 * HOUR)
	};
}

export function projectHome() {
	const project = projectRecord();
	return {
		projectId: PROJECT_ID,
		project,
		family: {
			project_id: PROJECT_ID,
			parent: null,
			shelf: [],
			children: [],
			own_shared_folder_document_id: null,
			child_count: 0
		},
		projectEmoji: { glyphs: SHOT_PROJECT.emoji ?? [], source: 'user', suggestions: [] },
		access: {
			canEdit: true,
			canAdmin: true,
			canInvite: true,
			canViewLogs: false,
			isOwner: true,
			isAuthenticated: true,
			currentActorId: YOU
		}
	};
}

export function projectFullData(stage: Stage) {
	const tasks = projectTasks(stage);
	return {
		project: projectRecord(),
		tasks,
		pulse_tasks: tasks,
		tasks_coverage: undefined,
		documents: documents(),
		images: [],
		goals: [
			{
				id: GOAL_ID,
				project_id: PROJECT_ID,
				name: 'A full room on launch night',
				description: null,
				state_key: 'active',
				type_key: 'goal.outcome',
				target_date: null,
				props: {},
				created_by: YOU,
				created_at: ago(20 * DAY),
				updated_at: ago(2 * DAY)
			}
		],
		plans: [
			{
				id: PLAN_ID,
				project_id: PROJECT_ID,
				name: 'Get ready to launch',
				description: null,
				state_key: 'active',
				type_key: 'plan.phase',
				props: {},
				created_by: YOU,
				created_at: ago(20 * DAY),
				updated_at: ago(2 * DAY)
			},
			...(stage === 'after'
				? [
						{
							id: LAUNCH_WEEK_PLAN_ID,
							project_id: PROJECT_ID,
							name: 'Launch week',
							description: null,
							state_key: 'active',
							type_key: 'plan.phase',
							props: {},
							created_by: YOU,
							created_at: ago(MIN),
							updated_at: ago(MIN)
						}
					]
				: [])
		],
		milestones: [],
		risks: [],
		events: [],
		context_document: contextDocument(stage),
		current_actor_id: YOU
	};
}

export function structurePayload(stage: Stage): StructurePayload {
	const tasks = taskSeeds(stage);
	const items: StructureItem[] = [
		{
			kind: 'goal',
			id: GOAL_ID,
			title: 'A full room on launch night',
			state: 'active',
			due: null
		},
		{
			kind: 'plan',
			id: PLAN_ID,
			title: 'Get ready to launch',
			state: 'active',
			due: null
		},
		...(stage === 'after'
			? [
					{
						kind: 'plan' as const,
						id: LAUNCH_WEEK_PLAN_ID,
						title: 'Launch week',
						state: 'active',
						due: null,
						createdAt: ago(MIN),
						updatedAt: ago(MIN)
					}
				]
			: []),
		...tasks.map((task) => ({
			kind: 'task' as const,
			id: task.id,
			title: task.title,
			state: task.state,
			due: task.due,
			updatedAt: ago(task.updatedAgo),
			createdAt: ago(task.updatedAgo + DAY)
		}))
	];
	const homes: StructurePayload['homes'] = {
		[PLAN_ID]: { kind: 'goal', id: GOAL_ID }
	};
	if (stage === 'after') homes[LAUNCH_WEEK_PLAN_ID] = { kind: 'goal', id: GOAL_ID };
	for (const task of tasks) if (task.home) homes[task.id] = { kind: 'plan', id: task.home };
	return {
		items,
		homes,
		aims: {},
		filings: {},
		sorter: { available: false, running: false },
		truncated: false
	};
}

export function teamPayload(stage: Stage): ProjectTeamPayload {
	const member = (
		actorId: string,
		name: string,
		role: string,
		agents: ProjectTeamPayload['members'][number]['agents'],
		extra: Partial<ProjectTeamPayload['members'][number]> = {}
	) => ({
		actorId,
		name,
		role,
		isMe: actorId === YOU,
		joinedAt: ago(20 * DAY),
		lastOpenedAt: ago(actorId === YOU ? 0 : 3 * HOUR),
		hereNow: false,
		ownEdits: 0,
		agents,
		idleAgentCount: 0,
		...extra
	});
	const line = (
		id: string,
		actorId: string,
		actorName: string,
		agentName: string | null,
		verb: ProjectTeamPayload['activity'][number]['verb'],
		titles: string[],
		entityId: string | null,
		at: number,
		isNew = true
	) => ({
		id,
		actorId,
		actorName,
		agentName,
		verb,
		entityType: 'task',
		count: titles.length,
		titles,
		entityId,
		projectId: PROJECT_ID,
		projectName: null,
		at: ago(at),
		isNew,
		quiet: false
	});
	const activity = [
		...(stage === 'after'
			? [
					line(
						'act-chat-2',
						YOU,
						'You',
						'BuildOS chat',
						'created',
						[
							'Send launch invites',
							'Post the launch teaser',
							'Venue walkthrough with Maya'
						],
						null,
						MIN
					),
					line(
						'act-chat-1',
						YOU,
						'You',
						'BuildOS chat',
						'updated',
						['Book the launch photographer'],
						TASK_IDS.photographer,
						MIN
					)
				]
			: []),
		line(
			'act-1',
			JORDAN,
			'Jordan',
			'Codex',
			'updated',
			['Pricing page review'],
			TASK_IDS.pricing,
			3 * HOUR,
			stage === 'before'
		),
		line(
			'act-2',
			YOU,
			'You',
			'Claude Code',
			'updated',
			['Launch email'],
			TASK_IDS.email,
			4 * HOUR,
			stage === 'before'
		),
		line(
			'act-3',
			MAYA,
			'Maya',
			null,
			'updated',
			['Venue (Maya)'],
			TASK_IDS.venue,
			5 * HOUR,
			stage === 'before'
		)
	];
	return {
		projectId: PROJECT_ID,
		shared: true,
		viewerActorId: YOU,
		windowDays: 7,
		members: [
			member(YOU, 'You', 'Owner', [
				{
					key: 'caller:you-claude-code',
					name: 'Claude Code',
					edits: 2,
					lastEditAt: ago(4 * HOUR),
					lastLookAt: ago(4 * HOUR)
				},
				...(stage === 'after'
					? [
							{
								key: 'buildos',
								name: 'BuildOS chat',
								edits: 6,
								lastEditAt: ago(MIN),
								lastLookAt: null
							}
						]
					: [])
			]),
			member(MAYA, 'Maya', 'Editor', [], { ownEdits: 2, hereNow: true }),
			member(JORDAN, 'Jordan', 'Editor', [
				{
					key: 'caller:jordan-codex',
					name: 'Codex',
					edits: 3,
					lastEditAt: ago(3 * HOUR),
					lastLookAt: ago(3 * HOUR)
				}
			])
		],
		activity,
		comments: [],
		unreadComments: 0,
		since: null,
		degraded: []
	};
}

// ---------- Today (the top of the home screen's sidebar) ----------

/** The project that holds loose items; the screen calls that place "Unsorted". */
export const LOOSE_PROJECT_ID = '00000000-0000-4000-8000-0000000005b0';

/** A clock time on a day counted from today (local time), as an instant. */
function at(hour: number, minute = 0, days = 0): string {
	const date = new Date();
	date.setDate(date.getDate() + days);
	date.setHours(hour, minute, 0, 0);
	return date.toISOString();
}
/** The last second of a day: how the app stores "due that day", with no clock time. */
function endOfDay(days: number): string {
	const date = new Date();
	date.setDate(date.getDate() + days);
	date.setHours(23, 59, 59, 0);
	return date.toISOString();
}
/** YYYY-MM-DD on the local calendar. */
function localDate(days = 0): string {
	const date = new Date();
	date.setDate(date.getDate() + days);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function calendarEvent(
	id: string,
	title: string,
	start: string,
	end: string,
	projectName: string
): CalendarItem {
	return {
		calendar_item_id: id,
		item_type: 'event',
		item_kind: 'event',
		source_table: 'onto_events',
		title,
		start_at: start,
		end_at: end,
		all_day: false,
		timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
		project_id: projectIds[projectName] ?? PROJECT_ID,
		owner_entity_type: null,
		owner_entity_id: null,
		task_id: null,
		event_id: id,
		state_key: 'scheduled',
		type_key: null,
		props: null,
		created_at: ago(3 * DAY),
		updated_at: ago(3 * DAY)
	} as CalendarItem;
}

/** What changed since the last visit: two agents this morning, a teammate last night. */
function tourChanges(): WhatChangedFeed {
	const entry = (
		id: string,
		entityId: string,
		name: string,
		actorKind: WhatChangedFeed['entries'][number]['actor_kind'],
		actor: string,
		latestAt: string
	): WhatChangedFeed['entries'][number] => ({
		id,
		project_id: PROJECT_ID,
		project_name: PROJECT_NAME,
		entity_type: 'task',
		entity_id: entityId,
		entity_name: name,
		action: 'updated',
		change_source: null,
		actor_kind: actorKind,
		actor_label: actor,
		occurrences: 1,
		latest_at: latestAt
	});
	return {
		since: at(17, 0, -1),
		entries: [
			entry(
				'wc-1',
				TASK_IDS.pricing,
				'Pricing page review',
				'external_agent',
				'Codex',
				at(8, 40)
			),
			entry(
				'wc-2',
				TASK_IDS.email,
				'Launch email',
				'external_agent',
				'Claude Code',
				at(8, 5)
			),
			entry('wc-3', TASK_IDS.venue, 'Venue (Maya)', 'member', 'Maya', at(18, 20, -1))
		],
		totalLogCount: 3,
		truncated: false
	};
}

/** Tasks on the day: one due today (Start here), one in progress, two due this week. */
function tourTasks(): TodayTask[] {
	const task = (
		id: string,
		projectName: string,
		title: string,
		bucket: TodayTask['bucket'],
		state: string,
		dueInDays: number | null,
		createdByYou = true
	): TodayTask => ({
		id,
		project_id: projectIds[projectName] ?? PROJECT_ID,
		project_name: projectName,
		title,
		description: null,
		state_key: state,
		due_at: dueInDays === null ? null : endOfDay(dueInDays),
		start_at: null,
		priority: null,
		updated_at: ago(3 * HOUR),
		bucket,
		created_at: ago(2 * DAY),
		created_by_you: createdByYou,
		due_in_days: dueInDays
	});
	return [
		task(
			TASK_IDS.email,
			PROJECT_NAME,
			'Review the launch email draft',
			'due_today',
			'todo',
			0,
			false
		),
		task(
			'00000000-0000-4000-8000-0000000076a1',
			'[client work]',
			'Send the monthly report',
			'due_today',
			'todo',
			0
		),
		task(
			TASK_IDS.landing,
			PROJECT_NAME,
			'Landing page copy',
			'in_progress',
			'in_progress',
			null
		),
		task(
			TASK_IDS.photographer,
			PROJECT_NAME,
			'Book the launch photographer',
			'due_soon',
			'todo',
			2
		),
		task(
			'00000000-0000-4000-8000-0000000076a2',
			'[another project]',
			'Read beta-reader notes',
			'due_soon',
			'todo',
			1
		)
	];
}

/**
 * The whole day, as the home screen streams it to Today. Capture with the clock set to
 * mid-morning (the capture script does): one meeting is over, two are still ahead.
 */
export function tourToday(): WorkspaceTodayData {
	const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const sunday = new Date();
	sunday.setHours(0, 0, 0, 0);
	sunday.setDate(sunday.getDate() - sunday.getDay());
	const weekStart = -new Date().getDay();
	const events = [
		calendarEvent('ev-1', 'Weekly check-in', at(9, 0), at(9, 20), PROJECT_NAME),
		calendarEvent('ev-2', 'Call the venue with Maya', at(11, 30), at(12, 0), PROJECT_NAME),
		calendarEvent('ev-3', 'Client review', at(15, 0), at(15, 45), '[client work]'),
		calendarEvent(
			'ev-4',
			'Photographer walkthrough',
			at(10, 0, 1),
			at(10, 45, 1),
			PROJECT_NAME
		),
		calendarEvent('ev-5', 'Launch dry run', at(14, 0, 3), at(15, 0, 3), PROJECT_NAME)
	];
	return {
		feed: {
			date: localDate(),
			timezone: zone,
			dayStart: at(0, 0),
			dayEnd: at(0, 0, 1),
			events: events.slice(0, 3),
			twoWeeks: {
				start: localDate(weekStart),
				startAt: sunday.toISOString(),
				endAt: new Date(sunday.getTime() + 14 * DAY).toISOString(),
				items: events
			},
			tasks: tourTasks(),
			overdueCount: 0,
			degradedSections: [],
			projectNames: {
				...Object.fromEntries(Object.entries(projectIds).map(([name, id]) => [id, name])),
				[LOOSE_PROJECT_ID]: 'Workspace'
			},
			projects: []
		},
		attention: {
			waiting: [
				{
					id: '00000000-0000-4000-8000-0000000077a1',
					direction: 'on_them',
					who: 'Jordan',
					who_kind: 'person',
					what: 'Sign-off on the pricing page',
					project_id: PROJECT_ID,
					project_name: PROJECT_NAME,
					task_id: null,
					since: localDate(-2)
				}
			],
			repeated: []
		},
		briefChip: {
			id: '00000000-0000-4000-8000-0000000078a1',
			brief_date: localDate(),
			priority_count: 3,
			audio_ready: false
		},
		changes: tourChanges(),
		changesSince: at(17, 0, -1),
		calendarSources: [],
		calendarConnected: true
	};
}

/** Three loose items waiting in Unsorted. */
export function tourLooseItems(): WorkspaceHome {
	const item = (
		id: string,
		kind: LooseItem['kind'],
		title: string,
		excerpt: string | null
	): LooseItem =>
		({
			id,
			entity: kind === 'task' ? 'task' : 'document',
			kind,
			title,
			excerpt,
			created_at: ago(DAY),
			updated_at: ago(5 * HOUR),
			...(kind === 'task' ? { state_key: 'todo', due_at: null, start_at: null } : {})
		}) as LooseItem;
	return {
		workspaceId: LOOSE_PROJECT_ID,
		items: [
			item(
				'00000000-0000-4000-8000-0000000079a1',
				'note',
				'Idea: a waitlist page for the next launch',
				'Collect emails before the date is set, then send one note when it is.'
			),
			item(
				'00000000-0000-4000-8000-0000000079a2',
				'task',
				'Call the printer about flyers',
				null
			),
			item(
				'00000000-0000-4000-8000-0000000079a3',
				'note',
				'Notes from coffee with Sam',
				'Pricing tiers, and who to ask about the venue.'
			)
		],
		suggestions: [],
		totals: { notes: 2, docs: 0, tasks: 1 }
	};
}

/** The home screen's recent chats (the rest of this shape is unused there). */
export function recentActivity(): UserDashboardAnalytics['recent'] {
	const t = (
		id: string,
		projectName: string,
		title: string,
		state: string,
		at: number,
		action: 'Created' | 'Updated' | 'Completed'
	) => ({
		id,
		project_id: projectIds[projectName] ?? PROJECT_ID,
		project_name: projectName,
		title,
		state_key: state,
		due_at: null,
		created_at: ago(at + DAY),
		completed_at: state === 'done' ? ago(at) : null,
		updated_at: ago(at),
		action_label: action
	});
	return {
		projects: [],
		tasks: [
			t(TASK_IDS.pricing, PROJECT_NAME, 'Pricing page review', 'done', 3 * HOUR, 'Completed'),
			t(TASK_IDS.email, PROJECT_NAME, 'Launch email', 'in_progress', 4 * HOUR, 'Updated'),
			t(TASK_IDS.venue, PROJECT_NAME, 'Venue (Maya)', 'in_progress', 5 * HOUR, 'Updated')
		],
		documents: [
			{
				id: DOC(3),
				project_id: PROJECT_ID,
				project_name: PROJECT_NAME,
				title: 'Pricing notes',
				state_key: 'draft',
				created_at: ago(2 * DAY),
				updated_at: ago(3 * HOUR),
				action_label: 'Updated'
			}
		],
		goals: [],
		chatSessions: [
			{
				id: SESSION_ID,
				title: 'What changed on [your project]',
				summary: null,
				status: 'active',
				context_type: 'project',
				entity_id: PROJECT_ID,
				context_label: PROJECT_NAME,
				project_id: PROJECT_ID,
				project_name: PROJECT_NAME,
				message_count: 4,
				last_activity_at: ago(DAY + 2 * HOUR)
			}
		]
	};
}

export { inDays };
