<!-- apps/web/src/lib/components/layout/Navigation.svelte -->
<script lang="ts">
	import { APP_HOME_PATH } from '$lib/config/app-home';
	import { invitePagePath, publicLoginHref, publicStartCta } from '$lib/constants/brand';
	import { page } from '$app/state';
	import { afterNavigate, goto, replaceState } from '$app/navigation';
	import { getReaderChatContext } from './reader-chat-context';
	import { createChatResumeLinkHandler } from './agent-chat-resume-link';
	import {
		getChatUrlSessionId,
		suspendChatUrlSync
	} from '$lib/components/agent/agent-chat-url.svelte';
	import { waitForChatHistorySettled } from '$lib/components/agent/agent-chat-history.svelte';
	import { captureEvent } from '$lib/services/posthog';
	import { consumeOneTimeUrlParams } from '$lib/utils/one-time-url-params';
	import { takeLaunchDraft } from '$lib/utils/launch-draft-stash';
	import {
		AGENT_CHAT_LAUNCH_PARAMS,
		readAgentChatLaunchRequest
	} from './agent-chat-launch-params';
	import { onMount, tick } from 'svelte';
	import {
		BookUser,
		StickyNote,
		User,
		LogOut,
		Menu,
		X,
		Shield,
		AlertCircle,
		ChevronRight,
		LoaderCircle,
		ListChecks,
		Plug,
		Sun,
		Moon,
		Activity,
		Inbox,
		Mail,
		Bot,
		CreditCard,
		Users,
		Search
	} from '$lib/icons/lucide';
	import { toggleMode } from 'mode-watcher';
	import { requestFind } from '$lib/components/workspace/find-bridge';
	import Button from '$lib/components/ui/Button.svelte';
	import { logout } from '$lib/utils/auth';
	import { lockBodyScroll, unlockBodyScroll } from '$lib/utils/body-scroll-lock';
	import { toastService, TOAST_DURATION } from '$lib/stores/toast.store';
	import { browser } from '$app/environment';
	import { DEFAULT_APP_ICON_URL } from '$lib/constants/seo';
	import type { ChatContextType, ProjectFocus } from '@buildos/shared-types';
	import type {
		AgentBrainDumpContext,
		DataMutationSummary
	} from '$lib/components/agent/agent-chat.types';
	import {
		agentRunNeedsInputCount,
		agentRunsLoaded,
		agentRunsStore,
		agentWorkAttentionCount,
		workingAgentRunCount
	} from '$lib/services/agentRunsRealtime.service';
	import {
		aiInboxCountStore,
		loadAiInboxCount,
		resetAiInboxCount,
		setAiInboxRemainingCount
	} from '$lib/stores/aiInboxCount.store';
	import { aiInboxPerformance } from '$lib/utils/ai-inbox-performance';
	import {
		loadAgentChatModal,
		preloadAgentChatModal
	} from '$lib/components/agent/load-agent-chat-modal';
	import { OPEN_CONTEXT_CHAT_EVENT } from '$lib/components/agent/open-context-chat';
	import {
		launchPropsForView,
		parkedChatMatchesLaunch,
		readChatAddress,
		type ChatAddress,
		type ChatLaunch
	} from '$lib/components/agent/chat-address';
	import { logOntologyClientError } from '$lib/utils/ontology-client-logger';

	type Props = {
		user: any | null;
		completedOnboarding?: boolean;
		onboardingProgress?: number;
		element?: HTMLElement | null;
		stripeEnabled?: boolean;
		subscription?: any;
		hasConnectedAgents?: boolean;
		emailSuggestionsEnabled?: boolean;
	};

	type IdleWindow = Window & {
		requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number;
		cancelIdleCallback?: (handle: number) => void;
	};

	let {
		user = null,
		completedOnboarding = false,
		onboardingProgress = 0,
		element = $bindable<HTMLElement | null>(null),
		stripeEnabled = false,
		subscription = null,
		hasConnectedAgents = false,
		emailSuggestionsEnabled = false
	}: Props = $props();

	let showUserMenu = $state(false);
	let showMobileMenu = $state(false);
	let loggingOut = $state(false);
	let loadingLink = $state('');
	let lastLogoutAttempt = $state(0);
	let previousPath = $state('');
	let isDark = $state(false);
	let showChatModal = $state(false);
	let aiInboxSection = $state<'suggestions' | 'work' | 'automations'>('suggestions');
	/** A scheduled job to open in Automations when the Inbox opens from a live row. */
	let aiInboxOperativeId = $state<string | null>(null);
	let DashboardInboxModal = $state<any>(null);
	let aiInboxModalLoadPromise: Promise<any> | null = null;
	let showAiInboxModal = $state(false);
	let isOpeningAiInbox = $state(false);
	let loadedInboxUserId = '';
	let proposalReadyFingerprint = '';
	let hasProposalReadySnapshot = false;
	// Launch props belong to this chat even if the page changes while it is minimized.
	let chatLaunch = $state.raw<ChatLaunch>({ contextType: 'global' });
	let chatInitialSessionId = $state<string | null>(null);
	let chatInitialBrainDumpContext = $state<AgentBrainDumpContext | null>(null);
	let chatInitialDraft = $state<string | null>(null);
	let chatInitialSkillId = $state<string | null>(null);
	let isOpeningBrainDumpChat = $state(false);
	let handledAgentChatLaunchKey = $state('');
	// Imperative handle + live session id for the mounted chat modal, so an
	// open-chat request for a different session can park the current one first.
	let agentChatModalRef = $state<{
		minimizeToStack: () => void;
		hardParkAndClose: () => void;
		markSessionFinalized: () => void;
	} | null>(null);
	let activeChatSessionId = $state<string | null>(null);
	// Keep-alive park: when set, the chat modal stays MOUNTED but hidden —
	// its stream keeps rendering into live state (and survives client-side
	// route changes since Navigation lives in the layout). Reopening the same
	// session is a seamless unhide; anything else tears the instance down
	// first via hardParkAndClose (that chat then resumes from the DB).
	let parkedChat = $state.raw<{ sessionId: string; focus: ProjectFocus | null } | null>(null);

	// Mobile-menu accessibility: drawer ref for the focus trap, and the element to restore
	// focus to when the drawer closes (the hamburger button the user came from).
	let mobileMenuElement = $state<HTMLElement | null>(null);
	let elementToRestoreFocus: HTMLElement | null = null;

	// Hide-on-scroll: hide nav when scrolling down on mobile, show on scroll up
	let lastScrollY = $state(0);
	let navHidden = $state(false);

	const currentPath: string = $derived(page.url.pathname);
	const publicNavItems = [
		{ href: '/#loop', label: 'How it works' },
		{ href: '/#agents', label: 'Agent context' }
	];
	const startCta = $derived(publicStartCta(currentPath));
	const loginHref = $derived(publicLoginHref(currentPath));
	const readerChat = getReaderChatContext();
	const taskFocus = $derived.by((): ProjectFocus | null => {
		const { item, itemTitle, projectId, projectName } = readerChat.readItem?.() ?? page.data;
		if (item?.kind !== 'task' || !item.id || !projectId) return null;
		return {
			focusType: 'task',
			focusEntityId: item.id,
			focusEntityName: itemTitle || 'Untitled Task',
			projectId,
			projectName: projectName || 'Project'
		};
	});
	/** On the app's home screen (the bare address shows the marketing page when signed out). */
	const isAppHome = $derived(page.route.id === '/' && Boolean(user));
	const projectChat = $derived.by((): ChatLaunch => {
		const card = readerChat.readProject?.();
		const onProjectPage = page.route.id?.startsWith('/projects/[id]') && !page.error;
		const projectId = card?.id ?? (onProjectPage ? page.params.id : undefined);
		if (!projectId) return { contextType: 'global' };
		return {
			contextType: 'project',
			entityId: projectId,
			autoInitProject: {
				projectId,
				projectName:
					card?.name ?? page.data.project?.name ?? page.data.projectName ?? 'Project',
				showActionSelector: false
			}
		};
	});
	const selectedHistoryBrainDumpId = $derived.by(() => {
		if (currentPath !== '/history') return null;
		if (page.url.searchParams.get('itemType') !== 'braindump') return null;
		const id = page.url.searchParams.get('id');
		return id && id.trim() ? id : null;
	});

	// Home (the day, loose notes and tasks, every project) has no link of its own: it is
	// BuildOS, so the logo goes there.
	const navItems = [
		// { href: '/time-blocks', label: 'Time Blocks', icon: Clock },
		{ href: '/history', label: 'History', icon: StickyNote },
		// The personal knowledge graph: people you know, orgs, websites, videos (tasker 160).
		{ href: '/knowledge', label: 'Knowledge', icon: BookUser }
	];

	const loadingAccentClass = 'animate-pulse motion-reduce:animate-none';
	// One easing for every hover/press in the bar; named properties only (unslop pass).
	const navMotion =
		'transition-[color,background-color,border-color,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none';

	const needsOnboarding = $derived(user && (!completedOnboarding || onboardingProgress < 100));
	// The setup button and its % chip stay off invite pages, where the one job is Accept, and off
	// the "You're in <project>" welcome, where a spinning "Setting up" linked to the same page.
	const joinedWelcome = $derived(
		currentPath === '/onboarding' && page.url.searchParams.has('joined')
	);
	const showSetupNudge = $derived(
		needsOnboarding && !invitePagePath(currentPath) && !joinedWelcome
	);
	const onboardingUrgent = $derived(user && onboardingProgress < 50);
	const isOnOnboarding = $derived(currentPath === '/onboarding');
	const userName = $derived(user?.name || user?.email || '');
	const pendingInvites = $derived.by(() => {
		const invites = page.data?.pendingInvites;
		return Array.isArray(invites) ? invites : [];
	});
	const pendingInviteCount = $derived(pendingInvites.length);
	const hasPendingInvites = $derived(pendingInviteCount > 0);
	const showAgentConnectionCta = $derived(Boolean(user) && !hasConnectedAgents);
	const aiInboxBadgeLabel = $derived(
		$aiInboxCountStore.total > 99 ? '99+' : String($aiInboxCountStore.total)
	);
	// The AI Inbox button speaks for both pending reviews and live agent work.
	const aiInboxAriaLabel = $derived.by(() => {
		const parts: string[] = [];
		const total = $aiInboxCountStore.total;
		if (total > 0) parts.push(`${total} to review`);
		if ($workingAgentRunCount > 0) {
			parts.push(
				`${$workingAgentRunCount} agent${$workingAgentRunCount === 1 ? '' : 's'} working`
			);
		}
		if ($agentRunNeedsInputCount > 0) {
			parts.push(
				`${$agentRunNeedsInputCount} ${$agentRunNeedsInputCount === 1 ? 'needs' : 'need'} input`
			);
		}
		return parts.length ? `Open AI Inbox — ${parts.join(', ')}` : 'Open AI Inbox';
	});

	$effect(() => {
		const path = currentPath;
		if (path !== previousPath) {
			previousPath = path;
			loadingLink = '';
			closeAllMenus();
		}
	});

	async function handleSignOut() {
		if (loggingOut || !browser) return;

		const now = Date.now();
		if (lastLogoutAttempt > 0 && now - lastLogoutAttempt < 2000) {
			return;
		}

		lastLogoutAttempt = now;
		loggingOut = true;
		closeAllMenus();

		try {
			toastService.info('Signing out...', { duration: TOAST_DURATION.QUICK });

			await logout();
		} catch (error) {
			if (error instanceof Error) {
				if (error.message.includes('network') || error.message.includes('fetch')) {
					toastService.error(
						'Network error during sign out. You may need to refresh the page.'
					);
				} else if (error.message.includes('timeout')) {
					toastService.error('Sign out timed out. Please try again.');
				} else {
					toastService.error('Sign out failed. Please try refreshing the page.');
				}
			} else {
				toastService.error(
					'Sign out encountered an issue. Please refresh the page if you remain logged in.'
				);
			}

			loggingOut = false;
		} finally {
			setTimeout(() => {
				lastLogoutAttempt = 0;
			}, 1000);
		}
	}

	function closeAllMenus() {
		showMobileMenu = false;
		showUserMenu = false;
	}

	function openAgentWork() {
		void openAiInbox('work');
	}

	async function loadAiInboxModalComponent() {
		if (DashboardInboxModal) return DashboardInboxModal;
		if (!aiInboxModalLoadPromise) {
			aiInboxModalLoadPromise = import('$lib/components/dashboard/DashboardInboxModal.svelte')
				.then((module) => {
					DashboardInboxModal = module.default;
					return DashboardInboxModal;
				})
				.catch((error) => {
					aiInboxModalLoadPromise = null;
					throw error;
				});
		}
		return aiInboxModalLoadPromise;
	}

	function preloadAiInboxModal() {
		void loadAiInboxModalComponent().catch((error) => {
			console.warn('[Navigation] Failed to preload AI Inbox:', error);
		});
	}

	function scheduleAiInboxModalPreload(): () => void {
		if (!browser || !user) return () => {};
		const idleWindow = window as IdleWindow;
		if (typeof idleWindow.requestIdleCallback === 'function') {
			const handle = idleWindow.requestIdleCallback(preloadAiInboxModal, { timeout: 3500 });
			return () => idleWindow.cancelIdleCallback?.(handle);
		}

		const timeout = window.setTimeout(preloadAiInboxModal, 2500);
		return () => window.clearTimeout(timeout);
	}

	async function openAiInbox(
		section: 'suggestions' | 'work' | 'automations' = 'suggestions',
		operativeId: string | null = null
	) {
		if (isOpeningAiInbox) return;
		closeAllMenus();
		aiInboxSection = section;
		aiInboxOperativeId = operativeId;
		isOpeningAiInbox = true;
		aiInboxPerformance.begin('navigation');
		try {
			await loadAiInboxModalComponent();
			showAiInboxModal = true;
		} catch (error) {
			aiInboxPerformance.cancel();
			console.error('[Navigation] Failed to open AI Inbox:', error);
			toastService.error('Failed to open AI Inbox');
		} finally {
			isOpeningAiInbox = false;
		}
	}

	/** `buildos:open-ai-inbox` (detail: { section?, operativeId? }): e.g. a "Coming up" row. */
	function handleOpenAiInboxEvent(event: Event) {
		const detail = (event as CustomEvent<{ section?: unknown; operativeId?: unknown }>).detail;
		const section =
			detail?.section === 'work' || detail?.section === 'automations'
				? detail.section
				: 'suggestions';
		const operativeId = typeof detail?.operativeId === 'string' ? detail.operativeId : null;
		if (showAiInboxModal) return;
		void openAiInbox(section, operativeId);
	}

	function handleAiInboxClose(summary?: {
		hasChanges: boolean;
		changedCount: number;
		remainingCount: number;
	}) {
		showAiInboxModal = false;
		// Lists of scheduled jobs refresh after the Inbox (where jobs are edited) closes.
		window.dispatchEvent(new CustomEvent('buildos:ai-inbox-closed'));
		if (summary) setAiInboxRemainingCount(summary.remainingCount);
		if (summary?.hasChanges) void loadAiInboxCount({ force: true });
	}

	function toggleMobileMenu(e: Event) {
		if (loggingOut) return;
		e.stopPropagation();
		showMobileMenu = !showMobileMenu;
		if (showMobileMenu) showUserMenu = false;
	}

	function toggleUserMenu(e: Event) {
		if (loggingOut) return;
		e.stopPropagation();
		showUserMenu = !showUserMenu;
		if (showUserMenu) showMobileMenu = false;
	}

	function handleMenuItemClick(href?: string) {
		if (loggingOut) return false;

		if (href && href !== currentPath) {
			loadingLink = href;
		}

		closeAllMenus();
		return true;
	}

	async function handlePublicNavClick(event: MouseEvent, href: string) {
		if (!href.startsWith('#')) {
			handleMenuItemClick(href);
			return;
		}
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
			return;
		event.preventDefault();
		closeAllMenus();
		// Let the mobile drawer release its scroll lock and restore focus before moving to the section.
		await tick();
		await goto(href, { noScroll: true, keepFocus: true });
		const target = document.getElementById(href.slice(1));
		target?.focus({ preventScroll: true });
		target?.scrollIntoView({ behavior: 'instant', block: 'start' });
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			closeAllMenus();
		}
	}

	// Focus trap for the mobile menu drawer. Cycles Tab/Shift+Tab inside the drawer.
	function handleMobileMenuKeydown(e: KeyboardEvent) {
		if (e.key !== 'Tab' || !mobileMenuElement) return;
		const focusables = Array.from(
			mobileMenuElement.querySelectorAll<HTMLElement>(
				'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])'
			)
		).filter((el) => el.offsetParent !== null);
		const first = focusables.at(0);
		const last = focusables.at(-1);
		if (!first || !last) return;
		const active = document.activeElement;
		if (e.shiftKey && active === first) {
			e.preventDefault();
			last.focus();
		} else if (!e.shiftKey && active === last) {
			e.preventDefault();
			first.focus();
		}
	}

	// Body scroll lock + focus management while the mobile drawer is open.
	$effect(() => {
		if (!showMobileMenu) return;

		// Ref-counted position:fixed lock — raw `body.style.overflow = 'hidden'`
		// doesn't reliably stop background scroll on iOS Safari, and interleaves
		// badly with the lock that modals hold.
		lockBodyScroll();
		elementToRestoreFocus = document.activeElement as HTMLElement | null;

		const rafId = requestAnimationFrame(() => {
			const first = mobileMenuElement?.querySelector<HTMLElement>(
				'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
			);
			first?.focus();
		});

		return () => {
			cancelAnimationFrame(rafId);
			unlockBodyScroll();
			// Return focus to whatever opened the menu (typically the hamburger).
			elementToRestoreFocus?.focus?.();
			elementToRestoreFocus = null;
		};
	});

	function handleClickOutside(e: MouseEvent) {
		if (!e.target) return;

		const target = e.target as Element;
		const isInsideMobileMenu = target.closest('[data-mobile-menu]');
		const isInsideUserMenu = target.closest('[data-user-menu]');

		if (!isInsideMobileMenu && !isInsideUserMenu) {
			closeAllMenus();
		}
	}

	/**
	 * Tear down any current chat instance (visible or parked keep-alive) so
	 * the next open gets a clean bootstrap. A chat with a session is parked as
	 * a stack card first — nothing is lost, it resumes from the DB.
	 */
	async function ensureFreshChatSurface(): Promise<void> {
		// A chat is being opened some other way: a lookup still in flight no longer decides.
		chatAddressLookup?.abort();
		chatAddressLookup = null;
		if (!showChatModal && parkedChat === null) return;
		agentChatModalRef?.hardParkAndClose();
		showChatModal = false;
		parkedChat = null;
		await tick();
		await waitForChatHistorySettled();
	}

	function handleChatParked(sessionId: string, focus: ProjectFocus | null) {
		parkedChat = { sessionId, focus };
		showChatModal = false;
	}

	// The parked card was dismissed (= chat ended by the bridge): unmount the
	// hidden keep-alive instance. The bridge already closed the session, so
	// mark it finalized first to skip a duplicate close on teardown.
	function handleChatSessionDismissedEvent(event: Event) {
		const sessionId = (event as CustomEvent<{ sessionId?: string }>).detail?.sessionId;
		if (!sessionId || sessionId !== parkedChat?.sessionId) return;
		agentChatModalRef?.markSessionFinalized();
		parkedChat = null;
	}

	async function openSelectedHistoryBrainDumpChat(braindumpId: string): Promise<boolean> {
		if (isOpeningBrainDumpChat) return true;
		isOpeningBrainDumpChat = true;
		try {
			await ensureFreshChatSurface();
			const response = await fetch(`/api/onto/braindumps/${braindumpId}/chat-session`, {
				method: 'POST'
			});
			const result = await response.json().catch(() => null);
			if (!response.ok || !result?.success || !result?.data?.chat_session_id) {
				throw new Error(result?.error || 'Failed to open Brain Dump chat');
			}
			chatInitialSessionId = result.data.chat_session_id;
			chatInitialBrainDumpContext = result.data.braindump as AgentBrainDumpContext;
			chatLaunch = { contextType: 'global' };
			showChatModal = true;
			return true;
		} catch (error) {
			console.error('Failed to open Brain Dump chat from navigation:', error);
			toastService.error('Could not open Brain Dump chat.');
			return false;
		} finally {
			isOpeningBrainDumpChat = false;
		}
	}

	function canResumeParkedChat(parkedFocus: ProjectFocus | null): boolean {
		if (taskFocus) {
			return (
				parkedFocus?.focusType === 'task' &&
				parkedFocus.projectId === taskFocus.projectId &&
				parkedFocus.focusEntityId === taskFocus.focusEntityId
			);
		}
		if (projectChat.entityId) {
			return (
				parkedFocus?.focusType === 'project-wide' &&
				parkedFocus.projectId === projectChat.entityId
			);
		}
		return !isAppHome || parkedFocus === null;
	}

	// How long a chat button waits to learn what its id is before the page's own chat opens.
	const CHAT_ADDRESS_LOOKUP_MS = 4000;
	// The lookup in flight. A newer chat button press replaces it.
	let chatAddressLookup: AbortController | null = null;

	/**
	 * What chat an address opens. A view needs no lookup. An id is looked up (what it is, which
	 * project it sits in); 'fallback' means it is unknown, not readable or the lookup failed,
	 * and 'superseded' means another chat button was pressed meanwhile.
	 */
	async function launchForChatAddress(
		address: ChatAddress
	): Promise<ChatLaunch | 'fallback' | 'superseded'> {
		chatAddressLookup?.abort();
		chatAddressLookup = null;
		if ('view' in address) return launchPropsForView(address.view);

		const controller = new AbortController();
		chatAddressLookup = controller;
		const timer = setTimeout(() => controller.abort(), CHAT_ADDRESS_LOOKUP_MS);
		const query = new URLSearchParams({ id: address.id });
		if (address.kind) query.set('kind', address.kind);
		const endpoint = `/api/agent/v2/address?${query}`;
		// The window's code loads beside the lookup, so it is ready when the answer lands.
		void loadAgentChatModal().catch(() => undefined);
		let status: number | null = null;
		try {
			const response = await fetch(endpoint, { signal: controller.signal });
			status = response.status;
			const result = await response.json().catch(() => null);
			const launch = result?.data?.launch as ChatLaunch | undefined;
			if (!response.ok || !result?.success || typeof launch?.contextType !== 'string') {
				throw new Error(result?.error || `Chat address lookup failed (${status})`);
			}
			return chatAddressLookup === controller ? launch : 'superseded';
		} catch (error) {
			if (chatAddressLookup !== controller) return 'superseded';
			void logOntologyClientError(error, {
				endpoint: '/api/agent/v2/address',
				method: 'GET',
				operation: 'chat_address_lookup',
				entityType: address.kind,
				entityId: address.id,
				metadata: { status, timedOut: controller.signal.aborted, route: page.route.id }
			});
			return 'fallback';
		} finally {
			clearTimeout(timer);
			if (chatAddressLookup === controller) chatAddressLookup = null;
		}
	}

	/** Open the chat a button asked for by address. The same chat, if parked, comes back. */
	async function openChatLaunch(launch: ChatLaunch) {
		if (
			parkedChat &&
			parkedChatMatchesLaunch(
				// An earlier chat brought back from History was not opened by these launch props.
				{ focus: parkedChat.focus, launch: chatInitialSessionId ? null : chatLaunch },
				launch
			)
		) {
			parkedChat = null;
			showChatModal = true;
			return;
		}
		// Any other chat (open or parked) goes to the stack so this one starts clean.
		await ensureFreshChatSurface();
		chatInitialSessionId = null;
		chatInitialBrainDumpContext = null;
		chatInitialDraft = launch.initialDraft ?? null;
		chatInitialSkillId = null;
		chatLaunch = launch;
		showChatModal = true;
	}

	async function handleOpenChat(event?: Event) {
		closeAllMenus();
		const address = readChatAddress((event as CustomEvent<unknown> | undefined)?.detail);
		if (address) {
			const answer = await launchForChatAddress(address);
			if (answer === 'superseded') return;
			if (answer !== 'fallback') {
				await openChatLaunch(answer);
				return;
			}
			// Unknown id or a failed lookup: open the chat about what the page shows, as below.
		} else {
			// The page's own chat was asked for: it wins over a lookup still in flight.
			chatAddressLookup?.abort();
			chatAddressLookup = null;
		}
		const launch: ChatLaunch = taskFocus
			? { contextType: 'global', initialProjectFocus: taskFocus }
			: projectChat;
		if (parkedChat) {
			if (canResumeParkedChat(parkedChat.focus)) {
				parkedChat = null;
				showChatModal = true;
				return;
			}
			// Keep the previous conversation in the stack when opening a different focus.
			await ensureFreshChatSurface();
		}
		chatInitialSessionId = null;
		chatInitialBrainDumpContext = null;
		chatInitialDraft = null;
		chatInitialSkillId = null;
		if (selectedHistoryBrainDumpId) {
			void openSelectedHistoryBrainDumpChat(selectedHistoryBrainDumpId);
			return;
		}
		chatLaunch = launch;
		showChatModal = true;
	}

	async function handleOpenAgentChatEvent(event: Event) {
		const detail = (
			event as CustomEvent<{
				sessionId?: string | null;
				contextType?: ChatContextType | null;
				entityId?: string | null;
				projectId?: string | null;
				initialDraft?: string | null;
			}>
		).detail;
		const requestedSessionId =
			typeof detail?.sessionId === 'string' && detail.sessionId.trim()
				? detail.sessionId.trim()
				: null;
		// Already showing the requested session — nothing to do.
		if (showChatModal && requestedSessionId && requestedSessionId === activeChatSessionId) {
			return true;
		}
		// The requested session is parked keep-alive: seamless resume — just
		// unhide the still-live instance (stream, tool calls, and all).
		if (requestedSessionId && requestedSessionId === parkedChat?.sessionId) {
			closeAllMenus();
			parkedChat = null;
			showChatModal = true;
			return true;
		}
		// A different chat is open (visible or parked): park it as a stack card
		// and let the instance actually unmount so the new session gets a clean
		// bootstrap instead of a mid-life prop swap.
		await ensureFreshChatSurface();
		closeAllMenus();
		chatInitialBrainDumpContext = null;
		chatInitialSkillId = null;
		chatInitialDraft =
			typeof detail?.initialDraft === 'string' && detail.initialDraft.trim()
				? detail.initialDraft.trim()
				: null;
		chatInitialSessionId = requestedSessionId;
		const entityId =
			typeof detail?.entityId === 'string' && detail.entityId.trim()
				? detail.entityId.trim()
				: typeof detail?.projectId === 'string' && detail.projectId.trim()
					? detail.projectId.trim()
					: projectChat.entityId;
		chatLaunch = {
			contextType: detail?.contextType ?? projectChat.contextType,
			entityId,
			autoInitProject: detail?.contextType ? undefined : projectChat.autoInitProject
		};
		showChatModal = true;
		return false;
	}

	async function openAgentChatLaunch(draft: string, skillId: string | null) {
		closeAllMenus();
		await ensureFreshChatSurface();
		chatInitialSessionId = null;
		chatInitialBrainDumpContext = null;
		chatInitialDraft = draft;
		chatInitialSkillId = skillId;
		chatLaunch = { contextType: 'global' };
		showChatModal = true;
	}

	const resumeLinks = createChatResumeLinkHandler({
		isSignedIn: () => Boolean(user),
		visibleSession: getChatUrlSessionId,
		suspendUrl: suspendChatUrlSync,
		cleanUrl: async (url) => {
			const {
				agentChat: _agentChat,
				agentChatPushed: _agentChatPushed,
				...state
			} = page.state;
			await goto(`${url.pathname}${url.search}${url.hash}`, {
				replaceState: true,
				keepFocus: true,
				noScroll: true,
				state
			});
		},
		open: (sessionId) =>
			handleOpenAgentChatEvent(
				new CustomEvent('buildos:open-agent-chat', { detail: { sessionId } })
			),
		close: () => handleChatClose(),
		notFound: () => toastService.error("Couldn't open that chat."),
		restoreHistoryUrl: () => {
			const url = new URL(window.location.href);
			const sessionId = getChatUrlSessionId();
			if (sessionId) url.searchParams.set('chat', sessionId);
			else url.searchParams.delete('chat');
			// Only fix the link. The entry's chat marker stays: an open chat with no message
			// yet has no link but still owns this entry, and stripping the marker would read
			// as Back and close it. A marker left by a closed chat is inert.
			replaceState(url, { ...page.state });
		},
		record: (result, cameThroughLogin) =>
			captureEvent('chat_link_opened', {
				result,
				came_through_login: cameThroughLogin
			})
	});

	afterNavigate(({ to, from, type }) => {
		if (!to?.url) return;
		// The router starts just after the first hydration callback. Cleanup must finish
		// before the modal pushes its own entry, so Back stays on the linked page.
		const isChatHistoryEntry = type === 'popstate' && Boolean(page.state.agentChat);
		queueMicrotask(() => void resumeLinks.handle(to.url, from?.url, isChatHistoryEntry));
	});

	// `?open=agent-chat&skill=&prompt=` (the public "Try in BuildOS" link) opens chat
	// with the draft, once. Email-confirm and Google OAuth returns land here as full page
	// loads, where an $effect + shallow replaceState throws before the router starts
	// (see one-time-url-params.ts). Another consumer's cleanup navigation (the layout's
	// onboarding flag) can carry these params back once; the launch key strips them
	// again without opening a second chat.
	consumeOneTimeUrlParams((url) => {
		if (!user) return [];
		const launch = readAgentChatLaunchRequest(url);
		if (!launch) return [];
		if (handledAgentChatLaunchKey !== launch.key) {
			handledAgentChatLaunchKey = launch.key;
			// A long homepage paste waits in this browser; the URL only carries a preview.
			const draft = (launch.stashId && takeLaunchDraft(launch.stashId)) || launch.draft;
			void openAgentChatLaunch(draft, launch.skillId);
		}
		return AGENT_CHAT_LAUNCH_PARAMS;
	});

	$effect(() => {
		const userId = typeof user?.id === 'string' ? user.id : '';
		if (userId === loadedInboxUserId) return;
		loadedInboxUserId = userId;
		resetAiInboxCount();
		if (userId) void loadAiInboxCount();
	});

	$effect(() => {
		if (!user?.id) return;
		// Until the runs have been read once, an empty store is not a snapshot: taking one
		// then made the runs already waiting at page load look new, and the inbox count
		// (read a moment earlier, with them in it) was fetched a second time.
		if (!$agentRunsLoaded) return;
		const nextFingerprint = Array.from($agentRunsStore.values())
			.filter((run) => run.user_id === user.id && run.status === 'proposal_ready')
			.map((run) => run.id)
			.sort()
			.join('|');
		if (!hasProposalReadySnapshot) {
			hasProposalReadySnapshot = true;
			proposalReadyFingerprint = nextFingerprint;
			return;
		}
		if (nextFingerprint === proposalReadyFingerprint) return;
		proposalReadyFingerprint = nextFingerprint;
		void loadAiInboxCount({ force: true });
	});

	function handleChatClose(summary?: DataMutationSummary) {
		resumeLinks.cancel(activeChatSessionId ?? chatInitialSessionId);
		const wasProjectCreate = chatLaunch.contextType === 'project_create';
		showChatModal = false;
		parkedChat = null;
		activeChatSessionId = null;
		chatLaunch = { contextType: 'global' };
		chatInitialSessionId = null;
		chatInitialBrainDumpContext = null;
		chatInitialDraft = null;
		chatInitialSkillId = null;

		if (summary?.hasChanges && summary.affectedProjectIds.length > 0) {
			if (wasProjectCreate) {
				toastService.success('Project created! Find it on your home screen.', {
					duration: TOAST_DURATION.LONG
				});
			} else {
				toastService.success('Changes saved.', { duration: TOAST_DURATION.STANDARD });
			}
		}
	}

	function handleScroll() {
		// Only hide nav on mobile
		if (window.innerWidth >= 768) {
			navHidden = false;
			lastScrollY = window.scrollY;
			return;
		}

		const currentY = window.scrollY;
		const delta = currentY - lastScrollY;

		if (currentY < 80) {
			// Always show nav near top of page
			navHidden = false;
		} else if (delta > 10) {
			// Scrolling down — hide nav
			navHidden = true;
			closeAllMenus();
		} else if (delta < -5) {
			// Scrolling up — show nav
			navHidden = false;
		}

		lastScrollY = currentY;
	}

	function handleVisibilityChange() {
		if (document.visibilityState === 'visible' && user) {
			void loadAiInboxCount({ force: true });
		}
	}

	onMount(() => {
		// Check if we're in dark mode
		isDark = document.documentElement.classList.contains('dark');

		// Listen for theme changes
		const themeObserver = new MutationObserver((mutations) => {
			mutations.forEach((mutation) => {
				if (mutation.type === 'attributes' && mutation.attributeName === 'class') {
					isDark = document.documentElement.classList.contains('dark');
				}
			});
		});

		themeObserver.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ['class']
		});

		document.addEventListener('keydown', handleKeydown);
		document.addEventListener('click', handleClickOutside);
		window.addEventListener('scroll', handleScroll, { passive: true });
		window.addEventListener('buildos:open-agent-chat', handleOpenAgentChatEvent);
		window.addEventListener(OPEN_CONTEXT_CHAT_EVENT, handleOpenChat);
		window.addEventListener('buildos:open-ai-inbox', handleOpenAiInboxEvent);
		window.addEventListener('buildos:chat-session-dismissed', handleChatSessionDismissedEvent);
		document.addEventListener('visibilitychange', handleVisibilityChange);
		const cancelAiInboxModalPreload = scheduleAiInboxModalPreload();
		// The chat is the primary launch surface: warm its chunk on idle so the
		// first open doesn't wait on the network (intent handlers below cover
		// clicks that beat the idle callback).
		const cancelAgentChatModalPreload = user ? preloadAgentChatModal() : () => {};

		return () => {
			cancelAiInboxModalPreload();
			cancelAgentChatModalPreload();
			chatAddressLookup?.abort();
			themeObserver.disconnect();
			document.removeEventListener('keydown', handleKeydown);
			document.removeEventListener('click', handleClickOutside);
			window.removeEventListener('scroll', handleScroll);
			window.removeEventListener('buildos:open-agent-chat', handleOpenAgentChatEvent);
			window.removeEventListener(OPEN_CONTEXT_CHAT_EVENT, handleOpenChat);
			window.removeEventListener('buildos:open-ai-inbox', handleOpenAiInboxEvent);
			window.removeEventListener(
				'buildos:chat-session-dismissed',
				handleChatSessionDismissedEvent
			);
			document.removeEventListener('visibilitychange', handleVisibilityChange);
		};
	});
</script>

<!-- Keeps the clock area the nav's colour in the installed app. Styled in pwa.css. -->
<div class="status-bar-strip bg-bench bench-grain" aria-hidden="true"></div>

<!-- Keep the app shell above page-local stacking contexts and below portal-backed modals. -->
<nav
	aria-label="Main navigation"
	data-fixed-element
	bind:this={element}
	class="sticky top-0 z-[100] bg-bench bench-grain transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none {navHidden
		? '-translate-y-full'
		: 'translate-y-0'}"
>
	<div class="max-w-7xl mx-auto px-2 sm:px-4 lg:px-6">
		<div class="app-nav-row flex justify-between items-center h-16 gap-2">
			<!-- Left side - Logo and Navigation -->
			<div class="flex items-center min-w-0">
				<!-- Logo - different styles for authenticated vs unauthenticated -->
				<div class="flex-shrink-0 flex items-center">
					{#if user}
						<!-- Authenticated: Text logo, which is the way home -->
						<a
							href={APP_HOME_PATH}
							class="flex items-center group"
							onclick={() => handleMenuItemClick(APP_HOME_PATH)}
						>
							<span class="sr-only">BuildOS</span>
							<span
								class="inline-flex items-baseline gap-[0.08em] font-black tracking-tight text-2xl sm:text-3xl leading-none"
								aria-hidden="true"
							>
								<span
									class="text-foreground transition-colors duration-200 group-hover:text-accent/80"
									>Build</span
								>
								<span class="logo-os">OS</span>
							</span>
						</a>
					{:else}
						<!-- Unauthenticated: Brain-bolt icon + text -->
						<a
							href="/"
							class="flex items-center gap-3 group"
							onclick={() => handleMenuItemClick('/')}
						>
							<img
								src={DEFAULT_APP_ICON_URL}
								alt=""
								class="w-7 h-7 sm:w-8 sm:h-8 md:w-9 md:h-9 lg:w-10 lg:h-10 rounded-md object-cover"
								width="40"
								height="40"
								decoding="async"
							/>
							<span class="text-base font-semibold tracking-tight text-foreground"
								>BuildOS</span
							>
						</a>
					{/if}
				</div>

				<!-- Desktop Navigation -->
				{#if user}
					<!-- Resting on a nav link starts that page's data load before the click. -->
					<div
						class="hidden md:ml-3 lg:ml-4 xl:ml-6 2xl:ml-8 md:flex md:gap-0.5 lg:gap-0.5 xl:gap-1"
						data-sveltekit-preload-data="hover"
					>
						{#each navItems as item (item.href)}
							{@const Icon = item.icon}

							<!-- Icon-only between md and lg, tight padding until xl: labeled links
							     overflowed under the right-side controls on narrow desktops. -->
							<a
								href={item.href}
								onclick={() => handleMenuItemClick(item.href)}
								title={item.label}
								class="relative inline-flex items-center px-2 xl:px-3 py-1.5 md:py-2 text-xs md:text-sm font-medium rounded-lg whitespace-nowrap {navMotion}
								{currentPath === item.href
									? 'text-foreground bg-foreground/[0.06]'
									: 'text-muted-foreground hover:text-foreground hover:bg-foreground/5'}
								{loggingOut ? 'opacity-50 pointer-events-none' : ''}
								{loadingLink === item.href ? 'animate-pulse motion-reduce:animate-none' : ''}"
							>
								<!-- Active route: one small surface step, accent on the icon only. -->
								<Icon
									class="w-4 h-4 lg:mr-1 xl:mr-2 flex-shrink-0 {currentPath ===
									item.href
										? 'text-accent'
										: 'text-muted-foreground'}"
								/>
								<span class="sr-only lg:not-sr-only">{item.label}</span>
							</a>
						{/each}
					</div>
				{/if}
			</div>

			{#if !user}
				<!-- Centered nav links for non-authenticated users -->
				<div
					class="hidden md:flex items-center justify-center flex-1 gap-6 text-xs text-muted-foreground"
				>
					{#each publicNavItems as item (item.href)}
						<a
							class="hover:text-foreground {navMotion}"
							href={item.href}
							onclick={(event) => handlePublicNavClick(event, item.href)}
							>{item.label}</a
						>
					{/each}
				</div>
			{/if}
			<!-- Right side -->
			<div class="flex items-center gap-2 flex-shrink-0">
				{#if user}
					<!-- Find (⌘K): Workspace search from any page (tasker 159). -->
					<button
						type="button"
						onclick={requestFind}
						class="relative hidden h-9 items-center justify-center gap-2 rounded-lg border border-border bg-card px-2.5 text-muted-foreground shadow-ink hover:bg-muted hover:text-foreground md:flex {navMotion}"
						aria-label="Find a note, task, doc or project"
						aria-keyshortcuts="Meta+K Control+K"
						title="Find (⌘K)"
					>
						<Search class="h-4 w-4" />
						<kbd class="hidden font-mono text-2xs text-muted-foreground lg:inline"
							>⌘K</kbd
						>
					</button>

					<!-- AI Inbox: the durable queue for proposals and other reviewable changes. -->
					{#if emailSuggestionsEnabled}
						<a
							href="/admin/gmail-relevance/review"
							onclick={() => handleMenuItemClick('/admin/gmail-relevance/review')}
							class="relative flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-card shadow-ink hover:bg-muted hover:text-foreground {navMotion} {currentPath ===
							'/admin/gmail-relevance/review'
								? 'bg-muted text-accent'
								: 'text-muted-foreground'}"
							aria-label="Review email suggestions"
							title="Email suggestions"
						>
							<Mail class="h-4 w-4" />
						</a>
					{/if}

					<button
						type="button"
						onclick={() => openAiInbox()}
						onpointerenter={preloadAiInboxModal}
						onpointerdown={preloadAiInboxModal}
						onfocus={preloadAiInboxModal}
						disabled={isOpeningAiInbox}
						class="relative flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-lg border border-border bg-card text-muted-foreground shadow-ink hover:bg-muted hover:text-foreground disabled:cursor-wait disabled:opacity-70 {navMotion} {$aiInboxCountStore.total >
						0
							? 'px-2.5'
							: 'px-0'}"
						aria-label={aiInboxAriaLabel}
						title="AI Inbox — suggestions, AI work and automations"
					>
						{#if $agentWorkAttentionCount > 0}
							<!-- Live agent work: a small static dot (was the separate Agent Work button). -->
							<span
								class="pointer-events-none absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-accent"
								aria-hidden="true"
							></span>
						{/if}
						{#if isOpeningAiInbox}
							<LoaderCircle class="h-4 w-4 animate-spin motion-reduce:animate-none" />
						{:else}
							<Inbox class="h-4 w-4" />
						{/if}
						{#if $aiInboxCountStore.total > 0}
							<!-- Count sits inline as quiet mono text (aria-label carries it). -->
							<span
								class="pointer-events-none font-mono text-xs leading-none tabular-nums text-foreground"
								aria-hidden="true"
							>
								{aiInboxBadgeLabel}
							</span>
						{/if}
					</button>
				{/if}

				{#if user}
					<!-- Onboarding CTA with enhanced styling -->
					{#if showSetupNudge}
						<div class="hidden md:block">
							<a
								href="/onboarding"
								data-onboarding-link
								onclick={() => handleMenuItemClick('/onboarding')}
								class="inline-flex items-center h-9 px-3 xl:px-4 text-xs md:text-sm font-medium rounded-lg shadow-ink pressable whitespace-nowrap tx tx-bloom tx-weak {navMotion}
								bg-accent text-accent-foreground hover:bg-accent/90 border border-accent/20
								{loggingOut ? 'opacity-50 pointer-events-none' : ''}
								{loadingLink === '/onboarding' ? loadingAccentClass : ''}"
							>
								{#if isOnOnboarding}
									<LoaderCircle
										class="w-4 h-4 mr-2 flex-shrink-0 animate-spin motion-reduce:animate-none"
									/>
									<span class="hidden lg:inline">Setting up</span>
									<span class="lg:hidden">In progress</span>
								{:else if onboardingUrgent}
									<AlertCircle class="w-4 h-4 mr-2 flex-shrink-0" />
									<span class="hidden lg:inline">Complete setup</span>
									<span class="lg:hidden">Setup</span>
								{:else}
									<ListChecks class="w-4 h-4 mr-2 flex-shrink-0" />
									<span class="hidden xl:inline"
										>Finish setup ({onboardingProgress}%)</span
									>
									<span class="xl:hidden hidden lg:inline"
										>Setup ({onboardingProgress}%)</span
									>
									<span class="lg:hidden">Setup</span>
								{/if}
								<ChevronRight class="w-4 h-4 ml-1 flex-shrink-0" />
							</a>
						</div>
					{/if}

					<!-- Mobile menu button -->
					<Button
						onclick={toggleMobileMenu}
						data-mobile-menu-button
						disabled={loggingOut}
						variant="outline"
						size="sm"
						btnType="container"
						class="md:hidden relative flex items-center justify-center h-9 min-h-9 w-9 min-w-9 px-0 rounded-lg border border-border bg-card shadow-ink hover:border-border hover:bg-muted {navMotion} tx tx-grain tx-weak group !overflow-visible"
						aria-expanded={showMobileMenu}
						aria-label="Toggle mobile menu"
					>
						{#if showMobileMenu}
							<X
								class="w-4 h-4 text-muted-foreground group-hover:text-foreground {navMotion}"
							/>
						{:else}
							<Menu
								class="w-4 h-4 text-muted-foreground group-hover:text-foreground {navMotion}"
							/>
						{/if}
						{#if showSetupNudge && !showMobileMenu}
							<!-- Mobile onboarding cue: percentage chip (far more visible than a 10px dot) -->
							<span
								class="absolute -top-1.5 -right-1.5 inline-flex min-w-5 items-center justify-center rounded bg-accent px-1 py-0.5 font-mono text-2xs font-medium leading-none tabular-nums text-accent-foreground"
								aria-hidden="true"
							>
								{onboardingProgress}%
							</span>
						{/if}
					</Button>

					<!-- Desktop User menu -->
					<div class="hidden md:block relative" data-user-menu>
						<Button
							onclick={toggleUserMenu}
							disabled={loggingOut}
							variant="outline"
							size="sm"
							btnType="container"
							class="flex items-center gap-2 px-3 h-9 min-h-9 text-xs md:text-sm rounded-lg font-medium text-muted-foreground border border-border bg-card shadow-ink hover:border-border hover:bg-muted hover:text-foreground {navMotion}"
							aria-expanded={showUserMenu}
							aria-haspopup="true"
							aria-label="User menu"
						>
							<span
								class="max-w-20 md:max-w-24 lg:max-w-28 xl:max-w-32 truncate leading-none"
								>{userName}</span
							>
							{#if user?.is_admin}
								<Shield class="w-4 h-4 text-muted-foreground" />
							{/if}
						</Button>

						<!-- User dropdown -->
						{#if showUserMenu}
							<div
								class="absolute right-0 mt-2 w-56 overflow-hidden bg-card rounded-xl border border-border shadow-ink-strong z-50 tx tx-frame tx-weak ink-frame animate-ink-in motion-reduce:animate-none"
							>
								<div class="pt-1">
									<!-- User info -->
									<div class="px-4 py-3 text-sm border-b border-border">
										<div class="font-medium text-foreground flex items-center">
											{user?.name || 'User'}
											{#if user?.is_admin}
												<span
													class="ml-2 text-xs font-normal text-muted-foreground"
												>
													Admin
												</span>
											{/if}
										</div>
										<div class="text-muted-foreground truncate">
											{user.email}
										</div>
										{#if needsOnboarding}
											<div
												class="mt-2 text-xs text-accent flex items-center gap-1"
											>
												<AlertCircle class="w-3.5 h-3.5" />
												{isOnOnboarding
													? 'Setting up'
													: `Setup ${onboardingProgress}% complete`}
											</div>
										{/if}
									</div>

									<a
										href="/profile"
										onclick={() => handleMenuItemClick('/profile')}
										class="flex items-center w-full px-4 py-2 text-sm text-muted-foreground hover:text-foreground hover:bg-muted {navMotion}
										{loggingOut ? 'opacity-50 pointer-events-none' : ''}"
									>
										<User class="w-4 h-4 mr-3" />
										Settings
									</a>

									<a
										href="/notifications"
										onclick={() => handleMenuItemClick('/notifications')}
										class="flex items-center w-full px-4 py-2 text-sm text-muted-foreground hover:text-foreground hover:bg-muted {navMotion}
										{loggingOut ? 'opacity-50 pointer-events-none' : ''}"
									>
										<Activity class="w-4 h-4 mr-3" />
										Activity
									</a>

									<a
										href="/profile?tab=people"
										onclick={() => handleMenuItemClick('/profile?tab=people')}
										class="flex items-center w-full px-4 py-2 text-sm text-muted-foreground hover:text-foreground hover:bg-muted {navMotion}
										{loggingOut ? 'opacity-50 pointer-events-none' : ''}"
									>
										<Users class="w-4 h-4 mr-3" />
										People &amp; agents
									</a>

									{#if showAgentConnectionCta}
										<a
											href="/integrations"
											onclick={() => handleMenuItemClick('/integrations')}
											class="flex items-center w-full px-4 py-2 text-sm text-foreground hover:bg-muted {navMotion}
											{loggingOut ? 'opacity-50 pointer-events-none' : ''}"
										>
											<Plug class="w-4 h-4 mr-3 flex-shrink-0 text-accent" />
											<span class="min-w-0">Connect your AI</span>
										</a>
									{/if}

									{#if hasPendingInvites}
										<a
											href="/invites"
											onclick={() => handleMenuItemClick('/invites')}
											class="flex items-center w-full px-4 py-2 text-sm text-muted-foreground hover:text-foreground hover:bg-muted {navMotion}
											{loggingOut ? 'opacity-50 pointer-events-none' : ''}"
										>
											<span class="ml-7">Project invites</span>
											<span
												class="ml-auto font-mono text-xs tabular-nums text-accent"
											>
												{pendingInviteCount}
											</span>
										</a>
									{/if}

									{#if stripeEnabled}
										<a
											href={subscription?.hasActiveSubscription
												? '/profile?tab=billing'
												: '/pricing'}
											onclick={() =>
												handleMenuItemClick(
													subscription?.hasActiveSubscription
														? '/profile?tab=billing'
														: '/pricing'
												)}
											class="flex items-center w-full px-4 py-2 text-sm text-muted-foreground hover:text-foreground hover:bg-muted {navMotion}
											{loggingOut ? 'opacity-50 pointer-events-none' : ''}"
										>
											<CreditCard class="w-4 h-4 mr-3" />
											{subscription?.hasActiveSubscription
												? 'Billing'
												: 'Upgrade to Pro'}
										</a>
									{/if}

									{#if user?.is_admin}
										<a
											href="/admin"
											onclick={() => handleMenuItemClick('/admin')}
											class="flex items-center w-full px-4 py-2 text-sm text-muted-foreground hover:text-foreground hover:bg-muted {navMotion}
											{loggingOut ? 'opacity-50 pointer-events-none' : ''}"
										>
											<Shield class="w-4 h-4 mr-3" />
											Admin dashboard
										</a>
									{/if}

									<button
										onclick={toggleMode}
										class="flex items-center w-full px-4 py-2 text-sm text-muted-foreground hover:text-foreground hover:bg-muted {navMotion}
										{loggingOut ? 'opacity-50 pointer-events-none' : ''}"
										disabled={loggingOut}
										aria-label="Toggle theme"
									>
										{#if isDark}
											<Sun class="w-4 h-4 mr-3" />
											Light mode
										{:else}
											<Moon class="w-4 h-4 mr-3" />
											Dark mode
										{/if}
									</button>

									<Button
										onclick={handleSignOut}
										disabled={loggingOut}
										variant="ghost"
										size="sm"
										fullWidth
										btnType="container"
										loading={loggingOut}
										class="justify-start w-full px-4 py-2 text-muted-foreground hover:text-foreground hover:bg-muted hover:border-transparent min-h-0 rounded-none font-normal {navMotion}"
									>
										{#if loggingOut}
											<LoaderCircle
												class="w-4 h-4 mr-3 animate-spin motion-reduce:animate-none"
											/>
											Signing out
										{:else}
											<LogOut class="w-4 h-4 mr-3" />
											Sign out
										{/if}
									</Button>
								</div>
							</div>
						{/if}
					</div>
				{:else}
					<!-- Auth buttons for non-authenticated users -->
					<div class="hidden md:flex items-center gap-2">
						<!-- Theme toggle button -->
						<button
							onclick={toggleMode}
							class="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted pressable {navMotion}"
							aria-label="Toggle theme"
						>
							{#if isDark}
								<Sun class="w-4 h-4" />
							{:else}
								<Moon class="w-4 h-4" />
							{/if}
						</button>
						<a
							href={loginHref}
							class="px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground rounded-lg hover:bg-muted {navMotion}"
						>
							Log in
						</a>
						<a
							href={startCta.href}
							onclick={(event) => {
								if (startCta.href.startsWith('#'))
									void handlePublicNavClick(event, startCta.href);
							}}
							class="px-4 py-2 text-xs font-medium text-accent-foreground bg-accent rounded-lg shadow-ink hover:bg-accent/90 pressable tx tx-bloom tx-weak {navMotion}"
						>
							{startCta.label}
						</a>
					</div>

					<!-- Mobile auth menu toggle -->
					<Button
						onclick={toggleMobileMenu}
						data-mobile-menu-button
						variant="outline"
						size="sm"
						btnType="container"
						class="md:hidden flex items-center justify-center h-9 min-h-9 w-9 min-w-9 px-0 rounded-lg border border-border bg-card shadow-ink hover:border-border hover:bg-muted {navMotion} tx tx-grain tx-weak group"
						aria-expanded={showMobileMenu}
						aria-label="Toggle mobile menu"
					>
						{#if showMobileMenu}
							<X
								class="w-4 h-4 text-muted-foreground group-hover:text-foreground {navMotion}"
							/>
						{:else}
							<Menu
								class="w-4 h-4 text-muted-foreground group-hover:text-foreground {navMotion}"
							/>
						{/if}
					</Button>
				{/if}
			</div>
		</div>
	</div>

	<!-- Mobile menu -->
	{#if showMobileMenu}
		<div
			bind:this={mobileMenuElement}
			role="dialog"
			aria-modal="true"
			aria-label="Mobile navigation menu"
			tabindex="-1"
			onkeydown={handleMobileMenuKeydown}
			class="md:hidden border-t border-border bg-card animate-ink-in motion-reduce:animate-none"
			data-mobile-menu
		>
			{#if user}
				<!-- Mobile Navigation -->
				<div class="px-2 pt-2 pb-2 space-y-1">
					{#if showSetupNudge}
						<a
							href="/onboarding"
							onclick={() => handleMenuItemClick('/onboarding')}
							class="flex items-center px-3 py-2 text-base font-medium rounded-lg shadow-ink pressable tx tx-bloom tx-weak {navMotion}
							bg-accent text-accent-foreground hover:bg-accent/90 border border-accent/20
							{loggingOut ? 'opacity-50 pointer-events-none' : ''}
							{loadingLink === '/onboarding' ? loadingAccentClass : ''}"
						>
							{#if isOnOnboarding}
								<LoaderCircle
									class="w-4 h-4 mr-3 animate-spin motion-reduce:animate-none"
								/>
								Setting up ({onboardingProgress}%)
							{:else if onboardingUrgent}
								<AlertCircle class="w-4 h-4 mr-3" />
								Complete setup ({onboardingProgress}%)
							{:else}
								<ListChecks class="w-4 h-4 mr-3" />
								Finish setup ({onboardingProgress}%)
							{/if}
							<ChevronRight class="w-4 h-4 ml-auto" />
						</a>
					{/if}

					{#each navItems as item (item.href)}
						{@const Icon = item.icon}
						<a
							data-sveltekit-preload-data="tap"
							href={item.href}
							onclick={() => handleMenuItemClick(item.href)}
							class="relative flex items-center px-3 py-2 text-base font-medium rounded-lg {navMotion}
							{currentPath === item.href
								? 'text-foreground bg-foreground/[0.06]'
								: 'text-muted-foreground hover:text-foreground hover:bg-muted'}
							{loggingOut ? 'opacity-50 pointer-events-none' : ''}
							{loadingLink === item.href ? 'animate-pulse motion-reduce:animate-none' : ''}"
						>
							<!-- Active route: surface step + accent icon (no underline bar). -->
							<Icon
								class="w-4 h-4 mr-3 {currentPath === item.href
									? 'text-accent'
									: 'text-muted-foreground'}"
							/>
							{item.label}
						</a>
					{/each}
				</div>

				<!-- Mobile User Section -->
				<div class="pt-3 pb-3 border-t border-border">
					<div class="px-3 mb-3">
						<div class="text-base font-medium text-foreground flex items-center">
							{user?.name || 'User'}
							{#if user?.is_admin}
								<span class="ml-2 text-xs font-normal text-muted-foreground">
									Admin
								</span>
							{/if}
							{#if needsOnboarding}
								<div class="ml-2 w-2 h-2 bg-accent rounded-full"></div>
							{/if}
						</div>
						<div class="text-sm text-muted-foreground truncate">
							{user.email}
						</div>
						{#if needsOnboarding}
							<div class="mt-1 text-xs text-accent flex items-center gap-1">
								<AlertCircle class="w-3.5 h-3.5" />
								{isOnOnboarding
									? 'Setting up'
									: `Setup ${onboardingProgress}% complete`}
							</div>
						{/if}
					</div>

					<div class="px-2 space-y-1">
						<a
							href="/profile"
							onclick={() => handleMenuItemClick('/profile')}
							class="flex items-center px-3 py-1.5 text-base text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg {navMotion}
							{loggingOut ? 'opacity-50 pointer-events-none' : ''}"
						>
							<User class="w-4 h-4 mr-3" />
							Settings
						</a>

						<a
							href="/notifications"
							onclick={() => handleMenuItemClick('/notifications')}
							class="flex items-center px-3 py-1.5 text-base text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg {navMotion}
							{loggingOut ? 'opacity-50 pointer-events-none' : ''}"
						>
							<Activity class="w-4 h-4 mr-3" />
							Activity
						</a>

						<a
							href="/profile?tab=people"
							onclick={() => handleMenuItemClick('/profile?tab=people')}
							class="flex items-center px-3 py-1.5 text-base text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg {navMotion}
							{loggingOut ? 'opacity-50 pointer-events-none' : ''}"
						>
							<Users class="w-4 h-4 mr-3" />
							People &amp; agents
						</a>

						<button
							type="button"
							onclick={openAgentWork}
							class="flex w-full items-center rounded-lg px-3 py-1.5 text-base text-muted-foreground hover:bg-muted hover:text-foreground {navMotion}"
						>
							<Bot class="mr-3 h-4 w-4" />
							<span>AI work</span>
							{#if $agentWorkAttentionCount > 0}
								<span
									class="ml-auto font-mono text-xs tabular-nums text-foreground"
								>
									{$agentWorkAttentionCount}
								</span>
							{/if}
						</button>

						{#if emailSuggestionsEnabled}
							<a
								href="/admin/gmail-relevance/review"
								onclick={() => handleMenuItemClick('/admin/gmail-relevance/review')}
								class="flex items-center rounded-lg px-3 py-1.5 text-base text-muted-foreground hover:bg-muted hover:text-foreground {navMotion}"
							>
								<Mail class="mr-3 h-4 w-4" />
								Email suggestions
							</a>
						{/if}

						{#if showAgentConnectionCta}
							<a
								href="/integrations"
								onclick={() => handleMenuItemClick('/integrations')}
								class="flex items-center px-3 py-1.5 text-base text-foreground hover:bg-muted rounded-lg {navMotion}
								{loggingOut ? 'opacity-50 pointer-events-none' : ''}"
							>
								<Plug class="w-4 h-4 mr-3 flex-shrink-0 text-accent" />
								Connect your AI
							</a>
						{/if}

						{#if hasPendingInvites}
							<a
								href="/invites"
								onclick={() => handleMenuItemClick('/invites')}
								class="flex items-center px-3 py-1.5 text-base text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg {navMotion}
								{loggingOut ? 'opacity-50 pointer-events-none' : ''}"
							>
								<span class="ml-7">Project invites</span>
								<span class="ml-auto font-mono text-xs tabular-nums text-accent">
									{pendingInviteCount}
								</span>
							</a>
						{/if}

						{#if stripeEnabled}
							<a
								href={subscription?.hasActiveSubscription
									? '/profile?tab=billing'
									: '/pricing'}
								onclick={() =>
									handleMenuItemClick(
										subscription?.hasActiveSubscription
											? '/profile?tab=billing'
											: '/pricing'
									)}
								class="flex items-center px-3 py-1.5 text-base text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg {navMotion}
								{loggingOut ? 'opacity-50 pointer-events-none' : ''}"
							>
								<CreditCard class="w-4 h-4 mr-3" />
								{subscription?.hasActiveSubscription ? 'Billing' : 'Upgrade to Pro'}
							</a>
						{/if}

						{#if user?.is_admin}
							<a
								href="/admin"
								onclick={() => handleMenuItemClick('/admin')}
								class="flex items-center px-3 py-1.5 text-base text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg {navMotion}
								{loggingOut ? 'opacity-50 pointer-events-none' : ''}"
							>
								<Shield class="w-4 h-4 mr-3" />
								Admin dashboard
							</a>
						{/if}

						<button
							onclick={toggleMode}
							class="flex items-center px-3 py-1.5 text-base text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg w-full {navMotion}
							{loggingOut ? 'opacity-50 pointer-events-none' : ''}"
							disabled={loggingOut}
							aria-label="Toggle theme"
						>
							{#if isDark}
								<Sun class="w-4 h-4 mr-3" />
								Light mode
							{:else}
								<Moon class="w-4 h-4 mr-3" />
								Dark mode
							{/if}
						</button>

						<Button
							onclick={handleSignOut}
							disabled={loggingOut}
							variant="ghost"
							size="md"
							fullWidth
							btnType="container"
							loading={loggingOut}
							class="justify-start px-3 py-1.5 text-muted-foreground hover:bg-muted hover:border-transparent min-h-0 rounded-lg font-normal {navMotion}"
						>
							{#if loggingOut}
								<LoaderCircle
									class="w-4 h-4 mr-3 animate-spin motion-reduce:animate-none"
								/>
								Signing out
							{:else}
								<LogOut class="w-4 h-4 mr-3" />
								Sign out
							{/if}
						</Button>
					</div>
				</div>
			{:else}
				<!-- Mobile auth menu for non-authenticated users -->
				<div class="px-2 pt-2 pb-3 space-y-1">
					{#each publicNavItems as item (item.href)}
						<a
							href={item.href}
							onclick={(event) => handlePublicNavClick(event, item.href)}
							class="block px-3 py-2 text-sm text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg {navMotion}"
						>
							{item.label}
						</a>
					{/each}
					<div class="border-t border-border my-2"></div>
					<button
						onclick={toggleMode}
						class="flex items-center w-full px-3 py-2 text-sm text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg {navMotion}"
						aria-label="Toggle theme"
					>
						{#if isDark}
							<Sun class="w-4 h-4 mr-2" />
							Light mode
						{:else}
							<Moon class="w-4 h-4 mr-2" />
							Dark mode
						{/if}
					</button>
					<a
						href={loginHref}
						onclick={() => handleMenuItemClick(loginHref)}
						class="block px-3 py-2 text-sm text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg {navMotion}"
					>
						Log in
					</a>
					<a
						href={startCta.href}
						onclick={(event) => handlePublicNavClick(event, startCta.href)}
						class="block px-3 py-2 mt-2 text-sm font-medium text-center text-accent-foreground bg-accent hover:bg-accent/90 rounded-lg shadow-ink pressable tx tx-bloom tx-weak {navMotion}"
					>
						{startCta.label}
					</a>
				</div>
			{/if}
		</div>
	{/if}
</nav>

<!-- Agent Chat Modal — stays mounted (hidden) while parked keep-alive so the
     live stream keeps rendering and reopen is a seamless unhide. -->
{#if showChatModal || parkedChat !== null}
	{#await loadAgentChatModal() then { default: AgentChatModal }}
		<AgentChatModal
			bind:this={agentChatModalRef}
			isOpen={showChatModal || parkedChat !== null}
			hidden={!showChatModal}
			contextType={chatLaunch.contextType}
			entityId={chatLaunch.entityId}
			autoInitProject={chatLaunch.autoInitProject}
			initialChatSessionId={chatInitialSessionId}
			initialBrainDumpContext={chatInitialBrainDumpContext}
			initialProjectFocus={chatLaunch.initialProjectFocus}
			initialKnowledgeFocus={chatLaunch.initialKnowledgeFocus}
			initialDraft={chatInitialDraft}
			initialSkillId={chatInitialSkillId}
			onClose={handleChatClose}
			onParked={handleChatParked}
			onSessionChange={(sessionId) => (activeChatSessionId = sessionId)}
			onSessionLoaded={(sessionId) => resumeLinks.complete(sessionId, 'ok')}
			onSessionLoadFailed={(sessionId, reason) => resumeLinks.complete(sessionId, reason)}
		/>
	{/await}
{/if}

{#if DashboardInboxModal && showAiInboxModal}
	<DashboardInboxModal
		isOpen={showAiInboxModal}
		initialSection={aiInboxSection}
		initialOperativeId={aiInboxOperativeId}
		onClose={handleAiInboxClose}
	/>
{/if}

<style>
	/* Keyboard focus rings for the nav's raw <a>/<button> elements.
	   Button-component controls ring themselves (focus-visible:ring-2); Svelte style
	   scoping keeps this off their internal <button>, so there's no double-ring.
	   Mirrors the Footer's a:focus-visible convention. */
	a:focus-visible,
	button:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
		border-radius: 0.5rem;
	}

	/* BuildOS Logo - Bloom effect on OS */
	.logo-os {
		position: relative;
		display: inline-block;
		color: hsl(var(--accent));
		padding: 0 0.08em;
	}

	/* Bloom radial glow behind OS */
	.logo-os::before {
		content: '';
		position: absolute;
		inset: -0.2em -0.15em;
		border-radius: 0.25em;
		/* Soft radial bloom gradient */
		background: radial-gradient(
			ellipse 100% 100% at 50% 55%,
			hsl(var(--accent) / 0.18) 0%,
			hsl(var(--accent) / 0.08) 50%,
			transparent 80%
		);
		z-index: -1;
		pointer-events: none;
		transition: opacity 0.2s ease;
	}

	/* Subtle dot texture overlay */
	.logo-os::after {
		content: '';
		position: absolute;
		inset: -0.15em -0.1em;
		border-radius: 0.2em;
		/* Tiny bloom dots */
		background-image: radial-gradient(
			circle at center,
			hsl(var(--accent) / 0.25) 0.5px,
			transparent 0.5px
		);
		background-size: 3px 3px;
		z-index: -1;
		pointer-events: none;
		opacity: 0.6;
		transition: opacity 0.2s ease;
	}

	/* Hover - intensify the bloom */
	:global(.group:hover) .logo-os::before {
		background: radial-gradient(
			ellipse 110% 110% at 50% 55%,
			hsl(var(--accent) / 0.25) 0%,
			hsl(var(--accent) / 0.12) 50%,
			transparent 85%
		);
	}

	:global(.group:hover) .logo-os::after {
		opacity: 0.8;
	}

	/* Dark mode - slightly brighter bloom */
	:global(.dark) .logo-os::before {
		background: radial-gradient(
			ellipse 100% 100% at 50% 55%,
			hsl(var(--accent) / 0.22) 0%,
			hsl(var(--accent) / 0.1) 50%,
			transparent 80%
		);
	}

	:global(.dark) .logo-os::after {
		background-image: radial-gradient(
			circle at center,
			hsl(var(--accent) / 0.3) 0.5px,
			transparent 0.5px
		);
		opacity: 0.5;
	}
</style>
