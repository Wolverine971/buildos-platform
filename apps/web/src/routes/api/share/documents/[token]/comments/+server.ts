// apps/web/src/routes/api/share/documents/[token]/comments/+server.ts
/**
 * Comments on a shared document, for a signed-in visitor allowed to comment.
 * - GET: the comments.  - POST { body, parent_id? }: add one.
 */
import type { RequestHandler } from './$types';
import { addSharedComment, listSharedComments } from '$lib/server/document-share.service';

export const GET: RequestHandler = ({ locals, params, setHeaders }) => {
	setHeaders({ 'cache-control': 'private, no-store' });
	return listSharedComments(locals, params.token);
};

export const POST: RequestHandler = async ({ locals, params, request }) =>
	addSharedComment(locals, params.token, await request.json().catch(() => null));
