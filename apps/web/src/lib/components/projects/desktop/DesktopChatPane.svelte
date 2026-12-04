<!-- apps/web/src/lib/components/projects/desktop/DesktopChatPane.svelte -->
<!--
	Chat beside the reader (a sheet on phones): the full agent chat (suggestions,
	Steps / Tools / Changes) without its modal frame, focused on the open doc, task
	or goal, or on the whole project. Switching scope starts a chat with the new
	focus; earlier chats stay in history. An earlier chat picked from the card's
	Chats tab opens here with its messages, ready to continue.
	On the Workspace, the whole-project scope is Workspace chat (the global
	context, no project focus), not a project chat about the Workspace row.
	Windowed, the same chat opens as the full chat window over the page instead.
-->
<script lang="ts">
	import { LoaderCircle, Plus, X } from '$lib/icons/lucide';
	import type { ProjectFocus } from '$lib/types/agent-chat-enhancement';
	import { KIND_WORD, type ChatScope, type ReaderItem, type ResumedChat } from './reader-model';
	import { shortName } from './desktop-model';
	import IconButton from '$lib/components/ui/IconButton.svelte';
	import './desktop-card.css';

	type ChatComponent = typeof import('$lib/components/agent/AgentChatModal.svelte').default;

	let {
		projectId,
		projectName,
		item,
		itemTitle,
		scope,
		session = null,
		workspace = false,
		phone,
		onScope,
		onNewChat,
		onClose,
		onDocumentChanged,
		windowed = false
	}: {
		projectId: string;
		projectName: string;
		item: ReaderItem | null;
		itemTitle: string;
		scope: ChatScope;
		/** An earlier chat to continue; null starts one about the scope. */
		session?: ResumedChat | null;
		/** The project is the viewer's Workspace: its whole scope opens Workspace chat. */
		workspace?: boolean;
		phone: boolean;
		onScope: (scope: ChatScope) => void;
		/** Leave the earlier chat for a new one about the scope. */
		onNewChat?: () => void;
		onClose: () => void;
		/** The chat edited a doc: the reader reloads it. */
		onDocumentChanged: () => void;
		/** Open as the full chat window over the page, not a pane beside the reader. */
		windowed?: boolean;
	} = $props();

	let Chat = $state<ChatComponent | null>(null);
	let loadError = $state('');
	$effect(() => {
		if (Chat) return;
		import('$lib/components/agent/AgentChatModal.svelte').then(
			(module) => (Chat = module.default),
			() => (loadError = 'Chat could not load. Check your connection and try again.')
		);
	});

	const aboutItem = $derived(scope === 'item' && item !== null);
	// The Workspace's whole scope is Workspace chat: the selector-free global context.
	const workspaceChat = $derived(workspace && !aboutItem && !session);
	const focus = $derived<ProjectFocus>(
		aboutItem && item
			? {
					focusType: item.kind,
					focusEntityId: item.id,
					focusEntityName: itemTitle || 'Untitled',
					projectId,
					projectName
				}
			: {
					focusType: 'project-wide',
					focusEntityId: null,
					focusEntityName: null,
					projectId,
					projectName
				}
	);
	const focusKey = $derived(
		session
			? `session:${session.id}`
			: workspaceChat
				? 'workspace-chat'
				: `${focus.focusType}:${focus.focusEntityId ?? projectId}`
	);
	const placeholder = $derived(
		session
			? 'Pick up where you left off…'
			: workspaceChat
				? undefined
				: `Ask about ${aboutItem ? itemTitle : projectName}…`
	);
</script>

{#if windowed}
	{#if Chat}
		{#key focusKey}
			<Chat
				isOpen={true}
				contextType={workspaceChat ? 'general' : undefined}
				initialChatSessionId={session?.id ?? null}
				initialProjectFocus={session || workspaceChat ? null : focus}
				composerPlaceholder={placeholder}
				onDocumentMutation={onDocumentChanged}
				{onClose}
			/>
		{/key}
	{:else if loadError}
		<p class="sr-only" role="alert">{loadError}</p>
	{/if}
{:else}
	<section class="chat" class:phone aria-label="Chat">
		<header class="dk-pane-head">
			<img src="/brain-bolt.webp" alt="" class="h-6 w-6 shrink-0 rounded object-cover" />
			{#if session}
				<p class="earlier" title={session.title}>{session.title}</p>
				<button
					type="button"
					class="dk-action dk-action-sm flex-none"
					onclick={() => onNewChat?.()}
				>
					<Plus class="h-3.5 w-3.5" /> New chat
				</button>
			{:else}
				<div class="scope ink-seg" role="group" aria-label="Chat about">
					{#if item}
						<button
							type="button"
							class="item"
							aria-pressed={aboutItem}
							title={itemTitle}
							onclick={() => onScope('item')}
						>
							<span class="truncate">This {KIND_WORD[item.kind]}</span>
						</button>
					{/if}
					<button
						type="button"
						aria-pressed={!aboutItem}
						title={workspace ? undefined : projectName}
						onclick={() => onScope('project')}
					>
						<span class="truncate"
							>{workspace
								? 'Workspace chat'
								: `All of ${shortName(projectName, 28)}`}</span
						>
					</button>
				</div>
			{/if}
			<IconButton
				size={phone ? 'lg' : 'sm'}
				label="Close chat"
				icon={X}
				class="ml-auto"
				onclick={onClose}
			/>
		</header>
		<div class="body">
			{#if Chat}
				{#key focusKey}
					<Chat
						isOpen={true}
						embedded={true}
						contextType={workspaceChat ? 'general' : undefined}
						initialChatSessionId={session?.id ?? null}
						initialProjectFocus={session || workspaceChat ? null : focus}
						composerPlaceholder={placeholder}
						onDocumentMutation={onDocumentChanged}
						{onClose}
					/>
				{/key}
			{:else}
				<div class="loading" role={loadError ? 'alert' : undefined}>
					{#if loadError}{loadError}{:else}<LoaderCircle
							class="h-5 w-5 animate-spin motion-reduce:animate-none"
						/>{/if}
				</div>
			{/if}
		</div>
	</section>
{/if}

<style>
	.chat {
		display: flex;
		height: 100%;
		min-height: 0;
		min-width: 0;
		flex-direction: column;
		background: hsl(var(--card));
	}
	/* The header is .dk-pane-head (desktop-card.css), its close button ui/IconButton; the scope
	   switch is an .ink-seg that shrinks, its labels cut with an ellipsis. */
	.scope {
		min-width: 0;
		flex: 1;
		max-width: max-content;
	}
	.scope button {
		min-width: 0;
		padding: 0 8px;
	}
	.scope button.item {
		flex: none;
	}
	.earlier {
		min-width: 0;
		flex: 1;
		overflow: hidden;
		font-size: 13px;
		font-weight: 500;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: hsl(var(--foreground));
	}
	.body {
		flex: 1;
		min-height: 0;
		overflow: hidden;
	}
	.loading {
		display: grid;
		height: 100%;
		place-items: center;
		padding: 24px;
		text-align: center;
		font-size: 13px;
		color: hsl(var(--muted-foreground));
	}
</style>
