<!-- apps/web/src/lib/components/layout/__fixtures__/WorkspaceWithNavigation.svelte -->
<script lang="ts">
	import Navigation from '../Navigation.svelte';
	import { setReaderChatContext, type ReaderChatContext } from '../reader-chat-context';
	import ProjectDesktop from '$lib/components/projects/desktop/ProjectDesktop.svelte';
	import type { ProjectListSummary } from '$lib/components/projects/project-list';

	let { projects }: { projects: ProjectListSummary[] } = $props();
	const readerChat: ReaderChatContext = $state({});
	setReaderChatContext(readerChat);
</script>

<Navigation user={{ name: 'Reader' }} />
<ProjectDesktop
	{projects}
	visible={projects}
	completed={[]}
	searching={false}
	onPatch={() => {}}
	onOpenFull={() => {}}
/>
