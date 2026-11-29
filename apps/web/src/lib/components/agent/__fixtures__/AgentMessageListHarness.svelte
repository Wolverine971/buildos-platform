<!-- apps/web/src/lib/components/agent/__fixtures__/AgentMessageListHarness.svelte -->
<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import AgentMessageList from '../AgentMessageList.svelte';

	let props: ComponentProps<typeof AgentMessageList> = $props();
	// AgentChatModal retains this binding as it delivers new messages.
	let container = $state<HTMLElement>();
</script>

<AgentMessageList {...props} bind:container />
