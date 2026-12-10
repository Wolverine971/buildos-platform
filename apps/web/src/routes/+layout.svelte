<!-- apps/web/src/routes/+layout.svelte -->
<script lang="ts">
	import { invitePagePath } from '$lib/constants/brand';
	import { APP_HOME_PATH } from '$lib/config/app-home';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import '../app.css';
	import '$lib/styles/pwa.css';
	// Loaded at boot so list fade-ins skip only what the first paint already showed.
	import '$lib/attachments/stagger-in';
	import { ModeWatcher } from 'mode-watcher';
	import { setContext, onMount, onDestroy, untrack } from 'svelte';
	import { page } from '$app/state';
	import { browser } from '$app/environment';
	import { syncBrowserTimezone } from '$lib/utils/browser-timezone-sync';
	import {
		goto,
		onNavigate,
		afterNavigate,
		beforeNavigate,
		invalidate,
		invalidateAll
	} from '$app/navigation';
	import { invalidateKeepingState } from '$lib/utils/invalidate-keeping-state';
	import { navigationStore } from '$lib/stores/navigation.store';
	import Navigation from '$lib/components/layout/Navigation.svelte';
	import AgentSessionHost from '$lib/components/live-work/AgentSessionHost.svelte';
	import {
		setReaderChatContext,
		type ReaderChatContext
	} from '$lib/components/layout/reader-chat-context';
	import { clearOnboardingDrafts, onboardingStorageKey } from '$lib/utils/onboarding-state';
	import { consumeOneTimeUrlParams } from '$lib/utils/one-time-url-params';
	import Footer from '$lib/components/layout/Footer.svelte';
	import IOSSplashScreens from '$lib/components/layout/IOSSplashScreens.svelte';
	import {
		DEFAULT_ORGANIZATION_ID,
		DEFAULT_ORGANIZATION_LOGO_IMAGE,
		DEFAULT_ORGANIZATION_SOCIAL_PROFILES,
		DEFAULT_WEBSITE_ID,
		SITE_DESCRIPTION,
		SITE_NAME,
		SITE_URL
	} from '$lib/constants/seo';
	import { serializeJsonLd } from '$lib/utils/json-ld';
	import { initializePWAEnhancements, setupInstallPrompt } from '$lib/utils/pwa-enhancements';
	import { clearLaunchSnapshot, registerAppServiceWorker } from '$lib/utils/pwa-launch';
	import type { LayoutData } from './$types';
	// Static import: TrialBanner must be in the SSR pass to prevent layout shift
	import TrialBannerStatic from '$lib/components/trial/TrialBanner.svelte';
	import TrackingPreferences from '$lib/components/privacy/TrackingPreferences.svelte';
	import {
		initializeBrowserAnalytics,
		pauseRecordingBeforeNavigate,
		trackAnalyticsRoute,
		trackMetaPageView
	} from '$lib/services/browser-analytics';
	import { identifyUser, resetPostHogUser } from '$lib/services/posthog';
	import {
		TRACKING_PREFERENCES_CHANGED_EVENT,
		type TrackingPreferences as TrackingPreferenceState
	} from '$lib/services/tracking-consent';
	import type { Snippet } from 'svelte';
	import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
	import { LOGOUT_REDIRECT_STORAGE_KEY } from '$lib/utils/auth';
	import { reportClientError } from '$lib/utils/client-error-reporting';
	import { clearedPile } from '$lib/stores/inbox-cleared-pile.svelte';
	import {
		researchDock,
		researchWasRecentlyLive
	} from '$lib/components/knowledge/research-dock-flag.svelte';
	import { registerFindPalette, requestFind } from '$lib/components/workspace/find-bridge';

	// FIXED: Convert to $props() for Svelte 5 runes mode compatibility
	let { data, children }: { data: LayoutData; children?: Snippet } = $props();
	const initialData = untrack(() => data);
	const readerChatContext: ReaderChatContext = $state({});
	setReaderChatContext(readerChatContext);

	// Pre-load components that are commonly used - wrapped in $state for reactivity
	let OnboardingModal = $state<any>(undefined);
	let ToastContainer = $state<any>(undefined);
	let toastService = $state<any>(undefined);
	let PaymentWarning = $state<any>(undefined);
	let NotificationStackManager = $state<any>(undefined);
	// The AI Inbox "Cleared" pile loads with the first answer and outlives the inbox modal.
	let ClearedPile = $state<
		typeof import('$lib/components/inbox/InboxClearedPile.svelte').default | null
	>(null);

	$effect(() => {
		if (ClearedPile || !clearedPile.entries.length) return;
		void import('$lib/components/inbox/InboxClearedPile.svelte').then(
			(module) => (ClearedPile = module.default)
		);
	});

	// Knowledge research follows you (tasker 160): the tray + "found N new details" ping load
	// only once research starts in this tab, or after a reload while research was running.
	let ResearchDock = $state<
		typeof import('$lib/components/knowledge/KnowledgeResearchDock.svelte').default | null
	>(null);
	onMount(() => {
		if (researchWasRecentlyLive()) researchDock.wanted = true;
	});
	$effect(() => {
		if (ResearchDock || !researchDock.wanted || !data.user) return;
		void import('$lib/components/knowledge/KnowledgeResearchDock.svelte').then(
			(module) => (ResearchDock = module.default)
		);
	});

	// ⌘K anywhere (tasker 159): Workspace search in a window, loaded on first use. On
	// /projects, ⌘K focuses that page's own search box instead.
	let FindPalette = $state<
		typeof import('$lib/components/workspace/FindPalette.svelte').default | null
	>(null);
	let findOpen = $state(false);

	async function openFindPalette() {
		if (!FindPalette)
			FindPalette = (await import('$lib/components/workspace/FindPalette.svelte')).default;
		findOpen = true;
	}

	function handleFindShortcut(event: KeyboardEvent) {
		if (!data.user || findOpen || event.defaultPrevented) return;
		if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
		if (event.key.toLowerCase() !== 'k') return;
		// Editors keep their own ⌘K (insert link).
		const target = event.target as HTMLElement | null;
		if (target?.isContentEditable || target?.closest?.('.cm-editor')) return;
		event.preventDefault();
		requestFind();
	}

	onMount(() => registerFindPalette(() => void openFindPalette()));

	// Onboarding state — reactive to data changes, not just route changes
	let forceOnboardingActive = $state(false);

	// Simplified state management - wrapped in $state for reactivity
	let navigationElement = $state<HTMLElement | null>(null);

	// FIXED: Store cleanup functions to prevent memory leaks
	let pwaCleanup = $state<(() => void) | void>(undefined);
	let installPromptCleanup = $state<(() => void) | void>(undefined);

	const initialSupabase = initialData.supabase;
	// Use the Supabase client from +layout.ts (avoids duplicate clients and auth listeners).
	// Context is set once, so it stays empty when the first page loaded signed out and the user
	// signed in later: components read it via getSupabaseContext() ($lib/supabase/context).
	let supabase = $state<any>(initialSupabase);
	if (initialSupabase) {
		setContext('supabase', initialSupabase);
	}

	// PERFORMANCE: Reactive data with memoization - converted to $derived runes
	let user = $derived(data.user);
	let completedOnboarding = $derived(data.completedOnboarding);

	// PostHog identify — once per user id; reset on sign-out merges are handled
	// in handleAuthSignedOut.
	let posthogIdentifiedUserId: string | null = null;
	function syncPostHogUser(currentUser: typeof user): void {
		if (currentUser?.id && currentUser.id !== posthogIdentifiedUserId) {
			posthogIdentifiedUserId = currentUser.id;
			// The user id is enough to join server-side events; never send the email address.
			identifyUser(currentUser.id, {
				completed_onboarding: untrack(() => completedOnboarding)
			});
		}
	}

	$effect(() => {
		syncPostHogUser(user);
	});

	// Signed-in devices get the service worker that opens the installed app instantly
	// (saved Today screen or Brain Bolt instead of a black screen). Waits for an idle
	// moment so it never competes with the first render.
	$effect(() => {
		if (!user?.id) return;
		const schedule = window.requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 2000));
		schedule(() => void registerAppServiceWorker());
	});
	let hasConnectedAgents = $derived(Boolean(data.hasConnectedAgents));
	let emailSuggestionsEnabled = $derived(Boolean(data.emailSuggestionsEnabled));
	type BillingContext = {
		subscription: any | null;
		trialStatus: any | null;
		paymentWarnings: any[];
		isReadOnly: boolean;
		consumptionGate: {
			billing_state: string;
			billing_tier: string;
			is_frozen: boolean;
			project_count: number;
			lifetime_credits_used: number;
			trigger_reason: string | null;
		} | null;
		loading: boolean;
	};

	const createBillingContextPlaceholder = (loading: boolean): BillingContext => ({
		subscription: null,
		trialStatus: null,
		paymentWarnings: [],
		isReadOnly: false,
		consumptionGate: null,
		loading
	});

	const clampProgress = (value: number | null | undefined) => {
		const numeric = typeof value === 'number' && Number.isFinite(value) ? value : 0;
		return Math.max(0, Math.min(100, numeric));
	};

	const isPromiseLike = <T,>(value: unknown): value is Promise<T> =>
		typeof value === 'object' &&
		value !== null &&
		typeof (value as Promise<T>).then === 'function';

	let billingContext = $state<BillingContext>(
		createBillingContextPlaceholder(Boolean(initialData.user && initialData.stripeEnabled))
	);
	let onboardingProgress = $state(
		typeof initialData.onboardingProgress === 'number'
			? clampProgress(initialData.onboardingProgress)
			: initialData.completedOnboarding
				? 100
				: 0
	);
	let trialStatus = $derived(billingContext.trialStatus);
	let paymentWarnings = $derived(billingContext.paymentWarnings);
	let consumptionGate = $derived(billingContext.consumptionGate);
	let billingLoading = $derived(billingContext.loading);
	let isConsumptionFrozen = $derived(Boolean(consumptionGate?.is_frozen));

	let onboardingResolveToken = 0;
	let billingResolveToken = 0;

	$effect(() => {
		const source = data.onboardingProgress;
		const token = ++onboardingResolveToken;
		const fallback = completedOnboarding ? 100 : 0;

		if (isPromiseLike<number>(source)) {
			untrack(() => {
				onboardingProgress = fallback;
			});

			source
				.then((value) => {
					if (token !== onboardingResolveToken) return;
					untrack(() => {
						onboardingProgress = completedOnboarding ? 100 : clampProgress(value ?? 0);
					});
				})
				.catch((error) => {
					console.error('Deferred onboarding progress failed:', error);
					if (token !== onboardingResolveToken) return;
					untrack(() => {
						onboardingProgress = fallback;
					});
				});
		} else {
			untrack(() => {
				onboardingProgress = typeof source === 'number' ? clampProgress(source) : fallback;
			});
		}
	});

	$effect(() => {
		const source = data.billingContext;
		const token = ++billingResolveToken;

		if (!user || !data.stripeEnabled) {
			untrack(() => {
				billingContext = createBillingContextPlaceholder(false);
			});
			return;
		}

		if (isPromiseLike<BillingContext>(source)) {
			untrack(() => {
				billingContext = {
					...billingContext,
					loading: true
				};
			});

			source
				.then((payload) => {
					if (token !== billingResolveToken) return;
					untrack(() => {
						billingContext = {
							subscription: payload?.subscription ?? null,
							trialStatus: payload?.trialStatus ?? null,
							paymentWarnings: payload?.paymentWarnings ?? [],
							isReadOnly: Boolean(payload?.isReadOnly),
							consumptionGate: payload?.consumptionGate ?? null,
							loading: false
						};
					});
				})
				.catch((error) => {
					console.error('Deferred billing context failed:', error);
					if (token !== billingResolveToken) return;
					untrack(() => {
						billingContext = createBillingContextPlaceholder(false);
					});
				});
		} else {
			untrack(() => {
				billingContext = source
					? {
							subscription: source.subscription ?? null,
							trialStatus: source.trialStatus ?? null,
							paymentWarnings: source.paymentWarnings ?? [],
							isReadOnly: Boolean(source.isReadOnly),
							consumptionGate: source.consumptionGate ?? null,
							loading: Boolean(source.loading)
						}
					: createBillingContextPlaceholder(Boolean(user && data.stripeEnabled));
			});
		}
	});

	// Consume ?onboarding=true (set after signup) into reactive state
	consumeOneTimeUrlParams((url) => {
		if (url.searchParams.get('onboarding') !== 'true') return [];
		forceOnboardingActive = true;
		return ['onboarding'];
	});

	// Onboarding state — fully reactive to user/data changes (not route-gated)
	let pathname = $derived(page.url.pathname);
	let isAdminRoute = $derived(pathname === '/admin' || pathname.startsWith('/admin/'));
	// Auth screens bring their own focused chrome. Derived from the route (not set in an
	// effect) so the server render already omits the app header/footer — no flash on load.
	let isAuthRoute = $derived((page.route?.id ?? '').startsWith('/auth'));
	// Builder pages (/@handle and /@handle/<project>) are link-in-bio pages with their own
	// small header.
	let isBuilderPageRoute = $derived(
		page.route?.id === '/(public)/[handle=at_handle]' ||
			page.route?.id === '/(public)/[handle=at_handle]/[project]'
	);
	// Opened inside the BuildOS iPhone app: the native app provides navigation.
	let appMode = $derived(Boolean(data.appMode));
	let showNavigation = $derived(!isAuthRoute && !isBuilderPageRoute && !appMode);
	let showFooter = $derived(!isAuthRoute && !isAdminRoute && !isBuilderPageRoute && !appMode);
	// App pages are a sheet (bg-background) lying on the bench; admin and auth bring their own.
	let isSheetRoute = $derived(!isAdminRoute && !isAuthRoute && !isBuilderPageRoute);
	let mainContentClasses = $derived(
		isAdminRoute
			? 'relative flex flex-1 w-full min-h-0'
			: isAuthRoute || isBuilderPageRoute
				? 'relative flex flex-1 w-full flex-col'
				: 'app-sheet relative mx-auto my-2 sm:my-4 flex-1 w-full sm:w-[calc(100%-2rem)] max-w-7xl bg-background sm:rounded-xl'
	);
	let needsOnboarding = $derived(Boolean(user && !completedOnboarding));
	let showOnboardingModal = $derived.by(() => {
		if (!needsOnboarding) return false;
		// Home is the app at the bare address (only reached here when signed in).
		const isHome = page?.url?.pathname === APP_HOME_PATH;
		if (!isHome) return false;
		return forceOnboardingActive || (onboardingProgress < 25 && !checkModalDismissed());
	});

	// PERFORMANCE: Load authenticated resources with better caching
	let resourcesLoadPromise = $state<Promise<void> | undefined>(undefined);
	let resourcesLoaded = $state(false);
	let notificationResourcesLoadPromise = $state<Promise<void> | undefined>(undefined);
	let notificationResourcesLoaded = $state(false);
	let authSyncInProgress = $state(false);
	let authSubscriptionCleanup = $state<(() => void) | null>(null);
	let notificationBridgeCleanup = $state<(() => void) | null>(null);
	let agentRunsRealtimeService = $state<any>(null);
	let agentRunsRealtimeLoadPromise: Promise<any> | undefined;

	// Track previous auth state to prevent unnecessary reloads on visibility change.
	// When tab becomes visible, Supabase may emit SIGNED_IN even if user was already signed in.
	// Initialize from SSR user data so SIGNED_IN after INITIAL_SESSION(null) is recognized
	// as the same user and skipped — preventing two redundant __data.json re-fetches.
	let previousAuthUserId = $state<string | null>(initialData.user?.id ?? null);

	$effect(() => {
		const nextSupabase = data.supabase;
		if (nextSupabase && nextSupabase !== untrack(() => supabase)) {
			untrack(() => {
				supabase = nextSupabase;
			});
		}
	});

	$effect(() => {
		setupAuthSubscription();
	});

	// Convert to $effect - load resources when user becomes available
	$effect(() => {
		if (user && !resourcesLoaded && !resourcesLoadPromise) {
			// Use untrack to prevent state update from re-triggering this effect
			untrack(() => {
				resourcesLoadPromise = loadAuthenticatedResources();
			});
		}
	});

	$effect(() => {
		if (user && !notificationResourcesLoaded && !notificationResourcesLoadPromise) {
			untrack(() => {
				notificationResourcesLoadPromise = scheduleAuthenticatedBackgroundResources();
			});
		}
	});

	$effect(() => {
		if (user && supabase && notificationResourcesLoaded) {
			initAgentRunsRealtime();
		}
	});

	function setupAuthSubscription() {
		if (!browser || !supabase || authSubscriptionCleanup) return;

		const {
			data: { subscription }
		} = supabase.auth.onAuthStateChange(
			async (event: AuthChangeEvent, session: Session | null) => {
				try {
					await handleAuthStateChange(event, session);
				} catch (error) {
					console.error('Auth state change listener error:', error);
				}
			}
		);

		authSubscriptionCleanup = () => subscription.unsubscribe();
	}

	async function loadAuthenticatedResources(): Promise<void> {
		if (resourcesLoaded) return;

		const resourceUserId = user?.id;
		if (!browser || !resourceUserId) return;

		try {
			// Load all authenticated resources in parallel with timeout
			const timeoutPromise = new Promise((_, reject) =>
				setTimeout(() => reject(new Error('Resource loading timeout')), 10000)
			);

			const loadPromise = Promise.all([
				import('$lib/stores/toast.store'),
				import('$lib/components/onboarding/OnboardingModal.svelte'),
				import('$lib/components/ui/ToastContainer.svelte'),
				import('$lib/components/notifications/PaymentWarning.svelte')
			]);

			const [
				toastServiceModule,
				onboardingModalModule,
				toastContainerModule,
				paymentWarningModule
			] = (await Promise.race([loadPromise, timeoutPromise])) as any;

			if (user?.id !== resourceUserId) return;

			toastService = toastServiceModule.toastService;
			OnboardingModal = onboardingModalModule.default;
			ToastContainer = toastContainerModule.default;
			PaymentWarning = paymentWarningModule.default;

			// Use untrack for state updates to prevent triggering effects
			untrack(() => {
				resourcesLoaded = true;
				resourcesLoadPromise = undefined;
			});
		} catch (error) {
			console.error('Failed to load authenticated resources:', error);
			// Use untrack to allow retry without triggering effects immediately
			untrack(() => {
				resourcesLoadPromise = undefined;
			});
		}
	}

	function scheduleAuthenticatedBackgroundResources(): Promise<void> {
		if (!browser) return Promise.resolve();

		return new Promise((resolve) => {
			const start = () => {
				void loadAuthenticatedBackgroundResources().finally(resolve);
			};

			if ('requestIdleCallback' in window) {
				window.requestIdleCallback(start, { timeout: 2500 });
			} else {
				setTimeout(start, 750);
			}
		});
	}

	async function loadAuthenticatedBackgroundResources(): Promise<void> {
		if (notificationResourcesLoaded) return;

		const resourceUserId = user?.id;
		if (!browser || !resourceUserId) return;

		try {
			const [
				notificationStackModule,
				calendarAnalysisBridgeModule,
				projectSynthesisBridgeModule,
				timeBlockBridgeModule,
				agentRunBridgeModule,
				chatSessionBridgeModule,
				dailyBriefBridgeModule,
				gmailReconnectAttentionBridgeModule,
				timeBlocksStoreModule,
				agentRunsRealtimeModule
			] = await Promise.all([
				import('$lib/components/notifications/NotificationStackManager.svelte'),
				import('$lib/services/calendar-analysis-notification.bridge'),
				import('$lib/services/project-synthesis-notification.bridge'),
				import('$lib/services/time-block-notification.bridge'),
				import('$lib/services/agent-run-notification.bridge'),
				import('$lib/services/chat-session-notification.bridge'),
				import('$lib/services/daily-brief-notification.bridge'),
				import('$lib/services/gmail-reconnect-attention.bridge'),
				import('$lib/stores/timeBlocksStore'),
				import('$lib/services/agentRunsRealtime.service')
			]);

			if (user?.id !== resourceUserId) return;

			NotificationStackManager = notificationStackModule.default;
			agentRunsRealtimeService = agentRunsRealtimeModule.AgentRunsRealtimeService;

			initNotificationBridges(
				{
					calendarAnalysisBridgeModule,
					projectSynthesisBridgeModule,
					timeBlockBridgeModule,
					agentRunBridgeModule,
					chatSessionBridgeModule,
					dailyBriefBridgeModule,
					gmailReconnectAttentionBridgeModule,
					timeBlocksStoreModule
				},
				resourceUserId
			);

			untrack(() => {
				notificationResourcesLoaded = true;
			});

			initAgentRunsRealtime();
		} catch (error) {
			console.error('Failed to load authenticated background resources:', error);
		} finally {
			untrack(() => {
				notificationResourcesLoadPromise = undefined;
			});
		}
	}

	function initNotificationBridges(
		modules: {
			calendarAnalysisBridgeModule: any;
			projectSynthesisBridgeModule: any;
			timeBlockBridgeModule: any;
			agentRunBridgeModule: any;
			chatSessionBridgeModule: any;
			dailyBriefBridgeModule: any;
			gmailReconnectAttentionBridgeModule: any;
			timeBlocksStoreModule: any;
		},
		resourceUserId: string
	) {
		if (notificationBridgeCleanup) return;

		modules.calendarAnalysisBridgeModule.initCalendarAnalysisNotificationBridge();
		modules.projectSynthesisBridgeModule.initProjectSynthesisNotificationBridge();
		modules.timeBlockBridgeModule.initTimeBlockNotificationBridge();
		modules.agentRunBridgeModule.initAgentRunNotificationBridge();
		modules.chatSessionBridgeModule.initChatSessionNotificationBridge();
		modules.dailyBriefBridgeModule.initDailyBriefNotificationBridge();
		modules.gmailReconnectAttentionBridgeModule.initGmailReconnectAttentionBridge(
			supabase,
			resourceUserId
		);

		notificationBridgeCleanup = () => {
			modules.timeBlockBridgeModule.destroyTimeBlockNotificationBridge();
			modules.timeBlocksStoreModule.timeBlocksStore.destroy?.();
			modules.calendarAnalysisBridgeModule.cleanupCalendarAnalysisNotificationBridge();
			modules.projectSynthesisBridgeModule.cleanupProjectSynthesisNotificationBridge();
			modules.agentRunBridgeModule.destroyAgentRunNotificationBridge();
			modules.chatSessionBridgeModule.destroyChatSessionNotificationBridge();
			modules.dailyBriefBridgeModule.destroyDailyBriefNotificationBridge();
			modules.gmailReconnectAttentionBridgeModule.destroyGmailReconnectAttentionBridge();
		};
	}

	function cleanupNotificationBridges() {
		const cleanup = notificationBridgeCleanup;
		notificationBridgeCleanup = null;
		NotificationStackManager = undefined;

		if (!cleanup) return;

		try {
			cleanup();
		} catch (error) {
			console.error('Failed to clean up notification bridges:', error);
		}
	}

	async function getAgentRunsRealtimeService() {
		if (agentRunsRealtimeService) return agentRunsRealtimeService;

		if (!agentRunsRealtimeLoadPromise) {
			agentRunsRealtimeLoadPromise = import('$lib/services/agentRunsRealtime.service')
				.then((module) => {
					agentRunsRealtimeService = module.AgentRunsRealtimeService;
					return agentRunsRealtimeService;
				})
				.catch((error) => {
					agentRunsRealtimeLoadPromise = undefined;
					console.error('Failed to load agent realtime service:', error);
					return null;
				});
		}

		return agentRunsRealtimeLoadPromise;
	}

	// Passive global listener for background Agent Runs → Run Stack cards.
	// Idempotent for the same user; safe to call from multiple entry points.
	function initAgentRunsRealtime() {
		if (!browser || !supabase) return;
		const uid = user?.id;
		if (!uid) return;
		void getAgentRunsRealtimeService().then((service) => {
			if (!service || user?.id !== uid) return;
			void service.initialize(uid, supabase);
		});
	}

	function cleanupAgentRunsRealtime() {
		if (!agentRunsRealtimeService) return;
		void agentRunsRealtimeService.cleanup();
	}

	function resetResourceLoaders() {
		resourcesLoadPromise = undefined;
		resourcesLoaded = false;
		notificationResourcesLoadPromise = undefined;
		notificationResourcesLoaded = false;
		cleanupNotificationBridges();
		cleanupAgentRunsRealtime();
	}

	function consumeLogoutRedirect(): string | null {
		if (!browser) return null;
		try {
			const target = sessionStorage.getItem(LOGOUT_REDIRECT_STORAGE_KEY);
			if (target) {
				sessionStorage.removeItem(LOGOUT_REDIRECT_STORAGE_KEY);
				return target;
			}
		} catch (error) {
			console.warn('Unable to read logout redirect target', error);
		}
		return null;
	}

	/**
	 * Synchronize auth state with SvelteKit's data loading system.
	 *
	 * @param invalidateData - If true, invalidates all page data (triggers load function re-runs).
	 *                         Set to false for session restores/token refreshes to avoid unnecessary reloads.
	 */
	async function synchronizeAuthState(invalidateData: boolean = true) {
		if (!browser || authSyncInProgress) return;

		authSyncInProgress = true;

		try {
			// Guard against calling invalidate when page context is not available
			if (page) {
				if (invalidateData) {
					// invalidateAll() covers all dependencies including
					// 'supabase:auth' and 'app:auth', so a single call suffices.
					// Previously the specific invalidations fired first, causing
					// a separate __data.json fetch before invalidateAll fired another.
					await invalidateAll();
				} else {
					// Token refresh / session restore — only re-run auth-specific loaders
					await invalidate('supabase:auth');
					await invalidate('app:auth');
				}
			}
		} catch (error) {
			console.error('Failed to synchronize auth state:', error);
		} finally {
			authSyncInProgress = false;
		}
	}

	/**
	 * Handle user sign-in events.
	 * Only triggers full data reload if the user actually changed (new sign-in)
	 * AND the current page data doesn't already reflect the signed-in user.
	 * Skips data reload for session restores after tab visibility change.
	 */
	async function handleAuthSignedIn(currentUserId: string | null) {
		const isNewSignIn = previousAuthUserId !== currentUserId;
		previousAuthUserId = currentUserId;

		// On initial page load, INITIAL_SESSION already set previousAuthUserId,
		// so SIGNED_IN fires with isNewSignIn=false. The SSR data is already correct —
		// skip invalidation and resource resets to prevent a visible page flicker.
		if (!isNewSignIn) return;

		// After login, goto('/dashboard', { invalidateAll: true }) already loaded fresh data
		// including the user. When SIGNED_IN fires afterward (browser client detecting
		// new cookies), data.user already matches — skip the redundant invalidation
		// and resource reset to avoid flashing/conflicts with the completed navigation.
		if (currentUserId && data.user?.id === currentUserId) return;

		resetResourceLoaders();

		// Full invalidation for actual auth state changes
		// (user signed in for the first time or switched accounts)
		await synchronizeAuthState(true);
	}

	async function handleAuthSignedOut() {
		// Clear tracked auth state
		previousAuthUserId = null;

		resetPostHogUser();
		posthogIdentifiedUserId = null;

		resetResourceLoaders();
		forceOnboardingActive = false;
		// Toasts can hold the previous account's content (a paused "document updated" toast
		// with its diff expanded), and the container stays mounted on the login screen.
		toastService?.clear();

		if (!browser) return;

		// Sign-outs that skip logout() (another tab, session expiry) must also drop the
		// saved Today screen the installed app opens with.
		void clearLaunchSnapshot();

		// An explicit sign-out goes straight to its destination in one navigation. Invalidating
		// first would re-run the current page's load, and a protected page answers that with its
		// own login redirect (e.g. /auth/login?redirect=%2Ftoday), hijacking the destination.
		const logoutTarget = consumeLogoutRedirect();
		if (logoutTarget) {
			await goto(logoutTarget, { replaceState: true, invalidateAll: true });
			return;
		}

		// Session ended elsewhere (another tab, expiry): refresh data so protected pages send the
		// user to sign in with a way back, then leave any remaining app page.
		await synchronizeAuthState(true);
		if (!(page.route?.id ?? '').startsWith('/auth')) {
			await goto('/auth/login', { replaceState: true });
		}
	}

	/**
	 * Handle Supabase auth state change events.
	 *
	 * Key insight: When tab becomes visible after being hidden, Supabase may emit SIGNED_IN
	 * even if the user was already signed in (session restore/token refresh).
	 * We track the previous user ID to distinguish actual sign-ins from session restores.
	 */
	async function handleAuthStateChange(event: AuthChangeEvent | 'USER_DELETED', session: any) {
		const currentUserId = session?.user?.id ?? null;

		switch (event) {
			case 'INITIAL_SESSION':
				// Initialize tracking on first load without triggering invalidation.
				// Only update if we get a real user ID, or if we have no SSR user data.
				// Supabase may fire INITIAL_SESSION with null before _recoverAndRefresh
				// resolves — we must not overwrite the SSR-initialized value.
				if (currentUserId || !previousAuthUserId) {
					previousAuthUserId = currentUserId;
				}
				return;

			case 'SIGNED_IN':
			case 'USER_UPDATED':
			case 'PASSWORD_RECOVERY':
				await handleAuthSignedIn(currentUserId);
				break;

			case 'SIGNED_OUT':
			case 'USER_DELETED':
				clearOnboardingDrafts();
				await handleAuthSignedOut();
				break;

			case 'TOKEN_REFRESHED':
				// Token refresh doesn't require any data invalidation
				// The session is still valid, just with a new access token
				break;

			default:
				// Unknown events - log for debugging but don't invalidate
				console.debug('[Auth] Unhandled auth event:', event);
				break;
		}
	}

	function checkModalDismissed(): boolean {
		if (!browser) return false;
		try {
			return Boolean(
				user &&
					localStorage.getItem(onboardingStorageKey(user.id, 'welcome-dismissed')) ===
						'true'
			);
		} catch {
			return false;
		}
	}

	// PERFORMANCE: Debounced event handlers to prevent rapid fire
	let briefCompleteTimeout = $state<number | undefined>(undefined);
	let briefNotificationTimeout = $state<number | undefined>(undefined);

	function handleBriefComplete() {
		if (briefCompleteTimeout) return;

		briefCompleteTimeout = setTimeout(() => {
			toastService?.success('Daily brief generated successfully!');
			briefCompleteTimeout = undefined;
		}, 100) as any;
	}

	function handleBriefNotification(event: CustomEvent) {
		if (!toastService || briefNotificationTimeout) return;

		briefNotificationTimeout = setTimeout(() => {
			const { title, body, type } = event.detail;
			const message = `${title}: ${body}`;

			switch (type) {
				case 'success':
					toastService.success(message);
					break;
				case 'error':
					toastService.error(message);
					break;
				case 'warning':
					toastService.warning(message);
					break;
				default:
					toastService.info(message);
			}
			briefNotificationTimeout = undefined;
		}, 100) as any;
	}

	function handleModalDismiss() {
		try {
			forceOnboardingActive = false;

			if (browser) {
				try {
					if (user)
						localStorage.setItem(
							onboardingStorageKey(user.id, 'welcome-dismissed'),
							'true'
						);
				} catch (error) {
					console.warn('Failed to save modal dismissal:', error);
				}
			}
		} catch (error) {
			console.error('Error during modal dismiss:', error);
		}
	}

	async function ensureGlobalStyles() {
		const stylesReady = getComputedStyle(document.documentElement)
			.getPropertyValue('--buildos-global-styles-ready')
			.trim();

		if (stylesReady === '1') return;

		try {
			await import('../app-fallback.css');
		} catch (error) {
			console.error('Failed to load the global style fallback:', error);
		}
	}

	onMount(() => {
		void ensureGlobalStyles();

		const analyticsCleanup = initializeBrowserAnalytics();
		const handleTrackingPreferenceChange = (event: Event) => {
			const preferences = (event as CustomEvent<TrackingPreferenceState>).detail;
			if (!preferences.analytics) return;

			posthogIdentifiedUserId = null;
			syncPostHogUser(user);
		};
		window.addEventListener(TRACKING_PREFERENCES_CHANGED_EVENT, handleTrackingPreferenceChange);
		setupAuthSubscription();

		// FIXED: Store cleanup functions to prevent memory leaks
		pwaCleanup = initializePWAEnhancements();
		installPromptCleanup = setupInstallPrompt();

		// A signed-in browser teaches the server its timezone (once per account and zone),
		// so a new account has a local morning before its first daily brief is scheduled.
		if (user) void syncBrowserTimezone({ userId: user.id });

		// Pre-load authenticated resources if user is already available
		if (user && !resourcesLoaded && !resourcesLoadPromise) {
			resourcesLoadPromise = loadAuthenticatedResources();
		}
		if (user && !notificationResourcesLoaded && !notificationResourcesLoadPromise) {
			notificationResourcesLoadPromise = scheduleAuthenticatedBackgroundResources();
		}

		// Subscribe to navigation store for global navigation handling
		const unsubscribeNav = navigationStore.subscribe(async (request) => {
			if (request && request.url) {
				try {
					// Perform navigation at the root level
					await goto(request.url);
				} catch (error) {
					console.error('[Layout] Navigation failed:', error);
					// Fallback to hard navigation
					window.location.href = request.url;
				}
			}
		});

		// Add event listeners with better error handling
		const handleBriefCompleteWrapper = (_event: Event) => {
			try {
				handleBriefComplete();
			} catch (error) {
				console.error('Error in brief complete handler:', error);
			}
		};

		const handleBriefNotificationWrapper = (event: CustomEvent) => {
			try {
				handleBriefNotification(event);
			} catch (error) {
				console.error('Error in brief notification handler:', error);
			}
		};

		window.addEventListener('briefGenerationComplete', handleBriefCompleteWrapper);
		window.addEventListener(
			'briefNotification',
			handleBriefNotificationWrapper as EventListener
		);

		// Return cleanup function
		return () => {
			analyticsCleanup();
			window.removeEventListener(
				TRACKING_PREFERENCES_CHANGED_EVENT,
				handleTrackingPreferenceChange
			);
			window.removeEventListener('briefGenerationComplete', handleBriefCompleteWrapper);
			window.removeEventListener(
				'briefNotification',
				handleBriefNotificationWrapper as EventListener
			);
			// Cleanup navigation store subscription
			unsubscribeNav();

			// FIXED: Call PWA cleanup functions
			if (typeof pwaCleanup === 'function') pwaCleanup();
			if (typeof installPromptCleanup === 'function') installPromptCleanup();

			if (authSubscriptionCleanup) {
				authSubscriptionCleanup();
				authSubscriptionCleanup = null;
			}
		};
	});

	onDestroy(() => {
		// FIXED: Comprehensive cleanup to prevent memory leaks
		if (browser) {
			if (authSubscriptionCleanup) {
				authSubscriptionCleanup();
				authSubscriptionCleanup = null;
			}

			// FIXED: Destroy authenticated resources to prevent subscription leaks
			cleanupNotificationBridges();
			cleanupAgentRunsRealtime();

			// Clear any pending timeouts
			if (briefCompleteTimeout) {
				clearTimeout(briefCompleteTimeout);
				briefCompleteTimeout = undefined;
			}
			if (briefNotificationTimeout) {
				clearTimeout(briefNotificationTimeout);
				briefNotificationTimeout = undefined;
			}

			// Reset promises and state
			resourcesLoadPromise = undefined;
			resourcesLoaded = false;
			notificationResourcesLoadPromise = undefined;
			notificationResourcesLoaded = false;
		}
	});

	// ============================================================
	// VIEW TRANSITIONS API - Smooth page transitions
	// ============================================================

	// Enable View Transitions API for smooth page animations
	// This enables morphing animations between pages (e.g., project title from list to detail)
	onNavigate((navigation) => {
		// Skip if View Transitions API is not supported
		if (!document.startViewTransition) return;

		// Respect reduced-motion: skip page-morph animations entirely for users
		// who asked for less motion (the transition still completes, just unanimated).
		if (browser && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

		return new Promise((resolve) => {
			document.startViewTransition(async () => {
				resolve();
				await navigation.complete;
			});
		});
	});

	afterNavigate((navigation) => {
		// On the first load (`enter`) the navigation can arrive without a route id; the page has it.
		const routeId = navigation.to?.route.id ?? page.route?.id ?? null;
		trackMetaPageView(routeId);
		trackAnalyticsRoute({
			routeId,
			signedIn: Boolean(data.user),
			search: navigation.to?.url.search ?? page.url.search
		});
	});

	// Session recording stops before a page that can't be recorded renders.
	beforeNavigate((navigation) => {
		if (!navigation.to) return;
		pauseRecordingBeforeNavigate({
			routeId: navigation.to.route.id,
			signedIn: Boolean(data.user),
			search: navigation.to.url.search
		});
	});

	// Signing in or out can change data.user without a navigation.
	$effect(() => {
		const signedIn = Boolean(data.user);
		untrack(() =>
			trackAnalyticsRoute({
				routeId: page.route?.id ?? null,
				signedIn,
				search: page.url.search
			})
		);
	});

	// The nav reads the signed-in user from this layout's data. When a reload of that data comes
	// back signed out although nobody signed out here (no SIGNED_OUT, no logout under way), the nav
	// would sit in its signed-out look over a page full of the person's work. Ask the server once
	// more, and report what happened either way so the cause shows up in the error log.
	let lastLayoutUserId: string | null = initialData.user?.id ?? null;
	let signedOutRecheckInFlight = false;

	$effect(() => {
		const userId = data.user?.id ?? null;
		untrack(() => {
			const lostUserId = lastLayoutUserId;
			lastLayoutUserId = userId;
			if (!userId && lostUserId) void recheckUnexpectedSignOut(lostUserId);
		});
	});

	async function recheckUnexpectedSignOut(lostUserId: string): Promise<void> {
		// A real sign-out (this tab, another tab, expiry) has already cleared previousAuthUserId.
		if (!browser || signedOutRecheckInFlight || previousAuthUserId !== lostUserId) return;
		try {
			if (sessionStorage.getItem(LOGOUT_REDIRECT_STORAGE_KEY)) return;
		} catch {
			// Storage blocked: carry on with the check.
		}

		signedOutRecheckInFlight = true;
		const routeId = page.route?.id ?? null;
		let browserSessionExpiresInSec: number | null = null;
		let browserHasSession = false;
		try {
			const { data: sessionData } = (await supabase?.auth.getSession()) ?? { data: null };
			const session = sessionData?.session ?? null;
			browserHasSession = Boolean(session);
			if (session?.expires_at) {
				browserSessionExpiresInSec = session.expires_at - Math.floor(Date.now() / 1000);
			}
		} catch {
			// The server answer below is what counts.
		}

		try {
			await invalidate('app:auth');
		} catch (error) {
			console.warn('[Auth] Re-checking the session failed:', error);
		} finally {
			signedOutRecheckInFlight = false;
		}

		const recovered = data.user?.id === lostUserId;
		void reportClientError({
			kind: 'runtime',
			error: new Error(
				recovered
					? 'Signed-in nav briefly showed signed out; recovered on re-check'
					: 'Signed-in nav showed signed out without a sign-out'
			),
			metadata: {
				operation: 'layout.unexpected_signed_out',
				routeId,
				recovered,
				browserHasSession,
				browserSessionExpiresInSec
			}
		});
	}

	// PERFORMANCE: Memoize component props to prevent unnecessary re-renders - converted to $derived.by()
	let navigationProps = $derived.by(() => ({
		user,
		completedOnboarding,
		onboardingProgress,
		hasConnectedAgents,
		emailSuggestionsEnabled
	}));
	let footerProps = $derived.by(() => ({ user }));
	let onboardingModalProps = $derived.by(() => ({
		userId: user?.id ?? '',
		isOpen: showOnboardingModal,
		onDismiss: handleModalDismiss
	}));
	const siteStructuredData = serializeJsonLd({
		'@context': 'https://schema.org',
		'@graph': [
			{
				'@type': 'Organization',
				'@id': DEFAULT_ORGANIZATION_ID,
				name: SITE_NAME,
				url: SITE_URL,
				logo: DEFAULT_ORGANIZATION_LOGO_IMAGE,
				description: SITE_DESCRIPTION,
				founder: {
					'@type': 'Person',
					name: 'DJ Wayne',
					jobTitle: 'Founder & CEO',
					description:
						'Former USMC Scout Sniper turned software engineer with 8 years of experience building software.'
				},
				contactPoint: {
					'@type': 'ContactPoint',
					email: 'dj@build-os.com',
					contactType: 'customer support'
				},
				sameAs: DEFAULT_ORGANIZATION_SOCIAL_PROFILES
			},
			{
				'@type': 'WebSite',
				'@id': DEFAULT_WEBSITE_ID,
				url: SITE_URL,
				name: SITE_NAME,
				description: SITE_DESCRIPTION,
				publisher: {
					'@id': DEFAULT_ORGANIZATION_ID
				},
				potentialAction: {
					'@type': 'SearchAction',
					target: {
						'@type': 'EntryPoint',
						urlTemplate: `${SITE_URL}/blogs?q={search_term_string}`
					},
					'query-input': 'required name=search_term_string'
				}
			}
		]
	});

	// Handle payment warning dismissal
	async function handlePaymentWarningDismiss(payload: { id: string }) {
		const { id } = payload;
		if (!id) return;

		const previousWarnings = billingContext.paymentWarnings;
		billingContext = {
			...billingContext,
			paymentWarnings: previousWarnings.filter((w) => w.id !== id)
		};

		try {
			const response = await fetch(
				`/api/billing/payment-warnings/${encodeURIComponent(String(id))}/dismiss`,
				{ method: 'POST' }
			);

			if (!response.ok) {
				throw new Error('Failed to dismiss payment warning');
			}

			// The banner sits above every page; a project card may be open under it.
			await invalidateKeepingState('app:billing');
		} catch (error) {
			console.error('Error dismissing payment warning:', error);
			billingContext = {
				...billingContext,
				paymentWarnings: previousWarnings
			};
		}
	}
</script>

<svelte:head>
	<!--
		NOTE: No <title> here on purpose. A static title in the root layout competes
		with page-level titles via Svelte's SSR title resolution and can win on some
		routes, causing duplicate <title> tags across pages (flagged by SEO crawlers).
		Each page owns its <title> via SEOHead or a local <svelte:head>. Pages without
		one fall back to the default in SEOHead.
	-->
	<!-- PERFORMANCE: System fonts used — no external font loading needed -->
	<!-- eslint-disable-next-line svelte/no-at-html-tags -- serializeJsonLd escapes the site metadata constants for this script. -->
	{@html '<script type="application/ld+json">' + siteStructuredData + '<' + '/script>'}
</svelte:head>

<ModeWatcher />
<IOSSplashScreens />

<svelte:window onkeydown={handleFindShortcut} />

<div
	class="layout-root flex min-h-screen min-h-[100dvh] w-full flex-col overflow-x-clip {isSheetRoute
		? 'bg-bench bench-grain'
		: 'bg-background'} text-foreground transition-colors"
>
	<!-- Skip to main content link for accessibility -->
	<a
		href="#main-content"
		class="sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:top-3 focus-visible:left-3 focus-visible:z-[10002] focus-visible:inline-flex focus-visible:min-h-11 focus-visible:items-center focus-visible:justify-center focus-visible:rounded-md focus-visible:border focus-visible:border-border-strong focus-visible:bg-card focus-visible:px-4 focus-visible:py-2 focus-visible:font-ui focus-visible:text-sm focus-visible:font-semibold focus-visible:text-foreground focus-visible:shadow-ink-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:focus-visible:top-4 sm:focus-visible:left-4"
	>
		Skip to main content
	</a>

	{#if showNavigation}
		<Navigation bind:element={navigationElement} {...navigationProps} />
	{/if}
	<!-- Not on an invite page: there the one job is Accept (2026-12-09). -->
	{#if needsOnboarding && showNavigation && !isAdminRoute && page.url.pathname !== '/onboarding' && !invitePagePath(page.url.pathname) && !showOnboardingModal}
		<aside
			class="mx-auto mt-3 flex w-full max-w-7xl flex-wrap items-center justify-between gap-2 px-4 text-sm"
			aria-label="Finish your setup"
		>
			<p class="text-muted-foreground">
				{onboardingProgress > 0
					? 'Your setup is saved. Pick up where you left off when you’re ready.'
					: 'A few quick steps will make BuildOS yours.'}
			</p>
			<a
				href="/onboarding"
				class="inline-flex min-h-11 items-center rounded-md px-3 font-semibold text-accent hover:bg-accent/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				>{onboardingProgress > 0 ? 'Continue setup' : 'Start setup'}</a
			>
		</aside>
	{/if}

	{#if !isAdminRoute && !isBuilderPageRoute && user && trialStatus && data.stripeEnabled}
		<TrialBannerStatic
			user={{
				trial_ends_at: user.trial_ends_at,
				subscription_status: user.subscription_status ?? undefined
			}}
		/>
	{/if}

	{#if !isAdminRoute && !isBuilderPageRoute && !billingLoading && paymentWarnings.length > 0 && PaymentWarning}
		<div class="max-w-7xl mx-auto px-2 sm:px-4 lg:px-6 mt-3 sm:mt-4">
			{#each paymentWarnings as warning (warning.id)}
				<PaymentWarning notification={warning} ondismiss={handlePaymentWarningDismiss} />
			{/each}
		</div>
	{/if}

	{#if !isAdminRoute && !isBuilderPageRoute && !billingLoading && isConsumptionFrozen}
		<div class="max-w-7xl mx-auto px-2 sm:px-4 lg:px-6 mt-3 sm:mt-4">
			<section
				class="rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 sm:px-5 sm:py-4 shadow-ink"
				aria-live="polite"
			>
				<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
					<div>
						<h2 class="text-sm font-semibold text-foreground">
							Workspace is read-only until billing is activated
						</h2>
						<p class="text-sm text-muted-foreground">
							Your projects are safe and fully readable. Activate Pro to continue
							editing and AI generation.
						</p>
					</div>
					<a
						href="/billing/activate"
						class="inline-flex items-center justify-center rounded-md border border-warning/60 bg-warning px-3 py-2 text-sm font-semibold text-warning-foreground shadow-ink hover:opacity-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					>
						Activate Pro
					</a>
				</div>
			</section>
		</div>
	{/if}

	<main id="main-content" class={mainContentClasses} tabindex="-1">
		<!-- Never carry a previous account’s component state into a new session. -->
		{#key user?.id}
			<!-- Query strings are unavailable during prerendering; recovery runs in the browser. -->
			<ErrorBoundary
				area="page"
				variant="page"
				resetKey={browser ? page.url.pathname + page.url.search : undefined}
			>
				{@render children?.()}
			</ErrorBoundary>
		{/key}
	</main>

	{#if showFooter}
		<Footer {...footerProps} />
	{/if}

	{#if needsOnboarding && OnboardingModal}
		<OnboardingModal {...onboardingModalProps} />
	{/if}

	{#if ToastContainer}
		<div
			aria-live="polite"
			aria-atomic="true"
			class="pointer-events-none fixed inset-0 flex items-end px-4 py-6 sm:p-6 z-[10001]"
		>
			<ToastContainer />
		</div>
	{/if}

	{#if user && NotificationStackManager}
		<NotificationStackManager />
	{/if}

	{#if ResearchDock && user}
		<ResearchDock />
	{/if}

	{#if ClearedPile}
		<ClearedPile />
	{/if}

	{#if user && FindPalette}
		<FindPalette bind:open={findOpen} />
	{/if}

	{#if user}
		<AgentSessionHost />
	{/if}

	<TrackingPreferences />
</div>

<style>
	#main-content {
		outline: none;
	}

	/* The sheet's edge and contact shadow. clip (not hidden) rounds the page corners without
	   creating a scroll container, so position: sticky keeps working. */
	.app-sheet {
		box-shadow: var(--sheet-edge);
		overflow: clip;
	}
</style>
