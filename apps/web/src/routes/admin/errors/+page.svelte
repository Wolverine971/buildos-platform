<!-- apps/web/src/routes/admin/errors/+page.svelte -->
<script lang="ts">
	import { onDestroy, tick, untrack } from 'svelte';
	import type { PageData } from './$types';
	import type {
		ErrorLogEntry,
		ErrorSeverity,
		ErrorType,
		ErrorSummary
	} from '$lib/types/error-logging';
	import ErrorLogTable from './ErrorLogTable.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import {
		initialErrorSort,
		type ErrorLogSort,
		type ErrorSortKey
	} from '$lib/types/error-log-sort';
	import Button from '$components/ui/Button.svelte';
	import Select from '$components/ui/Select.svelte';
	import TextInput from '$components/ui/TextInput.svelte';
	import AdminPageHeader from '$lib/components/admin/AdminPageHeader.svelte';
	import ErrorDetailsModal from '$lib/components/admin/ErrorDetailsModal.svelte';
	import InfoModal from '$components/ui/InfoModal.svelte';
	import ConfirmationModal from '$components/ui/ConfirmationModal.svelte';
	import { toastService } from '$lib/stores/toast.store';
	import {
		Check,
		TriangleAlert,
		RefreshCw,
		ListFilter,
		ChevronLeft,
		ChevronRight,
		X,
		CircleAlert,
		Bug,
		Trash2
	} from '$lib/icons/lucide';

	let { data }: { data: PageData } = $props();
	const initialData = untrack(() => data);
	const EMPTY_SUMMARY: ErrorSummary = {
		total_errors: 0,
		unresolved_errors: 0,
		critical_errors: 0,
		errors_last_24h: 0,
		error_trend: 0
	};

	let errors = $state.raw<ErrorLogEntry[]>(initialData.errors || []);
	let summary = $state<ErrorSummary>({
		...EMPTY_SUMMARY,
		...(initialData.summary || {})
	});
	let loading = $state(false);
	let loadFailed = $state(false);
	let sort = $state<ErrorLogSort>(initialErrorSort());
	let currentRequest: AbortController | undefined;
	let destroyed = false;
	onDestroy(() => {
		destroyed = true;
		currentRequest?.abort();
		clearTimeout(purgeHideTimer);
	});
	let selectedError = $state<ErrorLogEntry | null>(null);
	let selectedErrorIds = $state<string[]>([]);
	let bulkProcessing = $state(false);
	type PurgeProgress = {
		status: 'running' | 'done' | 'failed';
		scanned: number;
		deleted: number;
		total: number;
	};
	let purge = $state<PurgeProgress | null>(null);
	let purgeHideTimer: ReturnType<typeof setTimeout> | undefined;
	let purgeProcessing = $derived(purge?.status === 'running');
	let purgePercent = $derived(
		purge && purge.total > 0
			? Math.min(100, Math.round((purge.scanned / purge.total) * 100))
			: 0
	);

	// Derived state for selection
	let selectAll = $derived(
		errors.length > 0 && errors.every((e) => e.id && selectedErrorIds.includes(e.id))
	);
	let selectSome = $derived(selectedErrorIds.length > 0 && !selectAll);
	let unresolvedErrors = $derived(errors.filter((e) => !e.resolved));
	let unresolvedCount = $derived(unresolvedErrors.length);

	// Modal state
	let infoModal = $state({
		isOpen: false,
		title: '',
		message: ''
	});
	let resolutionNotes = $state('');
	let resolveModalOpen = $state(false);
	let currentErrorToResolve = $state<string | null>(null);
	let bulkResolveModalOpen = $state(false);
	let purgeConfirmOpen = $state(false);

	// Filters - Default to showing only unresolved errors
	let filterSeverity = $state<ErrorSeverity | ''>('');
	let filterType = $state<ErrorType | ''>('');
	let filterResolvedRaw = $state<string>('false'); // String for select component
	let filterUserId = $state('');
	let filterProjectId = $state('');

	// Derived computed value for actual filter
	let filterResolved = $derived<boolean | null>(
		filterResolvedRaw === 'true' ? true : filterResolvedRaw === 'false' ? false : null
	);

	// Pagination
	let currentPage = $state(1);
	let itemsPerPage = $state(50);
	let hasMore = $state(Boolean(initialData.hasMore));

	async function loadErrors(includeSummary = true) {
		currentRequest?.abort();
		const request = new AbortController();
		currentRequest = request;
		loading = true;
		loadFailed = false;
		selectedErrorIds = [];
		try {
			const params = new URLSearchParams({ sort: sort.key, direction: sort.direction });
			if (!includeSummary) params.set('summary', 'false');
			if (filterSeverity) params.append('severity', filterSeverity);
			if (filterType) params.append('type', filterType);
			if (filterResolved !== null) params.append('resolved', filterResolved.toString());
			if (filterUserId) params.append('userId', filterUserId);
			if (filterProjectId) params.append('projectId', filterProjectId);
			params.append('page', currentPage.toString());
			params.append('limit', itemsPerPage.toString());

			const response = await fetch(`/api/admin/errors?${params}`, { signal: request.signal });
			const result = await response.json();
			if (request.signal.aborted) return;
			if (!response.ok || !result.success) throw new Error('Error list request failed');

			errors = result.data.errors;
			if (result.data.summary) summary = { ...EMPTY_SUMMARY, ...result.data.summary };
			hasMore = Boolean(result.data.pagination?.hasMore);
			selectedErrorIds = [];
		} catch (error) {
			if (request.signal.aborted) return;
			console.error('Failed to load errors:', error);
			errors = [];
			hasMore = false;
			loadFailed = true;
		} finally {
			if (!request.signal.aborted) loading = false;
		}
	}

	function changeSort(key: ErrorSortKey) {
		sort =
			sort.key === key
				? { key, direction: sort.direction === 'asc' ? 'desc' : 'asc' }
				: initialErrorSort(key);
		currentPage = 1;
		void loadErrors(false);
	}

	async function reloadFromFilterChange() {
		currentPage = 1;
		// Select invokes onchange immediately after updating its internal value.
		// Wait for the parent binding so loadErrors reads the newly selected filter.
		await tick();
		await loadErrors(false);
	}

	function openResolveModal(errorId: string) {
		currentErrorToResolve = errorId;
		resolutionNotes = '';
		resolveModalOpen = true;
	}

	async function resolveError() {
		if (!currentErrorToResolve) return;

		resolveModalOpen = false;
		const errorId = currentErrorToResolve;
		const notes = resolutionNotes;
		currentErrorToResolve = null;

		try {
			const response = await fetch(`/api/admin/errors/${errorId}/resolve`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ notes })
			});

			if (!response.ok) {
				throw new Error('Failed to resolve error');
			}

			await loadErrors();
			selectedError = null;
			toastService.success('Error resolved');
		} catch (error) {
			console.error('Failed to resolve error:', error);
			toastService.error('Failed to resolve error. Please try again.');
		}
	}

	function openBulkResolveModal() {
		if (selectedErrorIds.length === 0) {
			infoModal = {
				isOpen: true,
				title: 'No Errors Selected',
				message: 'Please select errors to resolve.'
			};
			return;
		}
		resolutionNotes = '';
		bulkResolveModalOpen = true;
	}

	async function bulkResolveErrors() {
		bulkResolveModalOpen = false;
		const notes = resolutionNotes;
		const idsToResolve = [...selectedErrorIds];
		bulkProcessing = true;
		try {
			const promises = idsToResolve.map(async (errorId) => {
				const response = await fetch(`/api/admin/errors/${errorId}/resolve`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ notes })
				});

				if (!response.ok) {
					throw new Error(`Failed to resolve error ${errorId}`);
				}

				return response;
			});

			const results = await Promise.allSettled(promises);
			const successCount = results.filter((r) => r.status === 'fulfilled').length;
			const failCount = results.filter((r) => r.status === 'rejected').length;

			if (successCount > 0) {
				await loadErrors();
			}

			if (failCount > 0) {
				toastService.warning(
					`Resolved ${successCount} error(s). Failed to resolve ${failCount} error(s).`
				);
			} else {
				toastService.success(`Resolved ${successCount} error(s).`);
			}
		} catch (error) {
			console.error('Failed to bulk resolve errors:', error);
			toastService.error('Failed to resolve errors. Please try again.');
		} finally {
			bulkProcessing = false;
		}
	}

	function purgeScannerNoise() {
		purgeConfirmOpen = true;
	}

	type PurgeChunkResponse = {
		success?: boolean;
		error?: string;
		data?: { scanned: number; deleted: number; nextCursor: string | null; totalRows?: number };
	};

	// Runs in chunks so the bottom pill can show progress; the page stays usable.
	async function confirmPurgeScannerNoise() {
		purgeConfirmOpen = false;
		clearTimeout(purgeHideTimer);
		let progress: PurgeProgress = { status: 'running', scanned: 0, deleted: 0, total: 0 };
		purge = progress;
		let before: string | null = null;

		try {
			do {
				const response: Response = await fetch('/api/admin/errors/purge-noise', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ maxRows: 2000, before })
				});
				const result: PurgeChunkResponse = await response.json();
				if (!response.ok || !result.success || !result.data) {
					throw new Error(result.error || 'Failed to purge noise');
				}
				if (destroyed) return;

				const chunk = result.data;
				progress = {
					status: 'running',
					scanned: progress.scanned + chunk.scanned,
					deleted: progress.deleted + chunk.deleted,
					total: chunk.totalRows ?? progress.total
				};
				purge = progress;
				before = chunk.nextCursor;
			} while (before);

			purge = { ...progress, status: 'done' };
			void loadErrors();
			purgeHideTimer = setTimeout(() => (purge = null), 5000);
		} catch (error) {
			console.error('Failed to purge noise:', error);
			if (!destroyed) purge = { ...progress, status: 'failed' };
		}
	}

	function toggleSelectAll() {
		if (selectAll) {
			// Deselect all
			selectedErrorIds = [];
		} else {
			// Select all visible errors
			selectedErrorIds = errors.filter((e) => e.id).map((e) => e.id!);
		}
	}

	function selectAllUnresolved() {
		selectedErrorIds = unresolvedErrors.filter((e) => e.id).map((e) => e.id!);
	}

	function toggleErrorSelection(errorId: string) {
		if (selectedErrorIds.includes(errorId)) {
			selectedErrorIds = selectedErrorIds.filter((id) => id !== errorId);
		} else {
			selectedErrorIds = [...selectedErrorIds, errorId];
		}
	}

	function clearSelection() {
		selectedErrorIds = [];
	}

	function changePage(newPage: number) {
		currentPage = newPage;
		void loadErrors(false);
	}

	// Handle keyboard shortcuts
	function handleKeydown(event: KeyboardEvent) {
		// Don't handle shortcuts when typing in inputs
		const target = event.target as HTMLElement;
		if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') {
			return;
		}

		if (event.key === 'Escape') {
			if (selectedError) {
				selectedError = null;
			} else if (resolveModalOpen || bulkResolveModalOpen) {
				resolveModalOpen = false;
				bulkResolveModalOpen = false;
			} else if (selectedErrorIds.length > 0) {
				clearSelection();
			}
		}

		// Ctrl/Cmd + A to select all (when not in input)
		if ((event.ctrlKey || event.metaKey) && event.key === 'a') {
			event.preventDefault();
			if (!selectAll) {
				toggleSelectAll();
			}
		}

		// 'r' key to refresh
		if (event.key === 'r' && !event.ctrlKey && !event.metaKey && !loading) {
			loadErrors();
		}
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<svelte:head>
	<title>Error Logs - BuildOS Admin</title>
	<meta name="robots" content="noindex, nofollow" />
</svelte:head>

<div class="admin-page">
	<!-- Header -->
	{#snippet headerActions()}
		<div class="flex items-center gap-2">
			<Button
				onclick={() => {
					filterResolvedRaw = filterResolved === false ? 'null' : 'false';
					reloadFromFilterChange();
				}}
				variant="outline"
				size="sm"
			>
				{filterResolved === false ? 'All' : 'Unresolved'}
			</Button>
			<Button
				onclick={purgeScannerNoise}
				disabled={purgeProcessing}
				variant="danger"
				size="sm"
				icon={Trash2}
				loading={purgeProcessing}
			>
				<span class="hidden sm:inline">Purge noise</span>
			</Button>
			<Button
				onclick={() => loadErrors()}
				disabled={loading}
				variant="outline"
				size="sm"
				icon={RefreshCw}
				{loading}
			>
				<span class="hidden sm:inline">Refresh</span>
			</Button>
		</div>
	{/snippet}

	<AdminPageHeader
		title="Error Logs"
		description="Monitor and resolve actionable system errors"
		icon={TriangleAlert}
		showBack={true}
		actions={headerActions}
	/>

	<!-- Summary Cards -->
	<div class="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
		<div class="bg-card border border-border rounded-lg shadow-ink p-3 tx tx-frame tx-weak">
			<p class="text-2xs uppercase tracking-wider text-muted-foreground mb-0.5">
				Visible Errors
			</p>
			<p class="text-xl sm:text-2xl font-bold text-foreground tabular-nums">
				{summary.total_errors}
			</p>
			<p class="mt-1.5 text-xs text-muted-foreground">Noise-filtered actionable logs</p>
		</div>

		<div class="bg-card border border-border rounded-lg shadow-ink p-3 tx tx-frame tx-weak">
			<p class="text-2xs uppercase tracking-wider text-muted-foreground mb-0.5">
				Open Errors
			</p>
			<p class="text-xl sm:text-2xl font-bold text-foreground tabular-nums">
				{summary.unresolved_errors}
			</p>
			<div class="flex items-center gap-1 mt-1.5 text-xs text-muted-foreground">
				<CircleAlert class="w-3 h-3 text-destructive" />
				<span>Currently unresolved</span>
			</div>
		</div>

		<div class="bg-card border border-border rounded-lg shadow-ink p-3 tx tx-frame tx-weak">
			<p class="text-2xs uppercase tracking-wider text-muted-foreground mb-0.5">
				Critical Open
			</p>
			<p class="text-xl sm:text-2xl font-bold text-foreground tabular-nums">
				{summary.critical_errors}
			</p>
			<div class="flex items-center gap-1 mt-1.5 text-xs text-muted-foreground">
				<Bug class="w-3 h-3 text-accent" />
				<span>Needs immediate attention</span>
			</div>
		</div>

		<div class="bg-card border border-border rounded-lg shadow-ink p-3 tx tx-frame tx-weak">
			<p class="text-2xs uppercase tracking-wider text-muted-foreground mb-0.5">
				Last 24 Hours
			</p>
			<p class="text-xl sm:text-2xl font-bold text-foreground tabular-nums">
				{summary.errors_last_24h}
			</p>
			<p class="mt-1.5 text-xs text-muted-foreground">
				{summary.error_trend > 0 ? '+' : ''}{summary.error_trend}% vs previous week avg
			</p>
		</div>
	</div>

	<!-- Filters -->
	<div class="bg-card border border-border rounded-lg shadow-ink tx tx-grain tx-weak">
		<div class="px-3 py-2 border-b border-border flex items-center gap-2">
			<ListFilter class="w-4 h-4 text-muted-foreground" />
			<span class="text-sm font-medium text-foreground">Filters</span>
		</div>
		<div class="p-3 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 sm:gap-3">
			<div class="space-y-1">
				<label
					class="text-xs font-medium text-muted-foreground"
					for="errors-filter-severity">Severity</label
				>
				<Select
					id="errors-filter-severity"
					bind:value={filterSeverity}
					onchange={reloadFromFilterChange}
					size="sm"
					placeholder="All"
				>
					<option value="">All</option>
					<option value="critical">Critical</option>
					<option value="error">Error</option>
					<option value="warning">Warning</option>
					<option value="info">Info</option>
				</Select>
			</div>

			<div class="space-y-1">
				<label class="text-xs font-medium text-muted-foreground" for="errors-filter-type"
					>Type</label
				>
				<Select
					id="errors-filter-type"
					bind:value={filterType}
					onchange={reloadFromFilterChange}
					size="sm"
					placeholder="All"
				>
					<option value="">All</option>
					<option value="llm_error">LLM Error</option>
					<option value="tool_execution">Tool Execution</option>
					<option value="database_error">Database</option>
					<option value="api_error">API</option>
					<option value="validation_error">Validation</option>
				</Select>
			</div>

			<div class="space-y-1">
				<label class="text-xs font-medium text-muted-foreground" for="errors-filter-status"
					>Status</label
				>
				<Select
					id="errors-filter-status"
					bind:value={filterResolvedRaw}
					onchange={reloadFromFilterChange}
					size="sm"
				>
					<option value="false">Unresolved</option>
					<option value="true">Resolved</option>
					<option value="null">All</option>
				</Select>
			</div>

			<div class="space-y-1">
				<label class="text-xs font-medium text-muted-foreground" for="errors-filter-user"
					>User</label
				>
				<TextInput
					id="errors-filter-user"
					type="text"
					bind:value={filterUserId}
					onblur={reloadFromFilterChange}
					placeholder="Email or ID..."
					size="sm"
				/>
			</div>

			<div class="space-y-1">
				<label class="text-xs font-medium text-muted-foreground" for="errors-filter-project"
					>Project</label
				>
				<TextInput
					id="errors-filter-project"
					type="text"
					bind:value={filterProjectId}
					onblur={reloadFromFilterChange}
					placeholder="Project ID..."
					size="sm"
				/>
			</div>
		</div>
	</div>

	<!-- Selection Action Bar -->
	{#if selectedErrorIds.length > 0}
		<div
			class="bg-accent/10 border border-accent/30 rounded-lg p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3"
		>
			<div class="flex items-center gap-3">
				<div class="flex items-center gap-2">
					<div class="w-8 h-8 rounded-full bg-accent/20 flex items-center justify-center">
						<Check class="w-4 h-4 text-accent" />
					</div>
					<div>
						<p class="text-sm font-semibold text-foreground">
							{selectedErrorIds.length} error{selectedErrorIds.length === 1
								? ''
								: 's'} selected
						</p>
						<p class="text-xs text-muted-foreground">
							{#if selectAll}
								All on this page
							{:else}
								of {errors.length} visible
							{/if}
						</p>
					</div>
				</div>
			</div>

			<div class="flex items-center gap-2 w-full sm:w-auto">
				{#if unresolvedCount > 0 && selectedErrorIds.length !== unresolvedCount}
					<Button
						onclick={selectAllUnresolved}
						variant="outline"
						size="sm"
						class="flex-1 sm:flex-none"
					>
						Select all unresolved ({unresolvedCount})
					</Button>
				{/if}
				<Button
					onclick={clearSelection}
					variant="ghost"
					size="sm"
					icon={X}
					class="flex-1 sm:flex-none"
				>
					Clear
				</Button>
				<Button
					onclick={openBulkResolveModal}
					disabled={bulkProcessing}
					variant="primary"
					size="sm"
					icon={Check}
					loading={bulkProcessing}
					class="flex-1 sm:flex-none"
				>
					Resolve {selectedErrorIds.length}
				</Button>
			</div>
		</div>
	{/if}

	<ErrorBoundary area="admin-error-log-table">
		<ErrorLogTable
			{errors}
			{sort}
			{loading}
			{loadFailed}
			showStatus={filterResolved === null}
			selectedIds={selectedErrorIds}
			{selectAll}
			{selectSome}
			onSort={changeSort}
			onToggleAll={toggleSelectAll}
			onToggleRow={toggleErrorSelection}
			onDetails={(error) => (selectedError = error)}
			onResolve={openResolveModal}
			onRetry={() => loadErrors()}
		/>
	</ErrorBoundary>

	<!-- Pagination -->
	{#if errors.length > 0 || currentPage > 1}
		<div class="mt-3 flex flex-col sm:flex-row items-center justify-between gap-3 px-1">
			<div class="flex items-center gap-2">
				<Button
					onclick={() => changePage(1)}
					disabled={currentPage === 1 || loading}
					variant="outline"
					size="sm"
				>
					First
				</Button>
				<Button
					onclick={() => changePage(Math.max(1, currentPage - 1))}
					disabled={currentPage === 1 || loading}
					variant="outline"
					size="sm"
					icon={ChevronLeft}
				>
					<span class="hidden sm:inline">Prev</span>
				</Button>
			</div>

			<div class="flex items-center gap-3 text-xs text-muted-foreground">
				<span>Page <span class="font-semibold text-foreground">{currentPage}</span></span>
				{#if errors.length > 0}
					<span class="text-border">|</span>
					<span>{errors.length} error{errors.length === 1 ? '' : 's'}</span>
				{/if}
			</div>

			<div class="flex items-center gap-2">
				<Button
					onclick={() => changePage(currentPage + 1)}
					disabled={!hasMore || loading}
					variant="outline"
					size="sm"
					icon={ChevronRight}
					iconPosition="right"
				>
					<span class="hidden sm:inline">Next</span>
				</Button>
				<Select
					bind:value={itemsPerPage}
					onchange={reloadFromFilterChange}
					size="sm"
					class="w-16"
				>
					<option value={25}>25</option>
					<option value={50}>50</option>
					<option value={100}>100</option>
				</Select>
			</div>
		</div>
	{/if}
</div>

{#if purge}
	<div
		class="fixed bottom-4 left-1/2 z-40 w-[min(22rem,calc(100vw-2rem))] -translate-x-1/2 sm:left-auto sm:right-4 sm:translate-x-0"
		role="status"
		aria-live="polite"
	>
		<div
			class="bg-card border border-border rounded-lg shadow-ink-strong p-3 tx tx-grain tx-weak"
		>
			<div class="flex items-center gap-2">
				{#if purge.status === 'running'}
					<RefreshCw class="w-4 h-4 shrink-0 text-accent animate-spin" />
				{:else if purge.status === 'done'}
					<Check class="w-4 h-4 shrink-0 text-success" />
				{:else}
					<CircleAlert class="w-4 h-4 shrink-0 text-destructive" />
				{/if}
				<p class="flex-1 min-w-0 text-sm font-medium text-foreground truncate">
					{#if purge.status === 'running'}
						Purging noise…
					{:else if purge.status === 'done'}
						Removed {purge.deleted.toLocaleString()} noise row{purge.deleted === 1
							? ''
							: 's'}
					{:else}
						Purge stopped. Removed {purge.deleted.toLocaleString()} so far.
					{/if}
				</p>
				{#if purge.status !== 'running'}
					<button
						type="button"
						class="p-1 -m-1 rounded text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						aria-label="Dismiss"
						onclick={() => {
							clearTimeout(purgeHideTimer);
							purge = null;
						}}
					>
						<X class="w-4 h-4" />
					</button>
				{/if}
			</div>
			{#if purge.status === 'running'}
				<div class="mt-2 h-1 rounded-full bg-muted overflow-hidden">
					<div
						class="h-full bg-accent transition-[width] duration-300"
						style:width="{purge.total > 0 ? purgePercent : 5}%"
					></div>
				</div>
				<p class="mt-1.5 text-xs text-muted-foreground tabular-nums">
					Checked {purge.scanned.toLocaleString()}{purge.total
						? ` of ${purge.total.toLocaleString()}`
						: ''} · removed {purge.deleted.toLocaleString()}
				</p>
			{:else if purge.status === 'failed'}
				<button
					type="button"
					class="mt-1.5 text-xs font-medium text-accent hover:underline"
					onclick={confirmPurgeScannerNoise}
				>
					Try again
				</button>
			{/if}
		</div>
	</div>
{/if}

<!-- Error Detail Modal -->
<ErrorDetailsModal
	error={selectedError}
	isOpen={!!selectedError}
	onClose={() => (selectedError = null)}
	onResolve={openResolveModal}
/>

<!-- Info Modal -->
<InfoModal
	isOpen={infoModal.isOpen}
	title={infoModal.title}
	onclose={() => (infoModal.isOpen = false)}
>
	<p class="text-sm text-muted-foreground">{infoModal.message}</p>
</InfoModal>

<!-- Purge scanner-noise confirmation -->
<ConfirmationModal
	bind:isOpen={purgeConfirmOpen}
	title="Purge scanner noise?"
	confirmText="Delete noise"
	confirmVariant="danger"
	icon="danger"
	onconfirm={confirmPurgeScannerNoise}
	oncancel={() => (purgeConfirmOpen = false)}
>
	{#snippet content()}
		<p class="text-sm text-muted-foreground">
			Deletes the logged rows this page already hides: bot and crawler 404s, local dev errors,
			and dropped network requests. Real errors stay. Runs in the background; this can't be
			undone.
		</p>
	{/snippet}
</ConfirmationModal>

<!-- Resolve Error Modal -->
<InfoModal
	isOpen={resolveModalOpen}
	title="Resolve Error"
	buttonText="Resolve"
	onclose={resolveError}
	size="md"
>
	<div class="space-y-3">
		<p class="text-sm text-muted-foreground">
			Add optional notes about how this error was resolved:
		</p>
		<TextInput
			type="text"
			bind:value={resolutionNotes}
			placeholder="Resolution notes (optional)..."
			size="sm"
		/>
	</div>
</InfoModal>

<!-- Bulk Resolve Modal -->
<InfoModal
	isOpen={bulkResolveModalOpen}
	title="Bulk Resolve"
	buttonText={bulkProcessing
		? 'Resolving...'
		: `Resolve ${selectedErrorIds.length} Error${selectedErrorIds.length > 1 ? 's' : ''}`}
	onclose={bulkResolveErrors}
	size="md"
>
	<div class="space-y-3">
		<p class="text-sm text-muted-foreground">
			Resolving <span class="font-semibold text-foreground">{selectedErrorIds.length}</span>
			error{selectedErrorIds.length > 1 ? 's' : ''}. Add optional notes:
		</p>
		<TextInput
			type="text"
			bind:value={resolutionNotes}
			placeholder="Resolution notes (optional)..."
			size="sm"
		/>
	</div>
</InfoModal>
