// apps/web/src/routes/design-system/home-shots/tour/tour-chat.ts
// The tour's two chat turns, in the shapes the real chat keeps them: the question and the
// answer about who changed what, then the move plus planning, with its steps recorded as saved
// changes (so the chat's own step lines and "Changed" counts show them).

import { createToolPresenter } from '$lib/components/agent/agent-chat-tool-presenter';
import type {
	ActivityEntry,
	AgentTimelineItem,
	ThinkingBlockMessage,
	UIMessage
} from '$lib/components/agent/agent-chat.types';
import type { ProjectFocus } from '$lib/types/agent-chat-enhancement';
import {
	FRIDAY,
	GOAL_ID,
	LAUNCH_WEEK_PLAN_ID,
	PROJECT_ID,
	PROJECT_NAME,
	SESSION_ID,
	TASK_IDS
} from './tour-fixtures';

export const focus: ProjectFocus = {
	focusType: 'project-wide',
	focusEntityId: null,
	focusEntityName: null,
	projectId: PROJECT_ID,
	projectName: PROJECT_NAME
};

const presenter = createToolPresenter({
	getContextType: () => 'project',
	getEntityId: () => PROJECT_ID,
	getContextLabel: () => PROJECT_NAME,
	getProjectFocus: () => focus,
	getResolvedProjectFocus: () => focus
});
presenter.cacheEntityName('project', PROJECT_ID, PROJECT_NAME);
presenter.cacheEntityName('task', TASK_IDS.photographer, 'Book the launch photographer');

const now = Date.now();
const asked = new Date(now - 6 * 60_000);
const askedAgain = new Date(now - 2 * 60_000);
const at = (base: Date, seconds: number) => new Date(base.getTime() + seconds * 1000);

type Affected = { kind: string; id: string; title: string; operation: string };

function toolStep(
	base: Date,
	id: string,
	toolName: string,
	args: Record<string, unknown>,
	secondsIn: number,
	extra: { affected?: Affected[]; result?: Record<string, unknown> } = {}
): ActivityEntry {
	const line = presenter.formatToolLine(toolName, args, 'completed');
	return {
		id,
		content: line.text,
		timestamp: at(base, secondsIn),
		activityType: 'tool_call',
		status: 'completed',
		toolCallId: `call-${id}`,
		metadata: {
			line,
			toolName,
			arguments: args,
			status: 'completed',
			toolCallId: `call-${id}`,
			...(extra.affected
				? {
						affectedEntities: extra.affected.map((entity) => ({
							...entity,
							project_id: PROJECT_ID
						}))
					}
				: {}),
			...(extra.result ? { result: extra.result } : {})
		}
	};
}

function timelineItem(
	base: Date,
	id: string,
	kind: AgentTimelineItem['kind'],
	title: string,
	secondsIn: number
): AgentTimelineItem {
	return {
		id,
		sessionId: SESSION_ID,
		source: kind === 'tool' ? 'tool_execution' : 'turn_event',
		kind,
		status: 'completed',
		timestamp: at(base, secondsIn).toISOString(),
		title,
		entityRefs: []
	};
}

// ---------- Turn 1: what changed last ----------

const firstSteps: ThinkingBlockMessage = {
	id: 'turn-1-steps',
	type: 'thinking_block',
	content: 'Complete',
	timestamp: at(asked, 1),
	completedAt: at(asked, 7),
	status: 'completed',
	isCollapsed: false,
	activities: [
		toolStep(
			asked,
			'step-1',
			'get_project_overview',
			{
				project_id: PROJECT_ID,
				project_name: PROJECT_NAME
			},
			2
		),
		toolStep(
			asked,
			'step-2',
			'list_onto_tasks',
			{
				project_id: PROJECT_ID,
				project_name: PROJECT_NAME,
				updated_since: 'yesterday'
			},
			4
		)
	]
};

const firstReply = [
	'Three things changed since yesterday:',
	'',
	'- **Maya** took the venue. It’s hers now.',
	'- **Jordan’s Codex** shipped the pricing page and marked it done.',
	'- **Your Claude Code** drafted the launch email. It’s waiting for your review.',
	'',
	'Next: the photographer still isn’t booked, and launch week has no plan yet.'
].join('\n');

export const askMessages: UIMessage[] = [
	{
		id: 'turn-1-user',
		type: 'user',
		content: 'What’s going on with [your project]? What changed last?',
		timestamp: asked
	},
	firstSteps,
	{
		id: 'turn-1-reply',
		type: 'assistant',
		content: firstReply,
		timestamp: at(asked, 8)
	}
];

export const askTimeline: AgentTimelineItem[] = [
	timelineItem(asked, 'tl-1', 'step', 'Read the question', 1),
	timelineItem(asked, 'tl-2', 'tool', 'Loaded project overview', 2),
	timelineItem(asked, 'tl-3', 'tool', 'Listed tasks', 4),
	timelineItem(asked, 'tl-4', 'step', 'Wrote the answer', 7)
];

// ---------- Turn 2: move the task and plan launch week ----------

const NEW_TASKS = [
	{ id: TASK_IDS.invites, title: 'Send launch invites' },
	{ id: TASK_IDS.teaser, title: 'Post the launch teaser' },
	{ id: TASK_IDS.walkthrough, title: 'Venue walkthrough with Maya' },
	{ id: TASK_IDS.dayof, title: 'Launch day checklist' }
];

const secondSteps: ThinkingBlockMessage = {
	id: 'turn-2-steps',
	type: 'thinking_block',
	content: 'Complete',
	timestamp: at(askedAgain, 1),
	completedAt: at(askedAgain, 12),
	status: 'completed',
	isCollapsed: false,
	activities: [
		toolStep(
			askedAgain,
			'step-3',
			'update_onto_task',
			{
				task_id: TASK_IDS.photographer,
				task_title: 'Book the launch photographer',
				project_id: PROJECT_ID,
				due_at: FRIDAY
			},
			3,
			{
				affected: [
					{
						kind: 'task',
						id: TASK_IDS.photographer,
						title: 'Book the launch photographer',
						operation: 'updated'
					}
				]
			}
		),
		toolStep(
			askedAgain,
			'step-4',
			'create_onto_plan',
			{ project_id: PROJECT_ID, name: 'Launch week', goal_id: GOAL_ID },
			6,
			{
				affected: [
					{
						kind: 'plan',
						id: LAUNCH_WEEK_PLAN_ID,
						title: 'Launch week',
						operation: 'created'
					}
				]
			}
		),
		...NEW_TASKS.map((task, index) =>
			toolStep(
				askedAgain,
				`step-${5 + index}`,
				'create_onto_task',
				{ project_id: PROJECT_ID, title: task.title, plan_id: LAUNCH_WEEK_PLAN_ID },
				7 + index,
				{
					affected: [
						{ kind: 'task', id: task.id, title: task.title, operation: 'created' }
					]
				}
			)
		)
	]
};

const secondReply =
	'Done. **Book the launch photographer** is due Friday, and **Launch week** has four new tasks under your goal.';

/**
 * The second turn. On a phone its steps start folded ("Worked for 11s · 1 updated · 5 created"),
 * so the request, the change count and the answer fit on one screen.
 */
export const changeMessages = (folded = false): UIMessage[] => {
	const steps: ThinkingBlockMessage = { ...secondSteps, isCollapsed: folded };
	return [
		...askMessages,
		{
			id: 'turn-2-user',
			type: 'user',
			content: 'Move the photographer task to Friday and plan the launch week.',
			timestamp: askedAgain
		},
		steps,
		{
			id: 'turn-2-reply',
			type: 'assistant',
			content: secondReply,
			timestamp: at(askedAgain, 13)
		}
	];
};

export const changeTimeline: AgentTimelineItem[] = [
	...askTimeline,
	timelineItem(askedAgain, 'tl-5', 'step', 'Read the request', 1),
	timelineItem(askedAgain, 'tl-6', 'tool', 'Updated task', 3),
	timelineItem(askedAgain, 'tl-7', 'tool', 'Created plan', 6),
	...NEW_TASKS.map((task, index) =>
		timelineItem(askedAgain, `tl-${8 + index}`, 'tool', `Created task ${task.title}`, 7 + index)
	),
	timelineItem(askedAgain, 'tl-12', 'step', 'Wrote the answer', 12),
	// The Changes tab counts each saved change.
	timelineItem(askedAgain, 'ch-1', 'change', 'Updated Book the launch photographer', 3),
	timelineItem(askedAgain, 'ch-2', 'change', 'Created Launch week', 6),
	...NEW_TASKS.map((task, index) =>
		timelineItem(askedAgain, `ch-${3 + index}`, 'change', `Created ${task.title}`, 7 + index)
	)
];
