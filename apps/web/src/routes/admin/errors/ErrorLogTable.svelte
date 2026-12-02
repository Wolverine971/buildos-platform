<!-- apps/web/src/routes/admin/errors/ErrorLogTable.svelte -->
<script lang="ts">
	import { ArrowDown, ArrowUp, Check, ChevronsUpDown, CircleCheck } from '$lib/icons/lucide';
	import Select from '$components/ui/Select.svelte';
	import type { ErrorLogEntry, ErrorSeverity } from '$lib/types/error-logging';
	import {
		errorSortColumns,
		type ErrorLogSort,
		type ErrorSortKey
	} from '$lib/types/error-log-sort';

	let {
		errors,
		sort,
		showStatus,
		loading,
		loadFailed,
		selectedIds,
		selectAll,
		selectSome,
		onSort,
		onToggleAll,
		onToggleRow,
		onDetails,
		onResolve,
		onRetry
	}: {
		errors: ErrorLogEntry[];
		sort: ErrorLogSort;
		showStatus: boolean;
		loading: boolean;
		loadFailed: boolean;
		selectedIds: string[];
		selectAll: boolean;
		selectSome: boolean;
		onSort: (key: ErrorSortKey) => void;
		onToggleAll: () => void;
		onToggleRow: (id: string) => void;
		onDetails: (entry: ErrorLogEntry) => void;
		onResolve: (id: string) => void;
		onRetry: () => void;
	} = $props();

	const severityColors: Record<ErrorSeverity, string> = {
		critical: 'bg-destructive/15 text-destructive',
		error: 'bg-accent/15 text-accent',
		warning: 'bg-warning/15 text-warning',
		info: 'bg-info/15 text-info'
	};
	const focusRing =
		'rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
	const checkboxStyle =
		'h-4 w-4 cursor-pointer rounded border-border bg-background text-accent focus-visible:ring-2 focus-visible:ring-ring';

	function dateLabel(date?: string) {
		if (!date) return '—';
		const value = new Date(date);
		const minutes = Math.floor((Date.now() - value.getTime()) / 60_000);
		if (minutes >= 0 && minutes < 1) return 'Just now';
		if (minutes >= 1 && minutes < 60) return `${minutes}m ago`;
		if (minutes >= 60 && minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
		if (minutes >= 1440 && minutes < 10080) return `${Math.floor(minutes / 1440)}d ago`;
		return value.toLocaleDateString(undefined, {
			month: 'short',
			day: 'numeric',
			year: 'numeric'
		});
	}
</script>

{#snippet field(key: ErrorSortKey, error: ErrorLogEntry)}
	{#if key === 'message'}
		<button
			type="button"
			onclick={() => onDetails(error)}
			class="{focusRing} block w-full text-left font-medium text-foreground hover:underline"
			title={error.error_message}
		>
			<span class="line-clamp-2 break-words"
				>{error.error_message || 'View error details'}</span
			>
		</button>
	{:else if key === 'date'}
		<time
			datetime={error.created_at}
			title={error.created_at && new Date(error.created_at).toLocaleString()}
			class="whitespace-nowrap tabular-nums">{dateLabel(error.created_at)}</time
		>
	{:else if key === 'severity'}
		<span
			class="inline-flex rounded px-1.5 py-0.5 text-xs font-medium capitalize {(error.severity &&
				severityColors[error.severity]) ||
				'bg-muted text-muted-foreground'}">{error.severity || 'Unknown'}</span
		>
	{:else if key === 'type'}
		<span>{error.error_type?.replaceAll('_', ' ') || '—'}</span>
	{:else if key === 'user'}
		<span class="block truncate" title={error.user?.email || error.user_id}
			>{error.user?.email || error.user_id || '—'}</span
		>
	{:else if key === 'project'}
		{#if error.project_id}
			<a
				href="/projects/{error.project_id}"
				class="{focusRing} block truncate hover:text-foreground hover:underline"
				title={error.project?.name || error.project_id}
				>{error.project?.name || error.project_id}</a
			>
		{:else}
			<span>—</span>
		{/if}
	{:else}
		<span class={error.resolved ? 'text-muted-foreground' : 'font-medium text-foreground'}
			>{error.resolved ? 'Resolved' : 'Open'}</span
		>
	{/if}
{/snippet}

{#snippet selectPage()}
	<input
		type="checkbox"
		checked={selectAll}
		indeterminate={selectSome}
		onchange={onToggleAll}
		aria-label="Select all errors on this page"
		class={checkboxStyle}
	/>
{/snippet}

{#snippet selectRow(error: ErrorLogEntry)}
	<input
		type="checkbox"
		checked={!!error.id && selectedIds.includes(error.id)}
		onchange={() => error.id && onToggleRow(error.id)}
		aria-label="Select error {error.id}"
		class={checkboxStyle}
	/>
{/snippet}

{#snippet resolveAction(error: ErrorLogEntry)}
	{#if !error.resolved && error.id}
		<button
			type="button"
			onclick={() => error.id && onResolve(error.id)}
			class="{focusRing} inline-flex min-h-9 items-center gap-1 px-2 text-xs font-medium text-foreground hover:bg-muted"
		>
			<Check class="h-3.5 w-3.5" aria-hidden="true" /> Resolve
		</button>
	{/if}
{/snippet}

<div
	class="min-w-0 overflow-hidden rounded-lg border border-border bg-card shadow-ink"
	aria-busy={loading}
>
	<div class="flex items-center gap-2 border-b border-border bg-muted/40 px-3 py-2 lg:hidden">
		{@render selectPage()}
		<label for="errors-mobile-sort" class="ml-auto text-xs font-medium text-muted-foreground"
			>Sort by</label
		>
		<Select
			id="errors-mobile-sort"
			value={sort.key}
			size="sm"
			onchange={(key) => onSort(key as ErrorSortKey)}
			class="w-28"
		>
			{#each errorSortColumns as column (column.key)}
				<option value={column.key}>{column.label}</option>
			{/each}
		</Select>
		<button
			type="button"
			onclick={() => onSort(sort.key)}
			class="{focusRing} flex h-10 w-10 items-center justify-center border border-border bg-card"
			aria-label="Sort {sort.direction === 'asc' ? 'descending' : 'ascending'}"
			title="Reverse sort direction"
		>
			{#if sort.direction === 'asc'}<ArrowUp class="h-4 w-4" />{:else}<ArrowDown
					class="h-4 w-4"
				/>{/if}
		</button>
	</div>

	<div class="hidden overflow-x-auto lg:block">
		<table aria-label="Error logs" class="w-full text-left text-xs">
			<thead class="border-b border-border bg-muted/40 text-muted-foreground">
				<tr>
					<th scope="col" class="w-9 pl-3 pr-1">{@render selectPage()}</th>
					{#each errorSortColumns as column (column.key)}
						{@const active = sort.key === column.key}
						<th
							scope="col"
							aria-sort={active
								? sort.direction === 'asc'
									? 'ascending'
									: 'descending'
								: undefined}
						>
							<button
								type="button"
								onclick={() => onSort(column.key)}
								class="{focusRing} flex w-full items-center gap-1 px-2 py-3 text-left font-semibold hover:bg-muted hover:text-foreground {active
									? 'text-foreground'
									: ''}"
							>
								{column.label}
								{#if active && sort.direction === 'asc'}<ArrowUp
										class="h-3 w-3"
										aria-hidden="true"
									/>
								{:else if active}<ArrowDown class="h-3 w-3" aria-hidden="true" />
								{:else}<ChevronsUpDown
										class="h-3 w-3 opacity-60"
										aria-hidden="true"
									/>{/if}
							</button>
						</th>
					{/each}
				</tr>
			</thead>
			<tbody class="divide-y divide-border">
				{#each errors as error (error.id)}
					<tr
						class="hover:bg-muted/30 {error.id && selectedIds.includes(error.id)
							? 'bg-accent/10'
							: ''}"
					>
						<td class="pl-3 pr-1">{@render selectRow(error)}</td>
						{#each errorSortColumns as column (column.key)}
							<td
								class="px-2 py-2.5 text-muted-foreground {column.key === 'message'
									? 'w-1/3 min-w-44 max-w-md'
									: 'max-w-36'}"
							>
								{#if column.key === 'status'}
									<div class="flex items-center gap-1">
										{#if showStatus || error.resolved}{@render field(
												'status',
												error
											)}{/if}
										{@render resolveAction(error)}
									</div>
								{:else}
									{@render field(column.key, error)}
								{/if}
							</td>
						{/each}
					</tr>
				{/each}
			</tbody>
		</table>
	</div>

	<ul aria-label="Error logs" class="divide-y divide-border lg:hidden">
		{#each errors as error (error.id)}
			<li
				class="flex items-start gap-3 px-3 py-3 {error.id && selectedIds.includes(error.id)
					? 'bg-accent/10'
					: ''}"
			>
				<div class="pt-1">{@render selectRow(error)}</div>
				<div class="min-w-0 flex-1">
					<div class="text-sm">{@render field('message', error)}</div>
					<div
						class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
					>
						{@render field('severity', error)}
						{@render field('date', error)}
						{#if showStatus || sort.key === 'status'}{@render field(
								'status',
								error
							)}{/if}
						<span class="ml-auto">{@render resolveAction(error)}</span>
					</div>
					{#if sort.key === 'user' || sort.key === 'project' || sort.key === 'type'}
						<div class="mt-1 truncate text-xs text-muted-foreground">
							{@render field(sort.key, error)}
						</div>
					{/if}
				</div>
			</li>
		{/each}
	</ul>

	{#if loadFailed}
		<div role="alert" class="space-y-2 p-6 text-center text-sm">
			<p>Couldn’t load the errors.</p>
			<button type="button" onclick={onRetry} class="{focusRing} px-2 py-1 underline"
				>Try again</button
			>
		</div>
	{:else if errors.length === 0}
		<div role="status" class="p-6 text-center text-sm text-muted-foreground">
			{#if loading}Loading errors…{:else}<CircleCheck
					class="mx-auto mb-2 h-6 w-6 text-success"
				/> No matching errors{/if}
		</div>
	{/if}
</div>
