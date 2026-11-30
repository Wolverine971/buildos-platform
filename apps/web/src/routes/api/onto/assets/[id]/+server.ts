// apps/web/src/routes/api/onto/assets/[id]/+server.ts
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { ensureAssetAccess } from '../shared';
import { createAdminSupabaseClient } from '$lib/supabase/admin';

type UpdateAssetRequest = {
	alt_text?: string | null;
	caption?: string | null;
	metadata?: Record<string, unknown> | null;
};

export const GET: RequestHandler = async ({ params, locals }) => {
	const session = await locals.safeGetSession();
	if (!session?.user) {
		return ApiResponse.unauthorized('Authentication required');
	}

	const assetId = params.id;
	if (!assetId) {
		return ApiResponse.badRequest('Asset ID required');
	}

	const accessResult = await ensureAssetAccess(locals.supabase, assetId, session.user.id, 'read');
	if ('error' in accessResult) {
		return accessResult.error;
	}

	const { data: links, error: linksError } = await (locals.supabase as any)
		.from('onto_asset_links')
		.select('*')
		.eq('asset_id', assetId)
		.order('created_at', { ascending: true });

	if (linksError) {
		return ApiResponse.databaseError(linksError);
	}

	return ApiResponse.success({
		asset: accessResult.asset,
		links: links || []
	});
};

export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	const session = await locals.safeGetSession();
	if (!session?.user) {
		return ApiResponse.unauthorized('Authentication required');
	}

	const assetId = params.id;
	if (!assetId) {
		return ApiResponse.badRequest('Asset ID required');
	}

	const body = (await request.json().catch(() => null)) as UpdateAssetRequest | null;
	if (!body || typeof body !== 'object') {
		return ApiResponse.badRequest('Invalid request body');
	}

	const accessResult = await ensureAssetAccess(
		locals.supabase,
		assetId,
		session.user.id,
		'write'
	);
	if ('error' in accessResult) {
		return accessResult.error;
	}

	const hasUpdates =
		Object.prototype.hasOwnProperty.call(body, 'alt_text') ||
		Object.prototype.hasOwnProperty.call(body, 'caption') ||
		Object.prototype.hasOwnProperty.call(body, 'metadata');
	if (!hasUpdates) {
		return ApiResponse.badRequest('No updates provided');
	}

	const updatePayload: Record<string, unknown> = {
		updated_at: new Date().toISOString()
	};

	if (Object.prototype.hasOwnProperty.call(body, 'alt_text')) {
		updatePayload.alt_text = typeof body.alt_text === 'string' ? body.alt_text : null;
	}
	if (Object.prototype.hasOwnProperty.call(body, 'caption')) {
		updatePayload.caption = typeof body.caption === 'string' ? body.caption : null;
	}
	if (Object.prototype.hasOwnProperty.call(body, 'metadata')) {
		updatePayload.metadata =
			body.metadata && typeof body.metadata === 'object' ? body.metadata : {};
	}

	const { data: asset, error: updateError } = await (locals.supabase as any)
		.from('onto_assets')
		.update(updatePayload)
		.eq('id', assetId)
		.select('*')
		.single();

	if (updateError) {
		return ApiResponse.databaseError(updateError);
	}

	return ApiResponse.success({ asset });
};

export const DELETE: RequestHandler = async ({ params, locals }) => {
	const session = await locals.safeGetSession();
	if (!session?.user) {
		return ApiResponse.unauthorized('Authentication required');
	}

	const assetId = params.id;
	if (!assetId) {
		return ApiResponse.badRequest('Asset ID required');
	}

	const accessResult = await ensureAssetAccess(
		locals.supabase,
		assetId,
		session.user.id,
		'write'
	);
	if ('error' in accessResult) {
		return accessResult.error;
	}

	const { asset } = accessResult;

	const { error: softDeleteError } = await (locals.supabase as any)
		.from('onto_assets')
		.update({
			deleted_at: new Date().toISOString(),
			updated_at: new Date().toISOString()
		})
		.eq('id', assetId);

	if (softDeleteError) {
		return ApiResponse.databaseError(softDeleteError);
	}

	// Best-effort cleanup for links and storage object.
	await (locals.supabase as any).from('onto_asset_links').delete().eq('asset_id', assetId);

	await locals.supabase.storage.from(asset.storage_bucket).remove([asset.storage_path]);

	// A PDF also has a saved picture of every page beside the original. The lookup uses the
	// service client: once the file is marked deleted, the person's own client can no longer
	// see its pages (found in a production check, 2026-11-30, which left 15 pictures behind).
	if (asset.kind === 'pdf') {
		const admin = createAdminSupabaseClient();
		const { data: pages } = await admin
			.from('onto_asset_pages')
			.select('image_path')
			.eq('asset_id', assetId);
		const paths = ((pages ?? []) as Array<{ image_path: string | null }>)
			.map((page) => page.image_path)
			.filter(
				(path): path is string =>
					typeof path === 'string' &&
					path.startsWith(`projects/${asset.project_id}/assets/${asset.id}/pages/`) &&
					!path.includes('..')
			);
		// The original too: in that same check the person's own client did not remove it.
		// ensureAssetAccess has already confirmed this path is the file's own.
		paths.push(String(asset.storage_path));
		for (let i = 0; i < paths.length; i += 100) {
			await admin.storage.from(asset.storage_bucket).remove(paths.slice(i, i + 100));
		}
	}

	return ApiResponse.success({ deleted: true });
};
