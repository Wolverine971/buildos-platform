<!-- apps/web/src/lib/components/agent/ChatAboutCard.svelte -->
<!--
  The top of a new, empty chat: what it is about, led by the same tile you tapped to get here
  (a project's Workspace tile, or the Everything / person / new-project card's icon). The tile
  carries over from the screen before, so opening the chat reads as zooming into it.
-->
<script lang="ts">
	import { FolderPlus, MessagesSquare, Users } from '$lib/icons/lucide';
	import DesktopTile from '$lib/components/projects/desktop/DesktopTile.svelte';
	import type { ChatPathLead } from './AgentChatPath.svelte';

	interface Props {
		lead: ChatPathLead;
		title: string;
		subtitle: string;
	}

	let { lead, title, subtitle }: Props = $props();

	const ICON = { everything: MessagesSquare, person: Users, new: FolderPlus } as const;
	const KEY = { everything: '@everything', person: '@person', new: '@new' } as const;
</script>

<div class="flex min-w-0 items-center gap-3">
	{#if lead.kind === 'project'}
		<span class="inline-flex shrink-0" data-zoom-tile={lead.project.id}>
			<DesktopTile project={lead.project} size="md" look={lead.look} />
		</span>
	{:else}
		{@const Icon = ICON[lead.kind]}
		<span
			class="inline-flex size-12 shrink-0 items-center justify-center rounded-xl border shadow-ink-inner {lead.kind ===
			'everything'
				? 'border-accent/30 bg-accent/15 text-accent'
				: 'border-border bg-muted text-foreground'}"
			data-zoom-tile={KEY[lead.kind]}
			aria-hidden="true"
		>
			<Icon class="h-5 w-5" />
		</span>
	{/if}
	<div class="min-w-0">
		<p class="truncate text-base font-semibold text-foreground" {title}>{title}</p>
		<p class="text-xs text-muted-foreground sm:text-sm">{subtitle}</p>
	</div>
</div>
