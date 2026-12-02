<!-- apps/web/src/lib/components/landing/public-project-preview/BrainboltReplay.svelte -->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { prefersReducedMotion } from 'svelte/motion';
	import { ArrowRight, FileText, Play, RotateCcw } from '$lib/icons/lucide';
	import AgentChatHeader from '$lib/components/agent/AgentChatHeader.svelte';
	import AgentChatActivityTabs from '$lib/components/agent/AgentChatActivityTabs.svelte';
	import AgentMessageList from '$lib/components/agent/AgentMessageList.svelte';
	import { timelineItemsFromMessages } from '$lib/components/agent/agent-chat-timeline';
	import { provideChatRecordReader } from '$lib/components/agent/chat-record-link';
	import type { AgentChatPanelTab } from '$lib/components/agent/agent-chat.types';
	import Modal from '$lib/components/ui/Modal.svelte';
	import type { PublicProjectSummary } from './lib/public-project-types';
	import { createProjectReplay, replayMessages, type ReplayDocument } from './lib/project-replay';

	let {
		project,
		documents,
		onClose
	}: {
		project: PublicProjectSummary;
		documents?: ReplayDocument[];
		onClose: () => void;
	} = $props();
	const replay = $derived(createProjectReplay(project, documents));
	const replayId = $props.id();
	const folded = new SvelteSet<string>();
	const start = Date.now();
	let index = $state(0);
	let beat = $state(0);
	let tab = $state<AgentChatPanelTab>('chat');
	let recordHref = $state<string | null>(null);
	const record = $derived(recordHref ? replay.replayRecords.get(recordHref) : null);
	const turn = $derived(replay.turns[index]!);
	const complete = $derived(beat >= turn.steps.length);
	const messages = $derived(replayMessages(replay.turns, index, beat, folded, start));
	const timeline = $derived(timelineItemsFromMessages(replayId, messages));
	const focus = $derived({
		focusType: 'project-wide' as const,
		focusEntityId: null,
		focusEntityName: null,
		projectId: project.id,
		projectName: project.name
	});
	provideChatRecordReader((href) => {
		recordHref = href;
	});

	let timer: ReturnType<typeof setTimeout>;
	function advance() {
		clearTimeout(timer);
		if (beat >= turn.steps.length) return;
		timer = setTimeout(() => {
			beat++;
			advance();
		}, 1300);
	}

	function play(next: number) {
		clearTimeout(timer);
		if (next === 0) folded.clear();
		else folded.add('replay-' + index);
		index = next;
		tab = 'chat';
		beat = 0;
		if (prefersReducedMotion.current) {
			// Mount the outgoing message first so the chat can pin this turn on phones.
			void tick().then(() => {
				if (index === next) showReply();
			});
		} else advance();
	}

	function showReply() {
		clearTimeout(timer);
		beat = turn.steps.length;
	}

	onMount(() => {
		play(0);
		return () => clearTimeout(timer);
	});
</script>

<Modal
	isOpen={true}
	{onClose}
	size="full"
	variant="bottom-sheet"
	presentation="immersive"
	enableGestures={false}
	showDragHandle={false}
	showCloseButton={false}
	contentScrollable={false}
	ariaLabel="Brainbolt chat replay"
>
	{#snippet header()}
		<div
			class="shrink-0 border-b border-border bg-card pt-[env(safe-area-inset-top,0px)] sm:pt-0"
		>
			<AgentChatHeader
				selectedContextType="project"
				displayContextLabel={project.name}
				displayContextSubtitle="Project-wide"
				isStreaming={!complete}
				showBackButton={false}
				onBack={onClose}
				{onClose}
				resolvedProjectFocus={null}
				onChangeFocus={() => {}}
				onClearFocus={() => {}}
				hasActiveThinkingBlock={!complete}
				currentActivity=""
			/>
		</div>
	{/snippet}

	<div class="flex min-h-0 flex-1 flex-col bg-card">
		<AgentChatActivityTabs
			activeTab={tab}
			timelineItems={timeline}
			onTabChange={(next) => (tab = next)}
		/>
		<div
			class={[tab === 'chat' ? 'flex' : 'hidden', 'min-h-0 flex-1 flex-col']}
			hidden={tab !== 'chat'}
			role="tabpanel"
			id="agent-chat-panel-chat"
			aria-labelledby="agent-chat-tab-chat"
			tabindex="0"
		>
			<AgentMessageList
				{messages}
				displayContextLabel={project.name}
				selectedContextType="project"
				resolvedProjectFocus={focus}
				onToggleThinkingBlock={(id) =>
					folded.has(id) ? folded.delete(id) : folded.add(id)}
				onScroll={() => {}}
			/>
		</div>
	</div>

	{#snippet footer()}
		<div
			class="flex items-center justify-between gap-2 border-t border-border bg-card px-3 py-2.5 sm:px-4"
		>
			<span class="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground"
				><Play class="h-3.5 w-3.5 text-accent" /> Scripted replay · {index + 1} of {replay
					.turns.length}</span
			>
			{#if !complete}
				<button
					type="button"
					onclick={showReply}
					class="min-h-11 rounded-lg px-3 text-sm font-semibold text-accent hover:bg-accent/10 focus-visible:outline-ring"
					>Skip to reply</button
				>
			{:else}
				<button
					type="button"
					onclick={() => play((index + 1) % replay.turns.length)}
					class="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border bg-background px-3 text-sm font-semibold text-foreground shadow-ink hover:border-accent focus-visible:outline-ring"
				>
					{turn.next}
					{#if index === replay.turns.length - 1}<RotateCcw
							class="h-4 w-4"
						/>{:else}<ArrowRight class="h-4 w-4" />{/if}
				</button>
			{/if}
		</div>
	{/snippet}
</Modal>

{#if record}
	<Modal isOpen={true} onClose={() => (recordHref = null)} size="sm" title={record.title}>
		<div class="space-y-3 p-4">
			<p class="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
				<FileText class="h-4 w-4" />{record.kind === 'document'
					? 'Simulated document excerpt'
					: 'Replay ' + record.kind}
			</p>
			<p class="text-sm leading-relaxed text-foreground">{record.body}</p>
		</div>
	</Modal>
{/if}
