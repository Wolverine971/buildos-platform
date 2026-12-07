<!-- apps/web/src/routes/+page.svelte -->
<!-- One address, two screens: the app for a signed-in person, the marketing homepage for
     everyone else. +page.server.ts decides; +page.ts loads only the screen that is shown. -->
<script lang="ts">
	let { data } = $props();
	const View = $derived(data.view);
</script>

<View {data} />
