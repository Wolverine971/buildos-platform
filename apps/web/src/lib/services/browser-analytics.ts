// apps/web/src/lib/services/browser-analytics.ts
import { browser, dev } from '$app/environment';
import {
	getEffectiveTrackingPreferences,
	TRACKING_PREFERENCES_CHANGED_EVENT,
	type TrackingPreferences
} from './tracking-consent';

const META_PIXEL_ID = '1295810581888875';
const META_SCRIPT_ID = 'buildos-meta-pixel';

type PostHogModule = typeof import('./posthog');
type VisitorModule = typeof import('./visitor.service');

interface MetaPixelFunction {
	(...args: unknown[]): void;
	callMethod?: (...args: unknown[]) => void;
	queue: unknown[][];
	push: MetaPixelFunction;
	loaded: boolean;
	version: string;
	disablePushState?: boolean;
}

/**
 * Public marketing pages where a Meta PageView may fire, by SvelteKit route id. Meta records
 * the full URL, so everything else stays out: the logged-in app, published user pages,
 * invites, auth (invite links put the invite token in `/auth/register?redirect=`), and
 * `/beta/thank-you` (its URL carries an email address).
 */
const META_PAGEVIEW_ROUTE_IDS = new Set([
	'/',
	'/about',
	'/pricing',
	'/contact',
	'/beta',
	'/investors',
	'/landing-v2',
	'/road-map',
	'/help',
	'/privacy',
	'/terms'
]);
const META_PAGEVIEW_ROUTE_PREFIXES = [
	'/blogs',
	'/docs',
	'/agent-skills',
	'/skills',
	'/(public)/integrations'
];

export function isMetaPageViewRoute(routeId: string | null | undefined): boolean {
	if (!routeId) return false;
	if (META_PAGEVIEW_ROUTE_IDS.has(routeId)) return true;
	return META_PAGEVIEW_ROUTE_PREFIXES.some(
		(prefix) => routeId === prefix || routeId.startsWith(`${prefix}/`)
	);
}

type MetaWindow = Window & {
	fbq?: MetaPixelFunction;
	_fbq?: MetaPixelFunction;
};

let postHogModulePromise: Promise<PostHogModule> | null = null;
let visitorModulePromise: Promise<VisitorModule> | null = null;
let metaInitialized = false;
let metaEnabled = false;
let lastMetaPageView: string | null = null;
let currentRouteId: string | null = null;
type RecordingContext = import('./posthog').RecordingContext;
let lastRecordingContext: RecordingContext = { routeId: null, signedIn: true };

function getMetaPixel(): MetaPixelFunction {
	const metaWindow = window as MetaWindow;
	if (metaWindow.fbq) return metaWindow.fbq;

	const fbq = function (...args: unknown[]) {
		if (fbq.callMethod) {
			fbq.callMethod(...args);
			return;
		}
		fbq.queue.push(args);
	} as MetaPixelFunction;

	fbq.push = fbq;
	fbq.loaded = true;
	fbq.version = '2.0';
	fbq.queue = [];
	// fbevents.js otherwise fires its own PageView on every pushState, including in-app routes.
	fbq.disablePushState = true;
	metaWindow.fbq = fbq;
	metaWindow._fbq = fbq;
	return fbq;
}

function currentPageKey(): string {
	return `${window.location.pathname}${window.location.search}`;
}

function enableMetaPixel(): void {
	if (!browser || dev) return;

	const fbq = getMetaPixel();
	if (!metaInitialized) {
		metaInitialized = true;
		fbq('consent', 'grant');
		// No automatic events: they read page metadata such as titles and button text.
		fbq('set', 'autoConfig', false, META_PIXEL_ID);
		fbq('init', META_PIXEL_ID);

		if (!document.getElementById(META_SCRIPT_ID)) {
			const script = document.createElement('script');
			script.id = META_SCRIPT_ID;
			script.async = true;
			script.src = 'https://connect.facebook.net/en_US/fbevents.js';
			document.head.appendChild(script);
		}
	} else {
		fbq('consent', 'grant');
	}

	metaEnabled = true;
	trackMetaPageView();
}

function disableMetaPixel(): void {
	metaEnabled = false;
	lastMetaPageView = null;
	if (!browser) return;
	(window as MetaWindow).fbq?.('consent', 'revoke');
}

async function enableProductAnalytics(): Promise<void> {
	postHogModulePromise ??= import('./posthog');
	visitorModulePromise ??= import('./visitor.service');

	const [posthog, visitor] = await Promise.all([postHogModulePromise, visitorModulePromise]);
	posthog.setRecordingContext(lastRecordingContext);
	posthog.initPostHog();
	await visitor.visitorService.initialize();
}

function disableProductAnalytics(): void {
	if (postHogModulePromise) {
		void postHogModulePromise.then(({ disablePostHog }) => disablePostHog());
	}
	if (visitorModulePromise) {
		void visitorModulePromise.then(({ visitorService }) => visitorService.clearTrackingData());
	}
}

async function applyTrackingPreferences(): Promise<void> {
	const preferences = getEffectiveTrackingPreferences();

	if (preferences?.analytics) {
		await enableProductAnalytics();
	} else {
		disableProductAnalytics();
	}

	if (preferences?.marketing) {
		enableMetaPixel();
	} else {
		disableMetaPixel();
	}
}

export function initializeBrowserAnalytics(): () => void {
	if (!browser) return () => {};

	void applyTrackingPreferences();

	const handlePreferenceChange = (_event: Event) => {
		void applyTrackingPreferences();
	};
	window.addEventListener(TRACKING_PREFERENCES_CHANGED_EVENT, handlePreferenceChange);

	return () => {
		window.removeEventListener(TRACKING_PREFERENCES_CHANGED_EVENT, handlePreferenceChange);
	};
}

/**
 * Fire a Meta PageView for a public marketing route. Pass the route id on navigation; the
 * consent-time call reuses the last one.
 */
export function trackMetaPageView(routeId?: string | null): void {
	if (routeId !== undefined) currentRouteId = routeId;
	if (!browser || !metaEnabled || !isMetaPageViewRoute(currentRouteId)) return;

	const pageKey = currentPageKey();
	if (lastMetaPageView === pageKey) return;
	lastMetaPageView = pageKey;
	(window as MetaWindow).fbq?.('track', 'PageView');
}

/**
 * Tell analytics which page is showing and whether someone is signed in. Session recording
 * runs only for signed-out visitors on public pages (see `isRecordingAllowed` in posthog.ts).
 */
export function trackAnalyticsRoute(context: RecordingContext): void {
	lastRecordingContext = context;
	if (!browser || !postHogModulePromise) return;
	void postHogModulePromise.then(({ setRecordingContext }) => setRecordingContext(context));
}

/** Call before a navigation renders, so a page that can't be recorded never is. */
export function pauseRecordingBeforeNavigate(context: RecordingContext): void {
	if (!browser || !postHogModulePromise) return;
	void postHogModulePromise.then(({ pauseRecordingIfLeavingAllowed }) =>
		pauseRecordingIfLeavingAllowed(context)
	);
}

export type { TrackingPreferences };
