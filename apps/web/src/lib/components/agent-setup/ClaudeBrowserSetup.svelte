<!-- apps/web/src/lib/components/agent-setup/ClaudeBrowserSetup.svelte -->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		cloud,
		endpoint,
		connectorUrl
	}: {
		cloud: boolean;
		endpoint: string;
		connectorUrl: Snippet;
	} = $props();

	const linkStyle = 'font-medium text-accent underline underline-offset-4';
	const installQuery = $derived(
		new URLSearchParams({
			modal: 'add-custom-connector',
			connectorName: 'BuildOS',
			connectorUrl: endpoint
		}).toString()
	);
</script>

<h2 class="text-lg font-semibold">
	{cloud ? 'Connect the Claude account you use for Code' : 'Connect BuildOS to Claude'}
</h2>
<p class="mt-2 text-sm leading-relaxed">
	Open <a
		class={linkStyle}
		href="https://claude.ai/customize/connectors"
		target="_blank"
		rel="noreferrer">Claude Connectors</a
	>
	in the Claude workspace where you’ll use {cloud ? 'Code' : 'chat or Cowork'}. If BuildOS is
	listed, select it and choose <strong>Connect</strong>. If it already shows
	<strong>Connected</strong>, go to the project check.
</p>

<p class="mt-3 text-sm leading-relaxed">
	<strong>BuildOS missing?</strong> On a personal account,
	<a
		class={linkStyle}
		href={'https://claude.ai/customize/connectors?' + installQuery}
		target="_blank"
		rel="noreferrer">add BuildOS to Claude</a
	>. On Team or Enterprise, ask a Claude workspace owner to
	<a
		class={linkStyle}
		href={'https://claude.ai/admin-settings/connectors?' + installQuery}
		target="_blank"
		rel="noreferrer">add BuildOS for the organization</a
	>. The form opens with the name and server URL filled in.
</p>
<p class="mt-2 text-sm leading-relaxed">
	Choose <strong>Sign in now</strong> and <strong>Use Claude’s published identity</strong> if
	Claude shows authentication settings. Finish with <strong>Add</strong>. Each collaborator then
	opens BuildOS in their own Claude Connectors and chooses <strong>Connect</strong>. If the
	BuildOS approval screen has already opened, continue there.
</p>

<details class="mt-3 text-sm">
	<summary class="w-fit cursor-pointer font-medium underline underline-offset-4"
		>Form didn’t open or the URL is blank?</summary
	>
	<p class="mt-2 leading-relaxed">
		After signing in to Claude, reopen the add link. To enter it manually, use
		<strong>Add → Add custom connector</strong> in personal Connectors, or
		<strong>Add → Custom → Web</strong> in Organization settings → Connectors. Enter
		<strong>BuildOS</strong> and copy this URL.
	</p>
	{@render connectorUrl()}
</details>

{#if cloud}
	<details class="mt-3 text-sm">
		<summary class="w-fit cursor-pointer font-medium underline underline-offset-4"
			>Code or BuildOS missing in your cloud session?</summary
		>
		<p class="mt-2 leading-relaxed">
			Check that your Claude plan or seat includes cloud sessions and your organization allows
			them. If BuildOS works in chat, ask the Claude workspace owner to check connector tool
			permissions. In a restricted shared cloud environment, the owner may also need to allow <code
				>{new URL(endpoint).hostname}</code
			>. Start a new session after a change.
			<a
				class={linkStyle}
				href="https://code.claude.com/docs/en/cloud-environments#network-access"
				target="_blank"
				rel="noreferrer">Cloud environment settings</a
			>
			·
			<a
				class={linkStyle}
				href="https://code.claude.com/docs/en/mcp#how-connectors-reach-claude-code"
				target="_blank"
				rel="noreferrer">How Code receives connectors</a
			>
		</p>
	</details>
{:else}
	<details class="mt-3 text-sm">
		<summary class="w-fit cursor-pointer font-medium underline underline-offset-4"
			>Can’t add a custom connector?</summary
		>
		<p class="mt-2 leading-relaxed">
			On a Free account, Claude allows one custom connector. On Team or Enterprise, ask a
			Claude workspace owner to make BuildOS available to your account.
			<a
				class={linkStyle}
				href="https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp"
				target="_blank"
				rel="noreferrer">Claude’s connector instructions</a
			>
		</p>
	</details>
{/if}
