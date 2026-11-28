// packages/twilio-service/src/webhook-signature.test.ts
import { describe, expect, it } from 'vitest';
import { expectedTwilioSignature, validateTwilioSignature } from './webhook-signature';

// Expected values are fixed strings, not computed by the code under test. The first is the
// worked example in Twilio's webhook-security documentation; the rest were produced by
// twilio SDK 4.23 (`getExpectedTwilioSignature`) before the SDK was removed.
const TOKEN = 'test-auth-token';
const STATUS_URL = 'https://build-os.com/api/webhooks/twilio/status?message_id=m1&user_id=u1';
const STATUS_PARAMS = {
	MessageSid: 'SM0123456789abcdef',
	MessageStatus: 'delivered',
	To: '+15551234567',
	ErrorCode: ''
};
const SIGNED_WITHOUT_PORT = 'DZPSWSWUKwokpUKfs84bNKBSf+I=';
const SIGNED_WITH_PORT = 'xycoN8/73STBVlJhWE7bFWR4dec=';

describe('expectedTwilioSignature', () => {
	it("reproduces the example in Twilio's documentation", () => {
		expect(
			expectedTwilioSignature('12345', 'https://mycompany.com/myapp.php?foo=1&bar=2', {
				CallSid: 'CA1234567890ABCDE',
				Caller: '+12349013030',
				Digits: '1234',
				From: '+12349013030',
				To: '+18005551212'
			})
		).toBe('0/KCTR6DLpKmkAf8muzZqo1nDgQ=');
	});

	it('signs repeated fields as their unique values in sorted order', () => {
		expect(
			expectedTwilioSignature(TOKEN, 'https://build-os.com/hook', {
				Multi: ['b', 'a', 'b'],
				Z: '1'
			})
		).toBe('jXOEaZM+5z4YSiNhxDMbytIbVhQ=');
	});
});

describe('validateTwilioSignature', () => {
	it('accepts a status callback signed for the URL as written', () => {
		expect(validateTwilioSignature(TOKEN, SIGNED_WITHOUT_PORT, STATUS_URL, STATUS_PARAMS)).toBe(
			true
		);
	});

	it('accepts a signature made over the URL with the standard port written out', () => {
		expect(validateTwilioSignature(TOKEN, SIGNED_WITH_PORT, STATUS_URL, STATUS_PARAMS)).toBe(
			true
		);
	});

	it('accepts the port-less signature when the URL it is given carries the port', () => {
		expect(
			validateTwilioSignature(
				TOKEN,
				SIGNED_WITHOUT_PORT,
				STATUS_URL.replace('build-os.com', 'build-os.com:443'),
				STATUS_PARAMS
			)
		).toBe(true);
	});

	it('rejects a changed field, an added field, and a changed query string', () => {
		expect(
			validateTwilioSignature(TOKEN, SIGNED_WITHOUT_PORT, STATUS_URL, {
				...STATUS_PARAMS,
				MessageStatus: 'failed'
			})
		).toBe(false);
		expect(
			validateTwilioSignature(TOKEN, SIGNED_WITHOUT_PORT, STATUS_URL, {
				...STATUS_PARAMS,
				Extra: '1'
			})
		).toBe(false);
		expect(
			validateTwilioSignature(
				TOKEN,
				SIGNED_WITHOUT_PORT,
				STATUS_URL.replace('user_id=u1', 'user_id=u2'),
				STATUS_PARAMS
			)
		).toBe(false);
	});

	it('rejects another host, another auth token, and a truncated signature', () => {
		expect(
			validateTwilioSignature(
				TOKEN,
				SIGNED_WITHOUT_PORT,
				STATUS_URL.replace('build-os.com', 'evil.example'),
				STATUS_PARAMS
			)
		).toBe(false);
		expect(
			validateTwilioSignature('other-token', SIGNED_WITHOUT_PORT, STATUS_URL, STATUS_PARAMS)
		).toBe(false);
		expect(
			validateTwilioSignature(
				TOKEN,
				SIGNED_WITHOUT_PORT.slice(0, -2),
				STATUS_URL,
				STATUS_PARAMS
			)
		).toBe(false);
	});

	it('fails closed on a missing signature, an empty auth token, or an unparseable URL', () => {
		expect(validateTwilioSignature(TOKEN, '', STATUS_URL, STATUS_PARAMS)).toBe(false);
		expect(validateTwilioSignature(TOKEN, null, STATUS_URL, STATUS_PARAMS)).toBe(false);
		expect(validateTwilioSignature('', SIGNED_WITHOUT_PORT, STATUS_URL, STATUS_PARAMS)).toBe(
			false
		);
		expect(validateTwilioSignature(TOKEN, SIGNED_WITHOUT_PORT, 'not a url', {})).toBe(false);
	});
});
