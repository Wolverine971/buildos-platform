// apps/web/src/lib/server/openrouter-balance-alert.test.ts
import { describe, expect, it, vi } from 'vitest';
import { checkOpenRouterBalance } from './openrouter-balance-alert';

function credits(totalCredits: number, totalUsage: number) {
	return vi.fn(
		async () =>
			new Response(
				JSON.stringify({ data: { total_credits: totalCredits, total_usage: totalUsage } }),
				{ status: 200 }
			)
	) as unknown as typeof fetch;
}

/** Behaves like sendOperationsAlertEmailOnce: the same alert id sends once. */
function sendOnceFake() {
	const sent = new Set<string>();
	type SendOnce = Parameters<typeof checkOpenRouterBalance>[0]['sendOnce'];
	const fn = vi.fn<SendOnce>(async (input) => {
		if (sent.has(input.alertId)) {
			return { outcome: 'skipped' as const, emailId: 'e', reason: 'already_sent' as const };
		}
		sent.add(input.alertId);
		return { outcome: 'sent' as const, emailId: 'e', messageId: null };
	});
	return fn;
}

describe('checkOpenRouterBalance', () => {
	it('does nothing at $2.00 or more', async () => {
		const sendOnce = sendOnceFake();
		const fetcher = credits(250, 248);
		const result = await checkOpenRouterBalance({ apiKey: 'k', fetcher, sendOnce });
		expect(vi.mocked(fetcher).mock.calls).toEqual([
			[
				'https://openrouter.ai/api/v1/credits',
				{ headers: { Authorization: 'Bearer k' }, signal: expect.any(AbortSignal) }
			]
		]);
		expect(result.outcome).toBe('ok');
		expect(sendOnce).not.toHaveBeenCalled();
	});

	it('emails once under $2, then stays quiet while the balance keeps falling', async () => {
		const sendOnce = sendOnceFake();
		const first = await checkOpenRouterBalance({
			apiKey: 'k',
			fetcher: credits(250, 248.5),
			sendOnce
		});
		const later = await checkOpenRouterBalance({
			apiKey: 'k',
			fetcher: credits(250, 251),
			sendOnce
		});
		expect(first.outcome).toBe('alerted');
		expect(later.outcome).toBe('already_alerted');
		expect(sendOnce.mock.calls[0]![0]).toMatchObject({
			subject: '[BuildOS] OpenRouter has $1.50 left'
		});
	});

	it('says AI calls are failing once the balance is gone', async () => {
		const sendOnce = sendOnceFake();
		await checkOpenRouterBalance({ apiKey: 'k', fetcher: credits(200, 200.21), sendOnce });
		expect(sendOnce.mock.calls[0]![0].subject).toContain('out of credits');
	});

	it('re-arms after a top-up', async () => {
		const sendOnce = sendOnceFake();
		await checkOpenRouterBalance({ apiKey: 'k', fetcher: credits(250, 249), sendOnce });
		const afterTopUp = await checkOpenRouterBalance({
			apiKey: 'k',
			fetcher: credits(300, 299),
			sendOnce
		});
		expect(afterTopUp.outcome).toBe('alerted');
		expect(sendOnce).toHaveBeenCalledTimes(2);
	});

	it('throws when OpenRouter does not answer, so the cron logs an error instead of a pass', async () => {
		const failing = vi.fn(
			async () => new Response('nope', { status: 401 })
		) as unknown as typeof fetch;
		await expect(
			checkOpenRouterBalance({ apiKey: 'k', fetcher: failing, sendOnce: sendOnceFake() })
		).rejects.toThrow('401');
	});
});
