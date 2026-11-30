// apps/web/src/routes/api/onto/assets/[id]/pages/[page]/read/+server.ts
//
// Reads the chart, picture or scan on one PDF page with a vision model, the first time a
// person opens that page in the page reader. One paid call per page, ever: the result is
// saved on the page, and a page someone else is reading right now answers "busy".
import { PRIVATE_OPENROUTER_API_KEY } from '$env/static/private';
import {
	createOpenRouterPdfPageVisionV1,
	readPdfPagePicturesV1
} from '@buildos/agentic-chat-runtime/tools';
import { OPENROUTER_PRIVATE_PROVIDER } from '@buildos/smart-llm';
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { ensureAssetAccess } from '../../../../shared';
import { parsePageNumber } from '../../pdf-pages';

export const config = { maxDuration: 90 };

export const POST: RequestHandler = async ({ params, locals, request }) => {
	const session = await locals.safeGetSession();
	if (!session?.user) {
		return ApiResponse.unauthorized('Authentication required');
	}
	const pageNumber = parsePageNumber(params.page);
	if (!pageNumber) return ApiResponse.badRequest('Invalid page number');
	// Opening a page is a read of the project, and so is this.
	const access = await ensureAssetAccess(locals.supabase, params.id, session.user.id, 'read');
	if ('error' in access) return access.error;
	const { asset } = access;
	if (asset.kind !== 'pdf') return ApiResponse.badRequest('This file is not a PDF');
	if (!PRIVATE_OPENROUTER_API_KEY) {
		return ApiResponse.internalError(null, 'Picture reading is not configured');
	}

	const [result] = await readPdfPagePicturesV1(
		{
			// Page rows are written by the service role only; access was checked above.
			db: createAdminSupabaseClient(),
			vision: createOpenRouterPdfPageVisionV1({
				apiKey: PRIVATE_OPENROUTER_API_KEY,
				provider: OPENROUTER_PRIVATE_PROVIDER
			})
		},
		{
			assetId: String(asset.id),
			storageBucket: String(asset.storage_bucket),
			pageNumbers: [pageNumber],
			signal: request.signal
		}
	);
	if (!result || result.status === 'missing') return ApiResponse.notFound('Page');
	return ApiResponse.success({ picture: result });
};
