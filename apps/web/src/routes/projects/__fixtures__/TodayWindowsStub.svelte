<!-- apps/web/src/routes/projects/__fixtures__/TodayWindowsStub.svelte -->
<!-- The brief and overdue windows, reduced to what the page needs from them here: the
     refresh they ask for after one of them changed something. -->
<script lang="ts">
	let { onchanged }: { onchanged?: () => Promise<void> | void; open?: boolean } = $props();
</script>

<button type="button" onclick={() => void onchanged?.()}>Something changed in Today</button>
