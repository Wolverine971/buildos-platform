// apps/web/src/lib/server/projects/project-popup-location.ts
//
// A project's home is its card on /projects (`?open=project:<id>`); the old full page at
// /projects/<id> forwards there. Old links carry extras that still mean something:
//   ?entity=task|document|goal&entity_id=<id>  → open that item in the card's reader
//   ?entity=plan|milestone|risk|event&…, ?view=, ?share=1, ?joined=1&agentSetup=
//                                              → ride along; the project view reads them
import { isValidUUID } from '$lib/utils/operations/validation-utils';

const READER_KINDS = new Set(['task', 'document', 'goal']);

export function projectPopupLocation(url: URL, projectId: string): string {
	const params = new URLSearchParams(url.searchParams);
	let open = `project:${projectId}`;

	const entity = params.get('entity');
	const entityId = params.get('entity_id') ?? params.get('id');
	if (entity && READER_KINDS.has(entity) && entityId && isValidUUID(entityId)) {
		open = `${entity}:${entityId}`;
		params.delete('entity');
		params.delete('entity_id');
		params.delete('id');
	}

	params.delete('open');
	const rest = params.toString();
	// Readable like the card writes it: open=task:<id>, not open=task%3A<id>.
	return `/projects?open=${open}${rest ? `&${rest}` : ''}`;
}

/** A doc's or task's old page (`/projects/<id>/documents|tasks/<item>`): open it in its card. */
export function itemPopupLocation(kind: 'document' | 'task', itemId: string): string {
	return `/projects?open=${kind}:${itemId}`;
}

/**
 * Organize and Consolidate used to be pages under the project; they open inside its card now
 * (`tool=organize|consolidate`). Their own options ride along under names the card reads:
 *   /projects/<id>/organize?with=<p>&document=<d>&history=1
 *     → /projects?open=project:<id>&tool=organize&with=<p>&ref=document:<d>&history=1
 *   /projects/<id>/consolidate/<run> → /projects?open=project:<id>&tool=consolidate&run=<run>
 */
export function toolPopupLocation(
	projectId: string,
	tool: { kind: 'organize'; url: URL } | { kind: 'consolidate'; runId: string }
): string {
	const params = new URLSearchParams({ tool: tool.kind });
	if (tool.kind === 'consolidate') {
		params.set('run', tool.runId);
	} else {
		const source = tool.url.searchParams;
		const withId = source.get('with');
		if (withId && isValidUUID(withId) && withId !== projectId) params.set('with', withId);
		const documentId = source.get('document');
		const taskId = source.get('task');
		if (documentId && isValidUUID(documentId)) params.set('ref', `document:${documentId}`);
		else if (taskId && isValidUUID(taskId)) params.set('ref', `task:${taskId}`);
		if (source.get('history') === '1') params.set('history', '1');
	}
	return `/projects?open=project:${projectId}&${params.toString().replace(/%3A/g, ':')}`;
}
