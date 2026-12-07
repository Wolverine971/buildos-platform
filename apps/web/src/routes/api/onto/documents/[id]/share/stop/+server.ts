// apps/web/src/routes/api/onto/documents/[id]/share/stop/+server.ts
/** POST: stop sharing this document: link off, everyone removed, requests declined (owner only). */
import type { RequestHandler } from './$types';
import { stopSharingDocument } from '$lib/server/document-share.service';

export const POST: RequestHandler = ({ locals, params }) => stopSharingDocument(locals, params.id);
