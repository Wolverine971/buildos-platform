// Scripted chat events. The project and document IDs are the published Hail Mary examples.
// Document passages and the follow-up task are written for this replay.
import { buildRecordHref } from '@buildos/shared-types';
import { buildAffectedEntityUrl } from '$lib/services/agentic-chat/tools/core/affected-entities';
import type {
	ActivityEntry,
	ThinkingBlockMessage,
	UIMessage
} from '$lib/components/agent/agent-chat.types';
import { HAIL_MARY_PROJECT_ID as projectId } from './public-project-types';

const project = {
	id: projectId,
	kind: 'project',
	title: 'Project Hail Mary: Save Two Worlds',
	body: 'The example marks the mission goals as achieved. First contact with Rocky and the chord-to-English translator are both complete.'
} as const;
const dictionary = {
	id: '33333333-0003-0002-0001-000000000005',
	kind: 'document',
	title: 'Eridian-Human Dictionary',
	body: 'Rocky speaks in musical chords. Grace pairs the sounds with English words in a shared dictionary. Translating a word for a quantity still leaves the number itself to interpret.'
} as const;
const numbers = {
	id: '33333333-0003-0006-0001-000000000005',
	kind: 'document',
	title: 'Eridian Numbering System Analysis',
	body: 'Eridian numerals use base six. The written digits 10 represent six in decimal. Converting a number and confirming its unit are separate checks.'
} as const;
const task = {
	id: 'hail-mary-replay-units',
	kind: 'task',
	title: 'Confirm Rocky’s distance units before updating the flight log',
	body: 'Ask Rocky which unit he used, then record the converted distance and its unit together in the flight log.'
} as const;

const records = [project, dictionary, numbers, task];
export const replayRecords = new Map<string, (typeof records)[number]>();
for (const record of records) {
	// The chat receipt links to record pages. The activity tabs use the project’s entity links.
	const page = buildRecordHref(record.kind, record.id, projectId);
	const entity = buildAffectedEntityUrl({ kind: record.kind, id: record.id, projectId });
	if (page) replayRecords.set(page, record);
	if (entity) replayRecords.set(entity, record);
}

type Step = {
	tool: string;
	pending: string;
	done: string;
	target?: string;
	args: Record<string, unknown>;
	result: Record<string, unknown>;
	affectedEntities?: {
		kind: string;
		id: string;
		title: string;
		projectId: string;
		operation: string;
	}[];
};

function readDocument(doc: typeof dictionary | typeof numbers): Step {
	return {
		tool: 'get_onto_document_details',
		pending: 'Opening document',
		done: 'Read document',
		target: doc.title,
		args: { document_id: doc.id },
		result: {
			document: { id: doc.id, title: doc.title, project_id: projectId, content: doc.body }
		}
	};
}

type Turn = { question: string; intent: string; steps: Step[]; answer: string; next: string };
export const turns: Turn[] = [
	{
		question: 'Tell me what’s happening on Project Hail Mary.',
		intent: 'Check the mission and its communication records',
		steps: [
			{
				tool: 'get_onto_project_status',
				pending: 'Checking mission status',
				done: 'Checked mission status',
				args: { project_id: projectId },
				result: {
					goals_achieved: 6,
					completed_milestone: 'First Contact with Rocky',
					completed_task: 'Build chord-to-English translator'
				}
			},
			readDocument(dictionary)
		],
		answer: 'The mission has achieved all six goals in this project. One turning point was first contact with Rocky. Grace finished the chord-to-English translator, and their **Eridian-Human Dictionary** records how Rocky’s sounds map to words.',
		next: 'Ask about Rocky’s numbers'
	},
	{
		question: 'If Rocky writes 10, does he mean ten? Which notes should I check?',
		intent: 'Find the language notes and check how Eridian numbers work',
		steps: [
			{
				tool: 'search_onto_documents',
				pending: 'Searching project documents',
				done: 'Found two documents',
				args: { project_id: projectId, query: 'Eridian' },
				result: {
					documents: [dictionary, numbers].map(({ id, title }) => ({
						id,
						title,
						project_id: projectId
					}))
				}
			},
			readDocument(dictionary),
			readDocument(numbers)
		],
		answer: 'Rocky means **six**. His notation uses base six, so 10 is one group of six and zero ones. The **Eridian-Human Dictionary** helps Grace translate the words. The **Eridian Numbering System Analysis** explains how to interpret the digits.',
		next: 'Play brain dump'
	},
	{
		question:
			'Quick brain dump. I converted Rocky’s distance, but I forgot to ask what units he used. Can you make that a task before I put it in the flight log?',
		intent: 'Check the measurement note and capture the follow-up',
		steps: [
			readDocument(numbers),
			{
				tool: 'create_onto_task',
				pending: 'Creating task',
				done: 'Created task',
				target: task.title,
				args: { project_id: projectId, title: task.title },
				result: {
					task: {
						id: task.id,
						title: task.title,
						state_key: 'todo',
						project_id: projectId
					}
				},
				affectedEntities: [
					{
						kind: 'task',
						id: task.id,
						title: task.title,
						projectId,
						operation: 'created'
					}
				]
			}
		],
		answer: 'Added **Confirm Rocky’s distance units before updating the flight log** to Project Hail Mary. The task keeps the unit check separate from the base-six conversion you already did.',
		next: 'Replay chat'
	}
];

/** A beat starts the next tool and settles its predecessor. The last beat posts the reply. */
export function replayMessages(
	current: number,
	beat: number,
	folded: ReadonlySet<string>,
	start: number
): UIMessage[] {
	const messages: UIMessage[] = [];
	for (const [index, turn] of turns.slice(0, current + 1).entries()) {
		const id = 'replay-' + index;
		const at = (offset: number) => new Date(start + (index * 10 + offset) * 1000);
		const visible = index < current ? turn.steps.length : beat;
		const complete = visible >= turn.steps.length;
		messages.push({
			id: id + '-question',
			type: 'user',
			delivery: visible === 0 ? 'sending' : 'sent',
			content: turn.question,
			timestamp: at(0)
		});
		const activities: ActivityEntry[] = [
			{
				id: id + '-intent',
				activityType: 'state_change',
				content: turn.intent,
				timestamp: at(0),
				status: 'completed'
			}
		];
		turn.steps.slice(0, visible + 1).forEach((step, i) => {
			const done = i < visible;
			activities.push({
				id: id + '-tool-' + i,
				activityType: 'tool_call',
				timestamp: at(i + 1),
				content: done ? step.done : step.pending,
				status: done ? 'completed' : 'pending',
				metadata: {
					toolName: step.tool,
					arguments: step.args,
					line: {
						verb: done ? step.done : step.pending,
						target: step.target,
						tone: done ? 'done' : 'pending'
					},
					...(done
						? { result: step.result, affectedEntities: step.affectedEntities }
						: {})
				}
			});
		});
		const block: ThinkingBlockMessage = {
			id,
			type: 'thinking_block',
			timestamp: at(0),
			content: complete ? 'Complete' : turn.intent,
			status: complete ? 'completed' : 'active',
			activities,
			isCollapsed: folded.has(id),
			completedAt: complete ? at(turn.steps.length + 1) : undefined
		};
		messages.push(block);
		if (complete)
			messages.push({
				id: id + '-reply',
				type: 'assistant',
				timestamp: at(turn.steps.length + 1),
				content: turn.answer
			});
	}
	return messages;
}
