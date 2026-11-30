// apps/web/src/routes/api/onto/assets/[id]/pages/+server.ts
//
// The pages of a PDF kept as a project file: what the worker read from each one and
// whether it carries a chart, picture or scan. `?text=1` includes each page's text (the
// chat composer uses it to put a short PDF's text into the message).
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { ensureAssetAccess } from '../../shared';
import { PDF_PAGE_LIST_SELECT, pdfFileView, pdfPageView } from './pdf-pages';

export const GET: RequestHandler = async ({ params, locals, url }) => {
	const session = await locals.safeGetSession();
	if (!session?.user) {
		return ApiResponse.unauthorized('Authentication required');
	}
	const access = await ensureAssetAccess(locals.supabase, params.id, session.user.id, 'read');
	if ('error' in access) return access.error;
	const { asset } = access;
	if (asset.kind !== 'pdf') {
		return ApiResponse.badRequest('This file is not a PDF');
	}

	const includeText = url.searchParams.get('text') === '1';
	const { data, error } = await locals.supabase
		.from('onto_asset_pages')
		.select(includeText ? `${PDF_PAGE_LIST_SELECT}, text` : PDF_PAGE_LIST_SELECT)
		.eq('asset_id', asset.id)
		.order('page_number', { ascending: true })
		.limit(1000);
	if (error) return ApiResponse.databaseError(error);

	return ApiResponse.success({
		file: pdfFileView(asset),
		pages: ((data ?? []) as unknown as Record<string, any>[]).map((row) =>
			pdfPageView(row, includeText)
		)
	});
};
