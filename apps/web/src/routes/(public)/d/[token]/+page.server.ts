// apps/web/src/routes/(public)/d/[token]/+page.server.ts
//
// The reader page behind a document's share link. It works signed out when the owner turned
// on "Anyone with the link"; otherwise it asks the visitor to sign in with the invited
// address. A visitor who may not read it learns nothing about the document. `?page=<id>`
// opens one of the pages nested under it, when those are shared too.
import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { loadSharedDocument } from '$lib/server/document-share.service';

export const load: PageServerLoad = async ({ params, locals, setHeaders, url }) => {
	// Turning sharing off takes effect on the next request, and the link never leaks onward.
	setHeaders({
		'cache-control': 'private, no-store',
		'x-robots-tag': 'noindex, nofollow',
		'referrer-policy': 'no-referrer'
	});
	const view = await loadSharedDocument(locals, params.token, {
		pageId: url.searchParams.get('page')
	});
	if (view.status === 'not_found') error(404, 'This document is no longer shared.');
	return { view, token: params.token, path: url.pathname };
};
