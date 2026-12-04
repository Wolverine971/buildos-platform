<!-- apps/web/src/lib/components/ui/Menu.test-harness.svelte -->
<script lang="ts">
	import { MoreHorizontal } from '$lib/icons/lucide';
	import IconButton from './IconButton.svelte';
	import Menu from './Menu.svelte';
	import MenuItem from './MenuItem.svelte';

	let { onPick = () => {}, view = 'icons' }: { onPick?: (value: string) => void; view?: string } =
		$props();
</script>

<button type="button">Before</button>
<Menu label="Project options">
	{#snippet trigger(props)}
		<IconButton {...props} label="More options" icon={MoreHorizontal} />
	{/snippet}
	<p class="ink-menu-heading">Show as</p>
	<MenuItem checked={view === 'icons'} onSelect={() => onPick('icons')}>Icons</MenuItem>
	<MenuItem checked={view === 'list'} onSelect={() => onPick('list')}>List</MenuItem>
	<MenuItem disabled onSelect={() => onPick('disabled')}>Not now</MenuItem>
	<div class="ink-menu-sep"></div>
	<MenuItem tone="danger" hint="Can be undone" onSelect={() => onPick('archive')}>
		Archive
	</MenuItem>
</Menu>
<button type="button">After</button>
