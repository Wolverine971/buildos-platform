<!-- apps/web/src/lib/components/agent-setup/connect/CopyField.svelte -->
<script lang="ts">
	import { Check, Copy } from '$lib/icons/lucide';
	import { copyTextToClipboard } from '$lib/utils/public-page-url';

	let { label, value }: { label: string; value: string } = $props();
	let status = $state<'idle' | 'copied' | 'failed'>('idle');
	let reset: ReturnType<typeof setTimeout> | undefined;

	async function copy() {
		status = (await copyTextToClipboard(value)) ? 'copied' : 'failed';
		clearTimeout(reset);
		reset = setTimeout(() => (status = 'idle'), 2000);
	}
</script>

<div class="mt-3 overflow-hidden rounded-lg border border-border bg-background">
	<div class="flex items-center justify-between gap-2 pl-3 pr-1.5 pt-1.5">
		<span class="text-xs font-medium text-muted-foreground">{label}</span>
		<button
			type="button"
			class="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-xs font-semibold hover:bg-muted focus-visible:outline-accent"
			aria-label={'Copy ' + label}
			onclick={copy}
		>
			{#if status === 'copied'}
				<Check class="h-3.5 w-3.5 text-success" aria-hidden="true" /> Copied
			{:else}
				<Copy class="h-3.5 w-3.5" aria-hidden="true" />
				{status === 'failed' ? 'Select and copy' : 'Copy'}
			{/if}
		</button>
	</div>
	<pre
		class="m-0 whitespace-pre-wrap break-words px-3 pb-2.5 pt-1 font-mono text-[13px] leading-relaxed [overflow-wrap:anywhere]"><code
			>{value}</code
		></pre>
	<span class="sr-only" aria-live="polite">{status === 'copied' ? label + ' copied' : ''}</span>
</div>
