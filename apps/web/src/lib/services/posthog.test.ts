// apps/web/src/lib/services/posthog.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
	const init = vi.fn();
	const optInCapturing = vi.fn();
	const capture = vi.fn();
	const startSessionRecording = vi.fn();
	const stopSessionRecording = vi.fn();
	return {
		startSessionRecording,
		stopSessionRecording,
		hasAnalyticsConsent: vi.fn(),
		hasRecordingConsent: vi.fn(() => false),
		init,
		optInCapturing,
		capture,
		posthog: {
			init,
			opt_in_capturing: optInCapturing,
			capture,
			startSessionRecording,
			stopSessionRecording,
			sessionRecordingStarted: () => false
		}
	};
});

vi.mock('$app/environment', () => ({ browser: true, dev: false }));
vi.mock('$env/static/public', () => ({
	PUBLIC_POSTHOG_HOST: 'https://us.i.posthog.com',
	PUBLIC_POSTHOG_KEY: 'phc_test_project_token'
}));
vi.mock('./tracking-consent', () => ({
	hasAnalyticsConsent: mocks.hasAnalyticsConsent,
	hasRecordingConsent: mocks.hasRecordingConsent
}));
vi.mock('posthog-js', () => ({ default: mocks.posthog }));
vi.mock('posthog-js/dist/posthog-recorder', () => ({}));

type DispatchedReceipt = {
	type: string;
	detail: unknown;
};

describe('PostHog browser capture receipts', () => {
	let dispatched: DispatchedReceipt[];

	beforeEach(() => {
		vi.resetModules();
		mocks.hasAnalyticsConsent.mockReset().mockReturnValue(true);
		mocks.init.mockReset();
		mocks.optInCapturing.mockReset();
		mocks.capture.mockReset().mockReturnValue({
			uuid: '019f0000-0000-7000-8000-000000000001',
			event: 'agentic_chat_admission_completed',
			properties: {}
		});
		dispatched = [];

		vi.stubGlobal('window', {
			dispatchEvent: vi.fn((event: DispatchedReceipt) => {
				dispatched.push(event);
				return true;
			})
		});
		vi.stubGlobal(
			'CustomEvent',
			class<T> {
				type: string;
				detail: T;

				constructor(type: string, init: { detail: T }) {
					this.type = type;
					this.detail = init.detail;
				}
			}
		);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('reports consent-disabled capture without loading the SDK', async () => {
		mocks.hasAnalyticsConsent.mockReturnValue(false);
		const { captureEvent } = await import('./posthog');

		const receipt = await captureEvent(
			'agentic_chat_admission_completed',
			{ response_ok: true },
			{ delivery: 'immediate_fetch' }
		);

		expect(receipt).toEqual({
			event: 'agentic_chat_admission_completed',
			status: 'skipped',
			delivery: 'immediate_fetch',
			reason: 'analytics_consent_disabled'
		});
		expect(mocks.init).not.toHaveBeenCalled();
		expect(mocks.capture).not.toHaveBeenCalled();
		expect(dispatched).toEqual([
			{
				type: 'buildos:posthog-capture-receipt',
				detail: receipt
			}
		]);
	});

	it('bypasses batching with a nonblocking immediate fetch and reports SDK acceptance', async () => {
		const { captureEvent } = await import('./posthog');
		const properties = { response_ok: true, worker_admission_ms: 144 };

		const receipt = await captureEvent('agentic_chat_admission_completed', properties, {
			delivery: 'immediate_fetch'
		});

		expect(mocks.init).toHaveBeenCalledWith(
			'phc_test_project_token',
			expect.objectContaining({
				api_host: 'https://us.i.posthog.com',
				opt_out_capturing_by_default: true,
				respect_dnt: true
			})
		);
		expect(mocks.optInCapturing).toHaveBeenCalledWith({ captureEventName: false });
		expect(mocks.capture).toHaveBeenCalledWith('agentic_chat_admission_completed', properties, {
			transport: 'fetch',
			send_instantly: true
		});
		expect(receipt).toEqual({
			event: 'agentic_chat_admission_completed',
			status: 'accepted',
			delivery: 'immediate_fetch',
			reason: null
		});
		expect(dispatched).toEqual([
			{
				type: 'buildos:posthog-capture-receipt',
				detail: receipt
			}
		]);
		expect(JSON.stringify(dispatched)).not.toContain('worker_admission_ms');
		expect(JSON.stringify(dispatched)).not.toContain('response_ok');
	});

	it('reports initialization failure without rejecting the product call', async () => {
		mocks.init.mockImplementationOnce(() => {
			throw new Error('synthetic initialization failure');
		});
		const { captureEvent } = await import('./posthog');

		await expect(
			captureEvent('agentic_chat_admission_completed', undefined, {
				delivery: 'immediate_fetch'
			})
		).resolves.toMatchObject({
			status: 'skipped',
			reason: 'initialization_unavailable'
		});
		expect(mocks.capture).not.toHaveBeenCalled();
		expect(dispatched[0]?.detail).toMatchObject({
			status: 'skipped',
			reason: 'initialization_unavailable'
		});
	});

	it('distinguishes SDK rejection from a successful acceptance', async () => {
		mocks.capture.mockReturnValue(undefined);
		const { captureEvent } = await import('./posthog');

		const receipt = await captureEvent('agentic_chat_admission_completed', undefined, {
			delivery: 'immediate_fetch'
		});

		expect(receipt).toMatchObject({
			status: 'dropped',
			reason: 'sdk_rejected'
		});
		expect(dispatched[0]?.detail).toEqual(receipt);
	});

	it('contains capture exceptions and emits an error receipt', async () => {
		mocks.capture.mockImplementation(() => {
			throw new Error('synthetic capture failure');
		});
		const { captureEvent } = await import('./posthog');

		await expect(
			captureEvent('agentic_chat_admission_completed', undefined, {
				delivery: 'immediate_fetch'
			})
		).resolves.toMatchObject({
			status: 'error',
			reason: 'capture_exception'
		});
		expect(dispatched[0]?.detail).toMatchObject({
			status: 'error',
			reason: 'capture_exception'
		});
	});

	it('does not publish DOM receipts for non-allowlisted event names', async () => {
		const { captureEvent } = await import('./posthog');

		await expect(captureEvent('project_created')).resolves.toBeNull();
		expect(mocks.capture).toHaveBeenCalledWith('project_created', undefined, undefined);
		expect(dispatched).toEqual([]);
	});
});

describe('PostHog before_send privacy filter', () => {
	beforeEach(() => {
		vi.resetModules();
		mocks.hasAnalyticsConsent.mockReset().mockReturnValue(true);
		mocks.init.mockReset();
		mocks.optInCapturing.mockReset();
		mocks.capture.mockReset().mockReturnValue({ uuid: 'x', event: 'e', properties: {} });
		vi.stubGlobal('window', { dispatchEvent: vi.fn(() => true) });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('is installed as before_send on init', async () => {
		const { captureEvent, scrubPostHogEvent } = await import('./posthog');
		await captureEvent('project_created');

		expect(mocks.init).toHaveBeenCalledWith(
			'phc_test_project_token',
			expect.objectContaining({ before_send: scrubPostHogEvent })
		);
	});

	it('drops the page title and strips query strings and hashes from URL properties', async () => {
		const { scrubPostHogEvent } = await import('./posthog');

		const scrubbed = scrubPostHogEvent({
			uuid: '019f0000-0000-7000-8000-000000000002',
			event: '$pageview',
			properties: {
				title: 'Launch plan | Acme rebrand | BuildOS',
				$current_url: 'https://build-os.com/history?search=x#item-4',
				$pathname: '/history',
				$referrer: 'https://www.google.com/search?q=acme+rebrand',
				$session_entry_url:
					'https://build-os.com/beta/thank-you?email=person%40example.com',
				$initial_referrer: '$direct',
				$host: 'build-os.com',
				token: 'phc_test_project_token'
			},
			$set: { $current_url: 'https://build-os.com/projects/p1?tab=docs' },
			$set_once: {
				$initial_current_url: 'https://build-os.com/invites/abc?ref=mail',
				referrer: 'https://news.example.com/post?id=7',
				landing_page: '/pricing',
				utm_source: 'newsletter'
			}
		});

		expect(scrubbed?.properties).toEqual({
			$current_url: 'https://build-os.com/history',
			$pathname: '/history',
			$referrer: 'https://www.google.com/search',
			$session_entry_url: 'https://build-os.com/beta/thank-you',
			$initial_referrer: '$direct',
			$host: 'build-os.com',
			token: 'phc_test_project_token'
		});
		expect(scrubbed?.$set).toEqual({ $current_url: 'https://build-os.com/projects/p1' });
		expect(scrubbed?.$set_once).toEqual({
			$initial_current_url: 'https://build-os.com/invites/abc',
			referrer: 'https://news.example.com/post',
			landing_page: '/pricing',
			utm_source: 'newsletter'
		});
		expect(JSON.stringify(scrubbed)).not.toMatch(/search=x|acme|person|Launch plan/i);
	});

	it('masks share-link tokens in URL and path properties', async () => {
		const { scrubPostHogEvent } = await import('./posthog');
		const token = 'Ab3dEf6hIj9lMn2pQr5tUv';
		const scrubbed = scrubPostHogEvent({
			uuid: '019f0000-0000-7000-8000-000000000003',
			event: '$pageview',
			properties: {
				$current_url: `https://build-os.com/share/${token}?utm_source=x`,
				$pathname: `/share/${token}`,
				$prev_pageview_pathname: `/share/${token}`,
				$referrer: `https://build-os.com/share/${token}`,
				share_id: 'a1b2c3d4e5f6',
				$host: 'build-os.com'
			},
			$set_once: {
				landing_page: `/share/${token}`,
				$initial_current_url: `https://build-os.com/share/${token}/`
			}
		});
		expect(scrubbed?.properties).toEqual({
			$current_url: 'https://build-os.com/share/[token]',
			$pathname: '/share/[token]',
			$prev_pageview_pathname: '/share/[token]',
			$referrer: 'https://build-os.com/share/[token]',
			share_id: 'a1b2c3d4e5f6',
			$host: 'build-os.com'
		});
		expect(scrubbed?.$set_once).toEqual({
			landing_page: '/share/[token]',
			$initial_current_url: 'https://build-os.com/share/[token]/'
		});
		expect(JSON.stringify(scrubbed)).not.toContain(token);
	});

	it('passes a dropped event through', async () => {
		const { scrubPostHogEvent } = await import('./posthog');
		expect(scrubPostHogEvent(null)).toBeNull();
	});

	it('strips query strings and share tokens from recorded page URLs', async () => {
		const { scrubPostHogEvent } = await import('./posthog');
		const token = 'Ab3dEf6hIj9lMn2pQr5tUv';
		const scrubbed = scrubPostHogEvent({
			uuid: '019f0000-0000-7000-8000-000000000004',
			event: '$snapshot',
			properties: {
				$snapshot_data: [
					{
						type: 4,
						data: {
							href: `https://build-os.com/auth/register?redirect=/share/${token}`,
							width: 1440,
							height: 900
						},
						timestamp: 1
					},
					{ type: 3, data: { source: 2 }, timestamp: 2 }
				]
			}
		});
		expect(scrubbed?.properties.$snapshot_data).toEqual([
			{
				type: 4,
				data: { href: 'https://build-os.com/auth/register', width: 1440, height: 900 },
				timestamp: 1
			},
			{ type: 3, data: { source: 2 }, timestamp: 2 }
		]);
		expect(JSON.stringify(scrubbed)).not.toContain(token);
	});
});

describe('PostHog session recording privacy', () => {
	it('records only signed-out visitors on public pages', async () => {
		const { isRecordingAllowed } = await import('./posthog');
		const out = (routeId: string | null, search = '') =>
			isRecordingAllowed({ routeId, signedIn: false, search });

		expect(out('/')).toBe(true);
		expect(out('/pricing')).toBe(true);
		expect(out('/blogs/[slug]')).toBe(true);
		expect(out('/auth/register')).toBe(true);
		expect(isRecordingAllowed({ routeId: '/', signedIn: true })).toBe(false);
		expect(out(null)).toBe(false);
		expect(out('/projects/[id]')).toBe(false);
		expect(out('/today')).toBe(false);
		expect(out('/join/[token]')).toBe(false);
		expect(out('/(public)/share/[token]')).toBe(false);
		expect(out('/admin/users')).toBe(false);
		expect(out('/blogsx')).toBe(false);
		// An invite's sign-up link carries the invite token in `redirect`.
		expect(out('/auth/register', '?redirect=%2Fjoin%2Fabc')).toBe(false);
		expect(out('/auth/register', '?utm_source=x')).toBe(true);
	});

	it('drops network entries and scrubs the recorded page address', async () => {
		const { maskRecordedNetworkRequest } = await import('./posthog');
		const token = 'Ab3dEf6hIj9lMn2pQr5tUvWx_yZ01234';
		expect(
			maskRecordedNetworkRequest({ name: `https://build-os.com/join/${token}?ref=mail#x` })
		).toEqual({ name: 'https://build-os.com/join/[token]' });
		expect(
			maskRecordedNetworkRequest({
				name: 'https://build-os.com/api/onto/tasks',
				initiatorType: 'fetch',
				responseBody: '{"title":"Private"}'
			} as { name: string })
		).toBeNull();
	});

	it('masks join-link tokens in page view URLs', async () => {
		const { scrubPostHogEvent } = await import('./posthog');
		const token = 'Ab3dEf6hIj9lMn2pQr5tUvWx_yZ01234';
		const scrubbed = scrubPostHogEvent({
			uuid: '019f0000-0000-7000-8000-000000000005',
			event: '$pageview',
			properties: {
				$current_url: `https://build-os.com/join/${token}`,
				$pathname: `/join/${token}`
			}
		});
		expect(scrubbed?.properties).toEqual({
			$current_url: 'https://build-os.com/join/[token]',
			$pathname: '/join/[token]'
		});
	});

	it('masks shared-document link tokens in page view URLs and never records those pages', async () => {
		const { isRecordingAllowed, scrubPostHogEvent } = await import('./posthog');
		const token = 'Ab3dEf6hIj9lMn2pQr5tUvWx_yZ01234';
		const scrubbed = scrubPostHogEvent({
			uuid: '019f0000-0000-7000-8000-000000000006',
			event: '$pageview',
			properties: {
				$current_url: `https://build-os.com/d/${token}?from=mail`,
				$pathname: `/d/${token}`,
				$prev_pageview_pathname: `/d/${token}/pages`
			}
		});
		expect(scrubbed?.properties).toEqual({
			$current_url: 'https://build-os.com/d/[token]',
			$pathname: '/d/[token]',
			$prev_pageview_pathname: '/d/[token]/pages'
		});
		expect(isRecordingAllowed({ routeId: '/(public)/d/[token]', signedIn: false })).toBe(false);
		// Ordinary short paths are left alone.
		expect(
			scrubPostHogEvent({
				uuid: '019f0000-0000-7000-8000-000000000007',
				event: '$pageview',
				properties: { $pathname: '/d/short' }
			})?.properties
		).toEqual({ $pathname: '/d/short' });
	});

	describe('start and stop', () => {
		beforeEach(() => {
			vi.resetModules();
			mocks.hasAnalyticsConsent.mockReset().mockReturnValue(true);
			mocks.hasRecordingConsent.mockReset().mockReturnValue(true);
			mocks.init.mockReset();
			mocks.startSessionRecording.mockReset();
			mocks.stopSessionRecording.mockReset();
			mocks.capture.mockReset().mockReturnValue({ uuid: 'x', event: 'e', properties: {} });
			vi.stubGlobal('window', { dispatchEvent: vi.fn(() => true) });
		});

		afterEach(() => {
			mocks.hasRecordingConsent.mockReset().mockReturnValue(false);
			vi.unstubAllGlobals();
		});

		const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

		it('starts on a public page with consent and stops for app pages, sign-in, and withdrawn consent', async () => {
			const posthog = await import('./posthog');
			await posthog.captureEvent('project_created');

			posthog.setRecordingContext({ routeId: '/', signedIn: false });
			await settle();
			expect(mocks.startSessionRecording).toHaveBeenCalledTimes(1);

			mocks.stopSessionRecording.mockClear();
			posthog.setRecordingContext({ routeId: '/projects/[id]', signedIn: false });
			await settle();
			expect(mocks.stopSessionRecording).toHaveBeenCalled();

			mocks.stopSessionRecording.mockClear();
			posthog.setRecordingContext({ routeId: '/', signedIn: true });
			await settle();
			expect(mocks.stopSessionRecording).toHaveBeenCalled();

			mocks.stopSessionRecording.mockClear();
			mocks.hasRecordingConsent.mockReturnValue(false);
			posthog.setRecordingContext({ routeId: '/', signedIn: false });
			await settle();
			// Stops even though the SDK hasn't reported a running recording yet.
			expect(mocks.stopSessionRecording).toHaveBeenCalled();
			expect(mocks.startSessionRecording).toHaveBeenCalledTimes(1);
		});

		it('stops before navigating to a page that is not recorded, and never starts there', async () => {
			const posthog = await import('./posthog');
			await posthog.captureEvent('project_created');
			posthog.setRecordingContext({ routeId: '/', signedIn: false });
			await settle();
			mocks.startSessionRecording.mockClear();

			posthog.pauseRecordingIfLeavingAllowed({
				routeId: '/invites/[token]',
				signedIn: false
			});
			expect(mocks.stopSessionRecording).toHaveBeenCalled();
			posthog.pauseRecordingIfLeavingAllowed({ routeId: '/pricing', signedIn: false });
			await settle();
			expect(mocks.startSessionRecording).not.toHaveBeenCalled();
		});

		it('installs input masking, drops network entries, and keeps console logs out', async () => {
			const { captureEvent, maskRecordedNetworkRequest } = await import('./posthog');
			await captureEvent('project_created');
			expect(mocks.init).toHaveBeenCalledWith(
				'phc_test_project_token',
				expect.objectContaining({
					disable_session_recording: true,
					enable_recording_console_log: false,
					session_recording: expect.objectContaining({
						maskAllInputs: true,
						maskCapturedNetworkRequestFn: maskRecordedNetworkRequest
					})
				})
			);
		});
	});
});
