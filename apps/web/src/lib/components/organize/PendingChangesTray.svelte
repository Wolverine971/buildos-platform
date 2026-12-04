<!-- apps/web/src/lib/components/organize/PendingChangesTray.svelte -->
<script lang="ts">
	import Button from '$lib/components/ui/Button.svelte';
	import type { PlannedChange } from './organize-plan';
	import { sharedWithLine } from './organize-api';
	let {
		changes,
		busy = false,
		disabled = false,
		reviewDisabled = false,
		onreview,
		onundo,
		onclear
	}: {
		changes: PlannedChange[];
		busy?: boolean;
		disabled?: boolean;
		reviewDisabled?: boolean;
		onreview: () => void;
		onundo: () => void;
		onclear: () => void;
	} = $props();

	// While docked at the bottom, publish how much of the screen the tray covers (its own
	// height plus the project strip it sits on, on phones) so floating layers (the
	// notification stack) sit above it and the page can scroll its last rows clear of it.
	let tray = $state<HTMLElement | null>(null);
	$effect(() => {
		const element = tray;
		if (!changes.length || !element) return;
		const root = document.documentElement;
		const publish = () =>
			root.style.setProperty(
				'--app-bottom-dock',
				`${Math.max(0, Math.round(window.innerHeight - element.getBoundingClientRect().top)) + 8}px`
			);
		publish();
		const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish);
		observer?.observe(element);
		window.addEventListener('resize', publish);
		return () => {
			observer?.disconnect();
			window.removeEventListener('resize', publish);
			root.style.removeProperty('--app-bottom-dock');
		};
	});
</script>

<section
	bind:this={tray}
	class="z-[45] rounded-xl border border-border bg-card p-3 shadow-ink-strong sm:p-4 {changes.length
		? 'fixed bottom-[calc(0.5rem+var(--projects-dock-height,0px))] left-3 right-3 mx-auto max-w-7xl'
		: 'mt-4 hidden md:block'}"
	aria-label="Pending changes"
>
	<div class="flex flex-wrap items-center justify-between gap-2">
		<!-- Focus fallback after a staged move or review when its row is gone. -->
		<h2
			class="rounded text-sm font-semibold text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
			aria-live="polite"
			tabindex="-1"
			data-organize-tray-heading
		>
			{changes.length} pending {changes.length === 1 ? 'move' : 'moves'}
		</h2>
		<div class="flex flex-wrap items-center gap-2">
			<Button
				variant="ghost"
				size="sm"
				disabled={!changes.length || disabled || busy}
				onclick={onundo}>Undo last</Button
			>
			<Button
				variant="ghost"
				size="sm"
				disabled={!changes.length || disabled || busy}
				onclick={onclear}>Discard all</Button
			>
			<Button
				size="sm"
				disabled={!changes.length || disabled || busy || reviewDisabled}
				loading={busy}
				onclick={onreview}>Review changes</Button
			>
		</div>
	</div>
	{#if changes.length}
		<ol class="mt-3 max-h-24 space-y-2 overflow-y-auto border-t border-border pt-3">
			{#each changes as change, index (`${index}:${change.move.id}`)}
				<li class="text-sm">
					<p class="font-medium text-foreground">{change.title}</p>
					<p class="text-xs text-muted-foreground">
						{change.source_name} → {change.destination_name}
						{#if change.child_count}
							· {change.child_count} child {change.child_count === 1
								? 'doc moves'
								: 'docs move'} too{/if}
						{#if change.shared_with_count !== null}
							· {sharedWithLine(change.shared_with_count)}{/if}
						{#if change.scheduled}
							· Calendar changes need review{/if}
					</p>
				</li>
			{/each}
		</ol>
	{/if}
	<p class="mt-2 text-xs text-muted-foreground {changes.length ? 'hidden sm:block' : ''}">
		Changes are staged until you review their impact and apply them. Saved moves can be undone
		from History.
	</p>
</section>
