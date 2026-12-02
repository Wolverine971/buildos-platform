<!-- apps/web/src/lib/components/agent-setup/CodexTerminalSetup.svelte -->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		intent,
		endpoint,
		copyBlock
	}: { intent: 'read' | 'write'; endpoint: string; copyBlock: Snippet<[string, string]> } =
		$props();

	const install =
		'codex plugin marketplace add Wolverine971/buildos-platform --sparse .agents/plugins --sparse plugins/buildos\ncodex plugin add buildos@buildos';
	const login =
		'codex mcp login buildos-actions --scopes buildos.read,buildos.write,offline_access';
	const linkStyle = 'font-medium text-accent underline underline-offset-4';
</script>

{#if intent === 'read'}
	<h2 class="text-lg font-semibold">Connect the BuildOS plugin in Codex</h2>
	<p class="mt-2 text-[0.9375rem] leading-relaxed">
		Open <code>codex</code> in your terminal and type <code>/plugins</code>. If BuildOS is
		installed, select it and check that it’s enabled. Press <kbd>Space</kbd> to enable it if needed.
	</p>
	<details class="mt-3 text-sm">
		<summary class="w-fit cursor-pointer font-medium underline underline-offset-4">
			BuildOS missing from your plugins?
		</summary>
		<p class="mt-2 leading-relaxed">Run these commands at your shell prompt.</p>
		{@render copyBlock('Install the Codex plugin', install)}
		<p class="mt-2 leading-relaxed">
			Run <code>codex plugin list --marketplace buildos</code>. Look for
			<strong>installed, enabled</strong> beside <code>buildos@buildos</code>.
		</p>
	</details>
	<p class="mt-2 text-[0.9375rem] leading-relaxed">
		Start a new local Codex chat and ask it to use BuildOS. When prompted, connect the plugin’s
		linked app with the BuildOS account that joined the project. If the app is unavailable with
		your API-key sign-in, sign in to Codex with the ChatGPT workspace that has BuildOS.
		<a
			class={linkStyle}
			href="https://learn.chatgpt.com/docs/plugins"
			target="_blank"
			rel="noreferrer">OpenAI’s plugin guide</a
		>
	</p>
{:else}
	<h2 class="text-lg font-semibold">Connect local Codex to the BuildOS write tools</h2>
	<p class="mt-2 text-[0.9375rem] leading-relaxed">
		The plugin’s linked app offers search and fetch. For edits, connect the BuildOS MCP server
		directly from your shell. The name <code>buildos-actions</code> lets you choose it when both
		connections are installed. You can set this up without installing the plugin.
	</p>
	<details class="mt-3 text-sm">
		<summary class="w-fit cursor-pointer font-medium underline underline-offset-4">
			Already have a BuildOS server in Codex?
		</summary>
		<p class="mt-2 leading-relaxed">
			Run <code>codex mcp list</code>, then <code>codex mcp get NAME</code> for your server.
			You can reuse an enabled HTTP server with the exact URL <code>{endpoint}</code> and your
			own BuildOS OAuth sign-in. Skip the add command and substitute its name for
			<code>buildos-actions</code> in the sign-in and project check. If its URL ends in
			<code>?profile=chatgpt_data_app</code>, keep it for lookup and add a separate server for
			edits. Choose an unused name if
			<code>buildos-actions</code> is already taken.
		</p>
	</details>
	{@render copyBlock('Add the write server', 'codex mcp add buildos-actions --url ' + endpoint)}
	<p class="mt-2 text-[0.9375rem] leading-relaxed">
		Follow the BuildOS sign-in that Codex opens in your browser. If the command finishes without
		starting sign-in, run the command below. After approving access, start a new local Codex
		chat, type <code>/mcp</code>, and find your server. Use that server for the project check
		below.
	</p>
	{@render copyBlock('Sign in for edits', login)}
	<details class="mt-3 text-sm">
		<summary class="w-fit cursor-pointer font-medium underline underline-offset-4">
			BuildOS says “Unknown OAuth client”
		</summary>
		<p class="mt-2 leading-relaxed">
			If BuildOS shows this exact error, retry with dynamic registration so BuildOS can issue
			a client ID to your local Codex.
		</p>
		{@render copyBlock(
			'Retry with dynamic registration',
			login + ' --oauth-client-registration dcr'
		)}
	</details>
	<details class="mt-3 text-sm">
		<summary class="w-fit cursor-pointer font-medium underline underline-offset-4">
			Still read-only, or using a terminal over SSH?
		</summary>
		<p class="mt-2 leading-relaxed">
			If you previously approved reads, run <code>codex mcp logout buildos-actions</code>,
			then run the sign-in command above. Choose <strong>Read and write</strong> and select the
			shared project. If BuildOS offers to reconnect with old read-only permissions, use its form
			to replace base permissions and select every project this connection should keep.
		</p>
		<p class="mt-2 leading-relaxed">
			Over SSH, if the add command reports that the server was added and then waits for a
			browser, press <kbd>Ctrl+C</kbd>. Run the sign-in command with
			<code>--no-browser</code>. Open the printed link in your browser, approve access, then
			paste the full redirect URL into the waiting terminal even if the callback page fails to
			load.
		</p>
		<p class="mt-2 leading-relaxed">
			If BuildOS reports write access but the create-task tool is missing in a fresh chat,
			check this server’s enabled and disabled tools in your Codex configuration or ask your
			Codex workspace admin about tool restrictions.
			<a
				class={linkStyle}
				href="https://learn.chatgpt.com/docs/extend/mcp?surface=cli"
				target="_blank"
				rel="noreferrer">OpenAI’s MCP configuration guide</a
			>
		</p>
	</details>
{/if}
