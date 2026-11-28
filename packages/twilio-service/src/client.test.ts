// packages/twilio-service/src/client.test.ts
import { describe, expect, it, vi } from 'vitest';

import { TwilioClient } from './client';

/**
 * A stand-in for Twilio's HTTP API. Each test queues the answers it needs; `calls` records
 * what the client actually put on the wire.
 */
function fakeTwilio() {
	const queue: Array<{ status: number; body: unknown }> = [];
	const calls: Array<{ url: string; method: string; form: Record<string, string> }> = [];
	const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
		calls.push({
			url: String(url),
			method: String(init?.method),
			form: Object.fromEntries(new URLSearchParams(String(init?.body ?? '')))
		});
		const next = queue.shift() ?? { status: 201, body: { sid: 'SM_test', status: 'queued' } };
		return new Response(JSON.stringify(next.body), { status: next.status });
	});
	return {
		fetch: fetchMock as unknown as typeof fetch,
		calls,
		respond: (status: number, body: unknown) => queue.push({ status, body }),
		/** Queue the JSON error body Twilio returns for a failed request. */
		fail: (code: number, status: number, message = `Twilio error ${code}`) =>
			queue.push({ status, body: { code, message, more_info: '', status } })
	};
}

const isMessageSend = (call: { url: string }) => call.url.endsWith('/Messages.json');
const isVerificationStart = (call: { url: string }) => call.url.endsWith('/Verifications');

const baseConfig = {
	accountSid: 'AC_test',
	authToken: 'test-token',
	messagingServiceSid: 'MG_test',
	verifyServiceSid: 'VA_test'
};

function clientWith(
	twilio: ReturnType<typeof fakeTwilio>,
	config: Partial<typeof baseConfig> & { sendingEnabled?: boolean } = {}
) {
	return new TwilioClient({ ...baseConfig, ...config, fetch: twilio.fetch });
}

describe('TwilioClient sending gate', () => {
	it('blocks SMS delivery by default before calling Twilio', async () => {
		const twilio = fakeTwilio();
		const client = clientWith(twilio);

		await expect(client.sendSMS({ to: '+15551234567', body: 'Hello' })).rejects.toThrow(
			'SMS sending is disabled'
		);
		expect(twilio.calls).toHaveLength(0);
	});

	it('blocks phone-verification texts by default before calling Twilio', async () => {
		const twilio = fakeTwilio();
		const client = clientWith(twilio);

		await expect(client.verifyPhoneNumber('+15551234567')).rejects.toThrow(
			'SMS sending is disabled'
		);
		expect(twilio.calls).toHaveLength(0);
	});

	it('allows SMS delivery only when explicitly enabled', async () => {
		const twilio = fakeTwilio();
		const client = clientWith(twilio, { sendingEnabled: true });

		const message = await client.sendSMS({ to: '+15551234567', body: 'Hello' });

		expect(message.sid).toBe('SM_test');
		expect(twilio.calls.filter(isMessageSend)).toHaveLength(1);
		expect(twilio.calls[0]!.form).toEqual({
			MessagingServiceSid: 'MG_test',
			To: '+15551234567',
			Body: 'Hello'
		});
	});

	it('sends a verification text through the Verify service when enabled', async () => {
		const twilio = fakeTwilio();
		twilio.respond(201, { sid: 'VE_test', status: 'pending' });
		const client = clientWith(twilio, { sendingEnabled: true });

		await expect(client.verifyPhoneNumber('(555) 123-4567')).resolves.toEqual({
			verificationSid: 'VE_test'
		});
		expect(twilio.calls.filter(isVerificationStart)).toHaveLength(1);
		expect(twilio.calls[0]!.form).toEqual({ To: '+15551234567', Channel: 'sms' });
	});
});

describe('TwilioClient scheduling and status callback', () => {
	it('schedules a send inside the 7-day window and leaves a later one unscheduled', async () => {
		const twilio = fakeTwilio();
		const client = clientWith(twilio, { sendingEnabled: true });
		const inTwoDays = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
		const inTenDays = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);

		await client.sendSMS({ to: '+15551234567', body: 'Soon', scheduledAt: inTwoDays });
		await client.sendSMS({ to: '+15551234567', body: 'Far', scheduledAt: inTenDays });

		expect(twilio.calls[0]!.form).toMatchObject({
			SendAt: inTwoDays.toISOString(),
			ScheduleType: 'fixed'
		});
		expect(twilio.calls[1]!.form).not.toHaveProperty('SendAt');
		expect(twilio.calls[1]!.form).not.toHaveProperty('ScheduleType');
	});

	it('passes message metadata through the status callback URL', async () => {
		const twilio = fakeTwilio();
		const client = new TwilioClient({
			...baseConfig,
			sendingEnabled: true,
			statusCallbackUrl: 'https://build-os.com/api/webhooks/twilio/status',
			fetch: twilio.fetch
		});

		await client.sendSMS({
			to: '+15551234567',
			body: 'Hello',
			metadata: { message_id: 'm1', user_id: 'u1' }
		});

		expect(twilio.calls[0]!.form.StatusCallback).toBe(
			'https://build-os.com/api/webhooks/twilio/status?message_id=m1&user_id=u1'
		);
	});
});

describe('TwilioClient recipient formatting', () => {
	it('keeps the country code of an international number with 10 national digits', async () => {
		const twilio = fakeTwilio();
		const client = clientWith(twilio, { sendingEnabled: true });

		await client.sendSMS({ to: '+65 9123 4567', body: 'Hello' });

		expect(twilio.calls[0]!.form.To).toBe('+6591234567');
	});
});

describe('TwilioClient error mapping', () => {
	it('maps 21610 to an opted-out error and keeps the Twilio code and status', async () => {
		const twilio = fakeTwilio();
		twilio.fail(21610, 400);
		const client = clientWith(twilio, { sendingEnabled: true });

		const error = await client
			.sendSMS({ to: '+15551234567', body: 'Hello' })
			.catch((caught: unknown) => caught as Error & { code?: number; status?: number });

		expect(error?.message).toMatch(/opted out/i);
		expect(error?.message).not.toMatch(/maximum length/i);
		expect(error).toMatchObject({ code: 21610, status: 400 });
	});

	it('keeps the Twilio code on a mapped invalid-number error', async () => {
		const twilio = fakeTwilio();
		twilio.fail(21211, 400);
		const client = clientWith(twilio, { sendingEnabled: true });

		await expect(client.sendSMS({ to: '+15551234567', body: 'Hello' })).rejects.toMatchObject({
			code: 21211,
			status: 400
		});
	});

	it('never carries the recipient number in a mapped error', async () => {
		const twilio = fakeTwilio();
		twilio.fail(21211, 400, "The 'To' number +15551234567 is not a valid phone number.");
		const client = clientWith(twilio, { sendingEnabled: true });

		const error = await client
			.sendSMS({ to: '+15551234567', body: 'Hello' })
			.catch((caught: unknown) => caught as Error);

		expect(error.message).toBe('Invalid phone number');
		expect(error.cause).toBeUndefined();
		expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(
			'5551234567'
		);
	});

	it('passes an unmapped Twilio error through with its code', async () => {
		const twilio = fakeTwilio();
		twilio.fail(20429, 429, 'Too Many Requests');
		const client = clientWith(twilio, { sendingEnabled: true });

		await expect(client.sendSMS({ to: '+15551234567', body: 'Hello' })).rejects.toMatchObject({
			code: 20429,
			status: 429,
			message: 'Too Many Requests'
		});
	});

	it('accepts a code only when Twilio approves it', async () => {
		const twilio = fakeTwilio();
		twilio.respond(200, { sid: 'VE_test', status: 'approved' });
		twilio.respond(200, { sid: 'VE_test', status: 'pending' });
		const client = clientWith(twilio);

		await expect(client.checkVerification('+15551234567', '123456')).resolves.toBe(true);
		await expect(client.checkVerification('+15551234567', '000000')).resolves.toBe(false);
		expect(twilio.calls[0]!.form).toEqual({ To: '+15551234567', Code: '123456' });
	});

	it('treats a missing verification (20404) as an invalid code', async () => {
		const twilio = fakeTwilio();
		twilio.fail(20404, 404);
		const client = clientWith(twilio);

		await expect(client.checkVerification('+15551234567', '123456')).resolves.toBe(false);
	});

	it('does not disguise a Twilio outage as an invalid code', async () => {
		const twilio = fakeTwilio();
		twilio.fail(20500, 500);
		const client = clientWith(twilio);

		await expect(client.checkVerification('+15551234567', '123456')).rejects.toMatchObject({
			code: 20500
		});
	});
});
