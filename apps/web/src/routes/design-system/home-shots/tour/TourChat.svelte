<!-- apps/web/src/routes/design-system/home-shots/tour/TourChat.svelte -->
<!-- The real project chat window (header, path, Steps tabs, message list, composer), as the
     project's chat button opens it, mounted with fixture messages. Same parts and frame as
     home-shots/buildos-chat. No database, no network. -->
<script lang="ts">
	import AgentChatHeader from '$lib/components/agent/AgentChatHeader.svelte';
	import AgentChatPath, {
		type ChatPathLead,
		type ChatPathStep
	} from '$lib/components/agent/AgentChatPath.svelte';
	import AgentChatActivityTabs from '$lib/components/agent/AgentChatActivityTabs.svelte';
	import AgentMessageList from '$lib/components/agent/AgentMessageList.svelte';
	import AgentComposer from '$lib/components/agent/AgentComposer.svelte';
	import type { AgentTimelineItem, UIMessage } from '$lib/components/agent/agent-chat.types';
	import type { ProjectFocus } from '$lib/types/agent-chat-enhancement';
	import { PROJECT_ID, PROJECT_NAME, SESSION_ID } from './tour-fixtures';

	let {
		messages,
		timelineItems,
		focus,
		anchorText
	}: {
		messages: UIMessage[];
		timelineItems: AgentTimelineItem[];
		focus: ProjectFocus;
		/** Scroll so the message with these words sits at the top; none: the start of the list. */
		anchorText?: string;
	} = $props();

	const pathLead: ChatPathLead = {
		kind: 'project',
		project: { id: PROJECT_ID, name: PROJECT_NAME, emoji: ['🚀', '🎉'] }
	};
	const pathSteps: ChatPathStep[] = [
		{ key: 'everything', label: 'Everything', onSelect: () => {} },
		{ key: 'project', label: PROJECT_NAME, onSelect: () => {} }
	];

	let inputValue = $state('');
	let voiceInputRef = $state(null);
	let isVoiceRecording = $state(false);
	let isVoiceInitializing = $state(false);
	let isVoiceStopping = $state(false);
	let isVoiceTranscribing = $state(false);
	let voiceErrorMessage = $state('');
	let voiceRecordingDuration = $state(0);
	let voiceSupportsLiveTranscript = $state(false);
	let container = $state<HTMLElement>();
	const noop = () => {};

	// Show the turn this frame is about: the start of the chat, or the message with anchorText.
	$effect(() => {
		if (!container) return;
		const el = container;
		const words = anchorText;
		const frame = requestAnimationFrame(() => {
			el.scrollTop = 0;
			if (!words) return;
			const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			for (let node = walker.nextNode(); node; node = walker.nextNode()) {
				if (!node.textContent?.includes(words)) continue;
				// The message's bubble: the nearest box with a border around the words.
				let bubble = node.parentElement;
				while (bubble && bubble !== el && getComputedStyle(bubble).borderTopWidth === '0px')
					bubble = bubble.parentElement;
				if (!bubble || bubble === el) return;
				// On phones the header and tabs float over the top of the list: land below them.
				const tabs = el.closest('.chat-frame')?.querySelector('[role="tablist"]');
				const listTop = el.getBoundingClientRect().top;
				const top = Math.max(listTop, tabs?.getBoundingClientRect().bottom ?? listTop);
				// Screen pixels to scroll pixels (the shot may be drawn zoomed).
				const scale = el.getBoundingClientRect().height / el.clientHeight || 1;
				el.scrollTop += (bubble.getBoundingClientRect().top - top) / scale - 12;
				return;
			}
		});
		return () => cancelAnimationFrame(frame);
	});
</script>

{#snippet chatPath()}
	<AgentChatPath steps={pathSteps} lead={pathLead} />
{/snippet}

<div
	class="chat-frame wt-plate relative flex h-full flex-col overflow-hidden rounded-lg tx tx-frame tx-weak ink-frame"
>
	<div class="relative z-20 border-b border-border bg-card pt-2 sm:pt-0 tx tx-frame tx-weak">
		<AgentChatHeader
			selectedContextType="project"
			displayContextLabel={PROJECT_NAME}
			displayContextSubtitle=""
			isStreaming={false}
			showBackButton={false}
			onBack={noop}
			onClose={noop}
			onMinimize={noop}
			resolvedProjectFocus={focus}
			onChangeFocus={noop}
			onClearFocus={noop}
			hasActiveThinkingBlock={false}
			currentActivity=""
			sessionId={SESSION_ID}
			linkSessionId={SESSION_ID}
			shareActive={false}
			path={chatPath}
		/>
	</div>
	<div class="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden bg-card">
		<div class="flex min-h-0 flex-1 flex-col">
			<AgentChatActivityTabs activeTab="chat" {timelineItems} onTabChange={noop} />
			<div class="flex min-h-0 flex-1 flex-col">
				<AgentMessageList
					{messages}
					displayContextLabel={PROJECT_NAME}
					selectedContextType="project"
					resolvedProjectFocus={focus}
					onToggleThinkingBlock={noop}
					onScroll={noop}
					bind:container
				/>
			</div>
		</div>
		<div
			class="flex-shrink-0 overflow-visible bg-background/60 px-4 pt-3 pb-3 sm:px-5 sm:pt-3 [&>*]:mx-auto [&>*]:max-w-3xl"
			data-composer-wrap
		>
			<AgentComposer
				bind:inputValue
				bind:voiceInputRef
				bind:isVoiceRecording
				bind:isVoiceInitializing
				bind:isVoiceStopping
				bind:isVoiceTranscribing
				bind:voiceErrorMessage
				bind:voiceRecordingDuration
				bind:voiceSupportsLiveTranscript
				isStreaming={false}
				contextType="project"
				isSendDisabled={!inputValue.trim()}
				displayContextLabel={PROJECT_NAME}
			/>
		</div>
	</div>
</div>
