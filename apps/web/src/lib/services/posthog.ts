// apps/web/src/lib/services/posthog.ts
// Client-side PostHog wrapper. Every export is a safe no-op when PostHog is not
// configured (no PUBLIC_POSTHOG_KEY) or when running on the server, so callers
// never need to guard. See docs/marketing/growth/posthog-analytics-workflow.md.
import { browser, dev } from '$app/environment';
import { PUBLIC_POSTHOG_HOST, PUBLIC_POSTHOG_KEY } from '$env/static/public';
import type { CaptureResult } from 'posthog-js';
import { hasAnalyticsConsent, hasRecordingConsent } from './tracking-consent';
import {
	AGENTIC_CHAT_ADMISSION_COMPLETED_EVENT,
	isPostHogCaptureReceiptEvent,
	POSTHOG_CAPTURE_RECEIPT_DOM_EVENT,
	type PostHogCaptureDelivery,
	type PostHogCaptureReceipt,
	type PostHogCaptureReceiptReason,
	type PostHogCaptureReceiptStatus
} from './posthog-capture-receipt';

const FIRST_TOUCH_STORAGE_KEY = 'buildos_first_touch';
const FUNNEL_EVENTS = new Set([
	'signup',
	'onboarding_started',
	'onboarding_completed',
	'brain_dump_created',
	'project_created',
	'brief_generated',
	'brief_viewed',
	'task_completed',
	// Activation first-run funnel (tasker/26 WP-4)
	'intent_selected',
	'first_capture_started',
	'first_capture_submitted',
	'first_capture_skipped',
	'first_structure_generated',
	'first_project_created',
	'first_project_reviewed',
	'first_project_opened',
	// Return-loop / visible-memory funnel (activation plan Phase 2)
	'project_opened',
	'memory_snapshot_shown',
	'start_here_opened',
	'memory_update_started'
]);
const CAPTURE_HEALTH_EVENTS = new Set([...FUNNEL_EVENTS, AGENTIC_CHAT_ADMISSION_COMPLETED_EVENT]);

export type CaptureEventOptions = {
	delivery?: PostHogCaptureDelivery;
};

export interface FirstTouchAttribution {
	utm_source: string | null;
	utm_medium: string | null;
	utm_campaign: string | null;
	referrer: string | null;
	landing_page: string | null;
	captured_at: string;
}

let initialized = false;
let initPromise: Promise<any | null> | null = null;
let posthogClient: any = null;
// Off until the first navigation reports a page that can be recorded.
let recordingRouteAllowed = false;
let recorderLoadPromise: Promise<boolean> | null = null;
let pendingIdentify: {
	userId: string;
	properties?: Record<string, unknown>;
} | null = null;

function logHealth(
	status: 'captured' | 'skipped' | 'error',
	event: string,
	details?: Record<string, unknown>
): void {
	if (!CAPTURE_HEALTH_EVENTS.has(event)) return;
	console.info('[posthog-health]', {
		runtime: 'web-client',
		status,
		event,
		...details
	});
}

function isConfigured(): boolean {
	if (!browser || !PUBLIC_POSTHOG_KEY) return false;
	// Dev captures are opt-in so localhost sessions don't pollute production data
	if (dev && import.meta.env.VITE_POSTHOG_CAPTURE_DEV !== 'true') return false;
	return true;
}

function isEnabled(): boolean {
	return isConfigured() && hasAnalyticsConsent();
}

function captureBlockedReason(): Exclude<
	PostHogCaptureReceiptReason,
	'initialization_unavailable' | 'sdk_rejected' | 'capture_exception' | null
> | null {
	if (!isConfigured()) return 'not_configured';
	if (!hasAnalyticsConsent()) return 'analytics_consent_disabled';
	return null;
}

function completeCaptureReceipt(input: {
	event: string;
	status: PostHogCaptureReceiptStatus;
	delivery: PostHogCaptureDelivery;
	reason: PostHogCaptureReceiptReason;
}): PostHogCaptureReceipt | null {
	if (input.status === 'accepted') {
		logHealth('captured', input.event, { delivery: input.delivery });
	} else if (input.status === 'skipped') {
		logHealth('skipped', input.event, {
			delivery: input.delivery,
			reason: input.reason
		});
	} else {
		logHealth('error', input.event, {
			delivery: input.delivery,
			reason: input.reason
		});
	}

	if (!isPostHogCaptureReceiptEvent(input.event)) return null;
	const receipt: PostHogCaptureReceipt = {
		event: input.event,
		status: input.status,
		delivery: input.delivery,
		reason: input.reason
	};

	if (browser && typeof window !== 'undefined') {
		try {
			window.dispatchEvent(
				new CustomEvent<PostHogCaptureReceipt>(POSTHOG_CAPTURE_RECEIPT_DOM_EVENT, {
					detail: receipt
				})
			);
		} catch {
			// The receipt is diagnostic-only and must never affect product behavior.
		}
	}

	return receipt;
}

function applyPendingIdentify(): void {
	if (!posthogClient || !pendingIdentify) return;

	const { userId, properties } = pendingIdentify;
	pendingIdentify = null;
	const firstTouch = getFirstTouchAttribution();
	posthogClient.identify(userId, properties, firstTouch ? { ...firstTouch } : undefined);
}

type EventProperties = CaptureResult['properties'];

/** `$current_url`, `$referrer`, `$session_entry_url`, `$initial_referrer`, first-touch `referrer`, ... */
function isUrlProperty(key: string): boolean {
	const name = key.toLowerCase();
	return name.endsWith('url') || name.endsWith('referrer') || name.endsWith('href');
}

/** Keep origin + pathname; drop the query string and hash (search text, tokens, emails). */
function stripQueryAndHash(value: unknown): unknown {
	if (typeof value !== 'string') return value;
	try {
		const url = new URL(value);
		return `${url.origin}${url.pathname}`;
	} catch {
		// Relative paths and sentinels such as `$direct`.
		return value.split(/[?#]/, 1)[0];
	}
}

/** `$pathname`, `$prev_pageview_pathname`, first-touch `landing_page`, ... */
function isPathProperty(key: string): boolean {
	const name = key.toLowerCase();
	return name.endsWith('pathname') || name === 'landing_page';
}

// `/share/<token>` (read a chat), `/join/<token>` (join a project) and `/d/<token>` (read a
// shared document) links are bearer credentials: anyone holding one gets in.
const SHARE_TOKEN_PATH = /\/share\/[A-Za-z0-9]{16,}(?=$|[/?#])/g;
const JOIN_TOKEN_PATH = /\/join\/[A-Za-z0-9_-]{16,}(?=$|[/?#])/g;
const DOCUMENT_TOKEN_PATH = /\/d\/[A-Za-z0-9_-]{16,}(?=$|[/?#])/g;

function maskShareTokens(value: unknown): unknown {
	return typeof value === 'string'
		? value
				.replace(SHARE_TOKEN_PATH, '/share/[token]')
				.replace(JOIN_TOKEN_PATH, '/join/[token]')
				.replace(DOCUMENT_TOKEN_PATH, '/d/[token]')
		: value;
}

function scrubProperties(properties: EventProperties | undefined): EventProperties | undefined {
	if (!properties) return properties;
	const scrubbed: EventProperties = {};
	for (const [key, value] of Object.entries(properties)) {
		// posthog-js adds `title: document.title` to every $pageview; BuildOS titles carry
		// project, task, and document names.
		if (key === 'title') continue;
		scrubbed[key] = isUrlProperty(key)
			? maskShareTokens(stripQueryAndHash(value))
			: isPathProperty(key)
				? maskShareTokens(value)
				: value;
	}
	return scrubbed;
}

/**
 * PostHog `before_send`: runs on every browser event, including $pageview, $pageleave, and
 * $identify. Removes the page title and cuts query strings and hashes from URL properties,
 * keeping the pathname, and masks share-link tokens in URLs and paths.
 */
export function scrubPostHogEvent(event: CaptureResult | null): CaptureResult | null {
	if (!event) return event;
	const properties = scrubProperties(event.properties) ?? {};
	if (event.event === '$snapshot') scrubSnapshotUrls(properties);
	return {
		...event,
		properties,
		...(event.$set ? { $set: scrubProperties(event.$set) } : {}),
		...(event.$set_once ? { $set_once: scrubProperties(event.$set_once) } : {})
	};
}

// rrweb event type 4 ("Meta") carries the page's full href. Same rule as other URLs:
// keep origin + path, drop query and hash, mask share tokens.
const RRWEB_META_EVENT = 4;

function scrubSnapshotUrls(properties: Record<string, unknown>): void {
	const data = properties.$snapshot_data;
	if (!Array.isArray(data)) return;
	properties.$snapshot_data = data.map((entry) => {
		if (!entry || typeof entry !== 'object') return entry;
		const rrwebEvent = entry as { type?: unknown; data?: unknown };
		if (rrwebEvent.type !== RRWEB_META_EVENT) return entry;
		if (!rrwebEvent.data || typeof rrwebEvent.data !== 'object') return entry;
		const meta = rrwebEvent.data as Record<string, unknown>;
		if (typeof meta.href !== 'string') return entry;
		return {
			...rrwebEvent,
			data: { ...meta, href: maskShareTokens(stripQueryAndHash(meta.href)) }
		};
	});
}

/**
 * Session recordings cover only signed-out visitors on public pages: the marketing site,
 * blog and docs, and sign-in / sign-up. A recording keeps attribute values (tooltips, labels,
 * links, image addresses) that masking cannot hide, so pages that can show a person's own
 * data are never recorded.
 */
const RECORDABLE_ROUTE_IDS = new Set([
	'/',
	'/about',
	'/pricing',
	'/contact',
	'/beta',
	'/investors',
	'/road-map',
	'/help',
	'/privacy',
	'/terms',
	'/auth/login',
	'/auth/register'
]);
const RECORDABLE_ROUTE_PREFIXES = [
	'/blogs',
	'/docs',
	'/agent-skills',
	'/skills',
	'/(public)/integrations'
];

export type RecordingContext = {
	routeId: string | null | undefined;
	signedIn: boolean;
	/** The page's query string; sign-in pages that carry a `redirect` (invite links) are skipped. */
	search?: string;
};

export function isRecordingAllowed({ routeId, signedIn, search = '' }: RecordingContext): boolean {
	if (signedIn || !routeId) return false;
	const listed =
		RECORDABLE_ROUTE_IDS.has(routeId) ||
		RECORDABLE_ROUTE_PREFIXES.some(
			(prefix) => routeId === prefix || routeId.startsWith(`${prefix}/`)
		);
	if (!listed) return false;
	// An invite sends people to sign-up with `?redirect=/join/<token>`, and the page repeats
	// that redirect in its links.
	if (routeId.startsWith('/auth/') && new URLSearchParams(search).has('redirect')) return false;
	return true;
}

/**
 * Network entries never go into a recording. The same hook also masks the page address
 * PostHog stores with each recording (called with only `{ name }`): scrub that like any URL.
 */
export function maskRecordedNetworkRequest<T extends { name?: string }>(entry: T): T | null {
	const keys = Object.keys(entry);
	if (keys.length === 1 && keys[0] === 'name' && typeof entry.name === 'string') {
		return { ...entry, name: maskShareTokens(stripQueryAndHash(entry.name)) as string };
	}
	return null;
}

function loadRecorder(): Promise<boolean> {
	// `disable_external_dependency_loading` stops PostHog from fetching its recorder from a
	// CDN, so ship the bundled one. It is only downloaded for visitors who allowed recordings.
	recorderLoadPromise ??= import('posthog-js/dist/posthog-recorder')
		.then(() => true)
		.catch((error) => {
			recorderLoadPromise = null;
			console.error('[posthog] failed to load the session recorder:', error);
			return false;
		});
	return recorderLoadPromise;
}

/**
 * Start or stop the session recording to match the visitor's consent ("Accept all" or the
 * Session recordings choice) and the current route.
 */
export async function syncSessionRecording(): Promise<void> {
	if (!initialized || !posthogClient) return;
	const shouldRecord = isEnabled() && hasRecordingConsent() && recordingRouteAllowed;

	if (!shouldRecord) {
		// Always stop, not only when already running: a start that is still waiting for
		// PostHog's settings would otherwise begin recording when they arrive.
		posthogClient.stopSessionRecording?.();
		return;
	}

	if (!(await loadRecorder())) return;
	// Re-check: consent or route may have changed while the recorder downloaded.
	if (!isEnabled() || !hasRecordingConsent() || !recordingRouteAllowed) return;
	if (!posthogClient.sessionRecordingStarted?.()) posthogClient.startSessionRecording();
}

export function setRecordingContext(context: RecordingContext): void {
	recordingRouteAllowed = isRecordingAllowed(context);
	void syncSessionRecording();
}

/** Before a navigation renders: stop if the next page can't be recorded. Never starts. */
export function pauseRecordingIfLeavingAllowed(context: RecordingContext): void {
	if (isRecordingAllowed(context)) return;
	recordingRouteAllowed = false;
	if (initialized && posthogClient) posthogClient.stopSessionRecording?.();
}

function ensurePostHogInitialized(): Promise<any | null> {
	if (initialized && posthogClient) return Promise.resolve(posthogClient);
	if (!isEnabled()) return Promise.resolve(null);

	if (!initPromise) {
		initPromise = import('posthog-js')
			.then(({ default: posthog }) => {
				posthogClient = posthog;

				if (!initialized) {
					posthog.init(PUBLIC_POSTHOG_KEY, {
						api_host: PUBLIC_POSTHOG_HOST || 'https://us.i.posthog.com',
						capture_pageview: 'history_change',
						person_profiles: 'identified_only',
						capture_pageleave: true,
						autocapture: false,
						disable_session_recording: true,
						disable_surveys: true,
						disable_product_tours: true,
						advanced_disable_feature_flags: true,
						disable_external_dependency_loading: true,
						capture_performance: false,
						capture_dead_clicks: false,
						// Recording stays off until syncSessionRecording() starts it for visitors
						// who allowed it. Console logs could carry user data, so they stay out.
						enable_recording_console_log: false,
						session_recording: {
							maskAllInputs: true,
							maskCapturedNetworkRequestFn: maskRecordedNetworkRequest
						},
						persistence: 'localStorage',
						opt_out_capturing_by_default: true,
						opt_out_persistence_by_default: true,
						respect_dnt: true,
						before_send: scrubPostHogEvent
					});
					posthog.opt_in_capturing({ captureEventName: false });
					initialized = true;
				}

				applyPendingIdentify();
				void syncSessionRecording();
				return posthogClient;
			})
			.catch((error) => {
				initPromise = null;
				posthogClient = null;
				initialized = false;
				console.error('[posthog] failed to initialize:', error);
				return null;
			});
	}

	return initPromise;
}

/**
 * Initialize PostHog after analytics consent. Also stores first-touch
 * attribution so acquisition context can be attached on registration.
 */
export function initPostHog(): void {
	if (!isEnabled()) return;
	captureFirstTouchAttribution();

	if (initialized && posthogClient) {
		posthogClient.opt_in_capturing({ captureEventName: false });
		applyPendingIdentify();
		void syncSessionRecording();
		return;
	}

	if (initPromise) return;

	const start = () => {
		void ensurePostHogInitialized();
	};

	if (browser && 'requestIdleCallback' in window) {
		window.requestIdleCallback(start, { timeout: 3000 });
	} else {
		setTimeout(start, 0);
	}
}

/**
 * Tie events to the logged-in user. First-touch attribution is attached with
 * $set_once so it never overwrites the original acquisition source.
 */
export function identifyUser(userId: string, properties?: Record<string, unknown>): void {
	if (!isConfigured()) return;
	pendingIdentify = { userId, properties };
	if (!isEnabled()) return;

	if (initialized && posthogClient) {
		posthogClient.opt_in_capturing({ captureEventName: false });
		applyPendingIdentify();
		return;
	}

	void ensurePostHogInitialized();
}

/** Call on logout so the next login isn't merged into the previous identity. */
export function resetPostHogUser(): void {
	pendingIdentify = null;
	if (!initialized || !posthogClient) return;
	posthogClient.reset();
	if (hasAnalyticsConsent()) {
		posthogClient.opt_in_capturing({ captureEventName: false });
	}
}

export function disablePostHog(): void {
	pendingIdentify = null;
	if (initialized && posthogClient) {
		posthogClient.stopSessionRecording?.();
		posthogClient.opt_out_capturing();
	}

	if (!browser) return;
	try {
		localStorage.removeItem(FIRST_TOUCH_STORAGE_KEY);
	} catch {
		// Storage cleanup is best-effort when the browser blocks localStorage.
	}
}

export async function captureEvent(
	event: string,
	properties?: Record<string, unknown>,
	options: CaptureEventOptions = {}
): Promise<PostHogCaptureReceipt | null> {
	const delivery = options.delivery ?? 'batched';
	const blockedReason = captureBlockedReason();
	if (blockedReason) {
		return completeCaptureReceipt({
			event,
			status: 'skipped',
			delivery,
			reason: blockedReason
		});
	}

	const client = await ensurePostHogInitialized();
	if (!client || !initialized) {
		return completeCaptureReceipt({
			event,
			status: 'skipped',
			delivery,
			reason: 'initialization_unavailable'
		});
	}

	try {
		const result = client.capture(
			event,
			properties,
			delivery === 'immediate_fetch'
				? { transport: 'fetch', send_instantly: true }
				: undefined
		);
		return completeCaptureReceipt({
			event,
			status: result ? 'accepted' : 'dropped',
			delivery,
			reason: result ? null : 'sdk_rejected'
		});
	} catch (error) {
		console.error(`[posthog] failed to capture ${event}:`, error);
		return completeCaptureReceipt({
			event,
			status: 'error',
			delivery,
			reason: 'capture_exception'
		});
	}
}

/**
 * First-touch UTM/referrer capture. Stored once in localStorage and never
 * overwritten; later attached to identify() and the register request so
 * acquisition source is durable in both PostHog and the users table.
 */
function captureFirstTouchAttribution(): void {
	try {
		if (localStorage.getItem(FIRST_TOUCH_STORAGE_KEY)) return;

		const params = new URLSearchParams(window.location.search);
		const referrer = document.referrer || null;
		const externalReferrer =
			referrer && !referrer.startsWith(window.location.origin) ? referrer : null;
		const utmSource = params.get('utm_source');

		// Nothing worth recording on a clean direct visit
		if (!utmSource && !externalReferrer) return;

		const attribution: FirstTouchAttribution = {
			utm_source: utmSource,
			utm_medium: params.get('utm_medium'),
			utm_campaign: params.get('utm_campaign'),
			referrer: externalReferrer,
			landing_page: window.location.pathname,
			captured_at: new Date().toISOString()
		};
		localStorage.setItem(FIRST_TOUCH_STORAGE_KEY, JSON.stringify(attribution));
	} catch {
		// localStorage unavailable (private mode etc.) — attribution is best-effort
	}
}

export function getFirstTouchAttribution(): FirstTouchAttribution | null {
	if (!browser || !hasAnalyticsConsent()) return null;
	try {
		const raw = localStorage.getItem(FIRST_TOUCH_STORAGE_KEY);
		return raw ? (JSON.parse(raw) as FirstTouchAttribution) : null;
	} catch {
		return null;
	}
}
