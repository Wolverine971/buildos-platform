<!-- apps/web/src/lib/components/project/ProjectStatusPill.svelte -->
<!--
	The project's status beside its title. Editors change it in one click here instead of
	digging into Edit project's side drawer.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import Menu from '$lib/components/ui/Menu.svelte';
	import MenuItem from '$lib/components/ui/MenuItem.svelte';
	import { toastService } from '$lib/stores/toast.store';
	import { PROJECT_STATES } from '$lib/types/onto';
	import { ChevronDown } from '$lib/icons/lucide';

	let {
		projectId,
		stateKey,
		canEdit,
		onChanged
	}: {
		projectId: string;
		stateKey: string | null | undefined;
		canEdit: boolean;
		/** Called after the new status saved, so the page can refresh. */
		onChanged?: (next: string) => void | Promise<void>;
	} = $props();

	const LABELS: Record<string, string> = {
		planning: 'Planning',
		active: 'Active',
		paused: 'Paused',
		completed: 'Completed',
		cancelled: 'Cancelled'
	};
	const TONES: Record<string, string> = {
		planning: 'tone-info',
		active: 'tone-success',
		paused: 'tone-warning',
		completed: 'tone-done',
		cancelled: 'tone-muted'
	};

	// Shown right away; rolled back if the save fails.
	let optimistic = $state<string | null>(null);
	const current = $derived(optimistic ?? stateKey ?? 'planning');
	let saving = $state(false);
	// Names this pill's menu panel (it lives on document.body) so focusCurrent finds it.
	const pillId = $props.id();
	const menuClass = `status-menu-${pillId}`;

	$effect(() => {
		// The page caught up with what we saved: stop overriding it.
		if (optimistic && stateKey === optimistic) optimistic = null;
	});

	/** Opening lands on the current status, not the first row. */
	async function focusCurrent(isOpen: boolean) {
		if (!isOpen) return;
		await tick();
		document.querySelector<HTMLElement>(`.${menuClass} [aria-checked="true"]`)?.focus();
	}

	async function choose(next: string) {
		if (next === current || saving) return;
		const previous = current;
		optimistic = next;
		saving = true;
		try {
			const response = await fetch(`/api/onto/projects/${projectId}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ state_key: next })
			});
			const body = await response.json().catch(() => ({}));
			if (!response.ok) throw new Error(body?.error ?? 'Could not change the status.');
			await onChanged?.(next);
		} catch (error) {
			optimistic = previous === stateKey ? null : previous;
			toastService.error(
				error instanceof Error ? error.message : 'Could not change the status.'
			);
		} finally {
			saving = false;
		}
	}
</script>

{#if canEdit}
	<Menu label="Project status" align="start" class={menuClass} onOpenChange={focusCurrent}>
		{#snippet trigger(props)}
			<button
				{...props}
				type="button"
				class="status-pill {TONES[current] ?? 'tone-muted'}"
				aria-label="Project status: {LABELS[current] ?? current}. Change status"
				title="Change status"
				disabled={saving}
			>
				<span class="dot" aria-hidden="true"></span>
				{LABELS[current] ?? current}
				<ChevronDown class="h-3 w-3 opacity-70" aria-hidden="true" />
			</button>
		{/snippet}
		{#each PROJECT_STATES as state (state)}
			<MenuItem checked={state === current} onSelect={() => void choose(state)}>
				<span class="flex items-center gap-2.5">
					<span class="dot {TONES[state]}" aria-hidden="true"></span>
					{LABELS[state] ?? state}
				</span>
			</MenuItem>
		{/each}
	</Menu>
{:else}
	<span class="status-pill {TONES[current] ?? 'tone-muted'}" title="Project status">
		<span class="dot" aria-hidden="true"></span>
		{LABELS[current] ?? current}
	</span>
{/if}

<style>
	.status-pill {
		display: inline-flex;
		flex-shrink: 0;
		align-items: center;
		gap: 0.375rem;
		border-radius: 9999px;
		border: 1px solid hsl(var(--border));
		padding: 0.125rem 0.5rem;
		font-size: 0.75rem;
		font-weight: 500;
		line-height: 1.25rem;
		color: hsl(var(--muted-foreground));
		background: hsl(var(--background) / 0.5);
		transition:
			background-color var(--motion-hover) var(--ease-out),
			color var(--motion-hover) var(--ease-out);
	}

	button.status-pill:hover {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}

	button.status-pill:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 1px;
	}

	button.status-pill:disabled {
		opacity: 0.7;
	}

	.dot {
		height: 0.5rem;
		width: 0.5rem;
		flex-shrink: 0;
		border-radius: 9999px;
		background: var(--tone);
	}

	.tone-info {
		--tone: hsl(var(--info));
	}
	.tone-success {
		--tone: hsl(var(--success));
	}
	.tone-warning {
		--tone: hsl(var(--warning));
	}
	.tone-done {
		--tone: hsl(var(--accent));
	}
	.tone-muted {
		--tone: hsl(var(--muted-foreground));
	}

	/* Fingers get a 44px tap area without the pill growing: an invisible ::after
	   reaches past the pill's edges. */
	@media (pointer: coarse) {
		button.status-pill {
			position: relative;
		}
		button.status-pill::after {
			content: '';
			position: absolute;
			inset: 50% -4px auto;
			height: 44px;
			min-width: 44px;
			transform: translateY(-50%);
		}
	}

	/* Phones: a quiet "● Active ⌄" line under the name, not a second bordered box. */
	@media (max-width: 639px) {
		.status-pill {
			border-color: transparent;
			background: transparent;
			padding-inline: 0 0.25rem;
			line-height: 1rem;
		}
	}
</style>
