<!-- apps/web/src/lib/components/agent/DocumentTreeProposalBody.svelte -->
<!--
	The rearrange card's body: where documents would end up. Shows only the branches
	that change (new folders, documents that move, and the existing folders above them
	for orientation), counts everything that stays put, and says plainly when a
	teammate changed one of these documents after the plan was drawn up.
	Built from the card's structured fields only; nothing moves until the user chooses.
	INKPRINT: inset inside the card's Frame. Grain for reshaping ongoing work, Static
	for what changed underneath the plan.
-->
<script lang="ts">
	import { FileText, Folder, FolderPlus, TriangleAlert } from '$lib/icons/lucide';
	import type { DocumentTreeProposalPayloadV1 } from '@buildos/shared-agent-ops/chat-cards/proposal-card';
	import { documentTreeBodyLines } from './proposal-cards';

	let {
		payload,
		uid
	}: {
		payload: DocumentTreeProposalPayloadV1;
		/** Id prefix from the card frame. */
		uid: string;
	} = $props();

	const view = $derived(payload.view);
	const copy = $derived(documentTreeBodyLines(payload));
	const hiddenLines = $derived(Math.max(0, view.lines_total - view.lines.length));
</script>

<div
	class="mt-2 space-y-2 px-3 text-xs leading-snug text-foreground"
	data-testid="document-tree-proposal-body"
>
	{#if payload.note}
		<p class="text-muted-foreground [overflow-wrap:anywhere]">{payload.note}</p>
	{/if}

	{#if view.conflicts.length > 0}
		<section
			class="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2 tx tx-static tx-weak"
			aria-labelledby="{uid}-changed"
			data-testid="document-tree-conflicts"
		>
			<h4 id="{uid}-changed" class="flex items-center gap-1.5 font-semibold">
				<TriangleAlert class="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
				Changed since this was proposed
			</h4>
			<ul class="mt-1 space-y-0.5 pl-5 list-disc">
				{#each view.conflicts as conflict (conflict.code + conflict.document_id)}
					<li class="[overflow-wrap:anywhere]">{conflict.message}</li>
				{/each}
			</ul>
			{#if copy.conflictChoice}
				<p class="mt-1 text-muted-foreground">{copy.conflictChoice}</p>
			{/if}
		</section>
	{:else if view.errors.length > 0}
		<section
			class="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2 tx tx-static tx-weak"
			aria-labelledby="{uid}-blocked"
			data-testid="document-tree-blocked"
		>
			<h4 id="{uid}-blocked" class="flex items-center gap-1.5 font-semibold">
				<TriangleAlert class="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
				This plan no longer fits
			</h4>
			<ul class="mt-1 space-y-0.5 pl-5 list-disc">
				{#each view.errors as problem, index (index)}
					<li class="[overflow-wrap:anywhere]">{problem.message}</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#if view.lines.length > 0}
		<section aria-labelledby="{uid}-after">
			<h4 id="{uid}-after" class="micro-label text-muted-foreground">
				{copy.heading}
			</h4>
			<ul
				class="mt-1 space-y-0.5 rounded-md border border-border bg-background/60 px-2.5 py-1.5 tx tx-grain tx-weak"
			>
				{#each view.lines as line (line.id)}
					<li
						class="flex min-w-0 items-start gap-1.5"
						style:padding-left="{Math.min(line.depth, 6) * 14}px"
						data-mark={line.mark}
					>
						<span
							class="mt-px shrink-0 {line.mark === 'new'
								? 'text-accent'
								: 'text-muted-foreground'}"
							aria-hidden="true"
						>
							{#if line.mark === 'new'}
								<FolderPlus class="h-3.5 w-3.5" />
							{:else if line.mark === 'context' || line.inside > 0}
								<Folder class="h-3.5 w-3.5" />
							{:else}
								<FileText class="h-3.5 w-3.5" />
							{/if}
						</span>
						<span class="min-w-0 [overflow-wrap:anywhere]">
							<span
								class={line.mark === 'context'
									? 'text-muted-foreground'
									: line.mark === 'new'
										? 'font-semibold'
										: ''}>{line.title}</span
							>
							{#if line.mark === 'new'}
								<span
									class="ml-1 rounded-sm bg-accent/10 px-1 py-px text-2xs font-semibold text-accent"
									>New folder</span
								>
							{:else if line.mark === 'moved'}
								<span class="ml-1 text-muted-foreground">
									from {line.from ?? 'the top level'}{line.inside > 0
										? `, with ${line.inside} inside`
										: ''}
								</span>
							{/if}
						</span>
					</li>
				{/each}
			</ul>
			{#if hiddenLines > 0}
				<p class="mt-1 text-muted-foreground">
					And {hiddenLines} more {hiddenLines === 1 ? 'change' : 'changes'} not listed here.
				</p>
			{/if}
		</section>
	{/if}

	<p class="text-muted-foreground" data-testid="document-tree-stays">{copy.stays}</p>

	{#if view.flags.length > 0}
		<section aria-labelledby="{uid}-flags" data-testid="document-tree-flags">
			<h4 id="{uid}-flags" class="micro-label text-muted-foreground">Worth a look</h4>
			<ul class="mt-0.5 space-y-0.5">
				{#each view.flags as flag, index (index)}
					<li class="flex items-start gap-1.5 [overflow-wrap:anywhere]">
						<TriangleAlert
							class="mt-px h-3.5 w-3.5 shrink-0 text-warning"
							aria-hidden="true"
						/>
						<span class="min-w-0">{flag.message}</span>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
</div>
