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
