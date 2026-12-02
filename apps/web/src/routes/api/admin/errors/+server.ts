// apps/web/src/routes/api/admin/errors/+server.ts
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { ErrorLoggerService } from '$lib/services/errorLogger.service';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { parseErrorSort } from '$lib/types/error-log-sort';
import type { ErrorType, ErrorSeverity } from '$lib/types/error-logging';

export const GET: RequestHandler = async ({ url, locals: { supabase, safeGetSession } }) => {
	const { user } = await safeGetSession();
	if (!user) {
		return ApiResponse.unauthorized();
	}

	// Check admin role
	const { data: userData } = await supabase
		.from('users')
		.select('is_admin')
		.eq('id', user.id)
		.single();

	if (!userData || !userData.is_admin) {
		return ApiResponse.forbidden('Admin access required');
	}

	const adminSupabase = createAdminSupabaseClient();

	// Parse query parameters
	const severity = url.searchParams.get('severity') as ErrorSeverity | null;
	const errorType = url.searchParams.get('type') as ErrorType | null;
	const resolved = url.searchParams.get('resolved');
	const userId = url.searchParams.get('userId');
	const projectId = url.searchParams.get('projectId');
	const page = Math.max(parseInt(url.searchParams.get('page') || '1', 10) || 1, 1);
	const limit = Math.min(
		Math.max(parseInt(url.searchParams.get('limit') || '50', 10) || 50, 1),
		100
	);

	const filters = {
		severity: severity ?? undefined,
		errorType: errorType ?? undefined,
		resolved: resolved === null ? undefined : resolved === 'true',
		userId: userId ?? undefined,
		projectId: projectId ?? undefined
	};

	// Fetch errors and summary
	const errorLogger = ErrorLoggerService.getInstance(adminSupabase);
	try {
		const [{ errors, hasMore }, summary] = await Promise.all([
			errorLogger.getRecentErrorsPage(page, limit, filters, parseErrorSort(url.searchParams)),
			url.searchParams.get('summary') === 'false' ? undefined : errorLogger.getErrorSummary()
		]);

		return ApiResponse.success({
			errors,
			summary,
			pagination: {
				page,
				limit,
				hasMore
			}
		});
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not load error logs');
	}
};
