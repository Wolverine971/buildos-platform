// apps/web/src/routes/(public)/d/[token]/asset/[assetId]/+server.ts
//
// A picture inside a shared document, for whoever may read that document through its link.
// Only pictures the shared text shows; never the rest of the project's files.
import type { RequestHandler } from './$types';
import { sharedDocumentAsset } from '$lib/server/document-share.service';

export const GET: RequestHandler = ({ locals, params, url }) => {
	const width = Number(url.searchParams.get('width'));
	return sharedDocumentAsset(
		locals,
		params.token,
		params.assetId,
		Number.isInteger(width) && width > 0 ? width : undefined
	);
};
