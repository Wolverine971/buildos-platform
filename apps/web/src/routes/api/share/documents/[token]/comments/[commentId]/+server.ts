// apps/web/src/routes/api/share/documents/[token]/comments/[commentId]/+server.ts
/** DELETE: take back one of your own comments on a shared document. */
import type { RequestHandler } from './$types';
import { deleteSharedComment } from '$lib/server/document-share.service';

export const DELETE: RequestHandler = ({ locals, params }) =>
	deleteSharedComment(locals, params.token, params.commentId);
