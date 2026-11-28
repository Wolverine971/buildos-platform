// apps/web/src/routes/api/webhooks/new-signup-alert/server.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	rows: new Map<string, Record<string, any>>(),
	createAdminSupabaseClient: vi.fn(),
	sendEmail: vi.fn()
}));

vi.mock('$env/static/private', () => ({
	PRIVATE_BUILDOS_WEBHOOK_SECRET: 'test-webhook-secret'
}));
vi.mock('$lib/supabase/admin', () => ({
	createAdminSupabaseClient: mocks.createAdminSupabaseClient
}));
vi.mock('$lib/services/email-service', () => ({
	EmailService: class {
		async sendEmail(input: { emailId: string }) {
			const result = await mocks.sendEmail(input);
			if (result.success) {
				const row = mocks.rows.get(input.emailId);
				if (row) mocks.rows.set(input.emailId, { ...row, status: 'sent' });
			}
			return result;
		}
	}
}));

import { POST } from './+server';

/** The `emails` claim row and the operator lookup, as the send-once helper uses them. */
function fakeSupabase() {
	class Builder {
		private filters: Array<(row: Record<string, any>) => boolean> = [];
		private updateValue: Record<string, any> | null = null;

		constructor(private readonly table: string) {}

		select() {
			return this;
		}

		insert(value: Record<string, any>) {
			if (mocks.rows.has(value.id)) {
				return Promise.resolve({
					data: null,
					error: { code: '23505', message: 'duplicate' }
				});
			}
			mocks.rows.set(value.id, { ...value });
			return Promise.resolve({ data: null, error: null });
		}

		update(value: Record<string, any>) {
			this.updateValue = value;
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		in(column: string, values: unknown[]) {
			this.filters.push((row) => values.includes(row[column]));
			return this;
		}

		lt(column: string, value: string) {
			this.filters.push((row) => typeof row[column] === 'string' && row[column] < value);
			return this;
		}

		/** An awaited update with no row asked back (marking a send as failed). */
		then(resolve: (value: { data: null; error: null }) => unknown) {
			for (const [id, row] of mocks.rows) {
				if (this.updateValue && this.filters.every((filter) => filter(row))) {
					mocks.rows.set(id, { ...row, ...this.updateValue });
				}
			}
			return Promise.resolve({ data: null, error: null }).then(resolve);
		}

		async maybeSingle() {
			if (this.table === 'users') {
				return { data: { id: 'd1000000-0000-4000-8000-000000000001' }, error: null };
			}
			const match = [...mocks.rows.entries()].find(([, row]) =>
				this.filters.every((filter) => filter(row))
			);
			if (!match) return { data: null, error: null };
			const [id, row] = match;
			if (this.updateValue) {
				const updated = { ...row, ...this.updateValue };
				mocks.rows.set(id, updated);
				return { data: { id: updated.id }, error: null };
			}
			return { data: { id: row.id, status: row.status }, error: null };
		}
	}

	return { from: vi.fn((table: string) => new Builder(table)) };
}

const USER = '7b0e1c7e-6f0a-4c1d-9d57-2f6b1f6f1a11';
const SESSION = '0c2f9c58-1c1e-4b7e-8a53-5d2f0f3f9b22';

function body(overrides: Record<string, unknown> = {}) {
	return {
		alertKey: `new_signup_turn_failed:${USER}:2026-11-25`,
		who: 'Jiseop',
		email: 'jiseop@x.test',
		signedUp: '40 min ago',
		message: 'I want to turn 3D drawing files into an assembly manual',
		reason: 'provider_stream_error',
		sessionId: SESSION,
		...overrides
	};
}

function post(payload: Record<string, unknown> = body(), options: { authorized?: boolean } = {}) {
	const request = new Request('https://build-os.com/api/webhooks/new-signup-alert', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			...(options.authorized === false ? {} : { Authorization: 'Bearer test-webhook-secret' })
		},
		body: JSON.stringify(payload)
	});
	return POST({ request, url: new URL(request.url) } as never);
}

describe('/api/webhooks/new-signup-alert', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.rows.clear();
		mocks.createAdminSupabaseClient.mockReturnValue(fakeSupabase());
		mocks.sendEmail.mockResolvedValue({ success: true, messageId: 'gmail-1' });
	});

	it('requires the private worker webhook secret', async () => {
		const response = await post(body(), { authorized: false });
		expect(response.status).toBe(401);
		expect(mocks.sendEmail).not.toHaveBeenCalled();
	});

	it('emails the founder who it was, what they sent, the chat and a way to write back', async () => {
		const response = await post();
		expect(response.status).toBe(200);
		expect(mocks.sendEmail).toHaveBeenCalledOnce();
		const sent = mocks.sendEmail.mock.calls[0]![0];
		expect(sent).toMatchObject({
			to: 'dj@build-os.com',
			subject: '[BuildOS] Jiseop got no reply in chat (signed up 40 min ago)',
			trackingEnabled: false
		});
		expect(sent.body).toContain(
			'Jiseop (jiseop@x.test) signed up 40 min ago and sent a chat message that ended without a reply (provider_stream_error).'
		);
		expect(sent.body).toContain('I want to turn 3D drawing files into an assembly manual');
		expect(sent.body).toContain(
			`https://build-os.com/admin/chat/sessions?chat_session_id=${SESSION}`
		);
		expect(sent.html).toContain(
			`href="https://build-os.com/admin/chat/sessions?chat_session_id=${SESSION}"`
		);
		expect(sent.html).toContain('href="mailto:jiseop@x.test?subject=Your%20BuildOS%20message"');
	});

	it('sends once per person per day, however often the worker asks', async () => {
		await post();
		const again = await post(body({ message: 'second try' }));
		expect(again.status).toBe(200);
		expect((await again.json()).data.skipped).toBe('already_sent');
		expect(mocks.sendEmail).toHaveBeenCalledOnce();

		// The next day is a new alert.
		await post(body({ alertKey: `new_signup_turn_failed:${USER}:2026-11-26` }));
		expect(mocks.sendEmail).toHaveBeenCalledTimes(2);
	});

	it('lets a failed send be retried', async () => {
		mocks.sendEmail.mockResolvedValueOnce({ success: false, error: 'smtp down' });
		expect((await post()).status).toBe(500);
		expect((await post()).status).toBe(200);
		expect(mocks.sendEmail).toHaveBeenCalledTimes(2);
	});

	it("shows the person's message as text, never as markup", async () => {
		await post(
			body({
				who: 'A <b>',
				message: '<img src=x onerror=alert(1)> & "plans"'
			})
		);
		const { html } = mocks.sendEmail.mock.calls[0]![0];
		expect(html).not.toContain('<img');
		expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;plans&quot;');
		expect(html).toContain('A &lt;b&gt; got no reply in chat');
	});

	it('still sends when the message or the address was not recorded', async () => {
		await post(body({ message: null, email: null }));
		const sent = mocks.sendEmail.mock.calls[0]![0];
		expect(sent.body).toContain('Their message was not recorded.');
		expect(sent.html).not.toContain('mailto:');
	});

	it('rejects a body that is not a new-signup alert', async () => {
		const response = await post(body({ alertKey: 'agentic_chat_scale_threshold:1' }));
		expect(response.status).toBe(422);
		expect(mocks.sendEmail).not.toHaveBeenCalled();
	});
});
