// apps/worker/src/workers/project-loop/auditChanges.ts
//
// Audit decision cards (2026-12-03). The audit asks the owner one question per subject (a task,
// document or goal) and offers 1-3 answers; each answer names changes from a fixed list and the
// records they apply to. This file builds every operation with the nightly review's own
// builders where one exists, writes the card's "Does" line from the operations (never from the
// model's wording), and adds "Keep as is". A card is stored with no operations of its own, so
// nothing applies it until the owner picks an answer. Nothing here reads the model's prose.
import type {
	LoopOperation,
	ProjectAuditDecision,
	ProjectAuditDecisionChange,
	ProjectSuggestionDecision,
	ProjectSuggestionDecisionChoice
} from '@buildos/shared-types';
import type { AuditDecisionFacts } from './auditDecisionContext';
import {
	type LoopContext,
	buildArchiveOperation,
	buildDocumentMoveArgs,
	docMoveUndoOperations,
	protectedDocumentIds
} from './generators';

/** At most this many answers that change something; "Keep as is" is added on top. */
export const MAX_DECISION_ACTION_CHOICES = 3;
/** One answer can move or pause a handful of tasks, not a whole project. */
export const MAX_CHANGES_PER_CHOICE = 6;
/** A proposed due date is within a year. */
const MAX_DUE_DAYS_AHEAD = 365;

export const KEEP_CHOICE_ID = 'keep';

/** One built change: its operation, the inverse, the record it touches, and a plain line. */
type BuiltChange = {
	operation: LoopOperation;
	undo: LoopOperation[];
	/** `tool>record`, to keep one answer from touching a record twice. */
	key: string;
	/** Grouping for the "Does" line, e.g. `move_task:<project>`. */
	group: string;
	/** "Archives the task "X"." / used alone when the group has one member. */
	line: string;
	/** The record's name, for a grouped line ("Moves 4 tasks to ..."). */
	noun: string;
};

export type DecisionChangeResult = { ok: true; built: BuiltChange } | { ok: false; reason: string };

export type BuiltAuditDecision = {
	decision: ProjectSuggestionDecision;
	/** Every record any answer changes, as `tool>record` keys. */
	changeKeys: string[];
	/** `type:id` of the record the question is about; one open card per subject. */
	subjectKey: string;
	/** The nightly review's tiers: 1 when every answer only archives, else 2. */
	riskTier: 1 | 2;
	/** Answers dropped because a change could not be built, by fixed reason word. */
	droppedChoices: string[];
};

export type AuditDecisionResult =
	| { kind: 'built'; built: BuiltAuditDecision }
	| { kind: 'rejected'; reason: string };

function contextDocuments(ctx: LoopContext): LoopContext['documents'] {
	return [...ctx.documents, ...(ctx.moreDocuments ?? [])];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-10-12" → "Oct 12"; the year only when it is not this year's. */
export function formatDueDate(date: string, today: string): string {
	const [year, month, day] = date.split('-').map(Number);
	const label = `${MONTHS[(month ?? 1) - 1]} ${day}`;
	return today.slice(0, 4) === String(year) ? label : `${label}, ${year}`;
}

function civilDateMs(value: string): number | null {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
	const ms = Date.parse(`${value}T00:00:00.000Z`);
	if (!Number.isFinite(ms)) return null;
	// Reject dates that roll over (2026-02-31).
	return new Date(ms).toISOString().slice(0, 10) === value ? ms : null;
}

function quoted(title: string): string {
	return `"${title}"`;
}

function nameList(names: string[]): string {
	if (names.length <= 1) return names[0] ?? '';
	return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Build one change an answer names. The record must be one the audit was shown. */
export function buildDecisionChange(
	change: ProjectAuditDecisionChange,
	ctx: LoopContext,
	facts: AuditDecisionFacts
): DecisionChangeResult {
	const reject = (reason: string): DecisionChangeResult => ({ ok: false, reason });
	const targetId = change.target_id;
	const protectedIds = protectedDocumentIds(ctx);
	const documents = contextDocuments(ctx);
	const task = ctx.tasks.find((candidate) => candidate.id === targetId);
	const goal = facts.goals.find((candidate) => candidate.id === targetId);
	const memberName = (actorId: string) =>
		facts.members.find((member) => member.actor_id === actorId)?.name ?? null;

	switch (change.change) {
		case 'archive_task': {
			if (!task) return reject('unknown_task');
			const archive = buildArchiveOperation(
				{
					tool: 'archive_onto_task',
					args: { project_id: ctx.projectId, task_id: targetId }
				},
				ctx,
				protectedIds
			);
			if ('rejected' in archive) return reject(archive.rejected);
			return {
				ok: true,
				built: {
					operation: archive.operation,
					// Archived records come back from the archive; there is no replayable unarchive.
					undo: [],
					key: `archive_onto_task>${targetId}`,
					group: 'archive_task',
					line: `Archives the task ${quoted(task.title)}.`,
					noun: task.title
				}
			};
		}
		case 'archive_document': {
			const doc = documents.find((candidate) => candidate.id === targetId);
			if (!doc) return reject('unknown_document');
			// The audit judged this one document: anything under it moves up a level and stays.
			const archive = buildArchiveOperation(
				{
					tool: 'archive_onto_document',
					args: { document_id: targetId, children: 'promote_children' }
				},
				ctx,
				protectedIds
			);
			if ('rejected' in archive) return reject(archive.rejected);
			const hasChildren = documents.some((candidate) => candidate.parent_id === targetId);
			return {
				ok: true,
				built: {
					operation: archive.operation,
					undo: [],
					key: `archive_onto_document>${targetId}`,
					group: 'archive_document',
					line: hasChildren
						? `Archives ${quoted(doc.title)}; the documents under it move up a level.`
						: `Archives ${quoted(doc.title)}.`,
					noun: doc.title
				}
			};
		}
		case 'move_document': {
			const doc = documents.find((candidate) => candidate.id === targetId);
			const destinationId = change.to_document_id;
			const destination = destinationId
				? documents.find((candidate) => candidate.id === destinationId)
				: undefined;
			if (!doc) return reject('unknown_document');
			if (!destinationId || !destination) return reject('unknown_destination');
			if (protectedIds.has(targetId)) return reject('protected');
			const parentOf = new Map(
				documents.map((candidate) => [candidate.id, candidate.parent_id])
			);
			const chain = new Set<string>();
			let current: string | null = destinationId;
			while (current && !chain.has(current)) {
				chain.add(current);
				current = parentOf.get(current) ?? null;
			}
			if (chain.has(targetId)) return reject('moves_into_itself');
			if (doc.parent_id === destinationId) return reject('already_there');
			const args = buildDocumentMoveArgs(
				{ document_id: targetId, new_parent_id: destinationId },
				{
					projectId: ctx.projectId,
					allowedTools: new Set(['move_document_in_tree']),
					knownDocIds: new Set(documents.map((candidate) => candidate.id))
				}
			);
			if (!args) return reject('unknown_document');
			const label = `Move ${quoted(doc.title)} under ${quoted(destination.title)}`;
			const operation: LoopOperation = { tool: 'move_document_in_tree', args, label };
			return {
				ok: true,
				built: {
					operation,
					undo: docMoveUndoOperations([operation], ctx),
					key: `move_document_in_tree>${targetId}`,
					group: `move_document:${destinationId}`,
					line: `Moves ${quoted(doc.title)} under ${quoted(destination.title)}.`,
					noun: doc.title
				}
			};
		}
		case 'move_task_to_project': {
			if (!task) return reject('unknown_task');
			const destination = facts.otherProjects.find(
				(project) => project.id === change.to_project_id
			);
			if (!destination) return reject('unknown_project');
			return {
				ok: true,
				built: {
					operation: {
						tool: 'move_onto_task_to_project',
						args: {
							project_id: ctx.projectId,
							task_id: targetId,
							destination_project_id: destination.id
						},
						label: `Move ${quoted(task.title)} to ${destination.name}`
					},
					undo: [
						{
							tool: 'move_onto_task_to_project',
							args: {
								project_id: destination.id,
								task_id: targetId,
								destination_project_id: ctx.projectId
							},
							label: `Move ${quoted(task.title)} back to ${ctx.projectName}`
						}
					],
					key: `move_onto_task_to_project>${targetId}`,
					group: `move_task:${destination.id}:${destination.name}`,
					line: `Moves the task ${quoted(task.title)} to ${destination.name}.`,
					noun: task.title
				}
			};
		}
		case 'set_task_due':
		case 'assign_task': {
			if (!task) return reject('unknown_task');
			if (task.state_key === 'done') return reject('task_done');
			const args: Record<string, unknown> = { project_id: ctx.projectId, task_id: targetId };
			const undoArgs: Record<string, unknown> = {
				project_id: ctx.projectId,
				task_id: targetId
			};
			const parts: string[] = [];
			if (change.change === 'set_task_due') {
				const due = change.due_date ?? '';
				const dueMs = civilDateMs(due);
				const todayMs = civilDateMs(facts.today);
				if (dueMs === null || todayMs === null) return reject('invalid_date');
				if (dueMs < todayMs) return reject('date_in_past');
				if (dueMs > todayMs + MAX_DUE_DAYS_AHEAD * 86_400_000)
					return reject('date_too_far');
				if (task.due_at && task.due_at.slice(0, 10) === due) return reject('already_due');
				// Noon UTC lands on the same calendar day from Hawaii to New Zealand.
				args.due_at = `${due}T12:00:00.000Z`;
				undoArgs.due_at = task.due_at ?? null;
				parts.push(`due ${formatDueDate(due, facts.today)}`);
			}
			const ownerId = change.owner_id;
			let assignee: string | null = null;
			if (ownerId || change.change === 'assign_task') {
				const name = ownerId ? memberName(ownerId) : null;
				if (!ownerId || !name) return reject('unknown_owner');
				const previous = facts.assigneesByTaskId.get(targetId) ?? [];
				if (!(previous.length === 1 && previous[0] === ownerId)) {
					args.assignee_actor_ids = [ownerId];
					undoArgs.assignee_actor_ids = previous;
					const others = previous
						.filter((id) => id !== ownerId)
						.map((id) => memberName(id))
						.filter((value): value is string => Boolean(value));
					// Real names, never "you": teammates on the project can read the same card.
					assignee = others.length ? `${name} instead of ${nameList(others)}` : name;
				} else if (change.change === 'assign_task') {
					return reject('already_assigned');
				}
			}
			if (!parts.length && !assignee) return reject('no_change');
			const line = parts.length
				? `Sets ${quoted(task.title)} ${parts.join(' and ')}${assignee ? ` and assigns it to ${assignee}` : ''}.`
				: `Assigns ${quoted(task.title)} to ${assignee}.`;
			return {
				ok: true,
				built: {
					operation: { tool: 'update_onto_task', args, label: line },
					undo: [{ tool: 'update_onto_task', args: undoArgs }],
					key: `update_onto_task>${targetId}`,
					group: `task_update:${targetId}`,
					line,
					noun: task.title
				}
			};
		}
		case 'block_task': {
			if (!task) return reject('unknown_task');
			if (task.state_key === 'blocked') return reject('already_blocked');
			if (task.state_key === 'done') return reject('task_done');
			return {
				ok: true,
				built: {
					operation: {
						tool: 'update_onto_task',
						args: {
							project_id: ctx.projectId,
							task_id: targetId,
							state_key: 'blocked'
						},
						label: `Mark ${quoted(task.title)} blocked`
					},
					undo: [
						{
							tool: 'update_onto_task',
							args: {
								project_id: ctx.projectId,
								task_id: targetId,
								state_key: task.state_key ?? 'todo'
							}
						}
					],
					key: `update_onto_task>${targetId}`,
					group: 'block_task',
					line: `Marks the task ${quoted(task.title)} blocked.`,
					noun: task.title
				}
			};
		}
		case 'drop_goal':
		case 'finish_goal': {
			if (!goal) return reject('unknown_goal');
			const state = change.change === 'drop_goal' ? 'abandoned' : 'achieved';
			if (goal.state_key === state) return reject('already_there');
			const verb = change.change === 'drop_goal' ? 'abandoned' : 'achieved';
			return {
				ok: true,
				built: {
					operation: {
						tool: 'update_onto_goal',
						args: { project_id: ctx.projectId, goal_id: targetId, state_key: state },
						label: `Mark the goal ${quoted(goal.name)} ${verb}`
					},
					undo: [
						{
							tool: 'update_onto_goal',
							args: {
								project_id: ctx.projectId,
								goal_id: targetId,
								state_key: goal.state_key ?? 'active'
							}
						}
					],
					key: `update_onto_goal>${targetId}`,
					group: `goal:${targetId}`,
					line: `Marks the goal ${quoted(goal.name)} ${verb}.`,
					noun: goal.name
				}
			};
		}
		case 'rename_goal': {
			if (!goal) return reject('unknown_goal');
			const name = (change.name ?? '').trim().replace(/\s+/g, ' ');
			if (!name || name.length > 200) return reject('invalid_name');
			if (name === goal.name) return reject('already_there');
			return {
				ok: true,
				built: {
					operation: {
						tool: 'update_onto_goal',
						args: { project_id: ctx.projectId, goal_id: targetId, name },
						label: `Rename the goal ${quoted(goal.name)}`
					},
					undo: [
						{
							tool: 'update_onto_goal',
							args: { project_id: ctx.projectId, goal_id: targetId, name: goal.name }
						}
					],
					key: `update_onto_goal>${targetId}`,
					group: `goal:${targetId}`,
					line: `Renames the goal ${quoted(goal.name)} to ${quoted(name)}.`,
					noun: goal.name
				}
			};
		}
		default:
			return reject('unknown_change');
	}
}

const GROUP_VERBS: Record<string, (count: number, rest: string) => string> = {
	archive_task: (count) => `Archives ${count} tasks`,
	archive_document: (count) => `Archives ${count} documents`,
	block_task: (count) => `Marks ${count} tasks blocked`,
	move_task: (count, rest) => `Moves ${count} tasks to ${rest}`,
	move_document: (count) => `Moves ${count} documents`
};

/**
 * One line for everything an answer does. A lone change keeps its own line; several of a kind
 * collapse ("Moves 4 tasks to LA Industrial Services and 1 task to Beyond Exit Planning.").
 */
export function describeChoice(changes: BuiltChange[]): string {
	if (!changes.length) return 'Nothing changes.';
	if (changes.length === 1) return changes[0]!.line;
	const groups = new Map<string, BuiltChange[]>();
	for (const change of changes) {
		const list = groups.get(change.group) ?? [];
		list.push(change);
		groups.set(change.group, list);
	}
	const sentences: string[] = [];
	for (const [group, members] of groups) {
		if (members.length === 1) {
			sentences.push(members[0]!.line.replace(/\.$/, ''));
			continue;
		}
		const [kind, , ...nameParts] = group.split(':');
		const verb = GROUP_VERBS[kind ?? ''];
		sentences.push(
			verb
				? `${verb(members.length, nameParts.join(':'))} (${members.map((m) => quoted(m.noun)).join(', ')})`
				: members.map((m) => m.line.replace(/\.$/, '')).join('; ')
		);
	}
	return `${sentences.join('. ')}.`;
}

/** Task states the Inbox's daily "Did this happen?" check-in asks about once they are overdue. */
const CHECK_IN_TASK_STATES = new Set(['todo', 'in_progress', 'blocked']);

/**
 * An open task whose due date has passed. The Inbox already asks about it every day ("Did this
 * happen?", apps/web/src/lib/server/inbox-check-ins.service.ts), so the audit does not make it
 * a question too: one task, one card.
 */
export function isAskedByCheckIn(
	task: { state_key?: string | null; due_at?: string | null },
	today: string
): boolean {
	if (!task.due_at || !CHECK_IN_TASK_STATES.has(task.state_key ?? 'todo')) return false;
	const dueMs = civilDateMs(task.due_at.slice(0, 10));
	const todayMs = civilDateMs(today);
	return dueMs !== null && todayMs !== null && dueMs < todayMs;
}

function subjectExists(
	decision: ProjectAuditDecision,
	ctx: LoopContext,
	facts: AuditDecisionFacts
) {
	if (decision.subject_type === 'task')
		return ctx.tasks.some((task) => task.id === decision.subject_id);
	if (decision.subject_type === 'goal')
		return facts.goals.some((goal) => goal.id === decision.subject_id);
	return contextDocuments(ctx).some((doc) => doc.id === decision.subject_id);
}

/**
 * Build a decision card. An answer whose changes cannot all be built is dropped whole (its
 * label promised all of them). A card with no answer left that changes something is rejected.
 */
export function buildAuditDecision(
	decision: ProjectAuditDecision,
	ctx: LoopContext,
	facts: AuditDecisionFacts
): AuditDecisionResult {
	if (!subjectExists(decision, ctx, facts))
		return { kind: 'rejected', reason: 'unknown_subject' };
	if (decision.subject_type === 'task') {
		const task = ctx.tasks.find((candidate) => candidate.id === decision.subject_id);
		if (task && isAskedByCheckIn(task, facts.today))
			return { kind: 'rejected', reason: 'asked_by_check_in' };
	}
	const choices: ProjectSuggestionDecisionChoice[] = [];
	const droppedChoices: string[] = [];
	const changeKeys = new Set<string>();
	let onlyArchives = true;
	let recommendedChoiceId: string | null = null;

	decision.choices.forEach((choice, index) => {
		if (choices.length >= MAX_DECISION_ACTION_CHOICES) {
			droppedChoices.push('over_limit');
			return;
		}
		if (!choice.changes.length || choice.changes.length > MAX_CHANGES_PER_CHOICE) {
			droppedChoices.push(choice.changes.length ? 'too_many_changes' : 'no_changes');
			return;
		}
		const built: BuiltChange[] = [];
		const keys = new Set<string>();
		for (const change of choice.changes) {
			const result = buildDecisionChange(change, ctx, facts);
			if (!result.ok) {
				droppedChoices.push(result.reason);
				return;
			}
			if (keys.has(result.built.key)) {
				droppedChoices.push('same_record_twice');
				return;
			}
			keys.add(result.built.key);
			built.push(result.built);
		}
		const id = `c${choices.length + 1}`;
		for (const change of built) {
			changeKeys.add(change.key);
			if (!change.operation.tool.startsWith('archive_')) onlyArchives = false;
		}
		choices.push({
			id,
			label: choice.label,
			description: choice.description,
			does: describeChoice(built),
			operations: built.map((change) => change.operation),
			undo_operations: built.flatMap((change) => change.undo)
		});
		if (decision.recommended_choice === index) recommendedChoiceId = id;
	});

	if (!choices.length) return { kind: 'rejected', reason: droppedChoices[0] ?? 'no_choices' };

	choices.push({
		id: KEEP_CHOICE_ID,
		label: 'Keep as is',
		description: null,
		does: 'Nothing changes. The audit won’t ask about this again for 60 days.',
		operations: [],
		undo_operations: [],
		keep: true
	});

	return {
		kind: 'built',
		built: {
			decision: {
				question: decision.question,
				context: decision.context,
				choices,
				recommended_choice_id: recommendedChoiceId
			},
			changeKeys: [...changeKeys],
			subjectKey: `${decision.subject_type}:${decision.subject_id}`,
			riskTier: onlyArchives ? 1 : 2,
			droppedChoices
		}
	};
}

/** Every operation any answer on a card carries, for freshness and overlap checks. */
export function decisionOperations(
	decision: ProjectSuggestionDecision | null | undefined
): LoopOperation[] {
	return (decision?.choices ?? []).flatMap((choice) =>
		Array.isArray(choice.operations) ? choice.operations : []
	);
}

/**
 * What a set of operations does to which record, one key per operation: the tool and the
 * document, task or goal it changes. Two rows that share a key ask about the same change.
 */
export function auditChangeKeys(operations: readonly LoopOperation[] | null | undefined): string[] {
	const keys: string[] = [];
	for (const operation of Array.isArray(operations) ? operations : []) {
		const args = operation?.args as Record<string, unknown> | undefined;
		const recordId =
			typeof args?.document_id === 'string'
				? args.document_id
				: typeof args?.task_id === 'string'
					? args.task_id
					: typeof args?.goal_id === 'string'
						? args.goal_id
						: null;
		if (!operation?.tool || !recordId) continue;
		const key = `${operation.tool}>${recordId}`;
		if (!keys.includes(key)) keys.push(key);
	}
	return keys;
}
