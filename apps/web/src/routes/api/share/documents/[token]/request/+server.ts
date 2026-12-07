// apps/web/src/routes/api/share/documents/[token]/request/+server.ts
/** POST: a signed-in visitor without access asks the owner to let them in (once per document). */
import type { RequestHandler } from './$types';
import { requestDocumentAccess } from '$lib/server/document-share.service';

export const POST: RequestHandler = ({ locals, params }) =>
	requestDocumentAccess(locals, params.token);
