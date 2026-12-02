// apps/web/src/lib/components/landing/public-project-preview/lib/project-replay.ts
import { buildRecordHref } from '@buildos/shared-types';
import { buildAffectedEntityUrl } from '$lib/services/agentic-chat/tools/core/affected-entities';
import type {
	ActivityEntry,
	ThinkingBlockMessage,
	UIMessage
} from '$lib/components/agent/agent-chat.types';
import {
	HAIL_MARY_PROJECT_ID,
	type PublicProjectSource,
	type PublicProjectSummary
} from './public-project-types';
import { scripts, type ReplaySource } from './project-replay-scripts';

type ReplayRecord = ReplaySource & { kind: 'project' | 'document' | 'task' };
export type ReplayDocument = Pick<
	PublicProjectSource['documents'][number],
	'id' | 'title' | 'project_id' | 'description'
>;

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

type Turn = { question: string; intent: string; steps: Step[]; answer: string; next: string };

function readDocument(projectId: string, doc: ReplaySource): Step {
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

export function createProjectReplay(
	project: Pick<PublicProjectSummary, 'id' | 'name'>,
	catalog?: readonly ReplayDocument[]
) {
	const projectId = project.id;
	const script = scripts[projectId];
	const published = (catalog ?? []).filter((doc) => doc.project_id === projectId);
	const sources: ReplaySource[] = script
		? script.sources.flatMap((source) => {
				// Workspace chat can play its bundled example before a tile loads its graph.
				if (!catalog) return [source];
				const doc = published.find((item) => item.id === source.id);
				return doc ? [{ ...source, title: doc.title }] : [];
			})
		: published.slice(0, 2).map((doc) => ({
				id: doc.id,
				title: doc.title,
				body: doc.description || 'This document is listed in the public project.'
			}));
	const records: ReplayRecord[] = sources.map((doc) => ({ ...doc, kind: 'document' }));
	const [first, second] = sources;
	const query = script?.query ?? project.name;
	const search: Step = {
		tool: 'search_onto_documents',
		pending: 'Searching project documents',
		done: ['Found no documents', 'Found one document', 'Found two documents'][sources.length]!,
		args: { project_id: projectId, query },
		result: {
			documents: sources.map(({ id, title }) => ({ id, title, project_id: projectId }))
		}
	};
	const reads = sources.map((source) => readDocument(projectId, source));
	const turns: Turn[] = [];
	if (script && first && second) {
		if (projectId === HAIL_MARY_PROJECT_ID) {
			const summary =
				'The mission has achieved all six goals in this project. First contact with Rocky led Grace to build the chord-to-English translator.';
			records.push({ id: projectId, kind: 'project', title: project.name, body: summary });
			turns.push({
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
					...reads
				],
				answer: `${summary} The **${first.title}** records how Rocky’s sounds map to words. The **${second.title}** explains what the numbers mean once Grace has translated them.`,
				next: 'Ask about Rocky’s numbers'
			});
		}
		turns.push({
			question: script.question,
			intent: script.intent,
			steps: [search, ...reads],
			answer: script.answer(first.title, second.title),
			next: 'Play brain dump'
		});
		const task = { ...script.task, id: projectId + '-replay-task', kind: 'task' } as const;
		records.push(task);
		turns.push({
			question: script.brainDump,
			intent: 'Capture the follow-up as a project task',
			steps: [
				readDocument(projectId, second),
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
			answer: `Added **${task.title}** to ${project.name}. ${task.body}`,
			next: 'Replay chat'
		});
	} else {
		// A new example or an unpublished source still gets an honest replay of the available reads.
		const titles = sources.map((doc) => `**${doc.title}**`).join(' and ');
		turns.push({
			question: `Which documents can I start with in ${project.name}?`,
			intent: 'Look up the available project documents',
			steps: [search, ...reads],
			answer: titles
				? `I found ${titles} in ${project.name}. You can open each source above.`
				: `I couldn’t find a public document for this question in ${project.name}.`,
			next: 'Replay chat'
		});
	}
	const replayRecords = new Map<string, ReplayRecord>();
	for (const record of records) {
		// The receipt and activity tabs use different link formats for the same record.
		const page = buildRecordHref(record.kind, record.id, projectId);
		const entity = buildAffectedEntityUrl({ kind: record.kind, id: record.id, projectId });
		if (page) replayRecords.set(page, record);
		if (entity) replayRecords.set(entity, record);
	}
	return { turns, replayRecords };
}

/** A beat starts the next tool and settles its predecessor. The last beat posts the reply. */
export function replayMessages(
	turns: Turn[],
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
