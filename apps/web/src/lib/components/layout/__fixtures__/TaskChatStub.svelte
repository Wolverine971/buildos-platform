<!-- apps/web/src/lib/components/layout/__fixtures__/TaskChatStub.svelte -->
<script lang="ts">
	import type { ProjectFocus } from '@buildos/shared-types';
	import { buildProjectWideFocus } from '@buildos/agentic-chat-runtime/context';
	import type { AutoInitProjectConfig } from '$lib/components/agent/agent-chat-shell-router.svelte';

	let {
		initialProjectFocus,
		autoInitProject,
		contextType,
		entityId,
		hidden,
		onClose,
		onParked
	}: {
		initialProjectFocus?: ProjectFocus;
		autoInitProject?: AutoInitProjectConfig;
		contextType: string;
		entityId?: string;
		hidden: boolean;
		onClose: () => void;
		onParked: (sessionId: string, focus: ProjectFocus | null) => void;
	} = $props();

	const focus = $derived(
		initialProjectFocus ??
			(autoInitProject
				? buildProjectWideFocus(autoInitProject.projectId, autoInitProject.projectName)
				: null)
	);

	export function hardParkAndClose() {
		onClose();
	}
</script>

<div role="dialog" aria-label="Chat" data-context={contextType} data-entity={entityId} {hidden}>
	<output>{JSON.stringify(focus)}</output>
	<input aria-label="Draft" />
	<button onclick={() => onParked('session-1', focus)}>Minimize</button>
</div>
