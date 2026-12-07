<!-- apps/web/src/lib/components/share/SharedDocumentsSection.svelte -->
<!--
	Profile › People & agents › Documents you've shared: every document you shared that someone
	outside its project can open right now (by link, by invite, or waiting on your answer), so
	nothing stays shared by accident. Open goes to the document; Stop turns the link off and
	takes everyone off. Shows nothing until there is something to show.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { ChevronRight, FileText } from '$lib/icons/lucide';
	import Button from '$lib/components/ui/Button.svelte';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { toastService } from '$lib/stores/toast.store';
	import type { SharedByMeDocument } from '$lib/types/document-share';

	let documents = $state.raw<SharedByMeDocument[]>([]);
	let busy = $state<string | null>(null);

	async function load() {
		try {
			const response = await fetch('/api/onto/documents/shared-by-me');
			const body = await response.json().catch(() => null);
			if (!response.ok || !body?.data) return;
			documents = body.data.documents ?? [];
		} catch {
			// Optional section: the rest of the tab works without it.
		}
	}

	onMount(() => void load());

	function summary(row: SharedByMeDocument): string {
		const parts: string[] = [];
		if (row.link_access === 'view') parts.push('anyone with the link can view');
		if (row.link_access === 'comment') parts.push('anyone with the link can comment');
		if (row.people_count > 0) {
			parts.push(`${row.people_count} ${row.people_count === 1 ? 'guest' : 'guests'}`);
		}
		if (row.request_count > 0) {
			parts.push(`${row.request_count} waiting on you`);
		}
		return parts.join(' · ');
	}

	async function stop(row: SharedByMeDocument) {
		busy = row.document_id;
		try {
			const response = await fetch(
				`/api/onto/documents/${encodeURIComponent(row.document_id)}/share/stop`,
				{ method: 'POST' }
			);
			if (!response.ok) throw new Error();
			documents = documents.filter((d) => d.document_id !== row.document_id);
			toastService.success(`Stopped sharing ${row.title}`);
		} catch {
			toastService.error('Could not stop sharing. Try again.');
		} finally {
			busy = null;
		}
	}
</script>

{#if documents.length}
	<section
		id="shared-documents"
		class="scroll-mt-4 overflow-hidden rounded-xl border border-border bg-card tx tx-frame tx-weak"
		aria-labelledby="hub-shared-documents-heading"
	>
		<div class="border-b border-border px-4 py-3 sm:px-5">
			<h3
				id="hub-shared-documents-heading"
				class="flex items-center gap-2 text-sm font-medium text-foreground sm:text-base"
			>
				<FileText class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
				Documents you've shared
			</h3>
			<p class="mt-1 text-xs text-muted-foreground">
				Open to someone outside their project right now. Stop turns the link off and takes
				everyone off.
			</p>
		</div>
		<ul class="flex flex-col px-2 py-2 sm:px-3">
			{#each documents as row (row.document_id)}
				<li class="flex min-w-0 flex-wrap items-center gap-2 py-1" {@attach staggerIn()}>
					<a
						href={row.app_href}
						class="flex min-h-11 min-w-0 flex-[1_1_14rem] items-center gap-2 rounded-md px-2 text-sm text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					>
						<span class="min-w-0 flex-1">
							<span class="block truncate font-medium">{row.title}</span>
							<span class="block truncate text-xs text-muted-foreground"
								>{row.project_name} · {summary(row)}</span
							>
						</span>
						<ChevronRight
							class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
							aria-hidden="true"
						/>
					</a>
					<Button
						variant="ghost"
						size="sm"
						class="text-destructive hover:text-destructive"
						loading={busy === row.document_id}
						disabled={busy !== null}
						aria-label={`Stop sharing ${row.title}`}
						onclick={() => stop(row)}>Stop</Button
					>
				</li>
			{/each}
		</ul>
	</section>
{/if}
