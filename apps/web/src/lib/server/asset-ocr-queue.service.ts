// apps/web/src/lib/server/asset-ocr-queue.service.ts
import { createAdminSupabaseClient } from '$lib/supabase/admin';

export async function queueAssetOcrExtraction(params: {
	assetId: string;
	projectId: string;
	userId: string;
	forceOverwrite?: boolean;
	ocrVersion: number;
	reprocess?: boolean;
}): Promise<{ queued: boolean; jobId?: string; reason?: string }> {
	try {
		const supabase = createAdminSupabaseClient();
		const { data, error } = await supabase.rpc('enqueue_asset_ocr_read', {
			p_asset_id: params.assetId,
			p_project_id: params.projectId,
			p_user_id: params.userId,
			p_expected_version: params.ocrVersion,
			p_reprocess: params.reprocess ?? false,
			p_force_overwrite: params.forceOverwrite ?? false
		});
		if (error) throw new Error(error.message);
		return data ? { queued: true, jobId: data } : { queued: false };
	} catch (error) {
		return {
			queued: false,
			reason: (error instanceof Error && error.message) || 'Failed to queue OCR extraction'
		};
	}
}
