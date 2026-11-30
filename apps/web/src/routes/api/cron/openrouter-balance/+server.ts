// apps/web/src/routes/api/cron/openrouter-balance/+server.ts
// Every 15 minutes: email the founder once when the OpenRouter balance drops under $2.
// See $lib/server/openrouter-balance-alert.ts. Free: one OpenRouter read, no model call.
export const config = {
	maxDuration: 60
};

import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';
import { PRIVATE_CRON_SECRET } from '$env/static/private';
import { checkOpenRouterBalance } from '$lib/server/openrouter-balance-alert';
import { sendOperationsAlertEmailOnce } from '$lib/server/operations-alert-email';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { ApiResponse } from '$lib/utils/api-response';
import { isAuthorizedCronRequest } from '$lib/utils/security';

const JOB_NAME = 'openrouter_balance';

export const GET: RequestHandler = async ({ request }) => {
	if (!isAuthorizedCronRequest(request, [env.CRON_SECRET, PRIVATE_CRON_SECRET])) {
		return ApiResponse.unauthorized();
	}

	const admin = createAdminSupabaseClient();
	const executedAt = new Date().toISOString();
	const apiKey = env.PRIVATE_OPENROUTER_API_KEY?.trim();
	if (!apiKey) {
		await admin.from('cron_logs').insert({
			job_name: JOB_NAME,
			status: 'error',
			error_message: 'openrouter_key_missing',
			executed_at: executedAt
		});
		return ApiResponse.internalError(null, 'OpenRouter key is not configured');
	}

	try {
		const result = await checkOpenRouterBalance({
			apiKey,
			sendOnce: (input) => sendOperationsAlertEmailOnce({ supabase: admin, ...input })
		});
		const left = result.balance.remaining.toFixed(2);
		// Quiet when healthy: only a low balance or a failure writes a log row.
		if (result.outcome !== 'ok') {
			await admin.from('cron_logs').insert({
				job_name: JOB_NAME,
				status: result.outcome === 'alert_failed' ? 'error' : 'warning',
				message: `OpenRouter balance $${left}; ${result.outcome}.`,
				executed_at: executedAt
			});
		}
		if (result.outcome === 'alert_failed') {
			return ApiResponse.error('Low-balance email failed', 500, 'openrouter_alert_failed');
		}
		return ApiResponse.success({ outcome: result.outcome, remaining: Number(left) });
	} catch (error) {
		console.error(
			'[OpenRouterBalance] check failed:',
			error instanceof Error ? error.message : error
		);
		await admin.from('cron_logs').insert({
			job_name: JOB_NAME,
			status: 'error',
			error_message: 'balance_check_failed',
			executed_at: executedAt
		});
		return ApiResponse.error(
			'Failed to check OpenRouter balance',
			500,
			'openrouter_balance_failed'
		);
	}
};
