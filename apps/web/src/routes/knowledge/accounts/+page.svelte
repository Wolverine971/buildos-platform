<!-- apps/web/src/routes/knowledge/accounts/+page.svelte -->
<script lang="ts">
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import KnowledgeAccountsBoard from '$lib/components/knowledge/KnowledgeAccountsBoard.svelte';

	let { data } = $props();
</script>

<svelte:head>
	<title>Accounts · Knowledge · BuildOS</title>
</svelte:head>

<ErrorBoundary area="Accounts board">
	<KnowledgeAccountsBoard initial={data.board} unavailable={data.unavailable} />
</ErrorBoundary>
