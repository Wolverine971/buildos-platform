// apps/web/src/routes/api/share/documents/[token]/+server.ts
/**
 * PATCH { content, expected_updated_at }: someone invited to edit saves the document's text
 * from the reader page. A save over someone else's newer change is refused (409).
 */
import type { RequestHandler } from './$types';
import { saveSharedDocument } from '$lib/server/document-share.service';

export const PATCH: RequestHandler = async ({ locals, params, request, setHeaders }) => {
	setHeaders({ 'cache-control': 'private, no-store' });
	return saveSharedDocument(locals, params.token, await request.json().catch(() => null));
};
