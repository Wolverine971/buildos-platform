// apps/web/src/routes/api/onto/documents/[id]/share/requests/[requestId]/+server.ts
/**
 * POST { decision: 'view' | 'comment' | 'edit' | 'decline' }: answer someone who asked to open
 * this document (owner only). Letting them in adds their confirmed address and emails them.
 */
import type { RequestHandler } from './$types';
import { decideAccessRequest } from '$lib/server/document-share.service';

export const POST: RequestHandler = async ({ locals, params, request }) =>
	decideAccessRequest(
		locals,
		params.id,
		params.requestId,
		await request.json().catch(() => null)
	);
