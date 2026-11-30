// apps/web/src/lib/server/openrouter-balance-alert.ts
/**
 * Emails the founder once when the OpenRouter account balance drops under $2.
 *
 * Why: on 2026-11-25 the account ran dry and every AI call in production failed with
 * HTTP 402 for about 23 hours before anyone noticed. The key's own "limit_remaining" is
 * only that key's monthly cap, so the account balance (`/api/v1/credits`) is what to read.
 *
 * One email per top-up: the alert id carries `total_credits`, which only changes when
 * credits are bought. Staying low sends nothing more; buying credits re-arms it.
 */

import { sendOperationsAlertEmailOnce } from './operations-alert-email';

export const LOW_BALANCE_USD = 2;
const CREDITS_URL = 'https://openrouter.ai/api/v1/credits';

export type OpenRouterBalance = { totalCredits: number; totalUsage: number; remaining: number };

export type OpenRouterBalanceCheck =
	| { outcome: 'ok'; balance: OpenRouterBalance }
	| {
			outcome: 'alerted' | 'already_alerted' | 'alert_failed';
			balance: OpenRouterBalance;
			alertId: string;
	  };

export async function readOpenRouterBalance(
	apiKey: string,
	fetcher: typeof fetch = fetch
): Promise<OpenRouterBalance> {
	const response = await fetcher(CREDITS_URL, {
		headers: { Authorization: `Bearer ${apiKey}` },
		signal: AbortSignal.timeout(15_000)
	});
	if (!response.ok) throw new Error(`OpenRouter credits returned ${response.status}`);
	const body = (await response.json()) as {
		data?: { total_credits?: unknown; total_usage?: unknown };
	};
	const totalCredits = Number(body.data?.total_credits);
	const totalUsage = Number(body.data?.total_usage);
	if (!Number.isFinite(totalCredits) || !Number.isFinite(totalUsage)) {
		throw new Error('OpenRouter credits response had no totals');
	}
	return { totalCredits, totalUsage, remaining: totalCredits - totalUsage };
}

export function lowBalanceAlertId(balance: OpenRouterBalance): string {
	return `openrouter_low_balance:${balance.totalCredits}`;
}

export async function checkOpenRouterBalance(deps: {
	apiKey: string;
	fetcher?: typeof fetch;
	sendOnce: (
		input: Omit<Parameters<typeof sendOperationsAlertEmailOnce>[0], 'supabase'>
	) => ReturnType<typeof sendOperationsAlertEmailOnce>;
}): Promise<OpenRouterBalanceCheck> {
	const balance = await readOpenRouterBalance(deps.apiKey, deps.fetcher);
	if (balance.remaining >= LOW_BALANCE_USD) return { outcome: 'ok', balance };

	const alertId = lowBalanceAlertId(balance);
	const left = `$${Math.max(balance.remaining, 0).toFixed(2)}`;
	const empty = balance.remaining <= 0;
	const subject = empty
		? '[BuildOS] OpenRouter is out of credits: AI calls are failing'
		: `[BuildOS] OpenRouter has ${left} left`;
	const lead = empty
		? 'The OpenRouter account is out of credits. Every AI call in production (chat, briefs, sorting, research) is failing until credits are added.'
		: `The OpenRouter account has ${left} left (of $${balance.totalCredits.toFixed(2)} bought). When it reaches $0, every AI call in production fails.`;
	const topUp = 'https://openrouter.ai/settings/credits';
	const note = 'This is the only email until credits are added.';
	const text = [lead, '', `Add credits: ${topUp}`, '', note].join('\n');
	const html = `<p>${lead}</p>
		<p><a href="${topUp}">Add credits</a></p>
		<p style="color: #6B625C; font-size: 13px;">${note}</p>`;

	const result = await deps.sendOnce({
		alertId,
		alertCode: 'openrouter_low_balance',
		subject,
		text,
		html,
		details: {
			remaining_usd: Number(balance.remaining.toFixed(4)),
			total_credits_usd: balance.totalCredits
		}
	});
	const outcome =
		result.outcome === 'sent'
			? 'alerted'
			: result.outcome === 'skipped'
				? 'already_alerted'
				: 'alert_failed';
	return { outcome, balance, alertId };
}
