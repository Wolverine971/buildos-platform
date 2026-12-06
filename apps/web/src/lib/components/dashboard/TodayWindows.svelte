<!-- apps/web/src/lib/components/dashboard/TodayWindows.svelte -->
<!--
  The windows the Today section opens: today's brief, the chat about that brief, and the
  overdue sorter. The Workspace page mounts this once and calls it; the section itself only
  draws the lines you click. Each window loads on first use (and warms up when the page is idle).
-->
<script lang="ts">
	import { browser } from '$app/environment';
	import { preloadCode } from '$app/navigation';
	import { onMount } from 'svelte';
	import type { DailyBrief } from '$lib/types/daily-brief';
	import type { DataMutationSummary } from '$lib/components/agent/agent-chat.types';
	import { briefChatSessionStore } from '$lib/stores/briefChatSession.store';
	import { trackLoopEvent } from '$lib/services/loop-telemetry';
	import { toastService } from '$lib/stores/toast.store';

	type IdleWindow = Window & {
		requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number;
		cancelIdleCallback?: (handle: number) => void;
	};

	let {
		onchanged,
		open = $bindable(false)
	}: {
		/** A window changed something (a task rescheduled, a chat that edited): re-read the page. */
		onchanged?: () => Promise<void> | void;
		/** True while any of the windows is up (the page pauses pull-to-refresh). */
		open?: boolean;
	} = $props();

	let DailyBriefModal = $state<any>(null);
	let BriefChatModal = $state<any>(null);
	let OverdueTaskTriageModal = $state<any>(null);
	let brief = $state<DailyBrief | null>(null);
	let briefChatBrief = $state<DailyBrief | null>(null);
	let briefChatSessionId = $state<string | null>(null);
	let overdueOpen = $state(false);
	let openingOverdue = false;

	$effect(() => {
		open = Boolean(brief) || Boolean(briefChatBrief) || overdueOpen;
	});

	async function loadDailyBriefModal() {
		DailyBriefModal ??= (await import('$lib/components/briefs/DailyBriefModal.svelte')).default;
	}
	async function loadBriefChatModal() {
		BriefChatModal ??= (await import('$lib/components/briefs/BriefChatModal.svelte')).default;
	}
	async function loadOverdueModal() {
		OverdueTaskTriageModal ??= (await import('./OverdueTaskTriageModal.svelte')).default;
	}

	/** Warm the brief windows (hover or focus on the brief line). */
	export function preloadBrief() {
		void Promise.allSettled([loadDailyBriefModal(), loadBriefChatModal()]);
	}

	let warmed = false;
	function warmAll() {
		if (warmed) return;
		warmed = true;
		preloadBrief();
		void loadOverdueModal().catch(() => undefined);
		void preloadCode('/dashboard/calendar').catch(() => undefined);
	}
	onMount(() => {
		if (!browser) return;
		const idleWindow = window as IdleWindow;
		if (typeof idleWindow.requestIdleCallback === 'function') {
			const handle = idleWindow.requestIdleCallback(warmAll, { timeout: 3500 });
			return () => idleWindow.cancelIdleCallback?.(handle);
		}
		const timeout = window.setTimeout(warmAll, 2500);
		return () => window.clearTimeout(timeout);
	});

	export async function viewBrief(next: DailyBrief) {
		try {
			await loadDailyBriefModal();
		} catch {
			toastService.error('Could not open the brief');
			return;
		}
		brief = next;
		trackLoopEvent('loop_surface_opened', 'today', {
			source_type: 'daily_brief',
			source_ref_id: next.id
		});
	}

	async function openBriefChat(next: DailyBrief) {
		// Close the brief first so the two windows never stack.
		brief = null;
		try {
			await loadBriefChatModal();
		} catch {
			toastService.error('Could not open the brief chat');
			return;
		}
		briefChatSessionId = briefChatSessionStore.get(next.id);
		briefChatBrief = next;
	}

	function closeBriefChat(summary?: DataMutationSummary) {
		if (briefChatBrief && summary?.sessionId) {
			briefChatSessionStore.set(briefChatBrief.id, summary.sessionId);
		}
		briefChatBrief = null;
		briefChatSessionId = null;
		if (summary?.hasChanges) void onchanged?.();
	}

	export async function openOverdue(overdueCount = 0) {
		if (openingOverdue) return;
		openingOverdue = true;
		try {
			await loadOverdueModal();
			overdueOpen = true;
			trackLoopEvent('loop_surface_opened', 'today', {
				source_type: 'overdue_triage',
				overdue_count: overdueCount
			});
		} catch {
			toastService.error('Failed to open overdue tasks');
		} finally {
			openingOverdue = false;
		}
	}

	function closeOverdue(summary?: { hasChanges: boolean; changedCount: number }) {
		overdueOpen = false;
		if (summary?.hasChanges) void onchanged?.();
	}
</script>

{#if DailyBriefModal && brief}
	<DailyBriefModal
		isOpen={true}
		{brief}
		briefDate={brief.brief_date}
		onClose={() => (brief = null)}
		onchat={openBriefChat}
	/>
{/if}

{#if BriefChatModal && briefChatBrief}
	<BriefChatModal
		isOpen={true}
		brief={briefChatBrief}
		initialChatSessionId={briefChatSessionId}
		onClose={closeBriefChat}
	/>
{/if}

{#if OverdueTaskTriageModal && overdueOpen}
	<OverdueTaskTriageModal isOpen={true} initialProjectId={null} onClose={closeOverdue} />
{/if}
