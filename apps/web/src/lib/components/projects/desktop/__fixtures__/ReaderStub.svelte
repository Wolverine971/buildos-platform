<!-- apps/web/src/lib/components/projects/desktop/__fixtures__/ReaderStub.svelte -->
<!--
	Stands in for DesktopReader with the read that crashed in production: a key
	derived from the item ("document:<id>"), shown so a test can see what is open.
-->
<script lang="ts">
	let { item }: { item: { kind: string; id: string } } = $props();

	const key = $derived(`${item.kind}:${item.id}`);
</script>

<p data-testid="reader-probe">{key}</p>
