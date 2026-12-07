// apps/web/src/routes/api/onto/documents/[id]/share/+server.ts
/**
 * Sharing for one document (the Share window).
 * - GET: who can open it. Anyone in the project may read this; invited people's emails and
 *   requests to open it go to the project owner only.
 * - PATCH { link_access?: 'off' | 'view' | 'comment', include_children?: boolean } (owner only).
 */
import type { RequestHandler } from './$types';
import { getDocumentShare, updateDocumentShare } from '$lib/server/document-share.service';

export const GET: RequestHandler = ({ locals, params }) => getDocumentShare(locals, params.id);

export const PATCH: RequestHandler = async ({ locals, params, request }) =>
	updateDocumentShare(locals, params.id, await request.json().catch(() => null));
