// apps/web/src/routes/admin/errors/+page.server.ts
import { APP_HOME_PATH } from '$lib/config/app-home';
import { redirectToLogin } from '$lib/server/auth-redirects';
import type { PageServerLoad } from './$types';
import { redirect } from '@sveltejs/kit';
import { ErrorLoggerService } from '$lib/services/errorLogger.service';
import { createAdminSupabaseClient } from '$lib/supabase/admin';

export const load: PageServerLoad = async ({ locals: { supabase, safeGetSession }, url }) => {
	const { user } = await safeGetSession();

	if (!user) {
		redirectToLogin(url);
	}

	// Check if user is admin
	const { data: userData } = await supabase
		.from('users')
		.select('is_admin')
		.eq('id', user.id)
		.single();

	if (!userData || !userData.is_admin) {
		throw redirect(303, APP_HOME_PATH);
	}

	const adminSupabase = createAdminSupabaseClient();

	// Get error logger instance
	const errorLogger = ErrorLoggerService.getInstance(adminSupabase);

	// Load recent unresolved errors and summary by default
	const [{ errors, hasMore }, summary] = await Promise.all([
		errorLogger.getRecentErrorsPage(1, 50, { resolved: false }), // Only unresolved errors
		errorLogger.getErrorSummary()
	]);

	return {
		errors,
		summary,
		hasMore
	};
};
