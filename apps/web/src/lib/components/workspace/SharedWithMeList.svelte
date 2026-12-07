<!-- apps/web/src/lib/components/workspace/SharedWithMeList.svelte -->
<!--
	The rows under "Shared with me": documents other people shared with this person. Each
	opens the read-only reader page for that document.
-->
<script lang="ts">
	import { FileText } from '$lib/icons/lucide';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import type { SharedWithMeDocument } from '$lib/types/document-share';

	let { documents }: { documents: SharedWithMeDocument[] } = $props();

	const LEVEL: Record<SharedWithMeDocument['access'], string> = {
		view: 'view only',
		comment: 'can comment',
		edit: 'can edit'
	};
</script>

<ul class="list">
	{#each documents as document (document.id)}
		<li {@attach staggerIn()}>
			<a class="row" href={document.href}>
				<FileText class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
				<span class="text">
					<span class="title">{document.title}</span>
					<span class="from">
						{document.shared_by
							? `${document.shared_by} · ${LEVEL[document.access]}`
							: LEVEL[document.access]}
					</span>
				</span>
			</a>
		</li>
	{/each}
</ul>

<style>
	.list {
		display: grid;
		gap: 2px;
		min-width: 0;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 44px;
		padding: 6px 8px;
		border-radius: 8px;
		color: hsl(var(--foreground));
		transition: background-color var(--motion-hover) var(--ease-out);
	}
	.row:hover {
		background: hsl(var(--muted) / 0.5);
	}
	.row:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}
	.text {
		display: grid;
		min-width: 0;
	}
	.title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 14px;
		font-weight: 500;
		line-height: 20px;
	}
	.from {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
		line-height: 16px;
		color: hsl(var(--muted-foreground));
	}
</style>
