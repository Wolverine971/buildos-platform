// apps/web/src/lib/components/projects/desktop/project-link.ts
//
// Everything about a project lives in its card on /projects, but old links still point at the
// pages it replaced: `[[document:…]]` links in docs, "Move to…" (Organize), the chat's duplicate
// check "review" link, bookmarks. The server forwards them (routes/projects/[id]/**); on
// /projects the desktop opens them in place instead, so the card never bounces through a page
// load. Both read the link the same way, here.
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import type { ReaderItem } from './reader-model';

/** Organize's old options, under the names the card reads (`tool=organize&with=&ref=&history=`). */
export function organizeArrival(projectId: string, source: URLSearchParams): URLSearchParams {
	const params = new URLSearchParams({ tool: 'organize' });
	const withId = source.get('with');
	if (withId && isValidUUID(withId) && withId !== projectId) params.set('with', withId);
	const documentId = source.get('document');
	const taskId = source.get('task');
	if (documentId && isValidUUID(documentId)) params.set('ref', `document:${documentId}`);
	else if (taskId && isValidUUID(taskId)) params.set('ref', `task:${taskId}`);
	if (source.get('history') === '1') params.set('history', '1');
	return params;
}

export type ProjectLinkTarget = {
	projectId: string;
	/** A doc, task, goal, plan or milestone to read. */
	item: ReaderItem | null;
	/** One-time extras for the project's view (a tab, an editor, Organize, a run). */
	arrival: URLSearchParams;
};

const ENTITY_READER_KINDS = new Set(['task', 'document', 'goal', 'plan', 'milestone']);

/** Where a link to one of a project's old pages opens in its card; null for any other link. */
export function projectLinkTarget(url: URL): ProjectLinkTarget | null {
	const parts = url.pathname.split('/').filter(Boolean);
	if (parts[0] !== 'projects' || !parts[1] || !isValidUUID(parts[1])) return null;
	const projectId = parts[1];
	const [section, child, ...extra] = parts.slice(2);
	if (extra.length) return null;
	const none = new URLSearchParams();

	if (!section) {
		const arrival = new URLSearchParams(url.searchParams);
		arrival.delete('open');
		const docId = arrival.get('doc');
		arrival.delete('doc');
		arrival.delete('openPublish');
		if (docId && isValidUUID(docId))
			return { projectId, item: { kind: 'document', id: docId }, arrival };
		const entity = arrival.get('entity');
		const entityId = arrival.get('entity_id') ?? arrival.get('id');
		if (entity && ENTITY_READER_KINDS.has(entity) && entityId && isValidUUID(entityId)) {
			arrival.delete('entity');
			arrival.delete('entity_id');
			arrival.delete('id');
			return {
				projectId,
				item: { kind: entity as ReaderItem['kind'], id: entityId },
				arrival
			};
		}
		return { projectId, item: null, arrival };
	}
	if ((section === 'documents' || section === 'tasks') && child && isValidUUID(child))
		return {
			projectId,
			item: { kind: section === 'documents' ? 'document' : 'task', id: child },
			arrival: none
		};
	if (section === 'organize' && !child)
		return { projectId, item: null, arrival: organizeArrival(projectId, url.searchParams) };
	if (section === 'consolidate' && child && isValidUUID(child))
		return {
			projectId,
			item: null,
			arrival: new URLSearchParams({ tool: 'consolidate', run: child })
		};
	return null;
}
