// apps/worker/src/workers/agentic-chat/shared/project-create-destination.ts
import { parseToolArguments } from '@buildos/agentic-chat-runtime/loop';
import type { ChatToolCall, ChatToolResult } from '@buildos/shared-types';
import {
	projectChatParentId,
	recentSubprojectIds,
	RECENT_SUBPROJECTS,
	parseProjectFamilyV1,
	type ProjectFamilyChildV1
} from '@buildos/shared-types';

const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Creates that may target a different project from a project-scoped chat. */
export const CROSS_PROJECT_CREATE_TOOLS: ReadonlySet<string> = new Set([
	'create_onto_task',
	'create_onto_document'
]);

function record(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/**
 * The user's own Workspace project id from the admitted context the web server
 * loaded for this user (`data.workspace_project_id`, via the ensure RPC on the
 * user's own session), never from model arguments or message text. Null when
 * the context carries none (contexts loaded before the Workspace existed).
 */
export function workspaceProjectIdFromContextPayload(contextPayload: unknown): string | null {
	const id = record(record(contextPayload)?.data)?.workspace_project_id;
	return typeof id === 'string' && UUID_TEXT.test(id) ? id.toLowerCase() : null;
}

/** Bound to the project that opened the chat, even when a prepared artifact is reused. */
export function projectChatChildren(
	contextType: unknown,
	projectId: string | null,
	contextPayload: unknown
): readonly ProjectFamilyChildV1[] {
	if ((contextType !== 'project' && contextType !== 'ontology') || !projectId) return [];
	const family = parseProjectFamilyV1(record(record(contextPayload)?.data)?.project_family);
	return family?.project_id === projectId ? family.children : [];
}

/** The two scoped creates may also target the user's Workspace or a writable direct child. */
export function projectCreateDestination(
	projectId: string,
	workspaceId: string | null | undefined,
	children: readonly ProjectFamilyChildV1[] | undefined,
	target: string
): 'current' | 'workspace' | 'child' | 'unavailable' {
	if (target === projectId) return 'current';
	if (target === workspaceId) return 'workspace';
	return children?.some((child) => child.id === target && child.can_write === true)
		? 'child'
		: 'unavailable';
}

/** Record which children this turn actually addressed. An attempted create matters
 * even when it failed: a retry in the next turn should keep its destination. */
export function recentSubprojectsFromTurn(
	context: unknown,
	prepared: { contextPayload: unknown; promptSections: readonly Record<string, unknown>[] },
	executions: readonly { toolCall: ChatToolCall; result: ChatToolResult }[]
) {
	const scope = record(context);
	const parent = projectChatParentId(scope?.type, scope?.projectId, scope?.entityId);
	if (!parent) return null;
	const children = projectChatChildren(scope?.type, parent, prepared.contextPayload);
	const prior = recentSubprojectIds(
		prepared.promptSections.find((s) => s.id === RECENT_SUBPROJECTS),
		parent
	);
	const known = new Set([...children.map((child) => child.id), ...prior]);
	const childWrites = new Set<string>();
	const childReads = new Set<string>();
	let savedElsewhere = false;
	let previousReads = prior;
	for (const { toolCall, result } of executions) {
		const name = toolCall.function.name;
		// Both project reads can succeed with no matching project. The overview
		// also accepts names, so its arguments need not contain an ID at all.
		if (name === 'get_project_overview' || name === 'get_onto_project_details') {
			if (!result.success) continue;
			const payload = record(result.result);
			if (name === 'get_project_overview' && record(payload?.match)?.status === 'ambiguous') {
				childReads.clear();
				// Clear earlier choices. Keep only unavailable destinations so a
				// retry still goes through review after the last child detaches.
				previousReads = prior.filter((id) => !children.some((child) => child.id === id));
				continue;
			}
			const id = record(payload?.project)?.id;
			if (typeof id === 'string' && known.has(id)) childReads.add(id);
			continue;
		}
		const { project_id } = parseToolArguments(toolCall.function.arguments).args;
		if (typeof project_id !== 'string') continue;
		if (CROSS_PROJECT_CREATE_TOOLS.has(name)) {
			if (known.has(project_id)) childWrites.add(project_id);
			else if (result.success) savedElsewhere = true;
		} else if (result.success && known.has(project_id)) {
			childReads.add(project_id);
		}
	}
	// Placement takes precedence over supporting lookups. A parent read during a
	// clarification leaves its unresolved child available to a subsequent retry.
	if (childWrites.size) return { parent_id: parent, ids: [...childWrites].slice(-12) };
	if (savedElsewhere) return null;
	const recent = childReads.size ? [...childReads].slice(-12) : previousReads;
	return recent.length ? { parent_id: parent, ids: recent } : null;
}
