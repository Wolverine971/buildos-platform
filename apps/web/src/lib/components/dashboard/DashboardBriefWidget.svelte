<!-- apps/web/src/lib/components/dashboard/DashboardBriefWidget.svelte -->
<!--
  Daily brief chip for the Projects Today row and the /today header, with ontology support.
  States: loading skeleton → generating (progress %) → brief ready (opens the
  brief modal with a short action tooltip) / generate CTA / retry on error.
  Auto-start goes through $lib/services/ensure-today-brief (one request per tab and day).

  PERFORMANCE (Dec 2024):
  - Skeleton chip matches the final chip height, so the row doesn't shift
  - Brief data deferred - doesn't block initial page render
-->
<script lang="ts">
	import { LoaderCircle, AlertCircle, Sun, Volume2 } from '$lib/icons/lucide';
	import TodayChip from './TodayChip.svelte';
	import { browser } from '$app/environment';
	import { onDestroy, onMount } from 'svelte';
	import {
		BriefClientService,
		streamingStatus,
		briefGenerationCompleted
	} from '$lib/services/briefClient.service';
	import { ensureTodaysBrief } from '$lib/services/ensure-today-brief';
	import { getSupabaseContext } from '$lib/supabase/context';
	import { mapOntologyDailyBriefRow } from '$lib/services/dailyBrief/ontology-mappers';
	import { formatInTimeZone } from 'date-fns-tz';
	import type { DailyBrief, StreamingStatus } from '$lib/types/daily-brief';
	import type { TodayBriefChip } from '$lib/types/today';

	// Props
	interface Props {
		user: { id: string; email?: string; is_admin?: boolean; timezone?: string | null };
		onviewbrief?: (brief: DailyBrief) => void;
		onpreloadbrief?: () => void;
		/**
		 * What the server already knows about today's brief, so the chip draws its final state
		 * on first paint: a chip, null (no finished brief yet), or undefined (not known; the
		 * widget looks it up itself, as on the Projects page).
		 */
		initialBrief?: TodayBriefChip | null;
		/** Below lg the chip shortens to "Brief 5" (the Today row shares a line with a project). */
		compact?: boolean;
	}

	let { user, onviewbrief, onpreloadbrief, initialBrief, compact = false }: Props = $props();

	function getInitialTimezone(): string {
		return browser ? user?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';
	}

	const supabase = getSupabaseContext();

	// State
	let brief = $state<DailyBrief | null>(null);
	// The server's chip stands in until the full brief (needed to open it) has loaded.
	// svelte-ignore state_referenced_locally
	let seedChip = $state<TodayBriefChip | null>(initialBrief ?? null);
	// svelte-ignore state_referenced_locally
	let isLoading = $state(!initialBrief);
	let openWhenLoaded = false;
	let chip = $derived<TodayBriefChip | null>(
		brief
			? {
					id: brief.id,
					brief_date: brief.brief_date,
					priority_count: brief.priority_actions?.length ?? 0,
					audio_ready: brief.audio_status === 'ready' && Boolean(brief.audio_storage_path)
				}
			: seedChip
	);
	let error = $state<string | null>(null);
	let userTimezone = $state(getInitialTimezone());
	let hasInitialized = $state(false);
	let briefRequestToken = 0;
	let ensureRequestToken = 0;

	// Streaming state from stores
	let currentStreamingStatus = $state<StreamingStatus | null>(null);

	// Computed
	let isGenerating = $derived(currentStreamingStatus?.isGenerating ?? false);
	let progress = $derived(
		currentStreamingStatus
			? Math.round(
					(currentStreamingStatus.progress.projects.completed /
						Math.max(1, currentStreamingStatus.progress.projects.total)) *
						100
				)
			: 0
	);
	let statusMessage = $derived(currentStreamingStatus?.message ?? 'Generating...');

	// Get today's date in user's timezone - only compute once userTimezone is set
	let todayDate = $derived.by(() => {
		if (!browser) return '';
		return formatInTimeZone(new Date(), userTimezone, 'yyyy-MM-dd');
	});

	// Subscribe to streaming stores using onMount to avoid repeated subscriptions
	onMount(() => {
		const unsubStatus = streamingStatus.subscribe((value) => {
			currentStreamingStatus = value;
		});

		// The store replays its last event on subscribe; initializeWidget already does the first
		// fetch, so only react to completions that happen while mounted.
		let replayed = true;
		const unsubCompletion = briefGenerationCompleted.subscribe((value) => {
			if (replayed) return;
			if (value && value.briefDate === todayDate) {
				// Refresh brief when generation completes
				void fetchTodaysBrief();
			}
		});
		replayed = false;

		return () => {
			unsubStatus();
			unsubCompletion();
		};
	});

	// Initialize data fetching on mount
	onMount(() => {
		if (!user?.id) return;
		void initializeWidget();
	});

	onDestroy(() => {
		briefRequestToken += 1;
		ensureRequestToken += 1;
	});

	async function initializeWidget() {
		if (hasInitialized) return;
		hasInitialized = true;

		try {
			// The server said there is no finished brief yet: skip straight to starting one.
			if (initialBrief === null) isLoading = false;
			else await fetchTodaysBrief();
			if (!brief) {
				await autoStartBrief();
			}
		} catch (err) {
			console.error('Failed to initialize brief widget:', err);
			isLoading = false;
		}
	}

	async function fetchTodaysBrief() {
		if (!todayDate) return;
		if (!supabase) {
			isLoading = false;
			return;
		}

		const requestToken = ++briefRequestToken;
		isLoading = !seedChip;
		error = null;

		try {
			let nextBrief: DailyBrief | null = null;
			// First try ontology briefs table (use maybeSingle to handle 0 rows gracefully)
			const { data: ontologyBrief, error: ontologyError } = await supabase
				.from('ontology_daily_briefs')
				.select('*')
				.eq('user_id', user.id)
				.eq('brief_date', todayDate)
				.eq('generation_status', 'completed')
				.order('created_at', { ascending: false })
				.order('id', { ascending: false })
				.limit(1)
				.maybeSingle();

			if (ontologyBrief) {
				nextBrief = mapOntologyDailyBriefRow(ontologyBrief);
			} else if (!ontologyError || ontologyError.code === 'PGRST116') {
				nextBrief = null;
			} else {
				// Actual error occurred
				console.error('Error fetching ontology brief:', ontologyError);
				nextBrief = null;
			}
			if (requestToken !== briefRequestToken) return;
			brief = nextBrief;
			if (!nextBrief) seedChip = null;
			if (nextBrief && openWhenLoaded) {
				openWhenLoaded = false;
				onviewbrief?.(nextBrief);
			}
		} catch (err) {
			console.error('Failed to fetch brief:', err);
			// Don't show error for missing briefs - just show generate CTA
			if (requestToken !== briefRequestToken) return;
			brief = null;
		} finally {
			if (requestToken === briefRequestToken) {
				isLoading = false;
			}
		}
	}

	// App-open trigger, shared with /today: one request per tab and day, so moving between the
	// two pages never asks twice (other tabs are deduped server-side). The helper also follows a
	// queued job.
	async function autoStartBrief() {
		if (!todayDate || !user?.id) return;

		const requestToken = ++ensureRequestToken;
		const result = await ensureTodaysBrief({ user, supabaseClient: supabase });
		if (!result || requestToken !== ensureRequestToken) return;

		// The server resolves the canonical brief date from users.timezone; adopt
		// it so todayDate (and the completion-event comparison against it) can't
		// drift from the ensured brief when the local fallback timezone differs.
		if (result.timezone && result.timezone !== userTimezone) {
			userTimezone = result.timezone;
		}

		if (result.state === 'completed' && result.brief) {
			brief = result.brief;
		}
	}

	async function generateBrief() {
		if (!user || isGenerating) return;

		error = null;

		try {
			await BriefClientService.startStreamingGeneration({
				briefDate: todayDate,
				forceRegenerate: false,
				user: { id: user.id, email: user.email || '', is_admin: user.is_admin || false },
				timezone: userTimezone,
				supabaseClient: supabase,
				useOntology: true // Use ontology-based generation
			});
		} catch (err) {
			console.error('Failed to start generation:', err);
			error = 'Failed to generate brief';
		}
	}

	function handleClick() {
		if (brief && onviewbrief) {
			onviewbrief(brief);
		} else if (seedChip) {
			// Tapped before the full brief arrived: open it as soon as it does.
			openWhenLoaded = true;
		}
	}
</script>

<!-- One chip in the dashboard Today row; the brief itself opens in the brief modal. -->
{#if isLoading && !chip}
	<TodayChip
		icon={Sun}
		label="Today's brief"
		shortLabel={compact ? 'Brief' : undefined}
		ariaLabel="Loading today's brief"
		class="[&>span]:rounded [&>span]:bg-muted [&>span]:text-transparent motion-safe:[&>span]:animate-pulse"
	/>
{:else if isGenerating}
	<TodayChip
		icon={LoaderCircle}
		spin
		label="Generating brief"
		shortLabel={compact ? 'Brief' : undefined}
		detail="{progress}%"
		title={statusMessage}
	/>
{:else if error}
	<TodayChip
		icon={AlertCircle}
		tone="danger"
		label="Brief failed"
		detail="Retry"
		title={error}
		onclick={generateBrief}
	/>
{:else if chip}
	{@const priorityCount = chip.priority_count}
	<TodayChip
		icon={Sun}
		label="Today's brief"
		detail={priorityCount > 0
			? `${priorityCount} ${priorityCount === 1 ? 'priority' : 'priorities'}`
			: undefined}
		shortLabel={compact ? 'Brief' : undefined}
		shortDetail={compact && priorityCount > 0 ? `${priorityCount}` : undefined}
		ariaLabel={compact
			? `Today's brief${priorityCount > 0 ? `, ${priorityCount} ${priorityCount === 1 ? 'priority' : 'priorities'}` : ''}`
			: undefined}
		trailingIcon={chip.audio_ready ? Volume2 : undefined}
		trailingLabel="Audio narration ready"
		title="Open today's brief"
		onclick={handleClick}
		onpreload={onpreloadbrief}
	/>
{:else}
	<TodayChip
		icon={Sun}
		tone="dashed"
		label="Generate brief"
		shortLabel={compact ? 'Brief' : undefined}
		title="See what matters today — so nothing slips"
		onclick={generateBrief}
	/>
{/if}
