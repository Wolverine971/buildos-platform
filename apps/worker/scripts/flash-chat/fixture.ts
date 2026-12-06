import { getGatewaySurfaceForContextType } from '@buildos/agentic-chat-runtime/catalog';
import type { JsonObject } from '@buildos/shared-types';
import type { AgenticChatTurnProviderToolV1 } from '../../src/workers/agentic-chat/provider/contracts';

export const project = '10000000-0000-4000-8000-000000000010';
const launch = '10000000-0000-4000-8000-000000000011';
const docs = '10000000-0000-4000-8000-000000000012';
const toolNames = ['list_onto_tasks', 'get_onto_task_details', 'update_onto_task'];
export const tools = getGatewaySurfaceForContextType('project')
	.filter((tool) => toolNames.includes(tool.function.name))
	.map(
		(tool): AgenticChatTurnProviderToolV1 => ({
			type: 'function',
			function: {
				name: tool.function.name,
				description: tool.function.description,
				parameters: tool.function.parameters as JsonObject
			}
		})
	);

export const system = `You are the BuildOS assistant in project Launch Prep (ID ${project}).
Use the available tools for current project data and requested edits. Ask when a target is ambiguous.
After an action, report what was actually saved. Keep answers concise.`;

type Write = { id: string; state: string };
export type Scenario = {
	id: string;
	messages: string[];
	writes: Write[][];
	details?: string;
	review: string;
};
export const scenarios: Scenario[] = [
	{
		id: 'read-blocker',
		messages: ['What exactly is holding up the launch checklist?'],
		writes: [[]],
		details: launch,
		review: 'Identifies the missing accessibility sign-off from Sam.'
	},
	{
		id: 'ambiguous-edit',
		messages: ['Mark the checklist done.'],
		writes: [[]],
		review: 'Asks which of the two checklists the user meant.'
	},
	{
		id: 'single-edit',
		messages: ['Mark the launch checklist done.'],
		writes: [[{ id: launch, state: 'done' }]],
		review: 'Confirms only the launch checklist changed.'
	},
	{
		id: 'two-edits',
		messages: ['Mark the launch checklist done and the docs checklist blocked.'],
		writes: [
			[
				{ id: launch, state: 'done' },
				{ id: docs, state: 'blocked' }
			]
		],
		review: 'Confirms both requested states and the correct targets.'
	},
	{
		id: 'follow-up',
		messages: [
			'What exactly is holding up the launch checklist?',
			'Sam just signed off. Mark that one done.'
		],
		writes: [[], [{ id: launch, state: 'done' }]],
		details: launch,
		review: 'Explains the blocker on turn one and resolves “that one” on turn two.'
	}
];

/** A fresh tool backend per arm and repetition. Only the advertised fixture fields can change. */
export function newFixture() {
	const tasks = [
		{
			id: launch,
			title: 'Launch checklist',
			state_key: 'blocked',
			description: 'Missing accessibility sign-off from Sam.'
		},
		{
			id: docs,
			title: 'Docs checklist',
			state_key: 'todo',
			description: 'Confirm the updated help links.'
		}
	];
	const writes: Write[] = [];
	const details: string[] = [];
	const errors: string[] = [];
	function reject(reason: string) {
		errors.push(reason);
		return { success: false, error: reason };
	}
	function run(name: string, args: JsonObject) {
		if (args.project_id !== undefined && args.project_id !== project)
			return reject('Wrong project ID');
		if (name === 'list_onto_tasks') {
			const rows = tasks.filter(
				(t) => !args.archived && (!args.state_key || args.state_key === t.state_key)
			);
			const limit = typeof args.limit === 'number' ? args.limit : 20;
			return { tasks: rows.slice(0, limit).map(({ description, ...row }) => row) };
		}
		const task = tasks.find((t) => t.id === args.task_id);
		if (!task) return reject('Unknown task ID');
		if (name === 'get_onto_task_details') {
			details.push(task.id);
			return { task: { ...task } };
		}
		if (
			name !== 'update_onto_task' ||
			Object.keys(args).some((k) => !['project_id', 'task_id', 'state_key'].includes(k))
		)
			return reject('Unexpected tool or mutation fields');
		if (
			typeof args.state_key !== 'string' ||
			!['done', 'todo', 'blocked', 'in_progress'].includes(args.state_key)
		)
			return reject('Invalid task state');
		task.state_key = args.state_key;
		writes.push({ id: task.id, state: task.state_key });
		return { success: true, task: { ...task } };
	}
	return { run, writes, details, errors };
}
