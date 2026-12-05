<!-- apps/web/src/lib/components/onboarding/OnboardingModal.svelte -->
<script lang="ts">
	import { User, ChevronRight } from '$lib/icons/lucide';
	import BuildOSLogo from '$lib/components/layout/BuildOSLogo.svelte';
	import { onboardingStorageKey } from '$lib/utils/onboarding-state';
	import { goto } from '$app/navigation';
	import WelcomeModal from '$lib/components/ui/WelcomeModal.svelte';
	import Button from '$lib/components/ui/Button.svelte';

	interface Props {
		userId: string;
		isOpen?: boolean;
		onDismiss?: () => void;
	}

	let { userId, isOpen = $bindable(false), onDismiss = () => {} }: Props = $props();

	function handleStartOnboarding() {
		isOpen = false;
		goto('/onboarding');
	}

	function handleDismiss() {
		isOpen = false;
		onDismiss();
	}
</script>

<WelcomeModal
	bind:isOpen
	title="Welcome to BuildOS"
	primaryButtonText="Start setup"
	secondaryButtonText="I'll do this later"
	showTimeEstimate={true}
	timeEstimate="Takes about 5 minutes"
	storageKey={onboardingStorageKey(userId, 'welcome-dismissed')}
	onPrimary={handleStartOnboarding}
	onSecondary={handleDismiss}
	onDismiss={handleDismiss}
>
	{#snippet icon()}
		<div class="rounded-xl border border-border bg-card p-3 tx tx-frame tx-weak">
			<div
				class="flex h-14 w-14 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted"
			>
				<BuildOSLogo class="h-full w-full" />
			</div>
		</div>
	{/snippet}

	{#snippet description()}
		<p class="text-sm text-muted-foreground leading-snug">
			Have the AI you already use set things up, or take a one-minute tour first. Either way
			you end with a project and a clear next step.
		</p>
	{/snippet}

	{#snippet features()}
		<div class="space-y-2 mb-4">
			<div class="flex items-center gap-2">
				<div class="h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/60"></div>
				<p class="text-xs text-muted-foreground">
					<span class="font-medium text-foreground">Connect ChatGPT, Claude or Codex</span
					> so it can work in your projects
				</p>
			</div>
			<div class="flex items-center gap-2">
				<div class="h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/60"></div>
				<p class="text-xs text-muted-foreground">
					<span class="font-medium text-foreground">A quick tour</span> of how BuildOS works
				</p>
			</div>
			<div class="flex items-center gap-2">
				<div class="h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/60"></div>
				<p class="text-xs text-muted-foreground">
					<span class="font-medium text-foreground">Your first project</span>, with tasks
					and a next step
				</p>
			</div>
		</div>
	{/snippet}

	{#snippet actions()}
		<Button onclick={handleStartOnboarding} variant="primary" size="md" fullWidth>
			<span class="flex items-center justify-center gap-2">
				<User class="w-4 h-4" />
				<span>Start setup</span>
				<ChevronRight class="w-4 h-4" />
			</span>
		</Button>

		<Button
			onclick={handleDismiss}
			variant="ghost"
			size="sm"
			fullWidth
			class="text-muted-foreground hover:text-foreground"
		>
			I'll do this later
		</Button>
	{/snippet}
</WelcomeModal>
