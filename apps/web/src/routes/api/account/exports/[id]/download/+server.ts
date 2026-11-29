// apps/web/src/routes/api/account/exports/[id]/download/+server.ts
// Redirects the export's owner to a signed URL valid for up to one hour for one part of a ready,
// unexpired export. The user-exports bucket has no browser storage policy, so
// this route is the only way to fetch an export.
import { isValidUUID, publishedUserDataExportPartPath } from '@buildos/shared-types';
import type { RequestHandler } from './$types';
import { ApiResponse, ErrorCode, HttpStatus } from '$lib/utils/api-response';
import { routeErrorResponse } from '$lib/server/route-error';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { loadExportById } from '$lib/server/user-data-export';
import { DATA_EXPORT_LINK_TTL_SECONDS } from '$lib/privacy/retention-policy';
import { USER_DATA_EXPORT_BUCKET, userDataExportFileName } from '$lib/privacy/user-data';

const HTTP_GONE = 410;

// Read the expiry from Storage's own response. Its clock starts the TTL when it signs.
function signedExpiry(signedUrl: string): number {
	const payload = new URL(signedUrl).searchParams.get('token')?.split('.')[1];
	if (payload) {
		try {
			const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString());
			if (Number.isSafeInteger(exp)) return exp * 1000;
		} catch {
			/* A malformed token cannot establish an expiry. */
		}
	}
	throw new Error('Storage returned a download link without a valid expiry');
}

export const GET: RequestHandler = async (event) => {
	const {
		params,
		url,
		locals: { safeGetSession, supabase }
	} = event;
	const { user } = await safeGetSession();
	if (!user) {
		return ApiResponse.unauthorized();
	}

	const exportId = params.id;
	if (!isValidUUID(exportId)) {
		return ApiResponse.notFound('Export');
	}
	const part = Number(url.searchParams.get('part') ?? '1');
	if (!Number.isInteger(part) || part < 1) {
		return ApiResponse.badRequest('Invalid part');
	}

	try {
		const row = await loadExportById(supabase, user.id, exportId);
		if (!row) {
			return ApiResponse.notFound('Export');
		}
		const deadline = row.expires_at ? Date.parse(row.expires_at) : NaN;
		const remainingSeconds = Math.floor((deadline - Date.now()) / 1000);
		if (row.status === 'expired' || (row.status === 'ready' && !(remainingSeconds > 0))) {
			return ApiResponse.error(
				'This download has expired. Start a new export.',
				HTTP_GONE,
				ErrorCode.NOT_FOUND
			);
		}
		if (row.status !== 'ready' || !row.storage_path) {
			return ApiResponse.error(
				'This export is not ready yet.',
				HttpStatus.CONFLICT,
				ErrorCode.INVALID_REQUEST
			);
		}
		const parts = Math.max(1, row.part_count ?? 1);
		if (part > parts) {
			return ApiResponse.notFound('Export part');
		}

		const objectPath = publishedUserDataExportPartPath(user.id, row.id, row.storage_path, part);
		if (!objectPath) return ApiResponse.notFound('Export part');
		const bucket = createAdminSupabaseClient().storage.from(USER_DATA_EXPORT_BUCKET);
		const download = userDataExportFileName(row.completed_at, part, parts);
		let ttl = Math.min(DATA_EXPORT_LINK_TTL_SECONDS, remainingSeconds);
		for (let attempt = 0; attempt < 2 && ttl > 0; attempt++) {
			const { data: signed, error } = await bucket.createSignedUrl(objectPath, ttl, {
				download
			});
			if (error || !signed?.signedUrl) throw error ?? new Error('signed URL missing');
			const expiresAt = signedExpiry(signed.signedUrl);
			if (Date.now() < expiresAt && expiresAt <= deadline) {
				return new Response(null, {
					status: 303,
					headers: { Location: signed.signedUrl, 'Cache-Control': 'no-store' }
				});
			}
			// Leave room for another round trip if signing crossed the deadline for the requested TTL.
			ttl = Math.min(ttl, Math.floor((deadline - Date.now()) / 2000));
		}
		throw new Error('Storage could not sign within the export window');
	} catch (error) {
		return routeErrorResponse(event, error, {
			operation: 'account.exports.download',
			userId: user.id,
			message: 'Could not prepare your download'
		});
	}
};
