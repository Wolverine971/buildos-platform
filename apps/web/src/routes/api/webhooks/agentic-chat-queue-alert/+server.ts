// apps/web/src/routes/api/webhooks/agentic-chat-queue-alert/+server.ts
import { PRIVATE_BUILDOS_WEBHOOK_SECRET } from '$env/static/private';
import { sendOperationsAlertEmailOnce } from '$lib/server/operations-alert-email';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { ApiResponse } from '$lib/utils/api-response';
import { parseJsonRequest } from '$lib/utils/request-validation';
import type { RequestHandler } from './$types';
import { z } from 'zod';

export const config = { maxDuration: 60 };

const requestSchema = z
	.object({
		incidentId: z.string().regex(/^agentic_chat_scale_threshold:\d+$/),
		observedAt: z.string().datetime(),
		alert: z
			.object({
				code: z.literal('agentic_chat_scale_threshold'),
				severity: z.enum(['warning', 'critical']),
				message: z.string().min(1).max(500),
				details: z
					.object({
						pendingCount: z.number().int().nonnegative(),
						runningCount: z.number().int().nonnegative(),
						oldestPendingAgeSeconds: z.number().int().nonnegative(),
						oldestScheduledFor: z.string().datetime().nullable(),
						activeCapacity: z.number().int().positive(),
						pendingThreshold: z.number().int().positive(),
						oldestPendingThresholdSeconds: z.number().int().positive()
					})
					.strict()
			})
			.strict()
	})
	.strict();

export const POST: RequestHandler = async ({ request }) => {
	if (!PRIVATE_BUILDOS_WEBHOOK_SECRET) {
		console.error('[AgenticChatQueueAlert] Webhook secret is not configured');
		return ApiResponse.internalError(null, 'Webhook not configured');
	}
	if (request.headers.get('authorization') !== `Bearer ${PRIVATE_BUILDOS_WEBHOOK_SECRET}`) {
		return ApiResponse.unauthorized('Unauthorized');
	}

	const parsed = await parseJsonRequest(request, requestSchema);
	if (!parsed.ok) return parsed.response;

	const { incidentId, observedAt, alert } = parsed.data;
	const details = alert.details;
	const subject = `[BuildOS] Agentic chat queue needs scaling: ${details.pendingCount} waiting`;
	const text = [
		'Agentic Chat reached its scaling threshold.',
		'',
		`Observed: ${observedAt}`,
		`Running: ${details.runningCount} / ${details.activeCapacity}`,
		`Waiting: ${details.pendingCount}`,
		`Oldest wait: ${details.oldestPendingAgeSeconds} seconds`,
		`Pending threshold: ${details.pendingThreshold}`,
		`Oldest-wait threshold: ${details.oldestPendingThresholdSeconds} seconds`,
		'',
		'This is a scaling alert; queued user turns continue waiting for a worker.'
	].join('\n');
	const html = `<h2>Agentic Chat reached its scaling threshold</h2>
		<p>Queued turns are still safe and waiting for a worker.</p>
		<ul>
			<li><strong>Observed:</strong> ${observedAt}</li>
			<li><strong>Running:</strong> ${details.runningCount} / ${details.activeCapacity}</li>
			<li><strong>Waiting:</strong> ${details.pendingCount}</li>
			<li><strong>Oldest wait:</strong> ${details.oldestPendingAgeSeconds} seconds</li>
			<li><strong>Pending threshold:</strong> ${details.pendingThreshold}</li>
			<li><strong>Oldest-wait threshold:</strong> ${details.oldestPendingThresholdSeconds} seconds</li>
		</ul>`;

	const result = await sendOperationsAlertEmailOnce({
		supabase: createAdminSupabaseClient(),
		alertId: incidentId,
		alertCode: alert.code,
		subject,
		text,
		html,
		details: { observed_at: observedAt, ...details }
	});
	if (result.outcome === 'failed') return ApiResponse.internalError(null, result.message);
	if (result.outcome === 'skipped') {
		return ApiResponse.success({
			success: true,
			skipped: result.reason,
			emailId: result.emailId
		});
	}
	return ApiResponse.success({
		success: true,
		emailId: result.emailId,
		messageId: result.messageId
	});
};
