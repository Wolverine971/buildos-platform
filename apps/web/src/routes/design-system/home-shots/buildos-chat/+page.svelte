<!-- apps/web/src/routes/design-system/home-shots/buildos-chat/+page.svelte -->
<!-- Screenshot harness for the homepage: the real BuildOS chat (header, steps, message list,
     composer) mounted with fixture messages for a "[your project]" project. No database, no
     network. Captured at 620px wide to static/home/buildos-chat-{light,dark}.webp and at phone
     width to buildos-chat-phone-{light,dark}.webp. -->
<script lang="ts">
	import AgentChatHeader from '$lib/components/agent/AgentChatHeader.svelte';
	import AgentChatPath, {
		type ChatPathLead,
		type ChatPathStep
	} from '$lib/components/agent/AgentChatPath.svelte';
	import AgentChatActivityTabs from '$lib/components/agent/AgentChatActivityTabs.svelte';
	import AgentMessageList from '$lib/components/agent/AgentMessageList.svelte';
	import AgentComposer from '$lib/components/agent/AgentComposer.svelte';
	import { createToolPresenter } from '$lib/components/agent/agent-chat-tool-presenter';
	import type {
		ActivityEntry,
		AgentTimelineItem,
		ThinkingBlockMessage,
		UIMessage
	} from '$lib/components/agent/agent-chat.types';
	import type { ProjectFocus } from '$lib/types/agent-chat-enhancement';

	const PROJECT_ID = '00000000-0000-4000-8000-0000000005a1';
	const PROJECT_NAME = '[your project]';
	const SESSION_ID = '00000000-0000-4000-8000-00000000c4a7';

	const focus: ProjectFocus = {
		focusType: 'project-wide',
		focusEntityId: null,
		focusEntityName: null,
		projectId: PROJECT_ID,
		projectName: PROJECT_NAME
	};

	const presenter = createToolPresenter({
		getContextType: () => 'project',
		getEntityId: () => PROJECT_ID,
		getContextLabel: () => PROJECT_NAME,
		getProjectFocus: () => focus,
		getResolvedProjectFocus: () => focus
	});
	presenter.cacheEntityName('project', PROJECT_ID, PROJECT_NAME);

	const asked = new Date('2026-12-05T14:02:10Z');

	function toolStep(
		id: string,
		toolName: string,
		args: Record<string, unknown>,
		secondsIn: number
	): ActivityEntry {
		const line = presenter.formatToolLine(toolName, args, 'completed');
		return {
			id,
			content: line.text,
			timestamp: new Date(asked.getTime() + secondsIn * 1000),
			activityType: 'tool_call',
			status: 'completed',
			toolCallId: `call-${id}`,
			metadata: {
				line,
				toolName,
				arguments: args,
				status: 'completed',
				toolCallId: `call-${id}`
			}
		};
	}

	const thinking: ThinkingBlockMessage = {
		id: 'turn-1-steps',
		type: 'thinking_block',
		content: 'Complete',
		timestamp: new Date(asked.getTime() + 1000),
		completedAt: new Date(asked.getTime() + 7000),
		status: 'completed',
		isCollapsed: false,
		activities: [
			toolStep(
				'step-1',
				'get_project_overview',
				{ project_id: PROJECT_ID, project_name: PROJECT_NAME },
				2
			),
			toolStep(
				'step-2',
				'list_onto_tasks',
				{ project_id: PROJECT_ID, project_name: PROJECT_NAME, updated_since: 'yesterday' },
				4
			)
		]
	};

	const reply = [
		'Three things moved since yesterday:',
		'',
		'- **Maya** took the venue. It’s hers now, due Friday.',
		'- **Your Claude Code** drafted the launch email. It’s waiting for your review.',
		'- **Jordan’s Codex** shipped the pricing page and marked it done.',
		'',
		'Still open: nobody has picked a launch date yet.'
	].join('\n');

	const messages: UIMessage[] = [
		{
			id: 'turn-1-user',
			type: 'user',
			content: 'What’s new on [your project]?',
			timestamp: asked
		},
		thinking,
		{
			id: 'turn-1-reply',
			type: 'assistant',
			content: reply,
			timestamp: new Date(asked.getTime() + 8000)
		}
	];

	// The Steps / Tools tabs count what this turn logged, as they do in a real chat.
	function timelineItem(
		id: string,
		kind: AgentTimelineItem['kind'],
		title: string,
		secondsIn: number
	): AgentTimelineItem {
		return {
			id,
			sessionId: SESSION_ID,
			source: kind === 'tool' ? 'tool_execution' : 'turn_event',
			kind,
			status: 'completed',
			timestamp: new Date(asked.getTime() + secondsIn * 1000).toISOString(),
			title,
			entityRefs: []
		};
	}
	const timelineItems: AgentTimelineItem[] = [
		timelineItem('tl-1', 'step', 'Read the question', 1),
		timelineItem('tl-2', 'tool', 'Loaded project overview', 2),
		timelineItem('tl-3', 'tool', 'Listed tasks', 4),
		timelineItem('tl-4', 'step', 'Wrote the answer', 7)
	];

	const pathLead: ChatPathLead = {
		kind: 'project',
		project: { id: PROJECT_ID, name: PROJECT_NAME, emoji: ['🚀'] }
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
</script>

<svelte:head><meta name="robots" content="noindex" /></svelte:head>

{#snippet chatPath()}
	<AgentChatPath steps={pathSteps} lead={pathLead} />
{/snippet}

<div class="shot-page bg-background p-0 sm:p-8">
	<!-- Same frame the chat modal uses on desktop (Modal size="full", immersive sheet). -->
	<div
		data-shot="buildos-chat"
		class="shot-frame wt-plate relative flex flex-col overflow-hidden rounded-lg tx tx-frame tx-weak ink-frame"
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
					isSendDisabled={true}
					displayContextLabel={PROJECT_NAME}
				/>
			</div>
		</div>
	</div>
</div>

<style>
	.shot-page {
		min-height: 100vh;
	}
	.shot-frame {
		width: 620px;
		height: 700px;
	}
	/* Phone capture: the chat as it opens on a phone, full width (Modal's immersive sheet). */
	@media (max-width: 639px) {
		.shot-frame {
			width: 100%;
			height: 740px;
			border-radius: 0;
		}
	}
</style>
