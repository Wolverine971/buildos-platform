// apps/web/src/routes/api/onto/assets/[id]/ocr/reprocess/+server.ts
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { ensureAssetAccess } from '../../../shared';
import { queueAssetOcrExtraction } from '$lib/server/asset-ocr-queue.service';

type ReprocessRequest = {
	force_overwrite?: boolean;
};

export const POST: RequestHandler = async ({ params, request, locals }) => {
	const session = await locals.safeGetSession();
	if (!session?.user) {
		return ApiResponse.unauthorized('Authentication required');
	}

	const assetId = params.id;
	if (!assetId) {
		return ApiResponse.badRequest('Asset ID required');
	}

	const body = (await request.json().catch(() => ({}))) as ReprocessRequest;
	if (body?.force_overwrite !== undefined && typeof body.force_overwrite !== 'boolean') {
		return ApiResponse.badRequest('force_overwrite must be a boolean');
	}
	const forceOverwrite = body?.force_overwrite === true;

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
	const queueResult = await queueAssetOcrExtraction({
		assetId,
		projectId: String(asset.project_id),
		userId: session.user.id,
		forceOverwrite,
		ocrVersion: asset.ocr_version,
		reprocess: true
	});

	if (queueResult.reason) {
		return ApiResponse.internalError(new Error(queueResult.reason));
	}

	return ApiResponse.success({
		queued: queueResult.queued,
		jobId: queueResult.jobId
	});
};
