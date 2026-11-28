// apps/web/src/routes/api/webhooks/new-signup-alert/+server.ts
//
// The worker posts here when someone in their first two weeks sends a chat message that
// ends without a reply (apps/worker/src/workers/agentic-chat/newSignupTurnAlerts.ts).
// Emails the founder once per person per day, with what they sent, a link to the chat,
// and a link that starts an email to them.
import { PRIVATE_BUILDOS_WEBHOOK_SECRET } from '$env/static/private';
import { sendOperationsAlertEmailOnce } from '$lib/server/operations-alert-email';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { ApiResponse } from '$lib/utils/api-response';
import { escapeHtmlText } from '$lib/utils/emailTemplate';
import { parseJsonRequest } from '$lib/utils/request-validation';
import type { RequestHandler } from './$types';
import { z } from 'zod';

export const config = { maxDuration: 60 };

const requestSchema = z
	.object({
		alertKey: z.string().regex(/^new_signup_turn_failed:[0-9a-f-]{36}:\d{4}-\d{2}-\d{2}$/),
		who: z.string().min(1).max(200),
		email: z.string().min(1).max(320).nullable(),
		signedUp: z.string().min(1).max(40),
		message: z.string().max(4000).nullable(),
		reason: z.string().min(1).max(200),
		sessionId: z.string().uuid()
	})
	.strict();

export const POST: RequestHandler = async ({ request, url }) => {
	if (!PRIVATE_BUILDOS_WEBHOOK_SECRET) {
		console.error('[NewSignupAlert] Webhook secret is not configured');
		return ApiResponse.internalError(null, 'Webhook not configured');
	}
	if (request.headers.get('authorization') !== `Bearer ${PRIVATE_BUILDOS_WEBHOOK_SECRET}`) {
		return ApiResponse.unauthorized('Unauthorized');
	}

	const parsed = await parseJsonRequest(request, requestSchema);
	if (!parsed.ok) return parsed.response;
	const { alertKey, who, email, signedUp, reason, sessionId } = parsed.data;
	const message = parsed.data.message?.trim() || null;

	const chatUrl = `${url.origin}/admin/chat/sessions?chat_session_id=${sessionId}`;
	const writeUrl = email
		? `mailto:${encodeURIComponent(email).replace('%40', '@')}?subject=${encodeURIComponent('Your BuildOS message')}`
		: null;
	const whoLine = `${who}${email ? ` (${email})` : ''} signed up ${signedUp} and sent a chat message that ended without a reply (${reason}).`;

	const subject = `[BuildOS] ${who} got no reply in chat (signed up ${signedUp})`;
	const text = [
		whoLine,
		'',
		message ? 'What they sent:' : 'Their message was not recorded.',
		...(message ? [message] : []),
		'',
		`Open the chat: ${chatUrl}`,
		...(email ? [`Write to them: ${email}`] : []),
		'',
		'One email per person per day. A quick personal note may save them.'
	].join('\n');
	const html = `<h2>${escapeHtmlText(who)} got no reply in chat</h2>
		<p>${escapeHtmlText(whoLine)}</p>
		${
			message
				? `<p><strong>What they sent:</strong></p>
		<blockquote style="margin: 0 0 16px; padding: 8px 12px; border-left: 3px solid #D9D2C7; white-space: pre-wrap;">${escapeHtmlText(message)}</blockquote>`
				: '<p>Their message was not recorded.</p>'
		}
		<p><a href="${escapeHtmlText(chatUrl)}">Open the chat</a>${
			writeUrl
				? ` &nbsp;·&nbsp; <a href="${escapeHtmlText(writeUrl)}">Write to ${escapeHtmlText(who)}</a>`
				: ''
		}</p>
		<p style="color: #6B625C; font-size: 13px;">One email per person per day. A quick personal note may save them.</p>`;

	const result = await sendOperationsAlertEmailOnce({
		supabase: createAdminSupabaseClient(),
		alertId: alertKey,
		alertCode: 'new_signup_turn_failed',
		subject,
		text,
		html,
		details: { session_id: sessionId, reason }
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
