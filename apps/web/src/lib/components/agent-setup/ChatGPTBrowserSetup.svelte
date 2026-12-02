<!-- apps/web/src/lib/components/agent-setup/ChatGPTBrowserSetup.svelte -->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let { intent, connectorUrl }: { intent: 'read' | 'write'; connectorUrl: Snippet } = $props();
	const linkStyle = 'font-medium text-accent underline underline-offset-4';
</script>

<h2 class="text-lg font-semibold">Connect BuildOS in ChatGPT</h2>
{#if intent === 'write'}
	<p class="mt-2 text-[0.9375rem] leading-relaxed">
		Open ChatGPT on the web in your <strong>Business, Enterprise, or Edu</strong> workspace. Personal
		Pro supports read-only custom connections.
	</p>
{/if}
<p class="mt-2 text-[0.9375rem] leading-relaxed">
	Open <a class={linkStyle} href="https://chatgpt.com/plugins" target="_blank" rel="noreferrer"
		>ChatGPT Plugins</a
	>
	and look for {intent === 'write' ? 'a BuildOS plugin with write actions' : 'BuildOS'} in your workspace.
	Select <strong>Install plugin</strong> if shown, then <strong>Connect</strong>. Sign in to the
	BuildOS account that has the project.
</p>
<details class="mt-3 text-sm">
	<summary class="w-fit cursor-pointer font-medium underline underline-offset-4">
		{intent === 'write'
			? 'BuildOS missing or only offering search and fetch?'
			: 'BuildOS missing from Plugins?'}
	</summary>
	<p class="mt-2 leading-relaxed">
		{#if intent === 'read'}
			On personal Pro, you can add the read-only server yourself. If your personal account has
			no option to add a server and BuildOS is missing, switch to an eligible workspace or
			choose another agent. In a managed workspace, ask a ChatGPT admin to make BuildOS
			available.
		{:else}
			Ask your ChatGPT workspace admin for a BuildOS connection with write actions.
		{/if}
		On Business, an owner or admin can add and publish it. On Enterprise or Edu, an authorized member
		can also create it for testing. An owner or admin publishes it for teammates.
	</p>
	<ol class="mt-2 list-decimal space-y-1.5 pl-5 leading-relaxed">
		<li>In Plugins, choose <strong>+ → Add custom MCP server</strong> and name it BuildOS.</li>
		<li>Paste the server URL below and choose <strong>OAuth</strong>.</li>
		<li>
			Review the warning, choose <strong>Create as a plugin</strong>, and review the tools.
			{intent === 'write'
				? 'Include the actions your teammates need, such as creating tasks.'
				: 'The read-only server offers search and fetch.'}
		</li>
	</ol>
	{@render connectorUrl()}
	<p class="mt-2 leading-relaxed">
		Once available in Plugins, each teammate installs it and connects their own account.
		<a
			class={linkStyle}
			href="https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt"
			target="_blank"
			rel="noreferrer">OpenAI’s workspace and plan instructions</a
		>
	</p>
</details>
<p class="mt-2 text-[0.9375rem] leading-relaxed">
	In a new regular chat, type <strong>@</strong> and select the BuildOS plugin when you run the
	project check below. If ChatGPT first asks you to connect there, complete the BuildOS approval
	and retry the check.
	<a
		class={linkStyle}
		href="https://help.openai.com/en/articles/11487775-connected-apps-in-chatgpt"
		target="_blank"
		rel="noreferrer">OpenAI’s account connection guide</a
	>
</p>
