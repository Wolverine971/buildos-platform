// packages/twilio-service/src/twilio-rest.test.ts
import { describe, expect, it, vi } from 'vitest';
import { TwilioRest, TwilioRestError } from './twilio-rest';

// The expected URLs, headers and form fields below are what twilio SDK 4.23 put on the wire
// for the same calls (captured through its `httpClient` hook before the SDK was removed).
const ACCOUNT = 'ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TOKEN = 'tok en/+=secret';
const BASIC = `Basic ${Buffer.from(`${ACCOUNT}:${TOKEN}`).toString('base64')}`;

function setup(status = 201, body: unknown = { sid: 'SM_test', status: 'queued' }) {
	const fetchMock = vi.fn(
		async (_url: string | URL | Request, _init?: RequestInit) =>
			new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
	);
	const rest = new TwilioRest({
		accountSid: ACCOUNT,
		authToken: TOKEN,
		fetch: fetchMock as unknown as typeof fetch
	});
	const sent = () => {
		const [url, init] = fetchMock.mock.calls[0]!;
		return {
			url: String(url),
			method: init?.method,
			headers: init?.headers as Record<string, string>,
			form: Object.fromEntries(new URLSearchParams(String(init?.body ?? ''))),
			rawBody: init?.body as string | undefined
		};
	};
	return { rest, fetchMock, sent };
}

describe('TwilioRest requests', () => {
	it('sends a message as a form POST with basic auth', async () => {
		const { rest, sent } = setup();

		const message = await rest.createMessage({
			to: '+15551234567',
			body: 'Héllo & goodbye = 100% ✓ +1\nline two',
			messagingServiceSid: 'MG_test'
		});

		expect(message).toMatchObject({ sid: 'SM_test', status: 'queued' });
		expect(sent()).toMatchObject({
			url: `https://api.twilio.com/2010-04-01/Accounts/${ACCOUNT}/Messages.json`,
			method: 'POST',
			headers: {
				Authorization: BASIC,
				Accept: 'application/json',
				'Content-Type': 'application/x-www-form-urlencoded'
			}
		});
		// Exactly these fields: unset options must not be sent as empty values.
		expect(sent().form).toEqual({
			To: '+15551234567',
			Body: 'Héllo & goodbye = 100% ✓ +1\nline two',
			MessagingServiceSid: 'MG_test'
		});
	});

	it('sends the schedule and the status callback URL intact', async () => {
		const { rest, sent } = setup();
		const callback =
			'https://build-os.com/api/webhooks/twilio/status?message_id=abc&user_id=u+1';

		await rest.createMessage({
			to: '+15551234567',
			body: 'Later',
			messagingServiceSid: 'MG_test',
			sendAt: '2026-12-01T15:30:00.000Z',
			scheduleType: 'fixed',
			statusCallback: callback
		});

		expect(sent().form).toEqual({
			To: '+15551234567',
			Body: 'Later',
			MessagingServiceSid: 'MG_test',
			SendAt: '2026-12-01T15:30:00.000Z',
			ScheduleType: 'fixed',
			StatusCallback: callback
		});
	});

	it('reads a message with a GET and no body', async () => {
		const { rest, sent } = setup(200, { sid: 'SM123', status: 'delivered' });

		await expect(rest.fetchMessage('SM123')).resolves.toMatchObject({ status: 'delivered' });

		expect(sent().url).toBe(
			`https://api.twilio.com/2010-04-01/Accounts/${ACCOUNT}/Messages/SM123.json`
		);
		expect(sent().method).toBe('GET');
		expect(sent().rawBody).toBeUndefined();
	});

	it('cancels a scheduled message by posting Status=canceled to it', async () => {
		const { rest, sent } = setup(200, { sid: 'SM123', status: 'canceled' });

		await rest.cancelMessage('SM123');

		expect(sent().url).toBe(
			`https://api.twilio.com/2010-04-01/Accounts/${ACCOUNT}/Messages/SM123.json`
		);
		expect(sent().method).toBe('POST');
		expect(sent().form).toEqual({ Status: 'canceled' });
	});

	it('starts and checks a phone verification on the Verify host', async () => {
		const start = setup(201, { sid: 'VE1', status: 'pending' });
		await start.rest.startVerification('VA_test', { to: '+15551234567', channel: 'sms' });
		expect(start.sent().url).toBe(
			'https://verify.twilio.com/v2/Services/VA_test/Verifications'
		);
		expect(start.sent().form).toEqual({ To: '+15551234567', Channel: 'sms' });

		const check = setup(200, { sid: 'VE1', status: 'approved' });
		await expect(
			check.rest.checkVerification('VA_test', { to: '+15551234567', code: '123456' })
		).resolves.toMatchObject({ status: 'approved' });
		expect(check.sent().url).toBe(
			'https://verify.twilio.com/v2/Services/VA_test/VerificationCheck'
		);
		expect(check.sent().form).toEqual({ To: '+15551234567', Code: '123456' });
	});

	it('gives every request a timeout', async () => {
		const { rest, fetchMock } = setup();
		await rest.fetchMessage('SM123');
		expect(fetchMock.mock.calls[0]![1]?.signal).toBeInstanceOf(AbortSignal);
	});
});

describe('TwilioRest errors', () => {
	it("carries Twilio's code, HTTP status, message and help link", async () => {
		const { rest } = setup(400, {
			code: 21211,
			message: "The 'To' number is not a valid phone number.",
			more_info: 'https://www.twilio.com/docs/errors/21211',
			status: 400
		});

		const error = await rest
			.createMessage({ to: '+1', body: 'x', messagingServiceSid: 'MG_test' })
			.catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(TwilioRestError);
		expect(error).toMatchObject({
			code: 21211,
			status: 400,
			message: "The 'To' number is not a valid phone number.",
			moreInfo: 'https://www.twilio.com/docs/errors/21211'
		});
	});

	it('reports a non-JSON or empty error body by HTTP status, with no code', async () => {
		for (const [status, body] of [
			[500, '<html>Bad gateway</html>'],
			[503, '']
		] as const) {
			const { rest } = setup(status, body);
			const error = (await rest.fetchMessage('SM123').catch((caught: unknown) => caught)) as
				| TwilioRestError
				| undefined;
			expect(error).toBeInstanceOf(TwilioRestError);
			expect(error?.status).toBe(status);
			expect(error?.code).toBeUndefined();
			expect(error?.message).toBe(`[HTTP ${status}] Failed to execute request`);
		}
	});

	it('never puts the auth token in an error', async () => {
		const { rest } = setup(401, { code: 20003, message: 'Authenticate', status: 401 });
		const error = (await rest
			.fetchMessage('SM123')
			.catch((caught: unknown) => caught)) as Error;
		const dump = JSON.stringify(error, Object.getOwnPropertyNames(error));
		expect(dump).not.toContain(TOKEN);
		expect(dump).not.toContain(BASIC);
	});

	it('refuses to be built without credentials', () => {
		expect(() => new TwilioRest({ accountSid: '', authToken: TOKEN })).toThrow(/account SID/);
		expect(() => new TwilioRest({ accountSid: ACCOUNT, authToken: '' })).toThrow(/auth token/);
	});
});
