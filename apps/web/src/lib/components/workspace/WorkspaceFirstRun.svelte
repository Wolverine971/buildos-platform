<!-- apps/web/src/lib/components/workspace/WorkspaceFirstRun.svelte -->
<!--
	The first project, on the Workspace. Draws nothing for anyone past it.

	- No projects yet: "Get it out of your head", a box that turns a brain-dump into a first
	  project through chat (or parks it as a note in the Workspace).
	- A first project is being made, or chat closed mid-way: a line to pick it back up.
	- Just made (here, or arriving from setup with ?activated_project=<id>): what BuildOS
	  created, and the project's next move with a way in.

	This lived on the Today page while that was home. What's typed is kept per person in this
	browser (the 'today-capture' draft, a name the setup flow also writes to).
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import type { ChatContextType } from '@buildos/shared-types';
	import ActivationReceipt from '$lib/components/onboarding-v3/ActivationReceipt.svelte';
	import ProjectCreationRecovery from '$lib/components/agent/ProjectCreationRecovery.svelte';
	import type { ProjectCreationConversation } from '$lib/components/agent/project-creation-recovery';
	import type { DataMutationSummary } from '$lib/components/agent/agent-chat.types';
	import {
		loadAgentChatModal,
		warmAgentChatModal
	} from '$lib/components/agent/load-agent-chat-modal';
	import Button from '$lib/components/ui/Button.svelte';
	import TextareaWithVoice from '$lib/components/ui/TextareaWithVoice.svelte';
	import { ArrowUpRight, Send, Sparkles, StickyNote } from '$lib/icons/lucide';
	import { trackLoopEvent } from '$lib/services/loop-telemetry';
	import { toastService } from '$lib/stores/toast.store';
	import {
		readOnboardingDraft,
		writeOnboardingDraft,
		type ActivationPacket
	} from '$lib/utils/onboarding-state';

	type KnownProject = { id: string; name: string; next_step_short: string | null };

	let {
		userId,
		ready,
		hasProjects,
		projects,
		activatedProjectId = null,
		onChanged,
		chatOpen = $bindable(false)
	}: {
		userId: string;
		/** The project list has landed, so "no projects" is a fact and not a loading state. */
		ready: boolean;
		hasProjects: boolean;
		/** Projects the person can see, with each one's next move (from the day's feed). */
		projects: readonly KnownProject[];
		/** From ?activated_project=<id>, when arriving from setup. */
		activatedProjectId?: string | null;
		/** Something was created or saved: re-read the page. */
		onChanged: () => void;
		/** True while this component's chat window is up. */
		chatOpen?: boolean;
	} = $props();

	const saved = untrack(() =>
		readOnboardingDraft<{
			text: string;
			projectId?: string;
			source?: string;
			creationSessionId?: string;
			conversation?: ProjectCreationConversation;
			submittedSource?: string;
		}>(userId, 'today-capture')
	);
	let captureText = $state(saved?.text ?? '');
	let creationSessionId = $state<string | null>(saved?.creationSessionId ?? null);
	let submittedSource = $state(saved?.submittedSource ?? '');
	let voiceRecording = $state(false);
	let voiceFinishing = $state(false);
	// Recording or still firming up the transcript: the text isn't final yet.
	const voiceBusy = $derived(voiceRecording || voiceFinishing);
	let captureLoading = $state(false);
	let captureError = $state<string | null>(null);
	let activationId = $state<string | null>(saved?.projectId ?? null);
	let conversation = $state<ProjectCreationConversation | undefined>(saved?.conversation);
	const shownProjectId = $derived(activationId ?? activatedProjectId);
	const receiptConversation = $derived(
		conversation && conversation.projectId === shownProjectId ? conversation : undefined
	);
	let activationSource = $state(saved?.source ?? '');
	let activationPacket = $state<ActivationPacket | null>(null);
	let activationLoading = $state(false);
	let activationError = $state<string | null>(null);
	const activationProject = $derived<KnownProject | null>(
		projects.find((project) => project.id === shownProjectId) ??
			(activationPacket?.project.id === activationId ? activationPacket.project : null)
	);

	$effect(() => {
		writeOnboardingDraft(userId, 'today-capture', {
			text: captureText,
			projectId: activationId,
			source: activationSource,
			creationSessionId,
			conversation,
			submittedSource
		});
	});
	onMount(() => {
		if (activationId) void loadActivationReceipt();
	});

	let AgentChatModal = $state<any>(null);
	let chatConfig = $state<{
		contextType?: ChatContextType;
		entityId?: string;
		sessionId?: string;
		draft?: string | null;
		autoSend?: boolean;
	}>({});

	async function ensureChatModal() {
		AgentChatModal ??= (await loadAgentChatModal()).default;
	}

	async function loadActivationReceipt() {
		if (!activationId) return;
		activationLoading = true;
		activationError = null;
		try {
			const response = await fetch(`/api/onto/projects/${activationId}/activation-packet`, {
				cache: 'no-store'
			});
			const result = await response.json();
			if (!response.ok || !result?.success)
				throw new Error('Please retry to see what BuildOS created.');
			activationPacket = result.data;
		} catch (error) {
			activationError = error instanceof Error ? error.message : 'Please retry the summary.';
		} finally {
			activationLoading = false;
		}
	}

	function forgetActivation() {
		activationId = null;
		conversation = undefined;
		activationPacket = null;
		activationSource = '';
		activationError = null;
	}

	// The brain-dump goes to chat framed as "structure my first project", so the agent creates
	// a project instead of filing an update into an existing one.
	async function submitFirstProject() {
		const text = captureText.trim();
		if (creationSessionId) {
			await resumeCreation();
			return;
		}
		if (!text || voiceBusy || captureLoading || chatOpen) return;
		captureLoading = true;
		captureError = null;
		try {
			await ensureChatModal();
		} catch {
			captureError = 'Chat couldn’t be opened. Your words are saved here; try again.';
			return;
		} finally {
			captureLoading = false;
		}
		submittedSource = text;
		chatConfig = { contextType: 'project_create', draft: text, autoSend: true };
		chatOpen = true;
		trackLoopEvent('loop_capture_submitted', 'today', {
			source_type: 'first_project',
			capture_length: text.length
		});
		trackLoopEvent('loop_chat_opened', 'today', { chat_source: 'first_project' });
	}

	function handleKeydown(event: KeyboardEvent) {
		if (
			!event.isComposing &&
			event.target instanceof HTMLTextAreaElement &&
			event.key === 'Enter' &&
			!event.shiftKey
		) {
			event.preventDefault();
			void submitFirstProject();
		}
	}

	// Park the text in the Workspace as a note: no model call, no project to pick.
	let workspaceSaving = $state(false);
	async function saveToWorkspace() {
		const text = captureText.trim();
		if (!text || workspaceSaving || voiceBusy) return;
		workspaceSaving = true;
		try {
			const response = await fetch('/api/workspace/capture', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'X-Change-Source': 'workspace' },
				body: JSON.stringify({
					kind: 'note',
					text,
					source: 'today',
					idempotency_key: crypto.randomUUID()
				})
			});
			const payload = await response.json().catch(() => null);
			if (!response.ok || !payload?.data?.item) {
				throw new Error(payload?.error?.message ?? payload?.error ?? 'Could not save that');
			}
			captureText = '';
			toastService.success('Saved. It’s waiting under Unsorted.');
			trackLoopEvent('loop_capture_submitted', 'today', {
				source_type: 'first_run_workspace',
				capture_length: text.length
			});
			onChanged();
		} catch (cause) {
			toastService.error(
				cause instanceof Error && cause.message ? cause.message : 'Could not save that'
			);
		} finally {
			workspaceSaving = false;
		}
	}

	function handleChatClose(summary?: DataMutationSummary) {
		if (chatConfig.contextType === 'project_create') {
			// The line above the box takes it from here: it watches that chat and shows what
			// was created once the project exists.
			creationSessionId = creationSessionId ?? summary?.sessionId ?? null;
		} else if (
			chatConfig.sessionId &&
			chatConfig.sessionId === receiptConversation?.sessionId &&
			summary?.hasChanges
		) {
			void loadActivationReceipt();
		}
		chatOpen = false;
		chatConfig = {};
		onChanged();
	}

	async function openCreationConversation(sessionId: string, projectId?: string) {
		if (captureLoading || chatOpen) return;
		captureLoading = true;
		try {
			await ensureChatModal();
			chatConfig = {
				contextType: projectId ? 'project' : 'project_create',
				entityId: projectId,
				sessionId
			};
			chatOpen = true;
		} catch {
			toastService.error('Could not reopen the conversation. Please try again.');
		} finally {
			captureLoading = false;
		}
	}

	function resumeCreation() {
		if (creationSessionId) return openCreationConversation(creationSessionId);
	}

	function handleCreationRecovered(
		projectIds: string[],
		savedConversation?: ProjectCreationConversation
	) {
		const projectId = projectIds[0];
		if (!projectId) return;
		activationId = projectId;
		conversation = savedConversation;
		activationSource = submittedSource;
		if (captureText.trim() === submittedSource.trim()) captureText = '';
		creationSessionId = null;
		submittedSource = '';
		void loadActivationReceipt();
		onChanged();
	}
</script>

{#if creationSessionId}
	<ProjectCreationRecovery
		sessionId={creationSessionId}
		paused={chatOpen}
		busy={captureLoading}
		onResume={resumeCreation}
		onCreated={handleCreationRecovered}
	/>
{/if}

{#if activationId}
	<section aria-label="Your first project">
		<ActivationReceipt
			packet={activationPacket}
			sourceText={activationSource}
			loading={activationLoading}
			error={activationError}
			onRetry={loadActivationReceipt}
			showNextMove={false}
		/>
		{#if activationError}
			<Button variant="ghost" class="mt-2" onclick={forgetActivation}>
				Dismiss this summary
			</Button>
		{/if}
	</section>
{/if}

{#if receiptConversation}
	<div>
		<Button
			variant="outline"
			disabled={captureLoading}
			onclick={() =>
				receiptConversation &&
				openCreationConversation(
					receiptConversation.sessionId,
					receiptConversation.projectId
				)}
		>
			Continue conversation
		</Button>
	</div>
{/if}

{#if activationProject}
	<section class="rounded-xl border border-border bg-card p-4 sm:p-5" aria-label="Your next move">
		<p class="text-xs font-medium text-muted-foreground">
			Your next move · {activationProject.name}
		</p>
		<h2
			class="mt-2 text-lg font-medium leading-relaxed text-foreground [overflow-wrap:anywhere]"
		>
			{activationProject.next_step_short ?? 'Open your project and choose your first task.'}
		</h2>
		<div class="mt-4 flex flex-wrap items-center gap-2">
			<a
				href={`/projects/${activationProject.id}`}
				onclick={forgetActivation}
				class="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				>Continue with this project <ArrowUpRight class="h-4 w-4" /></a
			>
			{#if activationId}
				<Button variant="ghost" onclick={forgetActivation}>Dismiss</Button>
			{/if}
		</div>
	</section>
{/if}

{#if captureError}
	<p
		class="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-foreground"
		role="alert"
	>
		{captureError}
	</p>
{/if}

{#if ready && !hasProjects && !activationId}
	<!-- No projects yet: lead with the relief promise and a brain-dump box. -->
	<section aria-label="Start your first project">
		<div
			class="rounded-xl border border-border bg-card tx tx-grain tx-weak flex flex-col items-center gap-4 p-5 text-center sm:p-8"
		>
			<Sparkles class="h-5 w-5 text-muted-foreground" />
			<div class="max-w-md">
				<h2 class="text-lg font-medium text-foreground sm:text-xl">
					Get it out of your head
				</h2>
				<p class="mt-2 text-sm text-muted-foreground">
					Brain-dump whatever you're working on. Messy is fine. BuildOS turns it into a
					structured project with tasks and a clear next move.
				</p>
			</div>
			<div class="w-full max-w-md">
				<div
					class="rounded-lg border border-border bg-background p-2 text-left focus-within:border-foreground/30 sm:p-3"
					onkeydown={handleKeydown}
					role="presentation"
				>
					<TextareaWithVoice
						bind:value={captureText}
						bind:isRecording={voiceRecording}
						bind:isTranscribing={voiceFinishing}
						placeholder="What are you working on?"
						onfocus={warmAgentChatModal}
						rows={3}
						maxRows={10}
						autoResize={true}
						showStatusRow={false}
						aria-label="Describe your first project"
						textareaClass="border-0 bg-transparent px-1 py-1 text-base sm:text-sm shadow-none focus:ring-0"
					/>
				</div>
				<div class="mt-3 flex flex-wrap items-center justify-center gap-2">
					<Button
						onclick={submitFirstProject}
						variant="primary"
						size="sm"
						icon={Send}
						loading={captureLoading}
						disabled={!captureText.trim() ||
							voiceBusy ||
							captureLoading ||
							workspaceSaving}
					>
						Structure my first project
					</Button>
					<Button
						onclick={saveToWorkspace}
						variant="ghost"
						size="sm"
						icon={StickyNote}
						loading={workspaceSaving}
						disabled={!captureText.trim() ||
							voiceBusy ||
							captureLoading ||
							workspaceSaving}
						title="Keep it as a note in your Workspace. Turn it into a project later."
					>
						Just save it for now
					</Button>
				</div>
			</div>
		</div>
	</section>
{/if}

{#if AgentChatModal && chatOpen}
	<AgentChatModal
		isOpen={true}
		contextType={chatConfig.contextType ?? 'global'}
		entityId={chatConfig.entityId}
		initialChatSessionId={chatConfig.sessionId ?? null}
		onSessionChange={(sessionId: string | null) => {
			if (sessionId && chatConfig.contextType === 'project_create')
				creationSessionId = sessionId;
		}}
		initialDraft={chatConfig.draft ?? null}
		autoSendInitialDraft={chatConfig.autoSend ?? false}
		onClose={handleChatClose}
	/>
{/if}
