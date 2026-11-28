// packages/twilio-service/src/twilio-rest.ts
//
// The slice of Twilio's REST API that BuildOS uses, over `fetch`. It replaces the `twilio`
// SDK, which pulled 55 packages (and ~5 MB into the largest web function) to make five
// calls. Requests are checked field-for-field against what SDK 4.23 sent
// (`twilio-rest.test.ts`).

const API_BASE = 'https://api.twilio.com/2010-04-01';
const VERIFY_BASE = 'https://verify.twilio.com/v2';
/** Same request timeout the SDK used. */
const DEFAULT_TIMEOUT_MS = 30_000;

export interface TwilioRestConfig {
	accountSid: string;
	authToken: string;
	/** Injected in tests. */
	fetch?: typeof fetch;
	timeoutMs?: number;
}

/** What BuildOS reads back from a message resource. */
export interface TwilioMessage {
	sid: string;
	status: string;
}

/**
 * A non-2xx answer from Twilio. `code`, `status` and `moreInfo` carry the same values the
 * SDK's `RestException` did, because callers branch on them (21211, 21610, 20404, ...).
 */
export class TwilioRestError extends Error {
	status: number;
	code?: number;
	moreInfo?: string;
	details?: unknown;

	constructor(status: number, body: unknown) {
		const fields = isRecord(body) ? body : null;
		super(
			typeof fields?.message === 'string'
				? fields.message
				: `[HTTP ${status}] Failed to execute request`
		);
		this.name = 'TwilioRestError';
		this.status = status;
		if (fields) {
			if (typeof fields.code === 'number') this.code = fields.code;
			if (typeof fields.more_info === 'string') this.moreInfo = fields.more_info;
			if (fields.details !== undefined) this.details = fields.details;
		}
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class TwilioRest {
	private readonly accountSid: string;
	private readonly authorization: string;
	private readonly fetchImpl: typeof fetch;
	private readonly timeoutMs: number;

	constructor(config: TwilioRestConfig) {
		if (!config.accountSid) throw new Error('Twilio account SID is required');
		if (!config.authToken) throw new Error('Twilio auth token is required');
		this.accountSid = config.accountSid;
		this.authorization = `Basic ${Buffer.from(
			`${config.accountSid}:${config.authToken}`,
			'utf-8'
		).toString('base64')}`;
		this.fetchImpl = config.fetch ?? fetch;
		this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	}

	createMessage(params: {
		to: string;
		body: string;
		messagingServiceSid: string;
		sendAt?: string;
		scheduleType?: 'fixed';
		statusCallback?: string;
	}): Promise<TwilioMessage> {
		return this.request('POST', this.messagesUrl(), {
			To: params.to,
			Body: params.body,
			MessagingServiceSid: params.messagingServiceSid,
			SendAt: params.sendAt,
			ScheduleType: params.scheduleType,
			StatusCallback: params.statusCallback
		}) as Promise<TwilioMessage>;
	}

	fetchMessage(messageSid: string): Promise<TwilioMessage> {
		return this.request('GET', this.messagesUrl(messageSid)) as Promise<TwilioMessage>;
	}

	cancelMessage(messageSid: string): Promise<TwilioMessage> {
		return this.request('POST', this.messagesUrl(messageSid), {
			Status: 'canceled'
		}) as Promise<TwilioMessage>;
	}

	startVerification(
		serviceSid: string,
		params: { to: string; channel: 'sms' }
	): Promise<{ sid: string; status: string }> {
		return this.request(
			'POST',
			`${VERIFY_BASE}/Services/${encodeURIComponent(serviceSid)}/Verifications`,
			{ To: params.to, Channel: params.channel }
		) as Promise<{ sid: string; status: string }>;
	}

	checkVerification(
		serviceSid: string,
		params: { to: string; code: string }
	): Promise<{ sid: string; status: string }> {
		return this.request(
			'POST',
			`${VERIFY_BASE}/Services/${encodeURIComponent(serviceSid)}/VerificationCheck`,
			{ To: params.to, Code: params.code }
		) as Promise<{ sid: string; status: string }>;
	}

	private messagesUrl(messageSid?: string): string {
		const collection = `${API_BASE}/Accounts/${encodeURIComponent(this.accountSid)}/Messages`;
		return messageSid
			? `${collection}/${encodeURIComponent(messageSid)}.json`
			: `${collection}.json`;
	}

	private async request(
		method: 'GET' | 'POST',
		url: string,
		form?: Record<string, string | undefined>
	): Promise<unknown> {
		const headers: Record<string, string> = {
			Authorization: this.authorization,
			Accept: 'application/json',
			'Accept-Charset': 'utf-8'
		};
		let body: string | undefined;
		if (method === 'POST') {
			const encoded = new URLSearchParams();
			for (const [key, value] of Object.entries(form ?? {})) {
				if (value !== undefined) encoded.append(key, value);
			}
			body = encoded.toString();
			headers['Content-Type'] = 'application/x-www-form-urlencoded';
		}

		const response = await this.fetchImpl(url, {
			method,
			headers,
			body,
			signal: AbortSignal.timeout(this.timeoutMs)
		});

		const text = await response.text();
		let parsed: unknown = null;
		try {
			parsed = text ? JSON.parse(text) : null;
		} catch {
			parsed = null;
		}

		if (response.status < 200 || response.status >= 300) {
			throw new TwilioRestError(response.status, parsed);
		}
		return parsed;
	}
}
