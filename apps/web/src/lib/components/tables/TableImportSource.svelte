<!-- apps/web/src/lib/components/tables/TableImportSource.svelte -->
<script lang="ts">
	import { normalizeUrlText, type TableSchema } from '@buildos/shared-agent-ops/tables';
	import { ArrowUpRight, Pencil } from '$lib/icons/lucide';
	import TablePopover from './TablePopover.svelte';

	let {
		source,
		revision,
		readonly,
		onSave
	}: {
		source: NonNullable<TableSchema['source']>;
		revision: number;
		readonly: boolean;
		onSave: (url: string | null, expectedRevision: number) => Promise<boolean>;
	} = $props();

	const href = $derived(source.url ? normalizeUrlText(source.url) : null);
	const importedAt = $derived(source.created_at ? Date.parse(source.created_at) : NaN);
	const dateFormat = new Intl.DateTimeFormat('en-US', {
		month: 'short',
		day: 'numeric',
		year: 'numeric'
	});
	let anchor = $state<HTMLButtonElement | null>(null);
	let draft = $state('');
	let startingRevision = 0;
	let saving = $state(false);
	let error = $state('');

	function open(trigger: HTMLButtonElement) {
		draft = href ?? '';
		startingRevision = revision;
		error = '';
		anchor = trigger;
	}

	async function save(value: string) {
		if (readonly || saving) return;
		const url = value.trim() ? normalizeUrlText(value) : null;
		if (value.trim() && !url) {
			error = 'Enter a valid web address.';
			return;
		}
		if (url === href) {
			anchor = null;
			return;
		}
		saving = true;
		try {
			if (await onSave(url, startingRevision)) anchor = null;
			else startingRevision = revision;
		} finally {
			saving = false;
		}
	}
</script>

<div class="flex min-w-0 flex-wrap items-center gap-x-2 px-2 text-xs text-muted-foreground">
	{#if Number.isFinite(importedAt)}
		<time datetime={source.created_at}>Imported {dateFormat.format(importedAt)}</time>
	{:else}
		<span>Imported</span>
	{/if}
	{#if source.filename}
		<span aria-hidden="true">·</span>
		<span class="max-w-full truncate" title={source.filename}>{source.filename}</span>
	{/if}
	{#if href}
		<span aria-hidden="true">·</span>
		<a
			{href}
			target="_blank"
			rel="noopener noreferrer"
			class="inline-flex min-h-8 items-center gap-0.5 text-accent hover:underline"
		>
			Open source <ArrowUpRight class="h-3.5 w-3.5" aria-hidden="true" />
		</a>
	{/if}
	{#if !readonly}
		{#if !href}<span aria-hidden="true">·</span>{/if}
		<button
			type="button"
			aria-label={href ? 'Edit source link' : 'Add source link'}
			title={href ? 'Edit source link' : undefined}
			aria-haspopup="dialog"
			class="inline-flex min-h-8 items-center rounded px-1 hover:bg-muted hover:text-foreground"
			onclick={(event) => open(event.currentTarget)}
		>
			{#if href}<Pencil class="h-3.5 w-3.5" aria-hidden="true" />{:else}Add source link{/if}
		</button>
	{/if}
</div>

{#if anchor && !readonly}
	<TablePopover {anchor} label="Source link" onClose={() => (anchor = null)}>
		<form
			class="grid gap-3 p-3"
			onsubmit={(event) => {
				event.preventDefault();
				void save(draft);
			}}
		>
			<label class="grid gap-1.5 text-sm font-medium">
				Source link
				<input
					bind:value={draft}
					inputmode="url"
					placeholder="https://…"
					disabled={saving}
					class="min-h-10 w-full rounded-md border border-border-strong bg-background px-2 text-base font-normal text-foreground focus:border-accent sm:text-sm"
				/>
			</label>
			{#if error}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
			<div class="flex items-center justify-end gap-2 text-sm">
				{#if href}
					<button
						type="button"
						disabled={saving}
						class="mr-auto min-h-9 rounded-md px-2 text-muted-foreground hover:text-destructive"
						onclick={() => void save('')}>Remove link</button
					>
				{/if}
				<button
					type="button"
					class="min-h-9 rounded-md px-2 text-muted-foreground hover:bg-muted"
					onclick={() => (anchor = null)}>Cancel</button
				>
				<button
					type="submit"
					disabled={saving}
					class="min-h-9 rounded-md bg-accent px-3 font-medium text-accent-foreground disabled:opacity-50"
					>{saving ? 'Saving…' : 'Save'}</button
				>
			</div>
		</form>
	</TablePopover>
{/if}
