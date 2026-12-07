// apps/web/src/routes/api/onto/documents/[id]/share/people/[personId]/+server.ts
/**
 * One invited person (owner only).
 * - PATCH { access: 'view' | 'comment' | 'edit' }: change what they can do.
 * - DELETE: take them off this document.
 */
import type { RequestHandler } from './$types';
import { removeFromDocument, setPersonAccess } from '$lib/server/document-share.service';

export const PATCH: RequestHandler = async ({ locals, params, request }) =>
	setPersonAccess(locals, params.id, params.personId, await request.json().catch(() => null));

export const DELETE: RequestHandler = ({ locals, params }) =>
	removeFromDocument(locals, params.id, params.personId);
