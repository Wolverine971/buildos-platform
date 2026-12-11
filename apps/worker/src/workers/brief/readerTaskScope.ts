// apps/worker/src/workers/brief/readerTaskScope.ts
/**
 * Which tasks are the brief reader's to do.
 *
 * The brief covers every project a person belongs to, owned and shared. In their own
 * projects every task is theirs. In a project someone else owns, a task is theirs only
 * when it is assigned to them, or when nobody holds it and they added it. Everything
 * else there is the owner's or a teammate's work: it can still show up as project
 * context, but never in "due today", "overdue", Start Here or "waiting on you".
 * (An editor invited into The Cadre got the owner's 39 open jobs as their day,
 * 2026-12-09.) Same rule as the web Today list.
 *
 * If the assignee read fails, nothing is hidden and the failure is logged.
 */

import type { TypedSupabaseClient } from '@buildos/supabase-client';

/** Task ids per assignee query; keeps the `in (...)` list well under URL limits. */
export const ASSIGNEE_QUERY_BATCH_SIZE = 150;

export interface BriefReader {
	actorId: string;
	userId: string;
}

export interface ScopableTask {
	id: string;
	project_id: string;
	created_by?: string | null;
}

export interface ScopableProject {
	id: string;
	created_by: string | null;
}

/**
 * Older projects store `created_by` as the auth user id instead of the actor id, so
 * both count as the reader. A project with no recorded creator stays the reader's,
 * which is how the brief treated it before.
 */
export function isProjectOwnedByReader(
	createdBy: string | null | undefined,
	reader: BriefReader
): boolean {
	if (!createdBy) return true;
	return createdBy === reader.actorId || createdBy === reader.userId;
}

/** For a task in someone else's project: assigned to the reader, or theirs and unassigned. */
export function isSharedProjectTaskReadersToDo(
	task: ScopableTask,
	assignees: ReadonlySet<string> | undefined,
	reader: BriefReader
): boolean {
	if (assignees && assignees.size > 0) return assignees.has(reader.actorId);
	return (
		Boolean(task.created_by) &&
		(task.created_by === reader.actorId || task.created_by === reader.userId)
	);
}

/** Assignee actor ids per task, or null when any batch failed to load. */
export async function loadTaskAssignees(
	supabase: TypedSupabaseClient,
	taskIds: string[],
	logLabel = '[ReaderTaskScope]'
): Promise<Map<string, Set<string>> | null> {
	const assignees = new Map<string, Set<string>>();
	const uniqueIds = Array.from(new Set(taskIds));
	if (uniqueIds.length === 0) return assignees;

	const batches: string[][] = [];
	for (let i = 0; i < uniqueIds.length; i += ASSIGNEE_QUERY_BATCH_SIZE) {
		batches.push(uniqueIds.slice(i, i + ASSIGNEE_QUERY_BATCH_SIZE));
	}

	try {
		const results = await Promise.all(
			batches.map((batch) =>
				supabase
					.from('onto_task_assignees')
					.select('task_id, assignee_actor_id')
					.in('task_id', batch)
			)
		);
		for (const { data, error } of results) {
			if (error) {
				console.error(
					`${logLabel} Failed to load task assignees; showing every shared-project task as the reader's:`,
					error
				);
				return null;
			}
			for (const row of (data ?? []) as Array<{
				task_id: string;
				assignee_actor_id: string;
			}>) {
				const set = assignees.get(row.task_id) ?? new Set<string>();
				set.add(row.assignee_actor_id);
				assignees.set(row.task_id, set);
			}
		}
	} catch (error) {
		console.error(
			`${logLabel} Failed to load task assignees; showing every shared-project task as the reader's:`,
			error
		);
		return null;
	}

	return assignees;
}

export interface ReaderTaskScopeResult<T> {
	/** The reader's to-dos: every task in their own projects, their share of the rest. */
	tasks: T[];
	/**
	 * Projects someone else owns whose tasks were narrowed to the reader's. Empty when
	 * there are none or when the assignee read failed (then nothing was hidden).
	 */
	scopedProjectIds: Set<string>;
}

/**
 * Narrow tasks to the reader's to-dos with one batched assignee read covering only
 * the tasks in projects someone else owns. Tasks whose project is not in `projects`
 * are kept.
 */
export async function scopeTasksToReader<T extends ScopableTask>(params: {
	supabase: TypedSupabaseClient;
	tasks: T[];
	projects: ScopableProject[];
	reader: BriefReader;
	logLabel?: string;
}): Promise<ReaderTaskScopeResult<T>> {
	const { supabase, tasks, projects, reader, logLabel } = params;
	const sharedProjectIds = new Set(
		projects
			.filter((project) => !isProjectOwnedByReader(project.created_by, reader))
			.map((project) => project.id)
	);
	const inSharedProjects = tasks.filter((task) => sharedProjectIds.has(task.project_id));
	if (inSharedProjects.length === 0) {
		return { tasks, scopedProjectIds: new Set() };
	}

	const assignees = await loadTaskAssignees(
		supabase,
		inSharedProjects.map((task) => task.id),
		logLabel
	);
	if (!assignees) {
		return { tasks, scopedProjectIds: new Set() };
	}

	return {
		tasks: tasks.filter(
			(task) =>
				!sharedProjectIds.has(task.project_id) ||
				isSharedProjectTaskReadersToDo(task, assignees.get(task.id), reader)
		),
		scopedProjectIds: sharedProjectIds
	};
}
