<!-- apps/web/src/lib/components/people/ProjectJoinArrival.svelte -->
<script lang="ts">
	import { afterNavigate, goto, replaceState } from '$app/navigation';
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { Bell } from '$lib/icons/lucide';
	import { browserPushService } from '$lib/services/browser-push.service';
	import { TOAST_DURATION, toastService } from '$lib/stores/toast.store';
	import { logOntologyClientError } from '$lib/utils/ontology-client-logger';
	import { projectAgentSetupPath } from './people-copy';
	import { projectArrivalMessage } from './project-arrival';
	import { takeCardArrival } from '$lib/components/projects/desktop/card-arrival';

	let {
		projectId,
		projectName,
		isAuthenticated,
		inCard = false
	}: {
		projectId: string;
		projectName: string;
		isAuthenticated: boolean;
		/** Shown in the project's card on /projects, where the address is `/projects?…`. */
		inCard?: boolean;
	} = $props();

	let showPushOffer = $state(false);
	let enabling = $state(false);
	let error = $state<string | null>(null);

	// In a card this mounts after the project loads, long after the navigation that opened
	// it, and afterNavigate does not fire for a late mount: arrive once on mount instead.
	onMount(() => {
		if (inCard) arrive();
	});
	afterNavigate(() => {
		if (!inCard) arrive();
	});

	function arrive() {
		let intent: string | null;
		if (inCard) {
			// /projects handed the link's hints to this project's card; each is used once.
			const arrival = takeCardArrival(projectId, ['joined', 'agentSetup']);
			if (!isAuthenticated || arrival.get('joined') !== '1') return;
			intent = arrival.get('agentSetup');
		} else {
			// Shallow replaceState leaves page.url (and the history entry's route URL)
			// unchanged. Read the address bar so Back cannot replay a consumed arrival.
			const url = new URL(window.location.href);
			if (
				!isAuthenticated ||
				url.pathname !== `/projects/${projectId}` ||
				url.searchParams.get('joined') !== '1'
			)
				return;
			// Consume the arrival hints, preserving the current reader, filters and history state.
			intent = url.searchParams.get('agentSetup');
			url.searchParams.delete('joined');
			url.searchParams.delete('agentSetup');
			replaceState(url, page.state);
		}
		if (intent === 'read' || intent === 'write') {
			const setupPath = projectAgentSetupPath(projectId, intent);
			toastService.success(projectArrivalMessage(projectName), {
				duration: TOAST_DURATION.EXTENDED,
				action: { label: 'Agent setup', onClick: () => void goto(setupPath) }
			});
		} else {
			toastService.success(projectArrivalMessage(projectName));
		}
		showPushOffer = browserPushService.isSupported();
	}

	async function enablePush() {
		if (enabling) return;
		enabling = true;
		error = null;
		try {
			if (!(await browserPushService.requestPermission())) {
				error =
					'Push permission wasn’t granted. You can change it in your browser settings.';
				return;
			}
			await browserPushService.subscribe();
			const response = await fetch('/api/notification-preferences', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				// Opting into push never changes email, in-app or activity choices.
				body: JSON.stringify({ push_enabled: true })
			});
			if (!response.ok) throw new Error('Couldn’t save push notifications. Try again.');
			showPushOffer = false;
			toastService.success('Push notifications enabled for this device.');
		} catch (cause) {
			void logOntologyClientError(cause, {
				endpoint: '/api/notification-preferences',
				method: 'PUT',
				projectId,
				operation: 'project_arrival_push_opt_in'
			});
			error =
				cause instanceof Error
					? cause.message
					: 'Couldn’t enable push notifications. Try again.';
		} finally {
			enabling = false;
		}
	}
</script>

{#if showPushOffer}
	<aside
		aria-label="Project notification options"
		class="border-b border-border bg-card px-4 py-3"
	>
		<div class="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-2">
			<div class="flex min-w-0 flex-[1_1_14rem] items-start gap-2">
				<Bell class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
				<p class="text-sm text-muted-foreground">
					Want updates on this device? You can enable push notifications anytime.
				</p>
			</div>
			<div class="flex items-center gap-2">
				<button
					onclick={enablePush}
					disabled={enabling}
					class="min-h-[44px] rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-accent-foreground pressable focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
				>
					{enabling ? 'Enabling…' : 'Enable push notifications'}
				</button>
				<button
					onclick={() => {
						showPushOffer = false;
					}}
					disabled={enabling}
					class="min-h-[44px] rounded-lg px-3 py-2 text-sm text-muted-foreground pressable hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
					>Not now</button
				>
			</div>
			{#if error}<p class="w-full text-sm text-destructive" role="alert">{error}</p>{/if}
		</div>
	</aside>
{/if}
