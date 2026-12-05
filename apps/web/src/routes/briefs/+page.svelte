<!-- apps/web/src/routes/briefs/+page.svelte -->
<script lang="ts">
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { onMount, onDestroy, type Component } from 'svelte';
	import { page } from '$app/state';
	import { browser } from '$app/environment';
	import { getSupabaseContext } from '$lib/supabase/context';
	import { replaceState } from '$app/navigation';
	import { captureEvent } from '$lib/services/posthog';
	import {
		Calendar,
		Clock,
		ArrowRight,
		RefreshCw,
		Sparkles,
		ChevronLeft,
		ChevronRight,
		Filter,
		Download,
		Eye,
		Trash2,
		Copy,
		X,
		AlertCircle,
		LoaderCircle,
		TrendingUp,
		FileText,
		Plus
	} from 'lucide-svelte';
	import {
		BriefClientService,
		streamingStatus,
		streamingBriefData,
		briefGenerationCompleted
	} from '$lib/services/briefClient.service';
	import type { DailyBrief, StreamingBriefData, StreamingStatus } from '$lib/types/daily-brief';
	import { renderAgentMarkdownContent } from '$lib/utils/markdown';
	import ProjectBriefGrid from '$lib/components/briefs/ProjectBriefGrid.svelte';
	import ConfirmationModal from '$lib/components/ui/ConfirmationModal.svelte';
	import { toastService } from '$lib/stores/toast.store';
	import SEOHead from '$lib/components/SEOHead.svelte';
	import type { PageData } from './$types';
	import { RailwayWorkerService } from '$lib/services/railwayWorker.service';
	import { RealtimeBriefService } from '$lib/services/realtimeBrief.service';
	import FormField from '$lib/components/ui/FormField.svelte';
	import TextInput from '$lib/components/ui/TextInput.svelte';
	import Select from '$lib/components/ui/Select.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import { Settings } from 'lucide-svelte';
	import type { DataMutationSummary } from '$lib/components/agent/agent-chat.types';
	import { briefChatSessionStore } from '$lib/stores/briefChatSession.store';

	let { data }: { data: PageData } = $props();

	const supabaseClient = getSupabaseContext();

	// Initialize with minimal data from server
	let currentDate = $state('');
	let selectedView = $state<'single' | 'list' | 'analytics'>('single');
	let userTimezone = $state('');

	// Brief data - initially empty
	let dailyBrief = $state<DailyBrief | null>(null);
	let projectBriefs = $state<any[]>([]);
	let briefHistory = $state<DailyBrief[]>([]);
	let activeBriefId = $state<string | null>(null);
	let isToday = $state(false);

	// Component state
	let isInitialLoading = $state(true);
	let isLoading = $state(false);
	let error = $state<string | null>(null);
	let isRefreshing = $state(false);

	// Search and filter state
	let searchQuery = $state('');
	let selectedDateRange = $state<'today' | 'week' | 'month' | 'custom'>('today');
	let customStartDate = $state('');
	let customEndDate = $state('');
	let showFilters = $state(false);
	// Derived, not effect-synced: the old effect skipped filtering when history
	// became empty, so the last deleted brief stayed on screen.
	const filteredBriefs = $derived.by(filterBriefs);
	let activeBriefFilterCount = $derived(
		(searchQuery.trim() ? 1 : 0) + (selectedDateRange !== 'today' ? 1 : 0)
	);
	let activeDateRangeLabel = $derived.by(() => {
		if (selectedDateRange === 'week') return 'Last week';
		if (selectedDateRange === 'month') return 'Last month';
		if (selectedDateRange === 'custom') return 'Custom range';
		return 'Today';
	});

	// Modal state
	let showDeleteConfirmation = $state(false);
	let briefToDelete = $state<DailyBrief | null>(null);
	let showSettingsModal = $state(false);
	let BriefAnalyticsDashboardComponent = $state<Component<any, any> | null>(null);
	let BriefsSettingsModalComponent = $state<Component<any, any> | null>(null);
	let briefAnalyticsDashboardPromise: Promise<Component<any, any>> | null = null;
	let briefsSettingsModalPromise: Promise<Component<any, any>> | null = null;

	// Brief chat state
	let showBriefChatModal = $state(false);
	let briefChatBrief = $state<DailyBrief | null>(null);
	let briefChatSessionId = $state<string | null>(null);
	let BriefChatModal = $state<any>(null);

	// Reactive streaming data
	let currentStreamingStatus = $state<StreamingStatus | null>(null);
	let currentStreamingData = $state<StreamingBriefData | null>(null);
	let wasGenerating = $state(false);

	let checkingExistingGeneration = $state(false);
	let railwayWorkerAvailable = $state(false);

	// Next scheduled brief state
	let nextScheduledBrief = $state<{ scheduledFor: string; status: string } | null>(null);
	let isLoadingNextBrief = $state(true);

	async function loadBriefAnalyticsDashboard() {
		if (!briefAnalyticsDashboardPromise) {
			briefAnalyticsDashboardPromise = import(
				'$lib/components/analytics/BriefAnalyticsDashboard.svelte'
			).then((module) => {
				BriefAnalyticsDashboardComponent = module.default;
				return module.default;
			});
		}

		return briefAnalyticsDashboardPromise;
	}

	async function loadBriefsSettingsModal() {
		if (!briefsSettingsModalPromise) {
			briefsSettingsModalPromise = import(
				'$lib/components/briefs/BriefsSettingsModal.svelte'
			).then((module) => {
				BriefsSettingsModalComponent = module.default;
				return module.default;
			});
		}

		return briefsSettingsModalPromise;
	}

	async function openBriefSettings() {
		await loadBriefsSettingsModal();
		showSettingsModal = true;
	}

	$effect(() => {
		if (selectedView === 'analytics') {
			void loadBriefAnalyticsDashboard();
		}
	});

	// Function to get user's timezone
	function getUserTimezone(): string {
		return Intl.DateTimeFormat().resolvedOptions().timeZone;
	}

	// Function to get today's date in user's timezone
	function getTodayInTimezone(timezone: string): string {
		const formatter = new Intl.DateTimeFormat('en-CA', {
			timeZone: timezone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit'
		});
		return formatter.format(new Date());
	}

	// Function to fetch the next scheduled brief time
	async function fetchNextScheduledBrief() {
		if (!browser) return;

		isLoadingNextBrief = true;

		try {
			const response = await fetch('/api/brief-jobs/next-scheduled');

			const payload = await response.json();

			if (!response.ok) {
				throw new Error(
					payload?.error || payload?.message || 'Failed to fetch next scheduled brief'
				);
			}

			nextScheduledBrief =
				payload?.data?.nextScheduledBrief ?? payload?.nextScheduledBrief ?? null;
		} catch (err) {
			console.error('Error fetching next scheduled brief:', err);
			nextScheduledBrief = null;
		} finally {
			isLoadingNextBrief = false;
		}
	}

	// Function to fetch brief data with proper timezone
	async function fetchBriefData(date?: string, view?: string, briefId?: string | null) {
		if (!browser) return;

		isLoading = true;
		error = null;

		try {
			const params = new URLSearchParams();

			// Use provided values or current state
			const fetchDate = date !== undefined ? date : currentDate;
			const fetchView = view !== undefined ? view : selectedView;
			const fetchBriefId = briefId !== undefined ? briefId : activeBriefId;

			if (fetchDate) {
				params.set('date', fetchDate);
			}
			params.set('view', fetchView);
			if (fetchView === 'single' && fetchBriefId) {
				params.set('brief_id', fetchBriefId);
			}
			params.set('timezone', userTimezone);

			const response = await fetch(`/briefs?${params.toString()}`);

			if (!response.ok) {
				throw new Error('Failed to fetch brief data');
			}

			const result = await response.json();

			if (result.success) {
				// Update all the data
				currentDate = result.data.currentDate;
				selectedView = result.data.selectedView;
				dailyBrief = result.data.dailyBrief;
				projectBriefs = result.data.projectBriefs || [];
				briefHistory = result.data.briefHistory || [];
				activeBriefId =
					result.data.activeBriefId ||
					result.data.dailyBrief?.chat_brief_id ||
					result.data.dailyBrief?.id ||
					null;
				isToday = result.data.isToday;

				// Update URL if needed. Start from the address bar (shallow writes such as
				// an open chat's ?chat= never reach page.url) and keep page state.
				const url = new URL(browser ? window.location.href : page.url);
				if (currentDate && currentDate !== url.searchParams.get('date')) {
					url.searchParams.set('date', currentDate);
				}
				if (selectedView !== url.searchParams.get('view')) {
					url.searchParams.set('view', selectedView);
				}
				if (selectedView === 'single' && activeBriefId) {
					url.searchParams.set('brief_id', activeBriefId);
				} else {
					url.searchParams.delete('brief_id');
				}

				// Use replaceState to update URL without navigation
				if (browser) {
					replaceState(url.toString(), { ...page.state });
				}
			} else {
				throw new Error(result.error || 'Failed to load brief data');
			}
		} catch (err) {
			console.error('Error fetching brief data:', err);
			error = err instanceof Error ? err.message : 'Failed to load brief data';
		} finally {
			isLoading = false;
			isInitialLoading = false;
		}
	}

	// Helper function to format date/time in user's timezone
	function formatDateTime(dateString: string, format: 'date' | 'time' | 'full' = 'time'): string {
		if (!dateString) return '';

		const date = new Date(dateString);
		const options: Intl.DateTimeFormatOptions = {
			timeZone: userTimezone
		};

		switch (format) {
			case 'date':
				options.year = 'numeric';
				options.month = 'short';
				options.day = 'numeric';
				break;
			case 'time':
				options.hour = 'numeric';
				options.minute = '2-digit';
				options.hour12 = true;
				break;
			case 'full':
				options.year = 'numeric';
				options.month = 'short';
				options.day = 'numeric';
				options.hour = 'numeric';
				options.minute = '2-digit';
				options.hour12 = true;
				break;
		}

		return new Intl.DateTimeFormat('en-US', options).format(date);
	}

	// Subscribe to streaming stores
	const unsubscribeStatus = streamingStatus.subscribe(async (status) => {
		const previousStatus = currentStreamingStatus;
		currentStreamingStatus = status;

		// Track if we were generating
		if (status.isGenerating) {
			wasGenerating = true;
		}

		// Handle completion - when isGenerating goes from true to false and currentStep is 'completed'
		if (
			wasGenerating &&
			!status.isGenerating &&
			status.currentStep === 'completed' &&
			previousStatus?.isGenerating
		) {
			wasGenerating = false;
		}

		// Handle errors
		if (status.error && status.currentStep === 'error') {
			wasGenerating = false;
			error = status.error;
		}
	});

	const unsubscribeData = streamingBriefData.subscribe((data) => {
		currentStreamingData = data;
	});

	// Subscribe to completion events
	const unsubscribeCompletion = briefGenerationCompleted.subscribe(async (event) => {
		if (event && event.briefDate === currentDate) {
			await handleGenerationComplete();
		}
	});

	// Handle generation completion
	async function handleGenerationComplete() {
		if (isRefreshing) return;

		isRefreshing = true;

		try {
			// Add a delay to ensure database writes are complete
			await new Promise((resolve) => setTimeout(resolve, 1000));

			// Refresh the page data
			await refreshPageData();

			// If still no data, try once more after a longer delay
			if (!dailyBrief && isToday) {
				await new Promise((resolve) => setTimeout(resolve, 2000));
				await refreshPageData();
			}
		} finally {
			isRefreshing = false;
		}
	}

	// Initialize on mount
	onMount(async () => {
		// Get user's timezone from browser
		userTimezone = getUserTimezone();

		// Parse initial URL params
		const urlParams = new URLSearchParams(page.url.search);
		const dateParam = urlParams.get('date');
		const viewParam = urlParams.get('view');
		const briefIdParam = urlParams.get('brief_id');

		// Set initial view
		selectedView = (viewParam as 'single' | 'list' | 'analytics') || 'single';

		// If no date was provided, use today in user's timezone
		currentDate = dateParam || getTodayInTimezone(userTimezone);
		activeBriefId = briefIdParam;

		// Fetch initial data with proper timezone
		await fetchBriefData(currentDate, selectedView, activeBriefId);

		if (dailyBrief) {
			captureEvent('brief_viewed', {
				brief_id: dailyBrief.id,
				brief_date: currentDate
			});
		}

		// Fetch next scheduled brief time
		await fetchNextScheduledBrief();

		// Check Railway worker availability
		railwayWorkerAvailable = await RailwayWorkerService.isWorkerAvailable();

		// Check for existing generation
		if (isToday) {
			checkingExistingGeneration = true;
			try {
				if (railwayWorkerAvailable) {
					const user = data.user;
					if (user) {
						const { isGenerating, job } = await RailwayWorkerService.isBriefGenerating(
							user.id,
							currentDate
						);
						if (isGenerating) {
							error = `Brief generation is in progress${job ? ` (${job.status})` : ''}. The brief will appear when complete.`;
						}
					}
				} else {
					const isCurrentlyGenerating = await BriefClientService.isGenerating(
						currentDate,
						data.user
					);
					if (isCurrentlyGenerating) {
						error =
							'Brief generation is currently in progress. The brief will appear when complete.';
					}
				}
			} catch (err) {
				console.error('Error checking existing generation:', err);
			} finally {
				checkingExistingGeneration = false;
			}
		}
	});

	onDestroy(() => {
		unsubscribeStatus();
		unsubscribeData();
		unsubscribeCompletion();
		BriefClientService.cancelGeneration();
		// Clean up realtime service when leaving the page
		RealtimeBriefService.cleanup();
	});

	async function generateDailyBrief(forceRegenerate = false) {
		if (currentStreamingStatus?.isGenerating || checkingExistingGeneration) return;

		error = null;
		if (forceRegenerate) {
			// Regeneration creates a fresh snapshot; clear explicit pin to prior brief_id.
			activeBriefId = null;
		}

		try {
			// Pass timezone and supabase client along with other options
			await BriefClientService.startStreamingGeneration({
				briefDate: currentDate,
				forceRegenerate,
				user: data.user,
				timezone: userTimezone,
				supabaseClient
			});
		} catch (err) {
			console.error('Error starting generation:', err);
			const errorMessage =
				err instanceof Error ? err.message : 'Failed to start brief generation';
			toastService.error(errorMessage);
		}
	}

	function cancelGeneration() {
		BriefClientService.cancelGeneration();
		error = null;
	}

	async function refreshPageData() {
		try {
			await fetchBriefData();
		} catch (err) {
			console.error('Error refreshing page data:', err);
			toastService.error('Failed to refresh page data');
		}
	}

	function filterBriefs(): DailyBrief[] {
		let filtered = [...briefHistory];

		// Filter by search query
		if (searchQuery.trim()) {
			const query = searchQuery.toLowerCase();
			filtered = filtered.filter(
				(brief) =>
					brief.summary_content.toLowerCase().includes(query) ||
					brief.insights?.toLowerCase().includes(query) ||
					brief.priority_actions?.some((action) => action.toLowerCase().includes(query))
			);
		}

		// Filter by date range
		if (selectedDateRange !== 'today') {
			const now = new Date();
			let startDate: Date;

			switch (selectedDateRange) {
				case 'week':
					startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
					break;
				case 'month':
					startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
					break;
				case 'custom':
					if (customStartDate && customEndDate) {
						filtered = filtered.filter(
							(brief) =>
								brief.brief_date >= customStartDate &&
								brief.brief_date <= customEndDate
						);
					}
					return filtered;
				default:
					return filtered;
			}

			const startDateString = startDate.toISOString().slice(0, 10);
			filtered = filtered.filter((brief) => brief.brief_date >= startDateString);
		}

		return filtered;
	}

	function clearSearchFilter() {
		searchQuery = '';
	}

	function clearDateRangeFilter() {
		selectedDateRange = 'today';
		customStartDate = '';
		customEndDate = '';
	}

	function clearBriefFilters() {
		clearSearchFilter();
		clearDateRangeFilter();
	}

	function navigateDate(direction: 'prev' | 'next') {
		// Step the civil date in UTC. Mixing a UTC parse with local setDate got
		// stuck on (or skipped) the day of a DST change.
		const [year, month, day] = currentDate.split('-').map(Number);
		if (!year || !month || !day) return;
		const step = direction === 'prev' ? -1 : 1;
		const date = new Date(Date.UTC(year, month - 1, day + step));
		const newDate = date.toISOString().slice(0, 10);

		currentDate = newDate;
		activeBriefId = null;
		fetchBriefData(newDate);
	}

	function goToToday() {
		const todayDate = getTodayInTimezone(userTimezone);
		currentDate = todayDate;
		activeBriefId = null;
		fetchBriefData(todayDate);
	}

	function changeView(newView: 'single' | 'list' | 'analytics') {
		selectedView = newView;
		if (newView === 'analytics') {
			void loadBriefAnalyticsDashboard();
		}
		if (newView !== 'single') {
			activeBriefId = null;
		}
		fetchBriefData(currentDate, newView, newView === 'single' ? activeBriefId : null);
	}

	function selectBriefSnapshot(brief: DailyBrief) {
		const briefId = getBriefChatKey(brief);
		currentDate = brief.brief_date;
		selectedView = 'single';
		activeBriefId = briefId;
		fetchBriefData(brief.brief_date, 'single', briefId);
	}

	async function exportBrief(brief: DailyBrief) {
		try {
			await BriefClientService.exportBrief(brief);
			toastService.success('Brief exported successfully');
		} catch (err) {
			console.error('Error exporting brief:', err);
			toastService.error('Failed to export brief');
		}
	}

	async function copyBrief(brief: DailyBrief) {
		try {
			await BriefClientService.copyBrief(brief);
			toastService.success('Brief copied to clipboard');
		} catch (err) {
			console.error('Error copying brief:', err);
			toastService.error('Failed to copy brief');
		}
	}

	function showDeleteBriefConfirmation(brief: DailyBrief) {
		briefToDelete = brief;
		showDeleteConfirmation = true;
	}

	async function confirmDeleteBrief() {
		if (!briefToDelete) return;

		try {
			await BriefClientService.deleteBrief(briefToDelete.id);
			await refreshPageData();
			toastService.success('Brief deleted successfully');
		} catch (err) {
			console.error('Error deleting brief:', err);
			toastService.error('Failed to delete brief');
		} finally {
			showDeleteConfirmation = false;
			briefToDelete = null;
		}
	}

	function cancelDeleteBrief() {
		showDeleteConfirmation = false;
		briefToDelete = null;
	}

	// Calculate overall progress percentage
	let overallProgress = $derived(
		currentStreamingStatus
			? Math.round(
					(currentStreamingStatus.progress.projects.completed /
						Math.max(1, currentStreamingStatus.progress.projects.total)) *
						100
				)
			: 0
	);

	// Brief chat handlers
	function getBriefChatKey(brief: DailyBrief): string {
		return brief.chat_brief_id || brief.id;
	}

	async function handleBriefChat(brief: DailyBrief) {
		// Lazy load BriefChatModal (two-pane brief + chat modal)
		if (!BriefChatModal) {
			try {
				const module = await import('$lib/components/briefs/BriefChatModal.svelte');
				BriefChatModal = module.default;
			} catch (err) {
				console.error('Failed to load BriefChatModal:', err);
				return;
			}
		}

		briefChatSessionId = briefChatSessionStore.get(getBriefChatKey(brief));
		briefChatBrief = brief;
		showBriefChatModal = true;
	}

	function handleBriefChatClose(summary?: DataMutationSummary) {
		// Record session for future resumption
		if (briefChatBrief && summary?.sessionId) {
			briefChatSessionStore.set(getBriefChatKey(briefChatBrief), summary.sessionId);
		}

		showBriefChatModal = false;

		// If mutations happened during chat, refresh brief data
		if (summary?.hasChanges) {
			fetchBriefData();
		}

		briefChatBrief = null;
		briefChatSessionId = null;
	}

	// View configurations
	const viewConfigs = [
		{ id: 'single' as const, label: 'Today', icon: FileText },
		{ id: 'list' as const, label: 'History', icon: Calendar },
		{ id: 'analytics' as const, label: 'Analytics', icon: TrendingUp }
	];

	// Show generated brief from streaming data ONLY while actively generating
	let displayDailyBrief = $derived.by(() => {
		if (isToday && currentStreamingData?.mainBrief && currentStreamingStatus?.isGenerating) {
			const now = new Date().toISOString();
			const baseBrief =
				dailyBrief ??
				({
					id: currentStreamingData.mainBrief.id || `streaming-${currentDate || now}`,
					user_id: data.user?.id ?? '',
					brief_date:
						currentDate || getTodayInTimezone(userTimezone || getUserTimezone()),
					summary_content: currentStreamingData.mainBrief.content,
					priority_actions: currentStreamingData.mainBrief.priority_actions || [],
					generation_status: 'pending',
					generation_started_at: now,
					generation_completed_at: now,
					created_at: now,
					updated_at: now
				} satisfies DailyBrief);

			return {
				...baseBrief,
				id: currentStreamingData.mainBrief.id || baseBrief.id,
				summary_content: currentStreamingData.mainBrief.content,
				priority_actions: currentStreamingData.mainBrief.priority_actions,
				generation_completed_at: now
			};
		}

		return dailyBrief;
	});

	// Show project briefs from streaming data ONLY while actively generating
	let displayProjectBriefs = $derived(
		isToday &&
			(currentStreamingData?.projectBriefs?.length ?? 0) > 0 &&
			currentStreamingStatus?.isGenerating
			? (currentStreamingData?.projectBriefs ?? projectBriefs)
			: projectBriefs
	);
</script>

<SEOHead
	title="Daily Briefs - BuildOS | AI-Generated Project Insights & Priority Actions"
	description="Stay on top of your projects and goals with AI-generated daily briefs. Get personalized insights, priority actions, and project updates delivered to your inbox."
	canonical="https://build-os.com/briefs"
	keywords="BuildOS daily briefs, AI project summaries, productivity insights, task prioritization, project updates"
	noindex={true}
/>

<!-- Show loading state for initial load -->
{#if isInitialLoading}
	<div class="min-h-screen bg-background flex items-center justify-center">
		<div class="text-center">
			<LoaderCircle class="w-8 h-8 text-accent animate-spin mx-auto mb-4" />
			<p class="text-sm text-muted-foreground">Loading briefs...</p>
		</div>
	</div>
{:else}
	<div class="min-h-screen bg-background">
		<div class="mx-auto max-w-7xl px-2 sm:px-4 lg:px-6 py-2 sm:py-4 lg:py-6">
			<!-- Improved Header -->
			<div class="mb-3 sm:mb-4">
				<!-- Main Header -->
				<div class="flex items-center justify-between mb-2 sm:mb-4">
					<div class="flex items-center min-w-0">
						<Calendar class="w-5 h-5 sm:w-6 sm:h-6 mr-2 text-accent shrink-0" />
						<div class="min-w-0">
							<h1 class="text-lg sm:text-xl font-bold text-foreground truncate">
								Daily Briefs
							</h1>
							<p class="hidden sm:block text-sm text-muted-foreground">
								AI-generated insights and priority actions
							</p>
						</div>
					</div>
					<div class="flex items-center space-x-2 shrink-0">
						<!-- Next Scheduled Brief Display (desktop; mobile gets the
						     compact line below the header) -->
						{#if isLoadingNextBrief}
							<div class="hidden sm:flex items-center text-sm text-muted-foreground">
								<LoaderCircle class="w-4 h-4 mr-2 animate-spin" />
								<span>Loading...</span>
							</div>
						{:else if nextScheduledBrief}
							<div
								class="hidden sm:flex items-center text-sm text-muted-foreground bg-accent/10 px-3 py-2 rounded-lg border border-accent/30"
							>
								<Clock class="w-4 h-4 mr-2 text-accent" />
								<span class="font-medium">Next Brief:</span>
								<span class="ml-1"
									>{formatDateTime(nextScheduledBrief.scheduledFor, 'full')}</span
								>
							</div>
						{/if}

						<Button
							type="button"
							onclick={openBriefSettings}
							variant="ghost"
							size="sm"
							class="flex items-center gap-2 px-2 sm:px-3 py-2"
							icon={Settings}
							aria-label="Brief settings"
						>
							<span class="hidden sm:inline">Settings</span>
						</Button>
					</div>
				</div>

				<!-- Mobile: compact next-brief line, always visible (was hidden
				     behind the hamburger menu) -->
				{#if nextScheduledBrief}
					<div
						class="sm:hidden flex items-center gap-1.5 text-xs text-muted-foreground mb-2 min-w-0"
					>
						<Clock class="w-3.5 h-3.5 text-accent shrink-0" />
						<span class="font-medium shrink-0">Next:</span>
						<span class="truncate"
							>{formatDateTime(nextScheduledBrief.scheduledFor, 'full')}</span
						>
					</div>
				{/if}

				<!-- Desktop Navigation Bar -->
				<div class="hidden sm:block">
					<div
						class="bg-card rounded-lg shadow-ink border border-border p-4 tx tx-frame tx-weak"
					>
						<div class="flex items-center justify-between">
							<!-- View Tabs -->
							<div class="flex bg-muted rounded-lg p-1">
								{#each viewConfigs as view (view.id)}
									<Button
										type="button"
										onclick={() => changeView(view.id)}
										variant={selectedView === view.id ? 'primary' : 'ghost'}
										size="sm"
										class={selectedView === view.id
											? 'bg-card text-accent shadow-ink'
											: 'text-muted-foreground hover:text-foreground'}
										icon={view.icon}
									>
										{view.label}
									</Button>
								{/each}
							</div>

							{#if selectedView === 'single'}
								<!-- Date Navigation -->
								<div class="flex items-center gap-3">
									{#if !isToday}
										<Button
											type="button"
											onclick={goToToday}
											variant="primary"
											size="sm"
											class="bg-accent text-accent-foreground hover:bg-accent/90"
										>
											Today
										</Button>
									{/if}

									<div class="flex items-center bg-muted rounded-lg">
										<Button
											type="button"
											onclick={() => navigateDate('prev')}
											variant="ghost"
											size="sm"
											class="p-2 rounded-l-lg rounded-r-none hover:bg-muted"
											aria-label="Previous day"
											icon={ChevronLeft}
										></Button>

										<div class="px-4 py-2 min-w-[140px] text-center">
											<span class="text-sm font-medium text-foreground">
												{BriefClientService.formatDisplayDate(currentDate)}
											</span>
										</div>

										<Button
											type="button"
											onclick={() => navigateDate('next')}
											variant="ghost"
											size="sm"
											class="p-2 rounded-r-lg rounded-l-none hover:bg-muted"
											disabled={isToday}
											aria-label="Next day"
											icon={ChevronRight}
										></Button>
									</div>
								</div>
							{:else if selectedView === 'list'}
								<Button
									type="button"
									onclick={() => (showFilters = !showFilters)}
									variant={showFilters || activeBriefFilterCount > 0
										? 'outline'
										: 'ghost'}
									size="sm"
									class="p-2 text-muted-foreground hover:text-foreground"
									title="Toggle filters"
									aria-label="Toggle brief filters"
									aria-expanded={showFilters}
									icon={Filter}
								></Button>
							{/if}
						</div>
					</div>
				</div>

				<!-- Mobile View Navigation: always-visible segmented control (was a
				     vertical stack of full-width buttons behind a hamburger) -->
				<div class="sm:hidden flex bg-muted rounded-lg p-1">
					{#each viewConfigs as view (view.id)}
						<Button
							type="button"
							onclick={() => changeView(view.id)}
							variant={selectedView === view.id ? 'primary' : 'ghost'}
							size="sm"
							class="flex-1 {selectedView === view.id
								? 'bg-card text-accent shadow-ink'
								: 'text-muted-foreground hover:text-foreground'}"
							icon={view.icon}
						>
							{view.label}
						</Button>
					{/each}
				</div>

				{#if selectedView === 'list'}
					<div class="mt-2 flex items-center gap-2 sm:hidden">
						<Button
							type="button"
							onclick={() => (showFilters = !showFilters)}
							variant={showFilters || activeBriefFilterCount > 0
								? 'outline'
								: 'ghost'}
							size="sm"
							class="flex-1 justify-start"
							icon={Filter}
							aria-expanded={showFilters}
						>
							Filters
							{#if activeBriefFilterCount > 0}
								<span
									class="ml-auto rounded-full bg-accent/15 px-1.5 py-0.5 text-2xs font-semibold text-accent"
								>
									{activeBriefFilterCount}
								</span>
							{/if}
						</Button>
					</div>

					{#if activeBriefFilterCount > 0}
						<div
							class="mt-2 flex min-w-0 flex-wrap items-center gap-1.5"
							aria-label="Active brief filters"
						>
							{#if searchQuery.trim()}
								<button
									type="button"
									onclick={clearSearchFilter}
									class="inline-flex max-w-full min-w-0 items-center gap-1 rounded-full border border-accent/30 bg-accent/10 px-2 py-1 text-2xs font-medium text-accent transition-colors hover:bg-accent/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
									aria-label={`Clear search filter ${searchQuery.trim()}`}
								>
									<span class="max-w-48 truncate"
										>Search: {searchQuery.trim()}</span
									>
									<X class="h-3 w-3 shrink-0" />
								</button>
							{/if}
							{#if selectedDateRange !== 'today'}
								<button
									type="button"
									onclick={clearDateRangeFilter}
									class="inline-flex items-center gap-1 rounded-full border border-accent/30 bg-accent/10 px-2 py-1 text-2xs font-medium text-accent transition-colors hover:bg-accent/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
									aria-label={`Clear date filter ${activeDateRangeLabel}`}
								>
									{activeDateRangeLabel}
									<X class="h-3 w-3 shrink-0" />
								</button>
							{/if}
							<button
								type="button"
								onclick={clearBriefFilters}
								class="rounded-md px-1.5 py-1 text-2xs font-medium text-muted-foreground transition-colors hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							>
								Clear filters
							</button>
						</div>
					{/if}
				{/if}

				<!-- Mobile Date Navigation (for single view) -->
				{#if selectedView === 'single'}
					<div class="sm:hidden mt-4">
						<div
							class="flex items-center justify-between bg-card rounded-lg shadow-ink border border-border p-2"
						>
							<Button
								type="button"
								onclick={() => navigateDate('prev')}
								variant="ghost"
								size="sm"
								class="p-2"
								aria-label="Previous day"
								icon={ChevronLeft}
							></Button>

							<div class="flex-1 text-center">
								<span class="text-sm font-medium text-foreground">
									{BriefClientService.formatDisplayDate(currentDate)}
								</span>
							</div>

							<Button
								type="button"
								onclick={() => navigateDate('next')}
								variant="ghost"
								size="sm"
								class="p-2"
								disabled={isToday}
								aria-label="Next day"
								icon={ChevronRight}
							></Button>
						</div>

						{#if !isToday}
							<Button
								type="button"
								onclick={goToToday}
								variant="primary"
								size="sm"
								class="w-full mt-2 bg-accent/15 text-accent hover:bg-accent/25"
							>
								Go to Today
							</Button>
						{/if}
					</div>
				{/if}
			</div>

			<!-- Mobile-Optimized Streaming Progress -->
			{#if currentStreamingStatus?.isGenerating}
				<div
					class="bg-card border border-accent/30 rounded-lg p-3 sm:p-4 mb-4 sm:mb-6 shadow-ink"
				>
					<div class="flex items-center justify-between mb-3">
						<div class="flex items-center flex-1">
							<LoaderCircle
								class="w-4 h-4 sm:w-5 sm:h-5 text-accent animate-spin mr-2 sm:mr-3 flex-shrink-0"
							/>
							<div class="min-w-0">
								<h3
									class="text-sm sm:text-base font-semibold text-foreground truncate"
								>
									Generating Brief
								</h3>
								<p class="text-xs sm:text-sm text-accent truncate">
									{currentStreamingStatus.message}
								</p>
							</div>
						</div>
						<Button
							type="button"
							onclick={cancelGeneration}
							variant="ghost"
							size="sm"
							class="p-1 sm:p-1.5 text-muted-foreground hover:text-destructive ml-2"
							title="Cancel"
							icon={X}
						></Button>
					</div>

					{#if currentStreamingStatus.progress.projects.total > 0}
						<div class="space-y-2">
							<div class="flex justify-between text-xs text-muted-foreground">
								<span
									>Progress: {currentStreamingStatus.progress.projects
										.completed}/{currentStreamingStatus.progress.projects
										.total}</span
								>
								<span>{overallProgress}%</span>
							</div>
							<div class="w-full bg-muted rounded-full h-1.5 sm:h-2">
								<div
									class="bg-accent h-1.5 sm:h-2 rounded-full transition-all duration-500"
									style="width: {overallProgress}%"
								></div>
							</div>
						</div>
					{/if}
				</div>
			{/if}

			<!-- Mobile-Optimized Error Display -->
			{#if error || currentStreamingStatus?.error}
				<div
					class="bg-destructive/10 border border-destructive/30 rounded-lg p-3 mb-4 sm:mb-6"
				>
					<div class="flex items-start">
						<AlertCircle class="w-4 h-4 mr-2 text-destructive flex-shrink-0 mt-0.5" />
						<p class="text-xs sm:text-sm text-destructive flex-1">
							{error || currentStreamingStatus?.error}
						</p>
						<Button
							type="button"
							onclick={() => (error = null)}
							variant="ghost"
							size="sm"
							class="ml-2 p-0 text-destructive hover:text-destructive/80"
							icon={X}
						></Button>
					</div>
				</div>
			{/if}

			<!-- Main Content -->
			{#if selectedView === 'analytics'}
				{#if BriefAnalyticsDashboardComponent}
					<BriefAnalyticsDashboardComponent />
				{:else}
					<div
						class="bg-card rounded-lg border border-border p-8 text-center text-sm text-muted-foreground"
					>
						Loading analytics...
					</div>
				{/if}
			{:else if selectedView === 'list'}
				<!-- Mobile-Optimized Filters Panel -->
				{#if showFilters}
					<div
						class="bg-card rounded-lg shadow-ink p-3 sm:p-4 mb-4 sm:mb-6 border border-border"
					>
						<div class="space-y-3 sm:grid sm:grid-cols-3 sm:gap-4 sm:space-y-0">
							<div class="sm:col-span-3 md:col-span-1">
								<div class="block text-xs font-medium text-muted-foreground mb-1">
									Search
								</div>
								<TextInput
									type="text"
									bind:value={searchQuery}
									placeholder="Search briefs..."
									size="sm"
								/>
							</div>

							<FormField label="Date Range" labelFor="dateRange">
								<Select id="dateRange" bind:value={selectedDateRange} size="sm">
									<option value="today">Today</option>
									<option value="week">Last Week</option>
									<option value="month">Last Month</option>
									<option value="custom">Custom Range</option>
								</Select>
							</FormField>

							{#if selectedDateRange === 'custom'}
								<div class="grid grid-cols-2 gap-2 sm:col-span-3 md:col-span-1">
									<FormField label="Start" labelFor="customStartDate" size="sm">
										<TextInput
											id="customStartDate"
											type="date"
											bind:value={customStartDate}
											size="sm"
										/>
									</FormField>
									<FormField label="End" labelFor="customEndDate" size="sm">
										<TextInput
											id="customEndDate"
											type="date"
											bind:value={customEndDate}
											size="sm"
										/>
									</FormField>
								</div>
							{/if}
						</div>
					</div>
				{/if}

				<!-- Mobile-Optimized Brief History List -->
				{#if isLoading}
					<div class="space-y-3 sm:space-y-4">
						{#each Array(3)}
							<div class="bg-card rounded-lg shadow-ink p-3 sm:p-4 animate-pulse">
								<div class="h-3 bg-muted rounded w-1/4 mb-2"></div>
								<div class="h-4 bg-muted rounded w-3/4 mb-3"></div>
								<div class="space-y-2">
									<div class="h-2 bg-muted rounded"></div>
									<div class="h-2 bg-muted rounded w-5/6"></div>
								</div>
							</div>
						{/each}
					</div>
				{:else if filteredBriefs.length > 0}
					<div class="space-y-3 sm:space-y-4">
						{#each filteredBriefs as brief (brief.id)}
							<div
								{@attach staggerIn()}
								class="bg-card rounded-lg shadow-ink hover:shadow-ink-strong transition-all duration-200 border border-border"
							>
								<div class="p-3 sm:p-4">
									<div
										class="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-3"
									>
										<div class="mb-2 sm:mb-0">
											<h3
												class="text-sm sm:text-base font-semibold text-foreground"
											>
												{BriefClientService.formatDisplayDate(
													brief.brief_date
												)}
											</h3>
											<div
												class="flex items-center text-xs text-muted-foreground"
											>
												<Clock class="mr-1 h-3 w-3" />
												{formatDateTime(
													brief.generation_completed_at || '',
													'time'
												)}
											</div>
										</div>

										<div class="flex items-center space-x-1 sm:space-x-1">
											<Button
												type="button"
												onclick={() => selectBriefSnapshot(brief)}
												variant="ghost"
												size="sm"
												class="p-1.5 text-muted-foreground hover:text-accent hover:bg-accent/10"
												title="View"
												icon={Eye}
											></Button>
											<Button
												type="button"
												onclick={() => copyBrief(brief)}
												variant="ghost"
												size="sm"
												class="p-1.5 text-muted-foreground hover:text-success hover:bg-success/10"
												title="Copy"
												icon={Copy}
											></Button>
											<Button
												type="button"
												onclick={() => exportBrief(brief)}
												variant="ghost"
												size="sm"
												class="p-1.5 text-muted-foreground hover:text-accent hover:bg-accent/10"
												title="Export"
												icon={Download}
											></Button>
											<Button
												type="button"
												onclick={() => showDeleteBriefConfirmation(brief)}
												variant="ghost"
												size="sm"
												class="p-1.5 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
												title="Delete"
												icon={Trash2}
											></Button>
										</div>
									</div>

									<div
										class="text-xs sm:text-sm text-muted-foreground line-clamp-2 mb-3"
									>
										{brief.summary_content.substring(0, 200)}
										{brief.summary_content.length > 200 ? '...' : ''}
									</div>

									{#if brief.priority_actions && brief.priority_actions.length > 0}
										<div class="flex flex-wrap gap-1">
											<!-- eslint-disable-next-line svelte/require-each-key -- Generated priority actions are strings and can repeat. -->
											{#each brief.priority_actions.slice(0, 3) as action}
												<span
													class="px-1.5 py-0.5 text-xs bg-accent/15 text-accent rounded"
												>
													{action.length > 30
														? action.substring(0, 30) + '...'
														: action}
												</span>
											{/each}
											{#if brief.priority_actions.length > 3}
												<span
													class="px-1.5 py-0.5 text-xs bg-muted text-muted-foreground rounded"
												>
													+{brief.priority_actions.length - 3}
												</span>
											{/if}
										</div>
									{/if}
								</div>
							</div>
						{/each}
					</div>
				{:else}
					<div class="text-center py-8 sm:py-12">
						<div
							class="bg-card rounded-lg p-4 sm:p-6 max-w-md mx-auto border border-border"
						>
							<Calendar
								class="h-10 w-10 sm:h-12 sm:w-12 text-muted-foreground mx-auto mb-3"
							/>
							<h3 class="text-base sm:text-lg font-semibold text-foreground mb-2">
								No Briefs Found
							</h3>
							<p class="text-xs sm:text-sm text-muted-foreground">
								{searchQuery
									? 'Try adjusting your search or filters.'
									: 'Generate some daily briefs to see them here.'}
							</p>
						</div>
					</div>
				{/if}
			{:else}
				<!-- Single Day View -->
				{#if !displayDailyBrief && !currentStreamingStatus?.isGenerating && !isRefreshing}
					<!-- Mobile-Optimized Empty State -->
					<div class="text-center py-8 sm:py-12">
						<div
							class="bg-card rounded-lg p-4 sm:p-6 max-w-lg mx-auto border border-border"
						>
							<div
								class="bg-accent/15 rounded-full w-14 h-14 sm:w-16 sm:h-16 flex items-center justify-center mx-auto mb-4"
							>
								<Sparkles class="h-7 w-7 sm:h-8 sm:w-8 text-accent" />
							</div>
							<h3 class="text-lg sm:text-xl font-semibold text-foreground mb-3">
								No Brief Available
							</h3>
							<p class="text-xs sm:text-sm text-muted-foreground mb-6">
								{isToday
									? "Generate your daily brief to get started with today's priorities and insights."
									: 'No brief was generated for this date.'}
							</p>

							{#if isToday}
								<Button
									type="button"
									onclick={() => generateDailyBrief()}
									disabled={currentStreamingStatus?.isGenerating ||
										checkingExistingGeneration}
									loading={checkingExistingGeneration ||
										currentStreamingStatus?.isGenerating}
									variant="primary"
									size="md"
									class="shadow-ink w-full sm:w-auto"
									btnType="container"
								>
									{#if checkingExistingGeneration}
										Checking...
									{:else if currentStreamingStatus?.isGenerating}
										Generating...
									{:else}
										<Plus class="mr-2 h-4 w-4" />
										Generate Brief
									{/if}
								</Button>
							{/if}
						</div>
					</div>
				{:else if displayDailyBrief}
					<!-- Mobile-Optimized Main Brief Card -->
					<div
						class="bg-card rounded-lg shadow-ink p-4 sm:p-6 mb-4 sm:mb-6 border border-border"
					>
						<div
							class="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-4"
						>
							<h2 class="text-lg sm:text-xl font-bold text-foreground mb-2 sm:mb-0">
								Daily Brief
							</h2>
							<div
								class="flex items-center justify-between sm:justify-end sm:space-x-2"
							>
								<div class="flex items-center text-xs text-muted-foreground">
									<Clock class="w-3 h-3 mr-1" />
									{displayDailyBrief.generation_completed_at
										? formatDateTime(
												displayDailyBrief.generation_completed_at,
												'time'
											)
										: 'Just now'}
								</div>
								<div class="flex items-center space-x-1 ml-3 sm:ml-0">
									<Button
										type="button"
										onclick={() => exportBrief(displayDailyBrief)}
										variant="ghost"
										size="sm"
										class="p-1.5 text-muted-foreground hover:text-accent hover:bg-accent/10"
										title="Export"
										icon={Download}
									></Button>
									<Button
										type="button"
										onclick={() => copyBrief(displayDailyBrief)}
										variant="ghost"
										size="sm"
										class="p-1.5 text-muted-foreground hover:text-success hover:bg-success/10"
										title="Copy"
										icon={Copy}
									></Button>
									<Button
										type="button"
										onclick={() => generateDailyBrief(true)}
										disabled={currentStreamingStatus?.isGenerating}
										variant="ghost"
										size="sm"
										class="p-1.5 text-muted-foreground hover:text-accent hover:bg-accent/10"
										title="Regenerate"
										icon={currentStreamingStatus?.isGenerating
											? LoaderCircle
											: RefreshCw}
									></Button>
									<!-- The brief's chat: the brief beside a chat that has read it. -->
									<Button
										type="button"
										onclick={() => handleBriefChat(displayDailyBrief)}
										variant="outline"
										size="sm"
										class="ml-1 gap-1.5 py-1 pl-1 pr-2.5 text-xs"
										title="Chat about this brief"
										aria-label="Chat about this brief"
									>
										<img
											src="/brain-bolt.webp"
											alt=""
											class="h-6 w-6 shrink-0 rounded object-cover"
											width="24"
											height="24"
											decoding="async"
										/>
										<span class="hidden sm:inline">Chat about this brief</span>
									</Button>
								</div>
							</div>
						</div>

						<div
							class="prose prose-gray dark:prose-invert max-w-none prose-sm
							prose-headings:text-foreground prose-p:text-muted-foreground prose-li:text-muted-foreground
							prose-strong:text-foreground prose-a:text-accent prose-blockquote:text-muted-foreground
							prose-headings:text-base sm:prose-headings:text-lg
							prose-p:text-sm sm:prose-p:text-base
							prose-li:text-sm sm:prose-li:text-base"
						>
							<!-- eslint-disable-next-line svelte/no-at-html-tags -- renderAgentMarkdownContent sanitizes the daily brief summary. -->
							{@html renderAgentMarkdownContent(displayDailyBrief.summary_content)}
						</div>

						{#if displayDailyBrief.priority_actions?.length}
							<div
								class="mt-4 sm:mt-6 p-3 sm:p-4 bg-accent/10 rounded-lg border border-accent/30"
							>
								<h3
									class="font-medium text-accent mb-2 sm:mb-3 flex items-center text-sm"
								>
									<ArrowRight class="w-3 h-3 sm:w-4 sm:h-4 mr-1.5 sm:mr-2" />
									Priority Actions
								</h3>
								<ul class="space-y-1.5 sm:space-y-2">
									<!-- eslint-disable-next-line svelte/require-each-key -- Generated priority actions are strings and can repeat. -->
									{#each displayDailyBrief.priority_actions as action}
										<li class="flex items-start text-xs sm:text-sm text-accent">
											<ArrowRight
												class="w-2.5 h-2.5 sm:w-3 sm:h-3 mr-1.5 sm:mr-2 mt-0.5 flex-shrink-0"
											/>
											<span class="flex-1">{action}</span>
										</li>
									{/each}
								</ul>
							</div>
						{/if}
					</div>

					<!-- Project Briefs -->
					{#if displayProjectBriefs && displayProjectBriefs.length > 0}
						<ProjectBriefGrid
							briefs={displayProjectBriefs}
							title="Project Briefs"
							showTitle={true}
						/>
					{/if}
				{:else if isRefreshing}
					<!-- Show loading state while refreshing -->
					<div class="flex justify-center items-center py-12">
						<LoaderCircle class="w-8 h-8 text-accent animate-spin" />
					</div>
				{/if}
			{/if}
		</div>
	</div>
{/if}

<!-- Delete Confirmation Modal -->
<ConfirmationModal
	isOpen={showDeleteConfirmation}
	title="Delete Brief"
	confirmText="Delete"
	cancelText="Cancel"
	confirmVariant="danger"
	icon="danger"
	onconfirm={confirmDeleteBrief}
	oncancel={cancelDeleteBrief}
>
	{#snippet content()}
		<p class="text-sm text-muted-foreground">
			Are you sure you want to delete this brief? This action cannot be undone.
		</p>
	{/snippet}
	{#snippet details()}
		<div class="mt-2">
			<p class="text-xs text-muted-foreground">
				Brief: {briefToDelete?.brief_date}
			</p>
		</div>
	{/snippet}
</ConfirmationModal>

<!-- Briefs Settings Modal -->
{#if BriefsSettingsModalComponent}
	<BriefsSettingsModalComponent
		isOpen={showSettingsModal}
		user={data.user}
		onClose={() => (showSettingsModal = false)}
		onSave={() => {
			toastService.success('Brief settings updated successfully');
			showSettingsModal = false;
		}}
		onReset={() => {
			toastService.success('Brief settings reset to defaults');
			showSettingsModal = false;
		}}
	/>
{/if}

<!-- Brief Chat Modal (two-pane: brief + chat) -->
{#if BriefChatModal && showBriefChatModal && briefChatBrief}
	<BriefChatModal
		isOpen={showBriefChatModal}
		brief={briefChatBrief}
		initialChatSessionId={briefChatSessionId}
		onClose={handleBriefChatClose}
	/>
{/if}

<style>
	.line-clamp-2 {
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}
</style>
