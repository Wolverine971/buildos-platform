// apps/web/src/routes/api/onto/assets/[id]/pages/[page]/image/+server.ts
//
// The saved picture of one PDF page, as a short-lived redirect. `?width=` asks Storage for
// a smaller copy (the page strip's thumbnails).
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { ensureAssetAccess } from '../../../../shared';
import { parsePageNumber } from '../../pdf-pages';

const SIGNED_URL_TTL_SECONDS = 60 * 30;
// Shorter than the signed URL, so a cached redirect never points at an expired one.
const REDIRECT_CACHE_SECONDS = SIGNED_URL_TTL_SECONDS - 5 * 60;
const MAX_WIDTH = 2000;

export const GET: RequestHandler = async ({ params, locals, url }) => {
	const session = await locals.safeGetSession();
	if (!session?.user) {
		return ApiResponse.unauthorized('Authentication required');
	}
	const pageNumber = parsePageNumber(params.page);
	if (!pageNumber) return ApiResponse.badRequest('Invalid page number');
	const access = await ensureAssetAccess(locals.supabase, params.id, session.user.id, 'read');
	if ('error' in access) return access.error;
	const { asset } = access;

	const { data: page, error } = await locals.supabase
		.from('onto_asset_pages')
		.select('image_path')
		.eq('asset_id', asset.id)
		.eq('page_number', pageNumber)
		.maybeSingle();
	if (error) return ApiResponse.databaseError(error);
	// The row is written by the worker, but the path is still checked against the file's
	// own folder before the service role signs it.
	const prefix = `projects/${asset.project_id}/assets/${asset.id}/pages/`;
	if (
		!page?.image_path ||
		!page.image_path.startsWith(prefix) ||
		page.image_path.includes('..')
	) {
		return ApiResponse.notFound('Page picture');
	}

	const requested = Number(url.searchParams.get('width') ?? '');
	const width =
		Number.isFinite(requested) && requested >= 40
			? Math.min(Math.round(requested), MAX_WIDTH)
			: null;
	const { data, error: signError } = await (createAdminSupabaseClient().storage as any)
		.from(String(asset.storage_bucket))
		.createSignedUrl(page.image_path, SIGNED_URL_TTL_SECONDS, {
			transform: width ? { width, resize: 'contain' } : undefined
		});
	if (signError || !data?.signedUrl) {
		return ApiResponse.internalError(signError || new Error('Failed to open the page picture'));
	}
	return new Response(null, {
		status: 302,
		headers: {
			Location: data.signedUrl,
			'Cache-Control': `private, max-age=${REDIRECT_CACHE_SECONDS}`
		}
	});
};
