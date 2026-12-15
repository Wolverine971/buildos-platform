<!-- apps/web/src/lib/components/people/ProjectJoinArrival.svelte -->
<script lang="ts">
	import { afterNavigate, goto, replaceState } from '$app/navigation';
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { TOAST_DURATION, toastService } from '$lib/stores/toast.store';
	import { projectAgentSetupPath } from './people-copy';
	import { projectArrivalMessage } from './project-arrival';
	import { takeCardArrival } from '$lib/components/projects/desktop/card-arrival';

	let {
		projectId,
		projectName,
		isAuthenticated,
		inCard = false,
		onJoined
	}: {
		projectId: string;
		projectName: string;
		isAuthenticated: boolean;
		/** Shown in the project's card on home, where the address is `/?…`. */
		inCard?: boolean;
		/** They just arrived from an invite: the project can show a newcomer around. */
		onJoined?: () => void;
	} = $props();

	// No push-notification offer here: on a first look at the project it stacked with the
	// welcome toast and covered the page on phones (2026-12-09). Push lives in Settings.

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
		onJoined?.();
		if (intent === 'read' || intent === 'write') {
			const setupPath = projectAgentSetupPath(projectId, intent);
			toastService.success(projectArrivalMessage(projectName), {
				duration: TOAST_DURATION.EXTENDED,
				action: { label: 'Agent setup', onClick: () => void goto(setupPath) }
			});
		} else {
			toastService.success(projectArrivalMessage(projectName));
		}
	}
</script>
