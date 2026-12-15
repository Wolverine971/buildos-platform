// packages/agentic-chat-runtime/src/loop/record-references.ts
import { buildRecordHref } from '@buildos/shared-types';

type RecordKind = 'project' | 'task' | 'document';
type RecordReference = { kind: RecordKind; id: string; title: string; url: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLLECTIONS: Record<string, RecordKind> = {
	project: 'project',
	projects: 'project',
	task: 'task',
	tasks: 'task',
	document: 'document',
	documents: 'document'
};

/** Read only typed result envelopes, never props, document text, or embedded URLs. */
export function collectRecordReferences(payload: unknown, toolName: string): RecordReference[] {
	// open_ is the reach read `open_item` (2026-12-05); no other tool name starts with it.
	if (!/^(?:get|list|search|read|explore|create|update|open)_/.test(toolName)) return [];
	return readRecords(payload, toolName, false);
}

/** Host-only. Preserve conflicting owners and exact labels beyond the model's 20-row preview. */
export function collectRecordLinkEvidence(payload: unknown, toolName?: string): RecordReference[] {
	return readRecords(payload, toolName, true);
}

function readRecords(
	payload: unknown,
	toolName: string | undefined,
	forLinks: boolean
): RecordReference[] {
	const references = new Map<string, RecordReference>();
	const limit = forLinks ? 1000 : 20;
	function visit(value: unknown, kind?: RecordKind, projectId?: string, depth = 0): void {
		if (depth > 5 || references.size >= limit) return;
		if (Array.isArray(value)) {
			for (const child of value) visit(child, kind, projectId, depth + 1);
			return;
		}
		if (!value || typeof value !== 'object') return;
		const record = value as Record<string, unknown>;
		if (
			record.found === false ||
			record.error ||
			(forLinks && (record.ok === false || record.success === false))
		)
			return;
		const explicitKind = record.entity_type ?? record.type ?? record.kind;
		const ownKind =
			explicitKind === 'project' || explicitKind === 'task' || explicitKind === 'document'
				? explicitKind
				: kind;
		const ownProject =
			typeof record.project_id === 'string' && UUID.test(record.project_id)
				? record.project_id
				: projectId;
		const id = record.id ?? (ownKind ? record[`${ownKind}_id`] : undefined);
		const title = record.title ?? record.name;
		if (
			ownKind &&
			typeof id === 'string' &&
			UUID.test(id) &&
			(forLinks || (typeof title === 'string' && title.trim()))
		) {
			const url = buildRecordHref(ownKind, id, ownProject);
			const label = typeof title === 'string' ? title : '';
			if (url)
				references.set(forLinks ? url : `${ownKind}:${id}`, {
					kind: ownKind,
					id,
					title: forLinks ? label : label.slice(0, 160),
					url
				});
		}
		const parentProject =
			ownKind === 'project' && typeof id === 'string' && UUID.test(id) ? id : ownProject;
		for (const [key, child] of Object.entries(record)) {
			if (COLLECTIONS[key]) visit(child, COLLECTIONS[key], parentProject, depth + 1);
			// parent_project: a sub-project search's matches in its parent (parent-project-search.ts).
			else if (['data', 'results', 'matches', 'entities', 'parent_project'].includes(key))
				visit(child, undefined, parentProject, depth + 1);
			// list_items rows carry their own `kind`; only that tool's `items` are read.
			else if (key === 'items' && toolName === 'list_items')
				visit(child, undefined, parentProject, depth + 1);
		}
	}
	const kind = toolName?.includes('document')
		? 'document'
		: toolName?.includes('task')
			? 'task'
			: toolName?.includes('project')
				? 'project'
				: undefined;
	visit(payload, kind);
	return [...references.values()];
}
