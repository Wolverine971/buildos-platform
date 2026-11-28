// apps/web/src/lib/server/operations-alert-email.ts
/**
 * Sends one operations alert email to the founder, exactly once per alert id.
 *
 * The worker may post the same alert several times (retries, several replicas, a sweep
 * that looks back further than its schedule). The alert id maps to a fixed `emails` row
 * id, and only the caller that claims that row sends. A failed send can be retried; a
 * claim stuck in `sending` for five minutes can be taken over.
 */

import { createHash } from 'node:crypto';
import { EmailService } from '$lib/services/email-service';
import type { createAdminSupabaseClient } from '$lib/supabase/admin';

export const OPERATIONS_RECIPIENT = 'dj@build-os.com';
const STALE_CLAIM_MS = 5 * 60 * 1000;

type AdminClient = ReturnType<typeof createAdminSupabaseClient>;
type EmailRow = { id: string; status: string | null };

export type OperationsAlertEmailResult =
	| { outcome: 'sent'; emailId: string; messageId: string | null }
	| { outcome: 'skipped'; emailId: string; reason: 'already_sent' | 'already_claimed' }
	| { outcome: 'failed'; emailId: string; message: string };

export async function sendOperationsAlertEmailOnce(input: {
	supabase: AdminClient;
	/** Stable for one alert: the same id never sends twice. */
	alertId: string;
	alertCode: string;
	subject: string;
	text: string;
	html: string;
	/** Stored on the email row and the send log. */
	details?: Record<string, unknown>;
}): Promise<OperationsAlertEmailResult> {
	const { supabase, alertId, alertCode, subject, text, html } = input;
	const emailId = deterministicUuid(alertId);
	const logPrefix = `[OperationsAlert ${alertCode}]`;
	const metadata = {
		operations_alert_id: alertId,
		operations_alert_code: alertCode,
		...input.details
	};

	const { data: operator, error: operatorError } = await supabase
		.from('users')
		.select('id')
		.eq('email', OPERATIONS_RECIPIENT)
		.maybeSingle();
	if (operatorError || !operator?.id) {
		console.error(`${logPrefix} Operations recipient account is unavailable`, {
			error: operatorError?.message
		});
		return { outcome: 'failed', emailId, message: 'Alert recipient is unavailable' };
	}

	let row = await loadEmail(supabase, emailId);
	if (row?.status === 'sent') return { outcome: 'skipped', emailId, reason: 'already_sent' };

	if (!row) {
		const { error } = await supabase.from('emails').insert({
			id: emailId,
			subject,
			content: html,
			created_by: operator.id,
			category: 'operations_alert',
			status: 'scheduled',
			tracking_enabled: false,
			template_data: metadata as never
		});
		if (error && error.code !== '23505') {
			console.error(`${logPrefix} Failed to create email claim row`, error);
			return { outcome: 'failed', emailId, message: 'Alert email temporarily unavailable' };
		}
		row = await loadEmail(supabase, emailId);
	}

	if (!row) return { outcome: 'failed', emailId, message: 'Alert email claim row is missing' };
	if (!(await claimEmail(supabase, emailId))) {
		const current = await loadEmail(supabase, emailId);
		return {
			outcome: 'skipped',
			emailId,
			reason: current?.status === 'sent' ? 'already_sent' : 'already_claimed'
		};
	}

	const result = await new EmailService(supabase).sendEmail({
		to: OPERATIONS_RECIPIENT,
		subject,
		body: text,
		html,
		from: 'dj',
		userId: operator.id,
		createdBy: operator.id,
		emailId,
		trackingEnabled: false,
		metadata: { category: 'operations_alert', ...metadata }
	});
	if (!result.success) {
		await supabase
			.from('emails')
			.update({ status: 'failed', updated_at: new Date().toISOString() })
			.eq('id', emailId)
			.eq('status', 'sending');
		return { outcome: 'failed', emailId, message: 'Alert email delivery failed' };
	}

	return { outcome: 'sent', emailId, messageId: result.messageId ?? null };
}

async function loadEmail(supabase: AdminClient, emailId: string): Promise<EmailRow | null> {
	const { data, error } = await supabase
		.from('emails')
		.select('id, status')
		.eq('id', emailId)
		.maybeSingle();
	if (error) throw new Error(`Failed to inspect operations alert email: ${error.message}`);
	return data;
}

async function claimEmail(supabase: AdminClient, emailId: string): Promise<boolean> {
	const claimedAt = new Date().toISOString();
	const available = await supabase
		.from('emails')
		.update({ status: 'sending', updated_at: claimedAt })
		.eq('id', emailId)
		.in('status', ['draft', 'scheduled', 'failed'])
		.select('id')
		.maybeSingle();
	if (available.error)
		throw new Error(`Failed to claim operations alert: ${available.error.message}`);
	if (available.data) return true;

	const stale = await supabase
		.from('emails')
		.update({ status: 'sending', updated_at: claimedAt })
		.eq('id', emailId)
		.eq('status', 'sending')
		.lt('updated_at', new Date(Date.now() - STALE_CLAIM_MS).toISOString())
		.select('id')
		.maybeSingle();
	if (stale.error) throw new Error(`Failed to reclaim operations alert: ${stale.error.message}`);
	return !!stale.data;
}

function deterministicUuid(value: string): string {
	const bytes = Buffer.from(createHash('sha256').update(value).digest().subarray(0, 16));
	bytes[6] = (bytes[6]! & 0x0f) | 0x50;
	bytes[8] = (bytes[8]! & 0x3f) | 0x80;
	const hex = bytes.toString('hex');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
