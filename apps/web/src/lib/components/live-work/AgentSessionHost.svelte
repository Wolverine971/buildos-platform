<!-- apps/web/src/lib/components/live-work/AgentSessionHost.svelte -->
<!--
	Opens an outside agent's work over whatever page you are on, so the Projects page,
	a project's live panel and anything else can zoom into an agent without leaving.
	Listens for `buildos:open-agent-session` ({ projectId, agentId, projects? }). When
	the same agent is working in several projects, `projects` lists them and a row of
	buttons switches between them. The view itself loads on first use.
-->
<script lang="ts">
	import Modal from '$lib/components/ui/Modal.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';

	type ViewComponent = typeof import('./AgentSessionView.svelte').default;
	type ProjectChoice = { id: string; name: string };

	let target = $state<{ projectId: string; agentId: string } | null>(null);
	let choices = $state.raw<ProjectChoice[]>([]);
	let isOpen = $state(false);
	let View = $state<ViewComponent | null>(null);

	function readChoices(value: unknown): ProjectChoice[] {
		if (!Array.isArray(value)) return [];
		return value.filter(
			(entry): entry is ProjectChoice =>
				typeof entry?.id === 'string' && typeof entry?.name === 'string'
		);
	}

	$effect(() => {
		const onOpen = (event: Event) => {
			const detail = (event as CustomEvent).detail as
				| { projectId?: unknown; agentId?: unknown; projects?: unknown }
				| undefined;
			if (typeof detail?.projectId !== 'string' || typeof detail?.agentId !== 'string')
				return;
			target = { projectId: detail.projectId, agentId: detail.agentId };
			const listed = readChoices(detail.projects);
			choices = listed.length > 1 ? listed : [];
			isOpen = true;
			if (!View) {
				void import('./AgentSessionView.svelte').then((module) => {
					View = module.default;
				});
			}
		};
		window.addEventListener('buildos:open-agent-session', onOpen);
		return () => window.removeEventListener('buildos:open-agent-session', onOpen);
	});

	function close() {
		isOpen = false;
	}
</script>

{#if target}
	<Modal {isOpen} onClose={close} size="md" ariaLabel="What this agent did in this project">
		<div class="px-4 pb-4 pt-2 sm:px-6">
			{#if choices.length > 1}
				<div class="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Working in">
					{#each choices as choice (choice.id)}
						<button
							type="button"
							class="choice pressable"
							aria-pressed={choice.id === target.projectId}
							onclick={() => target && (target = { ...target, projectId: choice.id })}
							>{choice.name}</button
						>
					{/each}
				</div>
			{/if}
			<ErrorBoundary
				area="agent-session"
				context={{ projectId: target.projectId }}
				resetKey={`${target.projectId}:${target.agentId}`}
			>
				{#if View && isOpen}
					{#key `${target.projectId}:${target.agentId}`}
						<View
							projectId={target.projectId}
							agentId={target.agentId}
							onNavigate={close}
						/>
					{/key}
				{:else}
					<p class="py-6 text-sm text-muted-foreground">Loading…</p>
				{/if}
			</ErrorBoundary>
		</div>
	</Modal>
{/if}

<style>
	.choice {
		min-height: 32px;
		max-width: 100%;
		padding: 0 12px;
		border-radius: 99px;
		border: 1px solid hsl(var(--border-strong) / 0.7);
		background: transparent;
		color: hsl(var(--foreground));
		font-size: 12.5px;
		font-weight: 500;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.choice[aria-pressed='true'] {
		border-color: hsl(var(--foreground));
		background: hsl(var(--foreground));
		color: hsl(var(--background));
	}
	.choice:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}
	@media (pointer: coarse) {
		.choice {
			min-height: 40px;
		}
	}
</style>
