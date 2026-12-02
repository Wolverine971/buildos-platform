<!-- apps/web/src/lib/components/agent-setup/ClaudeTerminalSetup.svelte -->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let { endpoint, copyBlock }: { endpoint: string; copyBlock: Snippet<[string, string]> } =
		$props();

	const marketplace = 'https://github.com/Wolverine971/buildos-platform.git';
	const install =
		'claude plugin marketplace add ' +
		marketplace +
		' --sparse .claude-plugin plugins/buildos\n' +
		'claude plugin install buildos@buildos';
	const linkStyle = 'font-medium text-accent underline underline-offset-4';
</script>

<h2 class="text-lg font-semibold">Connect BuildOS in the Claude Code terminal</h2>
<p class="mt-2 text-[0.9375rem] leading-relaxed">
	If you already use BuildOS in Claude, open <code>/mcp</code> in the terminal session where you’ll
	work. If a BuildOS server is connected, skip to the project access check below.
</p>
<p class="mt-2 text-[0.9375rem] leading-relaxed">
	To install the plugin, paste both commands into your shell. This downloads the plugin
	directories from the BuildOS marketplace.
</p>
{@render copyBlock('Install the Claude Code plugin', install)}
<p class="mt-2 text-[0.9375rem] leading-relaxed">
	Start <code>claude</code>, or type <code>/reload-plugins</code> in a session that was already
	open. Type <code>/mcp</code>, select <code>plugin:buildos:buildos</code> and choose
	<strong>Authenticate</strong>. Continue in the browser with the BuildOS account that joined the
	project.
</p>

<details class="mt-3 text-sm">
	<summary class="w-fit cursor-pointer font-medium underline underline-offset-4">
		Installing from inside Claude Code or using an older version?
	</summary>
	<p class="mt-2 leading-relaxed">
		Inside Claude Code 2.1.275 or later, paste this command at the Claude prompt. Review the
		marketplace and confirm installation. This option downloads the whole marketplace.
	</p>
	{@render copyBlock(
		'Install inside Claude Code',
		'/plugin install buildos --marketplace ' + marketplace
	)}
	<p class="mt-2 leading-relaxed">
		If your shell reports an unknown <code>--sparse</code> option, omit
		<code>--sparse .claude-plugin plugins/buildos</code> from the first shell command, then run
		the second. If your organization blocks the marketplace, ask your Claude administrator to
		approve it.
		<a
			class={linkStyle}
			href="https://code.claude.com/docs/en/plugins/install#add-and-install-in-one-command"
			target="_blank"
			rel="noreferrer">Claude Code’s plugin installation guide</a
		>
	</p>
</details>

<details class="mt-3 text-sm">
	<summary class="w-fit cursor-pointer font-medium underline underline-offset-4">
		Connected with a read-only approval?
	</summary>
	<p class="mt-2 leading-relaxed">
		Open <code>/mcp</code> and select the BuildOS server used for the project check. For a
		plugin or manually added OAuth server at <code>{endpoint}</code>, choose
		<strong>Clear authentication</strong>, then <strong>Authenticate</strong>. For a Claude.ai
		connector, open BuildOS in
		<a
			class={linkStyle}
			href="https://claude.ai/customize/connectors"
			target="_blank"
			rel="noreferrer"
		>
			Claude Connectors</a
		>, disconnect it and choose <strong>Connect</strong> again.
	</p>
	<p class="mt-2 leading-relaxed">
		In BuildOS choose <strong>Read and write</strong> and select every project this connection should
		keep, including your shared project. Start a fresh terminal session in the same folder and repeat
		the project check.
	</p>
</details>

<details class="mt-3 text-sm">
	<summary class="w-fit cursor-pointer font-medium underline underline-offset-4">
		Installed, but BuildOS is missing or asks for sign-in?
	</summary>
	<p class="mt-2 leading-relaxed">In a shell in the same folder, check the plugin’s server.</p>
	{@render copyBlock('Check the plugin connection', 'claude mcp get plugin:buildos:buildos')}
	<p class="mt-2 leading-relaxed">
		<strong>Needs authentication</strong> means the plugin reached BuildOS. Open
		<code>/mcp</code> to sign in. Over SSH, run
		<code>claude mcp login plugin:buildos:buildos --no-browser</code> in an interactive shell and
		follow its browser instructions.
	</p>
	<p class="mt-2 leading-relaxed">
		<strong>No MCP server named plugin:buildos:buildos?</strong> Run
		<code>claude mcp list</code>. A manually configured server with the same URL takes priority.
		In an interactive terminal, the plugin takes priority over a matching Claude.ai connector.
		Use the active entry for
		<code>{endpoint}</code> for both sign-in and the project check. If no entry appears, open
		<code>/plugin</code> and check that <strong>buildos@buildos</strong> is enabled.
		<a
			class={linkStyle}
			href="https://code.claude.com/docs/en/mcp#scope-hierarchy-and-precedence"
			target="_blank"
			rel="noreferrer">How Claude Code selects a server</a
		>
	</p>
</details>
