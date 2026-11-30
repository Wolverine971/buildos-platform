// apps/web/src/routes/api/onto/assets/[id]/pages/[page]/+server.ts
//
// One page of a PDF kept as a project file: its text and what its picture was read to show.
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { ensureAssetAccess } from '../../../shared';
import { PDF_PAGE_LIST_SELECT, parsePageNumber, pdfPageView } from '../pdf-pages';

export const GET: RequestHandler = async ({ params, locals }) => {
	const session = await locals.safeGetSession();
	if (!session?.user) {
		return ApiResponse.unauthorized('Authentication required');
	}
	const pageNumber = parsePageNumber(params.page);
	if (!pageNumber) return ApiResponse.badRequest('Invalid page number');
	const access = await ensureAssetAccess(locals.supabase, params.id, session.user.id, 'read');
	if ('error' in access) return access.error;
	if (access.asset.kind !== 'pdf') return ApiResponse.badRequest('This file is not a PDF');

	const { data, error } = await locals.supabase
		.from('onto_asset_pages')
		.select(`${PDF_PAGE_LIST_SELECT}, text`)
		.eq('asset_id', access.asset.id)
		.eq('page_number', pageNumber)
		.maybeSingle();
	if (error) return ApiResponse.databaseError(error);
	if (!data) return ApiResponse.notFound('Page');

	return ApiResponse.success({ page: pdfPageView(data as never, true) });
};
