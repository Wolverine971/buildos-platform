<!-- apps/web/src/lib/components/project/structure/ArchivedItems.svelte -->
<!--
	The project's archived goals, milestones, plans and tasks, folded at the end of Structure,
	each with Restore. Loads only when opened. Restoring clears the archive on the server
	(POST /api/onto/<kind>s/<id>/restore); the item's links were kept, so it comes back where it
	sat, and the tree refreshes.
-->
<script lang="ts">
	import { ChevronDown, RotateCcw, Archive } from '$lib/icons/lucide';
	import { toastService } from '$lib/stores/toast.store';
	import { ENTITY_KIND_ICONS } from '$lib/components/ontology/linked-entities/linked-entities-icons';
	import { ENTITY_SECTIONS } from '$lib/components/ontology/linked-entities/linked-entities.types';
	import { staggerIn } from '$lib/attachments/stagger-in';

	type ArchivedKind = 'goal' | 'milestone' | 'plan' | 'task';
	type ArchivedItem = {
		kind: ArchivedKind;
		id: string;
		name: string;
		state_key: string | null;
		archived_at: string;
	};

	let {
		projectId,
		canEdit,
		onRestored
	}: {
		projectId: string;
		canEdit: boolean;
		onRestored?: (kind: ArchivedKind, id: string) => void;
	} = $props();

	const panelId = $props.id();
	let open = $state(false);
	let items = $state<ArchivedItem[] | null>(null);
	let failed = $state(false);
	let restoring = $state<string | null>(null);

	async function load() {
		failed = false;
		try {
			const response = await fetch(`/api/onto/projects/${projectId}/archived`);
			const body = await response.json().catch(() => null);
			if (!response.ok || !body?.success) throw new Error('load failed');
			items = (body.data?.items ?? []) as ArchivedItem[];
		} catch {
			failed = true;
		}
	}

	function toggle() {
		open = !open;
		if (open) void load();
	}

	async function restore(item: ArchivedItem) {
		if (restoring) return;
		restoring = item.id;
		try {
			const response = await fetch(`/api/onto/${item.kind}s/${item.id}/restore`, {
				method: 'POST'
			});
			if (!response.ok) throw new Error(String(response.status));
			items = (items ?? []).filter((entry) => entry.id !== item.id);
			toastService.success(`Restored “${item.name}”`);
			onRestored?.(item.kind, item.id);
		} catch {
			toastService.error(`Could not restore “${item.name}”. Try again.`);
		} finally {
			restoring = null;
		}
	}

	const sectionFor = (kind: ArchivedKind) =>
		ENTITY_SECTIONS.find((section) => section.kind === kind);
	const when = (value: string) => {
		const date = new Date(value);
		return Number.isNaN(date.getTime())
			? ''
			: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	};
</script>

<section class="archived" aria-label="Archived">
	<button
		type="button"
		class="head"
		aria-expanded={open}
		aria-controls={panelId}
		onclick={toggle}
	>
		<Archive class="h-3.5 w-3.5" aria-hidden="true" />
		<span>Archived</span>
		{#if items && open}<span class="count">{items.length}</span>{/if}
		<ChevronDown class="chev h-3.5 w-3.5 {open ? 'rotate-180' : ''}" aria-hidden="true" />
	</button>
	{#if open}
		<div id={panelId} class="body">
			{#if failed}
				<p class="note">
					Couldn't load archived items.
					<button type="button" class="link" onclick={() => void load()}>Try again</button>
				</p>
			{:else if !items}
				<p class="note" role="status">Loading…</p>
			{:else if items.length === 0}
				<p class="note">Nothing archived. Archived goals, plans and tasks wait here.</p>
			{:else}
				<ul>
					{#each items as item (item.kind + item.id)}
						{@const Icon = ENTITY_KIND_ICONS[item.kind]}
						{@const section = sectionFor(item.kind)}
						<li {@attach staggerIn()}>
							<Icon class="h-4 w-4 shrink-0 {section?.iconColor ?? ''}" aria-hidden="true" />
							<span class="name">{item.name}</span>
							<span class="meta">{section?.label ?? item.kind} · {when(item.archived_at)}</span>
							{#if canEdit}
								<button
									type="button"
									class="restore"
									disabled={restoring !== null}
									onclick={() => void restore(item)}
									aria-label="Restore {item.name}"
								>
									<RotateCcw class="h-3.5 w-3.5" aria-hidden="true" />
									{restoring === item.id ? 'Restoring…' : 'Restore'}
								</button>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	{/if}
</section>

<style>
	.archived {
		margin-top: 16px;
		border-top: 1px solid hsl(var(--border));
	}
	.head {
		display: flex;
		width: 100%;
		min-height: 40px;
		align-items: center;
		gap: 6px;
		padding: 0 12px;
		font-size: 13px;
		font-weight: 500;
		color: hsl(var(--muted-foreground));
	}
	.head:hover {
		color: hsl(var(--foreground));
	}
	.head :global(.chev) {
		margin-left: auto;
		transition: transform var(--motion-hover) var(--ease-out);
	}
	.count {
		font-variant-numeric: tabular-nums;
		font-weight: 400;
	}
	.body {
		padding: 0 4px 8px;
	}
	.note {
		margin: 0;
		padding: 8px;
		font-size: 13px;
		color: hsl(var(--muted-foreground));
	}
	.link {
		text-decoration: underline;
		color: hsl(var(--foreground));
	}
	ul {
		display: grid;
		gap: 2px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		min-height: 40px;
		align-items: center;
		gap: 8px;
		border-radius: 8px;
		padding: 4px 8px;
		font-size: 14px;
		color: hsl(var(--muted-foreground));
	}
	li:hover {
		background: hsl(var(--muted) / 0.5);
	}
	.name {
		min-width: 0;
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: hsl(var(--foreground));
	}
	.meta {
		flex: none;
		font-size: 12px;
	}
	.restore {
		display: inline-flex;
		flex: none;
		min-height: 32px;
		align-items: center;
		gap: 4px;
		border: 1px solid hsl(var(--border-strong));
		border-radius: 8px;
		padding: 0 10px;
		font-size: 12px;
		font-weight: 500;
		color: hsl(var(--foreground));
	}
	.restore:hover:not(:disabled) {
		background: hsl(var(--muted));
	}
	.restore:disabled {
		opacity: 0.5;
	}
	@media (max-width: 480px) {
		.meta {
			display: none;
		}
	}
	@media (pointer: coarse) {
		.restore {
			min-height: 40px;
		}
	}
</style>
