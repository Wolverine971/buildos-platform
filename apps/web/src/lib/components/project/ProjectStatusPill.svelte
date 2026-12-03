<!-- apps/web/src/lib/components/project/ProjectStatusPill.svelte -->
<!--
	The project's status beside its title. Editors change it in one click here instead of
	digging into Edit project's side drawer.
-->
<script lang="ts">
	import { portal } from '$lib/attachments/portal';
	import { toastService } from '$lib/stores/toast.store';
	import { PROJECT_STATES } from '$lib/types/onto';
	import { Check, ChevronDown } from '$lib/icons/lucide';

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
	let open = $state(false);
	let saving = $state(false);
	let trigger = $state<HTMLButtonElement | null>(null);
	let menuRef = $state<HTMLDivElement | null>(null);
	let position = $state({ top: 0, left: 0 });

	$effect(() => {
		// The page caught up with what we saved: stop overriding it.
		if (optimistic && stateKey === optimistic) optimistic = null;
	});

	function openMenu() {
		if (!trigger) return;
		const rect = trigger.getBoundingClientRect();
		position = { top: rect.bottom + 4, left: rect.left };
		open = true;
		queueMicrotask(() =>
			menuRef?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus()
		);
	}

	function closeMenu(restoreFocus = true) {
		open = false;
		if (restoreFocus) trigger?.focus();
	}

	async function choose(next: string) {
		closeMenu();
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

	function handleKeydown(event: KeyboardEvent) {
		const items = Array.from(
			menuRef?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []
		);
		const index = items.indexOf(document.activeElement as HTMLButtonElement);
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			items[(index + 1) % items.length]?.focus();
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			items[(index - 1 + items.length) % items.length]?.focus();
		} else if (event.key === 'Escape' || event.key === 'Tab') {
			event.preventDefault();
			closeMenu();
		}
	}
</script>

<svelte:window
	onresize={() => open && closeMenu(false)}
	onscroll={() => open && closeMenu(false)}
/>

{#if canEdit}
	<button
		bind:this={trigger}
		type="button"
		class="status-pill {TONES[current] ?? 'tone-muted'}"
		aria-haspopup="menu"
		aria-expanded={open}
		aria-label="Project status: {LABELS[current] ?? current}. Change status"
		title="Change status"
		disabled={saving}
		onclick={() => (open ? closeMenu() : openMenu())}
	>
		<span class="dot" aria-hidden="true"></span>
		{LABELS[current] ?? current}
		<ChevronDown class="h-3 w-3 opacity-70" aria-hidden="true" />
	</button>
{:else}
	<span class="status-pill {TONES[current] ?? 'tone-muted'}" title="Project status">
		<span class="dot" aria-hidden="true"></span>
		{LABELS[current] ?? current}
	</span>
{/if}

{#if open}
	<button
		{@attach portal()}
		type="button"
		tabindex="-1"
		aria-hidden="true"
		class="fixed inset-0 z-[9998] bg-transparent"
		onclick={() => closeMenu()}
	></button>
	<div
		{@attach portal()}
		bind:this={menuRef}
		role="menu"
		aria-label="Project status"
		tabindex="-1"
		onkeydown={handleKeydown}
		class="fixed z-[9999] w-44 rounded-lg border border-border bg-card py-1 shadow-ink-strong"
		style="top: {position.top}px; left: {position.left}px;"
	>
		{#each PROJECT_STATES as state (state)}
			<button
				type="button"
				role="menuitemradio"
				aria-checked={state === current}
				tabindex="-1"
				class="status-option {TONES[state]}"
				onclick={() => choose(state)}
			>
				<span class="dot" aria-hidden="true"></span>
				<span class="flex-1 text-foreground">{LABELS[state] ?? state}</span>
				{#if state === current}
					<Check class="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
				{/if}
			</button>
		{/each}
	</div>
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
		transition: background-color 120ms ease;
	}

	button.status-pill:hover {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}

	button.status-pill:focus-visible,
	.status-option:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 1px;
	}

	button.status-pill:disabled {
		opacity: 0.7;
	}

	.status-option {
		display: flex;
		min-height: 40px;
		width: 100%;
		align-items: center;
		gap: 0.625rem;
		padding: 0.375rem 0.75rem;
		text-align: left;
		font-size: 0.875rem;
	}

	.status-option:hover {
		background: hsl(var(--muted));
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

	@media (pointer: coarse) {
		button.status-pill {
			min-height: 32px;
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
		button.status-pill {
			min-height: 24px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.status-pill {
			transition: none;
		}
	}
</style>
