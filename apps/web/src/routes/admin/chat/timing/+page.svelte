<!-- apps/web/src/routes/admin/chat/timing/+page.svelte -->
<script lang="ts">
	import {
		Clock,
		RefreshCw,
		AlertCircle,
		Filter,
		ChevronDown,
		ChevronUp,
		TrendingUp,
		Activity,
		Zap,
		Target,
		BarChart3
	} from 'lucide-svelte';
	import AdminPageHeader from '$lib/components/admin/AdminPageHeader.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Select from '$lib/components/ui/Select.svelte';
	import { browser } from '$app/environment';

	// Types
	interface PercentileStats {
		p50: number;
		p95: number;
		p99: number;
		count: number;
	}

	interface HistogramBucket {
		min: number;
		max: number;
		count: number;
	}

	interface SlowSession {
		session_id: string;
		user_id: string;
		context_type: string | null;
		cache_source?: string | null;
		prepared_prompt_hit?: boolean;
		prepared_prompt_miss_reason?: string | null;
		ttfr_ms: number | null;
		ttfe_ms: number | null;
		plan_status: string | null;
		plan_steps: number | null;
		created_at: string;
	}

	interface ContextPerformance {
		context_type: string;
		median_ttfr_ms: number;
		count: number;
	}

	interface DailyTrend {
		date: string;
		count: number;
		ttfr_p50: number;
		ttfr_p95: number;
		ttfe_p50: number;
		ttfe_p95: number;
	}

	interface DistributionMetric {
		value: string;
		count: number;
		percent: number;
	}

	interface CacheSourcePerformance {
		cache_source: string;
		count: number;
		share_percent: number;
		ttfr: PercentileStats;
		ttfe: PercentileStats;
		context_build: PercentileStats;
		tool_selection: PercentileStats;
		ttfr_gain_vs_fresh_load_ms: number | null;
		context_build_gain_vs_fresh_load_ms: number | null;
	}

	interface TimingData {
		summary: {
			total_requests: number;
			percent_plan_invoked: number;
			percent_clarification: number;
			timeframe: string;
			start_date: string;
			end_date: string;
		};
		percentiles: {
			ttfr: PercentileStats;
			ttfe: PercentileStats;
			context_build: PercentileStats;
			tool_selection: PercentileStats;
			plan_creation: PercentileStats;
			plan_execution: PercentileStats;
		};
		latency_breakdown: {
			context_build_ms: number;
			tool_selection_ms: number;
			clarification_ms: number;
			plan_creation_ms: number;
			plan_execution_ms: number;
		};
		distributions: {
			ttfr: HistogramBucket[];
			ttfe: HistogramBucket[];
		};
		cache_source_performance: CacheSourcePerformance[];
		prepared_prompt: {
			requested_count: number;
			hit_count: number;
			miss_count: number;
			hit_rate: number;
			miss_reasons: DistributionMetric[];
			surface_profiles: DistributionMetric[];
		};
		slow_sessions: SlowSession[];
		context_type_performance: ContextPerformance[];
		trends: DailyTrend[];
	}

	let isLoading = $state(true);
	let error = $state<string | null>(null);
	let timingData = $state<TimingData | null>(null);

	// Filters
	let selectedTimeframe = $state<'24h' | '7d' | '30d'>('7d');
	let selectedContextType = $state<string>('all');
	let selectedPlanStatus = $state<string>('all');
	let hasClarification = $state<string>('all');
	let selectedCacheSource = $state<string>('all');
	let showFilters = $state(false);

	// Load data on mount and when filters change
	$effect(() => {
		selectedTimeframe;
		selectedContextType;
		selectedPlanStatus;
		hasClarification;
		selectedCacheSource;
		loadTimingData();
	});

	async function loadTimingData() {
		if (!browser) return;
		isLoading = true;
		error = null;

		try {
			const params = new URLSearchParams({
				timeframe: selectedTimeframe
			});

			if (selectedContextType !== 'all') {
				params.append('context_type', selectedContextType);
			}
			if (selectedPlanStatus !== 'all') {
				params.append('plan_status', selectedPlanStatus);
			}
			if (hasClarification !== 'all') {
				params.append('has_clarification', hasClarification);
			}
			if (selectedCacheSource !== 'all') {
				params.append('cache_source', selectedCacheSource);
			}

			const response = await fetch(`/api/admin/chat/timing?${params}`);

			if (!response.ok) {
				throw new Error('Failed to load timing data');
			}

			const data = await response.json();

			if (data.success) {
				timingData = data.data;
			} else {
				throw new Error(data.message || 'Failed to load timing data');
			}
		} catch (err) {
			console.error('Error loading timing data:', err);
			error = err instanceof Error ? err.message : 'Failed to load timing data';
		} finally {
			isLoading = false;
		}
	}

	// Formatting helpers
	function formatMs(ms: number | null | undefined): string {
		if (ms === null || ms === undefined) return '-';
		if (ms < 1000) return `${Math.round(ms)}ms`;
		return `${(ms / 1000).toFixed(2)}s`;
	}

	function formatPercent(value: number): string {
		return `${value.toFixed(1)}%`;
	}

	function formatCacheSource(value: string | null | undefined): string {
		if (!value) return 'Unknown';
		return value
			.split('_')
			.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
			.join(' ');
	}

	function formatGain(ms: number | null | undefined): string {
		if (ms === null || ms === undefined) return '-';
		if (Math.abs(ms) < 1) return '0ms';
		const sign = ms > 0 ? '+' : '-';
		return `${sign}${formatMs(Math.abs(ms))}`;
	}

	function getGainClass(ms: number | null | undefined): string {
		if (ms === null || ms === undefined || Math.abs(ms) < 1) return 'text-muted-foreground';
		return ms > 0 ? 'text-success' : 'text-destructive';
	}

	function formatDate(dateString: string): string {
		return new Date(dateString).toLocaleString();
	}

	function formatShortDate(dateString: string): string {
		return new Date(dateString).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
	}

	// Warning thresholds
	function getTtfrWarning(ms: number | null): 'normal' | 'warning' | 'critical' {
		if (ms === null) return 'normal';
		if (ms > 10000) return 'critical';
		if (ms > 5000) return 'warning';
		return 'normal';
	}

	function getToolSelectionWarning(ms: number | null): 'normal' | 'warning' | 'critical' {
		if (ms === null) return 'normal';
		if (ms > 2000) return 'critical';
		if (ms > 1000) return 'warning';
		return 'normal';
	}

	function getPlanExecutionWarning(ms: number | null): 'normal' | 'warning' | 'critical' {
		if (ms === null) return 'normal';
		if (ms > 10000) return 'critical';
		if (ms > 5000) return 'warning';
		return 'normal';
	}

	// Calculate latency breakdown total and percentages
	function getLatencyBreakdownTotal(): number {
		if (!timingData) return 0;
		const lb = timingData.latency_breakdown;
		return (
			(lb.context_build_ms || 0) +
			(lb.tool_selection_ms || 0) +
			(lb.clarification_ms || 0) +
			(lb.plan_creation_ms || 0) +
			(lb.plan_execution_ms || 0)
		);
	}

	function getLatencyPercent(ms: number): string {
		const total = getLatencyBreakdownTotal();
		if (total === 0) return '0%';
		return `${((ms / total) * 100).toFixed(0)}%`;
	}

	// Calculate histogram max for normalization
	function getHistogramMax(buckets: HistogramBucket[]): number {
		return Math.max(...buckets.map((b) => b.count), 1);
	}
</script>

<svelte:head>
	<title>Timing Metrics - Chat Admin - BuildOS</title>
	<meta name="robots" content="noindex, nofollow" />
</svelte:head>

<div class="admin-page">
	<!-- Header -->
	<AdminPageHeader
		title="Timing Metrics"
		description="End-to-end latency analysis for agentic chat"
		icon={Clock}
		showBack={true}
	>
		{#snippet actions()}
			<div class="flex flex-wrap items-center gap-3">
				<!-- Timeframe -->
				<Select
					bind:value={selectedTimeframe}
					onchange={(value) => {
						if (value === '24h' || value === '7d' || value === '30d') {
							selectedTimeframe = value;
						}
					}}
					size="md"
					placeholder="Last 7 Days"
					aria-label="Select time range"
				>
					<option value="24h">Last 24 Hours</option>
					<option value="7d">Last 7 Days</option>
					<option value="30d">Last 30 Days</option>
				</Select>

				<!-- Refresh -->
				<Button
					onclick={loadTimingData}
					disabled={isLoading}
					variant="secondary"
					size="sm"
					icon={RefreshCw}
					loading={isLoading}
					class="pressable"
				>
					Refresh
				</Button>
			</div>
		{/snippet}
	</AdminPageHeader>

	<!-- Filters -->
	<div class="bg-card border border-border rounded-lg p-4 shadow-ink mb-6">
		<button
			onclick={() => (showFilters = !showFilters)}
			class="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
			aria-expanded={showFilters}
		>
			<Filter class="h-4 w-4" />
			<span>Filters</span>
			{#if showFilters}
				<ChevronUp class="h-4 w-4" />
			{:else}
				<ChevronDown class="h-4 w-4" />
			{/if}
		</button>

		{#if showFilters}
			<div class="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
				<!-- Context Type -->
				<div>
					<label
						for="timing-context-filter"
						class="block text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1"
					>
						Context Type
					</label>
					<Select
						id="timing-context-filter"
						bind:value={selectedContextType}
						onchange={(value) => (selectedContextType = String(value))}
						size="md"
					>
						<option value="all">All Contexts</option>
						<option value="global">Global</option>
						<option value="general">General</option>
						<option value="project">Project</option>
						<option value="calendar">Calendar</option>
						<option value="ontology">Ontology</option>
					</Select>
				</div>

				<!-- Plan Status -->
				<div>
					<label
						for="timing-plan-filter"
						class="block text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1"
					>
						Plan Status
					</label>
					<Select
						id="timing-plan-filter"
						bind:value={selectedPlanStatus}
						onchange={(value) => (selectedPlanStatus = String(value))}
						size="md"
					>
						<option value="all">All</option>
						<option value="none">No Plan</option>
						<option value="completed">Completed</option>
						<option value="failed">Failed</option>
						<option value="in_progress">In Progress</option>
					</Select>
				</div>

				<!-- Clarification -->
				<div>
					<label
						for="timing-clarification-filter"
						class="block text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1"
					>
						Clarification
					</label>
					<Select
						id="timing-clarification-filter"
						bind:value={hasClarification}
						onchange={(value) => (hasClarification = String(value))}
						size="md"
					>
						<option value="all">All</option>
						<option value="yes">With Clarification</option>
						<option value="no">No Clarification</option>
					</Select>
				</div>

				<!-- Cache Source -->
				<div>
					<label
						for="timing-cache-source-filter"
						class="block text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1"
					>
						Cache Source
					</label>
					<Select
						id="timing-cache-source-filter"
						bind:value={selectedCacheSource}
						onchange={(value) => (selectedCacheSource = String(value))}
						size="md"
					>
						<option value="all">All Sources</option>
						<option value="prepared_prompt">Prepared Prompt</option>
						<option value="request_prewarm">Request Prewarm</option>
						<option value="session_cache">Session Cache</option>
						<option value="fresh_load">Fresh Load</option>
						<option value="unknown">Unknown</option>
					</Select>
				</div>
			</div>
		{/if}
	</div>

	{#if error}
		<div
			class="bg-destructive/10 border border-destructive/30 rounded-lg p-3 mb-6 tx tx-static tx-weak"
			role="alert"
		>
			<div class="flex items-center gap-2">
				<AlertCircle class="h-5 w-5 text-destructive shrink-0" />
				<p class="text-sm text-destructive">{error}</p>
			</div>
		</div>
	{/if}

	{#if isLoading}
		<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
			{#each { length: 8 }}
				<div
					class="bg-card border border-border rounded-lg p-4 shadow-ink animate-pulse motion-reduce:animate-none"
				>
					<div class="h-4 bg-muted rounded w-3/4 mb-2"></div>
					<div class="h-8 bg-muted rounded w-1/2"></div>
				</div>
			{/each}
		</div>
	{:else if timingData}
		<!-- Summary KPIs -->
		<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
			<!-- TTFR p50 -->
			<div class="bg-card border border-border rounded-lg p-4 shadow-ink tx tx-frame tx-weak">
				<div class="flex items-center justify-between">
					<div class="flex-1 min-w-0">
						<p
							class="text-xs font-medium text-muted-foreground uppercase tracking-wide"
						>
							TTFR p50
						</p>
						<p class="text-2xl font-bold text-foreground mt-1">
							{formatMs(timingData.percentiles.ttfr.p50)}
						</p>
					</div>
					<Clock class="h-7 w-7 text-info shrink-0 ml-3" />
				</div>
				<div class="mt-2 text-xs text-muted-foreground">
					p95: {formatMs(timingData.percentiles.ttfr.p95)}
				</div>
			</div>

			<!-- TTFE p50 -->
			<div class="bg-card border border-border rounded-lg p-4 shadow-ink tx tx-frame tx-weak">
				<div class="flex items-center justify-between">
					<div class="flex-1 min-w-0">
						<p
							class="text-xs font-medium text-muted-foreground uppercase tracking-wide"
						>
							TTFE p50
						</p>
						<p class="text-2xl font-bold text-foreground mt-1">
							{formatMs(timingData.percentiles.ttfe.p50)}
						</p>
					</div>
					<Zap class="h-7 w-7 text-info shrink-0 ml-3" />
				</div>
				<div class="mt-2 text-xs text-muted-foreground">
					p95: {formatMs(timingData.percentiles.ttfe.p95)}
				</div>
			</div>

			<!-- % Plan Invoked -->
			<div class="bg-card border border-border rounded-lg p-4 shadow-ink tx tx-frame tx-weak">
				<div class="flex items-center justify-between">
					<div class="flex-1 min-w-0">
						<p
							class="text-xs font-medium text-muted-foreground uppercase tracking-wide"
						>
							Plan Invoked
						</p>
						<p class="text-2xl font-bold text-foreground mt-1">
							{formatPercent(timingData.summary.percent_plan_invoked)}
						</p>
					</div>
					<Target class="h-7 w-7 text-accent shrink-0 ml-3" />
				</div>
				<div class="mt-2 text-xs text-muted-foreground">
					{timingData.summary.total_requests} total requests
				</div>
			</div>

			<!-- % Clarification -->
			<div class="bg-card border border-border rounded-lg p-4 shadow-ink tx tx-frame tx-weak">
				<div class="flex items-center justify-between">
					<div class="flex-1 min-w-0">
						<p
							class="text-xs font-medium text-muted-foreground uppercase tracking-wide"
						>
							Clarification
						</p>
						<p class="text-2xl font-bold text-foreground mt-1">
							{formatPercent(timingData.summary.percent_clarification)}
						</p>
					</div>
					<Activity class="h-7 w-7 text-warning shrink-0 ml-3" />
				</div>
				<div class="mt-2 text-xs text-muted-foreground">Required clarifying questions</div>
			</div>
		</div>

		<!-- Prewarm Impact -->
		<div class="bg-card border border-border rounded-lg shadow-ink tx tx-frame tx-weak mb-6">
			<div class="p-4 border-b border-border">
				<h3 class="text-sm font-semibold text-foreground flex items-center gap-2">
					<Zap class="h-4 w-4 text-info" />
					Prewarm Impact
				</h3>
			</div>

			<div class="p-4">
				<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
					<div class="border border-border rounded-lg p-3 bg-muted/20">
						<p
							class="text-xs font-medium text-muted-foreground uppercase tracking-wide"
						>
							Prepared Requests
						</p>
						<p class="text-xl font-bold text-foreground mt-1">
							{timingData.prepared_prompt.requested_count}
						</p>
					</div>
					<div class="border border-border rounded-lg p-3 bg-muted/20">
						<p
							class="text-xs font-medium text-muted-foreground uppercase tracking-wide"
						>
							Prepared Hit Rate
						</p>
						<p class="text-xl font-bold text-success mt-1">
							{formatPercent(timingData.prepared_prompt.hit_rate)}
						</p>
					</div>
					<div class="border border-border rounded-lg p-3 bg-muted/20">
						<p
							class="text-xs font-medium text-muted-foreground uppercase tracking-wide"
						>
							Prepared Hits
						</p>
						<p class="text-xl font-bold text-info mt-1">
							{timingData.prepared_prompt.hit_count}
						</p>
					</div>
					<div class="border border-border rounded-lg p-3 bg-muted/20">
						<p
							class="text-xs font-medium text-muted-foreground uppercase tracking-wide"
						>
							Prepared Misses
						</p>
						<p class="text-xl font-bold text-warning mt-1">
							{timingData.prepared_prompt.miss_count}
						</p>
					</div>
				</div>

				{#if timingData.prepared_prompt.requested_count === 0}
					<div class="border border-dashed border-border rounded-lg p-3 mb-4">
						<p class="text-sm text-muted-foreground">
							No prepared-prompt traffic in this filtered range yet.
						</p>
					</div>
				{/if}

				<!-- Mobile card list -->
				<div class="block space-y-2 lg:hidden">
					{#each timingData.cache_source_performance as source (source.cache_source)}
						<div class="rounded-lg border border-border bg-background p-3">
							<div class="text-sm font-medium text-foreground">
								{formatCacheSource(source.cache_source)}
							</div>
							<div class="mt-2 grid grid-cols-2 gap-2 text-xs">
								<div>
									<p class="text-muted-foreground">Requests</p>
									<p class="font-medium text-foreground">
										{source.count}
										<span class="text-muted-foreground">
											({formatPercent(source.share_percent)})
										</span>
									</p>
								</div>
								<div>
									<p class="text-muted-foreground">TTFR p50 / p95</p>
									<p class="font-medium text-foreground">
										{formatMs(source.ttfr.p50)} / {formatMs(source.ttfr.p95)}
									</p>
								</div>
								<div>
									<p class="text-muted-foreground">Context p50 / p95</p>
									<p class="font-medium text-foreground">
										{formatMs(source.context_build.p50)} / {formatMs(
											source.context_build.p95
										)}
									</p>
								</div>
								<div>
									<p class="text-muted-foreground">TTFR Gain</p>
									<p
										class="font-medium {getGainClass(
											source.ttfr_gain_vs_fresh_load_ms
										)}"
									>
										{formatGain(source.ttfr_gain_vs_fresh_load_ms)}
									</p>
								</div>
								<div>
									<p class="text-muted-foreground">Context Gain</p>
									<p
										class="font-medium {getGainClass(
											source.context_build_gain_vs_fresh_load_ms
										)}"
									>
										{formatGain(source.context_build_gain_vs_fresh_load_ms)}
									</p>
								</div>
							</div>
						</div>
					{/each}
				</div>

				<!-- Desktop table -->
				<div class="hidden overflow-x-auto lg:block">
					<table class="w-full text-sm">
						<thead class="bg-muted/50">
							<tr>
								<th
									class="px-3 py-2 text-left text-xs font-medium text-muted-foreground uppercase tracking-wide"
									>Source</th
								>
								<th
									class="px-3 py-2 text-right text-xs font-medium text-muted-foreground uppercase tracking-wide"
									>Requests</th
								>
								<th
									class="px-3 py-2 text-right text-xs font-medium text-muted-foreground uppercase tracking-wide"
									>TTFR p50 / p95</th
								>
								<th
									class="px-3 py-2 text-right text-xs font-medium text-muted-foreground uppercase tracking-wide"
									>Context p50 / p95</th
								>
								<th
									class="px-3 py-2 text-right text-xs font-medium text-muted-foreground uppercase tracking-wide"
									>TTFR Gain</th
								>
								<th
									class="px-3 py-2 text-right text-xs font-medium text-muted-foreground uppercase tracking-wide"
									>Context Gain</th
								>
							</tr>
						</thead>
						<tbody class="divide-y divide-border">
							{#each timingData.cache_source_performance as source (source.cache_source)}
								<tr
									class="hover:bg-muted/30 transition-colors motion-reduce:transition-none"
								>
									<td class="px-3 py-2">
										<span class="font-medium text-foreground">
											{formatCacheSource(source.cache_source)}
										</span>
									</td>
									<td class="px-3 py-2 text-right">
										<span class="text-foreground">{source.count}</span>
										<span class="text-xs text-muted-foreground ml-1">
											({formatPercent(source.share_percent)})
										</span>
									</td>
									<td class="px-3 py-2 text-right text-foreground">
										{formatMs(source.ttfr.p50)}
										<span class="text-muted-foreground mx-1">/</span>
										{formatMs(source.ttfr.p95)}
									</td>
									<td class="px-3 py-2 text-right text-foreground">
										{formatMs(source.context_build.p50)}
										<span class="text-muted-foreground mx-1">/</span>
										{formatMs(source.context_build.p95)}
									</td>
									<td
										class="px-3 py-2 text-right font-medium {getGainClass(
											source.ttfr_gain_vs_fresh_load_ms
										)}"
									>
										{formatGain(source.ttfr_gain_vs_fresh_load_ms)}
									</td>
									<td
										class="px-3 py-2 text-right font-medium {getGainClass(
											source.context_build_gain_vs_fresh_load_ms
										)}"
									>
										{formatGain(source.context_build_gain_vs_fresh_load_ms)}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>

				{#if timingData.prepared_prompt.miss_reasons.length > 0 || timingData.prepared_prompt.surface_profiles.length > 0}
					<div class="grid grid-cols-1 lg:grid-cols-2 gap-4 mt-4">
						<div class="border border-border rounded-lg p-3">
							<h4
								class="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2"
							>
								Miss Reasons
							</h4>
							{#if timingData.prepared_prompt.miss_reasons.length > 0}
								<div class="space-y-2">
									{#each timingData.prepared_prompt.miss_reasons as item (item.value)}
										<div class="flex items-center justify-between text-sm">
											<span class="text-foreground"
												>{formatCacheSource(item.value)}</span
											>
											<span class="text-muted-foreground">
												{item.count} ({formatPercent(item.percent)})
											</span>
										</div>
									{/each}
								</div>
							{:else}
								<p class="text-sm text-muted-foreground">No misses recorded.</p>
							{/if}
						</div>
						<div class="border border-border rounded-lg p-3">
							<h4
								class="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2"
							>
								Prepared Surfaces
							</h4>
							{#if timingData.prepared_prompt.surface_profiles.length > 0}
								<div class="space-y-2">
									{#each timingData.prepared_prompt.surface_profiles as item (item.value)}
										<div class="flex items-center justify-between text-sm">
											<span class="text-foreground"
												>{formatCacheSource(item.value)}</span
											>
											<span class="text-muted-foreground">
												{item.count} ({formatPercent(item.percent)})
											</span>
										</div>
									{/each}
								</div>
							{:else}
								<p class="text-sm text-muted-foreground">
									No prepared hits recorded.
								</p>
							{/if}
						</div>
					</div>
				{/if}
			</div>
		</div>

		<!-- Latency Breakdown & Trends -->
		<div class="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-6">
			<!-- Latency Breakdown (Stacked Bar) -->
			<div class="bg-card border border-border rounded-lg p-4 shadow-ink tx tx-frame tx-weak">
				<h3 class="text-sm font-semibold text-foreground mb-4 flex items-center gap-2">
					<BarChart3 class="h-4 w-4" />
					Latency Breakdown (Median)
				</h3>

				<div class="space-y-3">
					<!-- Context Build -->
					<div>
						<div class="flex items-center justify-between mb-1">
							<span class="text-xs text-muted-foreground">Context Build</span>
							<span class="text-xs font-medium text-foreground">
								{formatMs(timingData.latency_breakdown.context_build_ms)}
							</span>
						</div>
						<div class="w-full bg-muted rounded-full h-2">
							<div
								class="bg-info h-2 rounded-full transition-all duration-300 motion-reduce:transition-none"
								style="width: {getLatencyPercent(
									timingData.latency_breakdown.context_build_ms
								)}"
							></div>
						</div>
					</div>

					<!-- Tool Selection -->
					<div>
						<div class="flex items-center justify-between mb-1">
							<span class="text-xs text-muted-foreground">Tool Selection</span>
							<span
								class="text-xs font-medium {getToolSelectionWarning(
									timingData.latency_breakdown.tool_selection_ms
								) === 'critical'
									? 'text-destructive'
									: getToolSelectionWarning(
												timingData.latency_breakdown.tool_selection_ms
										  ) === 'warning'
										? 'text-warning'
										: 'text-foreground'}"
							>
								{formatMs(timingData.latency_breakdown.tool_selection_ms)}
							</span>
						</div>
						<div class="w-full bg-muted rounded-full h-2">
							<div
								class="bg-info h-2 rounded-full transition-all duration-300 motion-reduce:transition-none"
								style="width: {getLatencyPercent(
									timingData.latency_breakdown.tool_selection_ms
								)}"
							></div>
						</div>
					</div>

					<!-- Clarification -->
					<div>
						<div class="flex items-center justify-between mb-1">
							<span class="text-xs text-muted-foreground">Clarification</span>
							<span class="text-xs font-medium text-foreground">
								{formatMs(timingData.latency_breakdown.clarification_ms)}
							</span>
						</div>
						<div class="w-full bg-muted rounded-full h-2">
							<div
								class="bg-warning h-2 rounded-full transition-all duration-300 motion-reduce:transition-none"
								style="width: {getLatencyPercent(
									timingData.latency_breakdown.clarification_ms
								)}"
							></div>
						</div>
					</div>

					<!-- Plan Creation -->
					<div>
						<div class="flex items-center justify-between mb-1">
							<span class="text-xs text-muted-foreground">Plan Creation</span>
							<span class="text-xs font-medium text-foreground">
								{formatMs(timingData.latency_breakdown.plan_creation_ms)}
							</span>
						</div>
						<div class="w-full bg-muted rounded-full h-2">
							<div
								class="bg-accent h-2 rounded-full transition-all duration-300 motion-reduce:transition-none"
								style="width: {getLatencyPercent(
									timingData.latency_breakdown.plan_creation_ms
								)}"
							></div>
						</div>
					</div>

					<!-- Plan Execution -->
					<div>
						<div class="flex items-center justify-between mb-1">
							<span class="text-xs text-muted-foreground">Plan Execution</span>
							<span
								class="text-xs font-medium {getPlanExecutionWarning(
									timingData.latency_breakdown.plan_execution_ms
								) === 'critical'
									? 'text-destructive'
									: getPlanExecutionWarning(
												timingData.latency_breakdown.plan_execution_ms
										  ) === 'warning'
										? 'text-warning'
										: 'text-foreground'}"
							>
								{formatMs(timingData.latency_breakdown.plan_execution_ms)}
							</span>
						</div>
						<div class="w-full bg-muted rounded-full h-2">
							<div
								class="bg-success h-2 rounded-full transition-all duration-300 motion-reduce:transition-none"
								style="width: {getLatencyPercent(
									timingData.latency_breakdown.plan_execution_ms
								)}"
							></div>
						</div>
					</div>
				</div>

				<div class="mt-4 pt-3 border-t border-border">
					<div class="flex items-center justify-between text-sm">
						<span class="text-muted-foreground">Total (median)</span>
						<span class="font-semibold text-foreground">
							{formatMs(getLatencyBreakdownTotal())}
						</span>
					</div>
				</div>
			</div>

			<!-- Daily Trends -->
			<div class="bg-card border border-border rounded-lg p-4 shadow-ink tx tx-frame tx-weak">
				<h3 class="text-sm font-semibold text-foreground mb-4 flex items-center gap-2">
					<TrendingUp class="h-4 w-4" />
					TTFR Trend (p50 / p95)
				</h3>

				{#if timingData.trends.length > 0}
					<div class="space-y-2 max-h-64 overflow-y-auto">
						{#each timingData.trends as day (day.date)}
							<div
								class="flex items-center justify-between text-sm py-1 border-b border-border/50 last:border-0"
							>
								<span class="text-muted-foreground"
									>{formatShortDate(day.date)}</span
								>
								<div class="flex items-center gap-4">
									<span class="text-foreground">
										<span class="text-info">{formatMs(day.ttfr_p50)}</span>
										<span class="text-muted-foreground mx-1">/</span>
										<span
											class={day.ttfr_p95 > 10000
												? 'text-destructive'
												: day.ttfr_p95 > 5000
													? 'text-warning'
													: 'text-foreground'}
										>
											{formatMs(day.ttfr_p95)}
										</span>
									</span>
									<span
										class="text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded"
									>
										{day.count} req
									</span>
								</div>
							</div>
						{/each}
					</div>
				{:else}
					<p class="text-muted-foreground text-center py-8 text-sm">
						No trend data available
					</p>
				{/if}
			</div>
		</div>

		<!-- TTFR Distribution & Context Performance -->
		<div class="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-6">
			<!-- TTFR Distribution Histogram -->
			<div class="bg-card border border-border rounded-lg p-4 shadow-ink tx tx-frame tx-weak">
				<h3 class="text-sm font-semibold text-foreground mb-4">TTFR Distribution</h3>

				{#if timingData.distributions.ttfr.length > 0}
					<div class="flex items-end justify-between gap-1 h-32">
						<!-- eslint-disable-next-line svelte/require-each-key -- Rounded histogram boundaries can be identical when the timing range is narrow. -->
						{#each timingData.distributions.ttfr as bucket}
							{@const maxCount = getHistogramMax(timingData.distributions.ttfr)}
							{@const height = (bucket.count / maxCount) * 100}
							<div
								class="flex-1 flex flex-col items-center justify-end"
								title="{bucket.min}-{bucket.max}ms: {bucket.count} requests"
							>
								<div
									class="w-full bg-info rounded-t transition-all duration-300 motion-reduce:transition-none"
									style="height: {height}%"
								></div>
							</div>
						{/each}
					</div>
					<div class="flex justify-between text-xs text-muted-foreground mt-2">
						<span>{formatMs(timingData.distributions.ttfr[0]?.min ?? 0)}</span>
						<span
							>{formatMs(
								timingData.distributions.ttfr[
									timingData.distributions.ttfr.length - 1
								]?.max ?? 0
							)}</span
						>
					</div>
				{:else}
					<p class="text-muted-foreground text-center py-8 text-sm">
						No distribution data
					</p>
				{/if}
			</div>

			<!-- Context Type Performance -->
			<div class="bg-card border border-border rounded-lg p-4 shadow-ink tx tx-frame tx-weak">
				<h3 class="text-sm font-semibold text-foreground mb-4">Performance by Context</h3>

				{#if timingData.context_type_performance.length > 0}
					<div class="space-y-2 max-h-48 overflow-y-auto">
						{#each timingData.context_type_performance as ctx (ctx.context_type)}
							<div
								class="flex items-center justify-between text-sm py-1 border-b border-border/50 last:border-0"
							>
								<span class="text-foreground capitalize">{ctx.context_type}</span>
								<div class="flex items-center gap-3">
									<span
										class="font-medium {ctx.median_ttfr_ms > 5000
											? 'text-destructive'
											: ctx.median_ttfr_ms > 3000
												? 'text-warning'
												: 'text-foreground'}"
									>
										{formatMs(ctx.median_ttfr_ms)}
									</span>
									<span
										class="text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded"
									>
										{ctx.count}
									</span>
								</div>
							</div>
						{/each}
					</div>
				{:else}
					<p class="text-muted-foreground text-center py-8 text-sm">No context data</p>
				{/if}
			</div>
		</div>

		<!-- Slow Sessions Table -->
		<div class="bg-card border border-border rounded-lg shadow-ink tx tx-frame tx-weak">
			<div class="p-4 border-b border-border">
				<h3 class="text-sm font-semibold text-foreground flex items-center gap-2">
					<AlertCircle class="h-4 w-4 text-destructive" />
					Slowest Sessions (by TTFR)
				</h3>
			</div>

			{#if timingData.slow_sessions.length > 0}
				<!-- Mobile card list -->
				<div class="block space-y-2 p-4 lg:hidden">
					<!-- eslint-disable-next-line svelte/require-each-key -- Several timing samples can belong to one session and the response omits their sample IDs. -->
					{#each timingData.slow_sessions as session}
						<a
							href="/admin/chat/sessions?search={session.session_id}"
							class="block rounded-lg border border-border bg-background p-3 transition-colors hover:border-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						>
							<div class="flex items-start justify-between gap-2">
								<span class="font-mono text-xs font-medium text-info">
									{session.session_id?.slice(0, 8)}...
								</span>
								{#if session.plan_status}
									<span
										class="inline-flex shrink-0 items-center px-2 py-0.5 rounded-full text-xs font-medium
										{session.plan_status === 'completed'
											? 'bg-success/10 text-success'
											: session.plan_status === 'failed'
												? 'bg-destructive/10 text-destructive'
												: 'bg-muted text-muted-foreground'}"
									>
										{session.plan_status}
										{#if session.plan_steps}
											({session.plan_steps})
										{/if}
									</span>
								{/if}
							</div>
							<div class="mt-2 grid grid-cols-2 gap-2 text-xs">
								<div>
									<p class="text-muted-foreground">TTFR</p>
									<p
										class="font-medium {getTtfrWarning(session.ttfr_ms) ===
										'critical'
											? 'text-destructive'
											: getTtfrWarning(session.ttfr_ms) === 'warning'
												? 'text-warning'
												: 'text-foreground'}"
									>
										{formatMs(session.ttfr_ms)}
									</p>
								</div>
								<div>
									<p class="text-muted-foreground">TTFE</p>
									<p class="font-medium text-foreground">
										{formatMs(session.ttfe_ms)}
									</p>
								</div>
								<div>
									<p class="text-muted-foreground">Context</p>
									<p class="font-medium text-foreground capitalize">
										{session.context_type || '-'}
									</p>
								</div>
								<div>
									<p class="text-muted-foreground">Created</p>
									<p class="font-medium text-foreground">
										{formatDate(session.created_at)}
									</p>
								</div>
							</div>
							<div class="mt-2 flex flex-wrap items-center gap-1.5">
								<span
									class="text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded"
								>
									{formatCacheSource(session.cache_source)}
								</span>
								{#if session.prepared_prompt_miss_reason}
									<span class="text-xs text-warning">
										{formatCacheSource(session.prepared_prompt_miss_reason)}
									</span>
								{/if}
							</div>
						</a>
					{/each}
				</div>

				<!-- Desktop table -->
				<div class="hidden overflow-x-auto lg:block">
					<table class="w-full text-sm">
						<thead class="bg-muted/50">
							<tr>
								<th
									class="px-4 py-2 text-left text-xs font-medium text-muted-foreground uppercase tracking-wide"
									>Session</th
								>
								<th
									class="px-4 py-2 text-left text-xs font-medium text-muted-foreground uppercase tracking-wide"
									>Context</th
								>
								<th
									class="px-4 py-2 text-left text-xs font-medium text-muted-foreground uppercase tracking-wide"
									>Source</th
								>
								<th
									class="px-4 py-2 text-right text-xs font-medium text-muted-foreground uppercase tracking-wide"
									>TTFR</th
								>
								<th
									class="px-4 py-2 text-right text-xs font-medium text-muted-foreground uppercase tracking-wide"
									>TTFE</th
								>
								<th
									class="px-4 py-2 text-left text-xs font-medium text-muted-foreground uppercase tracking-wide"
									>Plan</th
								>
								<th
									class="px-4 py-2 text-left text-xs font-medium text-muted-foreground uppercase tracking-wide"
									>Created</th
								>
							</tr>
						</thead>
						<tbody class="divide-y divide-border">
							<!-- eslint-disable-next-line svelte/require-each-key -- Several timing samples can belong to one session and the response omits their sample IDs. -->
							{#each timingData.slow_sessions as session}
								<tr
									class="hover:bg-muted/30 transition-colors motion-reduce:transition-none"
								>
									<td class="px-4 py-2">
										<a
											href="/admin/chat/sessions?search={session.session_id}"
											class="text-info hover:underline font-mono text-xs rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
										>
											{session.session_id?.slice(0, 8)}...
										</a>
									</td>
									<td class="px-4 py-2 text-foreground capitalize">
										{session.context_type || '-'}
									</td>
									<td class="px-4 py-2">
										<span
											class="text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded"
										>
											{formatCacheSource(session.cache_source)}
										</span>
										{#if session.prepared_prompt_miss_reason}
											<span class="text-xs text-warning ml-1">
												{formatCacheSource(
													session.prepared_prompt_miss_reason
												)}
											</span>
										{/if}
									</td>
									<td class="px-4 py-2 text-right">
										<span
											class="font-medium {getTtfrWarning(session.ttfr_ms) ===
											'critical'
												? 'text-destructive'
												: getTtfrWarning(session.ttfr_ms) === 'warning'
													? 'text-warning'
													: 'text-foreground'}"
										>
											{formatMs(session.ttfr_ms)}
										</span>
									</td>
									<td class="px-4 py-2 text-right text-foreground">
										{formatMs(session.ttfe_ms)}
									</td>
									<td class="px-4 py-2">
										{#if session.plan_status}
											<span
												class="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium
												{session.plan_status === 'completed'
													? 'bg-success/10 text-success'
													: session.plan_status === 'failed'
														? 'bg-destructive/10 text-destructive'
														: 'bg-muted text-muted-foreground'}"
											>
												{session.plan_status}
												{#if session.plan_steps}
													({session.plan_steps})
												{/if}
											</span>
										{:else}
											<span class="text-muted-foreground">-</span>
										{/if}
									</td>
									<td class="px-4 py-2 text-muted-foreground text-xs">
										{formatDate(session.created_at)}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{:else}
				<div class="p-8 text-center">
					<p class="text-muted-foreground text-sm">No slow sessions found</p>
				</div>
			{/if}
		</div>
	{/if}
</div>
