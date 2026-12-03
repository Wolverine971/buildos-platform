<!-- apps/web/src/lib/components/live-work/AgentSessionHost.svelte -->
<!--
	Opens one of your outside agents' sessions over whatever page you are on, so the
	Projects page, a project's live panel and anything else can zoom into an agent
	without leaving. Listens for `buildos:open-agent-session` ({ projectId, agentId });
	the view itself loads on first use.
-->
<script lang="ts">
	import Modal from '$lib/components/ui/Modal.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';

	type ViewComponent = typeof import('./AgentSessionView.svelte').default;

	let target = $state<{ projectId: string; agentId: string } | null>(null);
	let isOpen = $state(false);
	let View = $state<ViewComponent | null>(null);

	$effect(() => {
		const onOpen = (event: Event) => {
			const detail = (event as CustomEvent).detail as
				| { projectId?: unknown; agentId?: unknown }
				| undefined;
			if (typeof detail?.projectId !== 'string' || typeof detail?.agentId !== 'string')
				return;
			target = { projectId: detail.projectId, agentId: detail.agentId };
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
	<Modal {isOpen} onClose={close} size="md" ariaLabel="What your agent did in this project">
		<div class="px-4 pb-4 pt-2 sm:px-6">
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
