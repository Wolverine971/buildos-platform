// apps/web/src/routes/api/onto/documents/[id]/share/people/[personId]/+server.ts
/** DELETE: take one invited person off this document (owner only). */
import type { RequestHandler } from './$types';
import { removeFromDocument } from '$lib/server/document-share.service';

export const DELETE: RequestHandler = ({ locals, params }) =>
	removeFromDocument(locals, params.id, params.personId);
