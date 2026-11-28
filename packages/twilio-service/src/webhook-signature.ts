// packages/twilio-service/src/webhook-signature.ts
//
// Checks that a webhook really came from Twilio: Twilio signs the URL it called plus the
// posted fields with the account's auth token (HMAC-SHA1, base64) and sends the result in
// `X-Twilio-Signature`. Same algorithm as the SDK's `validateRequest`, including its
// tolerance for the port being written or left out of the URL.
import { createHmac, timingSafeEqual } from 'node:crypto';

export type TwilioWebhookParams = Record<string, string | string[]>;

function paramText(name: string, value: string | string[]): string {
	if (Array.isArray(value)) {
		return Array.from(new Set(value))
			.sort()
			.map((item) => name + item)
			.join('');
	}
	return name + value;
}

/** The signature Twilio would send for this URL and these posted fields. */
export function expectedTwilioSignature(
	authToken: string,
	url: string,
	params: TwilioWebhookParams
): string {
	const data = Object.keys(params)
		.sort()
		.reduce((acc, key) => acc + paramText(key, params[key]!), url);
	return createHmac('sha1', authToken).update(Buffer.from(data, 'utf-8')).digest('base64');
}

function safeEqual(a: string, b: string): boolean {
	const left = Buffer.from(a);
	const right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
}

/** The URL with its scheme's standard port written out (Twilio signs either form). */
function withStandardPort(parsed: URL): string {
	if (parsed.port) return parsed.toString();
	const port = parsed.protocol === 'https:' ? ':443' : ':80';
	const credentials =
		parsed.username || parsed.password
			? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@`
			: '';
	return `${parsed.protocol}//${credentials}${parsed.hostname}${port}${parsed.pathname}${parsed.search}${parsed.hash}`;
}

function withoutPort(parsed: URL): string {
	const copy = new URL(parsed.toString());
	copy.port = '';
	return copy.toString();
}

/**
 * True when `signature` is Twilio's signature for a POST to `url` carrying `params`.
 * `url` must be the public URL Twilio called (scheme, host, path and query string).
 */
export function validateTwilioSignature(
	authToken: string,
	signature: string | null | undefined,
	url: string,
	params: TwilioWebhookParams
): boolean {
	if (!authToken || !signature) return false;

	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return false;
	}

	const matchesWithoutPort = safeEqual(
		signature,
		expectedTwilioSignature(authToken, withoutPort(parsed), params)
	);
	const matchesWithPort = safeEqual(
		signature,
		expectedTwilioSignature(authToken, withStandardPort(parsed), params)
	);
	return matchesWithoutPort || matchesWithPort;
}
