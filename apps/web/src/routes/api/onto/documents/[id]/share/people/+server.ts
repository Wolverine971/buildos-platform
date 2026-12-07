// apps/web/src/routes/api/onto/documents/[id]/share/people/+server.ts
/**
 * POST { email, access?: 'view' | 'comment' | 'edit' }: invite one person to this document
 * (owner only). They are added and emailed a link that opens for that address. The response
 * says whether the email went.
 */
import type { RequestHandler } from './$types';
import { inviteToDocument } from '$lib/server/document-share.service';

export const POST: RequestHandler = async ({ locals, params, request }) =>
	inviteToDocument(locals, params.id, await request.json().catch(() => null));
