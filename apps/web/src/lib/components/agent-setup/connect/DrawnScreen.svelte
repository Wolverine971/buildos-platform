<!-- apps/web/src/lib/components/agent-setup/connect/DrawnScreen.svelte -->
<!-- Simplified drawing of a step's screen, with the orange ring on the thing to click.
     Used for terminal steps, and for any web step whose real screenshot is missing. -->
<script lang="ts">
	import type { DrawSpec } from './connect-guides';
	import { BUILDOS_MCP_URL } from './connect-guides';

	let { draw, appName }: { draw: Exclude<DrawSpec, { kind: 'live' }>; appName: string } =
		$props();
</script>

{#snippet browser(url: string, body: import('svelte').Snippet, tone = '')}
	<div class="win">
		<div class="bar"><i></i><i></i><i></i><span class="url">{url}</span></div>
		<div class="pg {tone}">{@render body()}</div>
	</div>
{/snippet}

{#snippet field(label: string, value: string, hot = false)}
	<div class="fld">
		<span>{label}</span>
		<div class:hot>{value}</div>
	</div>
{/snippet}

<div class="drawn" role="img" aria-label="Drawing of this step's screen">
	{#if draw.kind === 'terminal'}
		<div class="term">
			<div class="bar"><i></i><i></i><i></i></div>
			<div class="pg">
				{#each draw.lines as line, i (i)}
					<div class="tl {line.tone ?? ''}">
						<span class:hot={line.hot}>{line.text || ' '}</span>
					</div>
				{/each}
			</div>
		</div>
	{:else if draw.kind === 'spotlight'}
		<div class="win">
			<div class="pg dim spot">
				<div class="box hot search">Terminal</div>
				<div class="gry small">⌘ Space opens search on a Mac</div>
			</div>
		</div>
	{:else if draw.kind === 'approve'}
		{#snippet approveBody()}
			<div class="logo">Build<b>OS</b></div>
			<div class="ask">{appName} wants to use your BuildOS</div>
			<div class="opt sel">
				<span class="rad"></span><span
					><b>Read and write</b> <span class="gry">add tasks, update docs</span></span
				>
			</div>
			<div class="opt">
				<span class="rad"></span><span
					><b>Read only</b> <span class="gry">look things up</span></span
				>
			</div>
			<div class="gry mt">Projects: All my projects ▾</div>
			<div class="right mt">
				<span class="btn lt">Deny</span>
				<span class="btn or hot">Approve read and write</span>
			</div>
		{/snippet}
		{@render browser('build-os.com/oauth/authorize', approveBody, 'bos')}
	{:else}
		{#snippet sceneBody()}
			{#if draw.scene === 'chatgpt-plugins'}
				<div class="row">
					<span class="hd">Plugins</span><span class="btn lt hot">Add ▾</span>
				</div>
				<div class="box gry mt">Search plugins</div>
				<div class="grid3">
					{#each Array(6) as _, i (i)}<div class="tile"></div>{/each}
				</div>
			{:else if draw.scene === 'chatgpt-add-menu'}
				<div class="row">
					<span class="hd">Plugins</span><span class="btn lt">Add ▾</span>
				</div>
				<div class="grid3">
					{#each Array(3) as _, i (i)}<div class="tile"></div>{/each}
				</div>
				<div class="menu">
					<div>Create plugin</div>
					<div>Upload plugin archive</div>
					<div class="hot">Add custom MCP server</div>
				</div>
			{:else if draw.scene === 'chatgpt-add-form'}
				<div class="modal">
					<b>Add custom MCP server</b>
					{@render field('Name', 'BuildOS')}
					{@render field('Connection · Server URL', BUILDOS_MCP_URL, true)}
					{@render field('Authentication', 'OAuth ▾')}
				</div>
			{:else if draw.scene === 'chatgpt-warning'}
				<div class="modal">
					<div class="gry">⚠ Custom MCP servers introduce risk.</div>
					<div class="opt mt">
						<span class="tick">✓</span><b>I understand and want to continue</b>
					</div>
					<div class="right mt">
						<span class="btn lt">Cancel</span>
						<span class="btn hot">Create as a plugin</span>
					</div>
				</div>
			{:else if draw.scene === 'chatgpt-mention' || draw.scene === 'gemini-mention'}
				<div class="hello gry">
					{draw.scene === 'chatgpt-mention'
						? 'What can I help with?'
						: 'Hello, how can I help?'}
				</div>
				<div class="box composer">
					<span class="chip hot">@BuildOS</span> what is due this week?
				</div>
			{:else if draw.scene === 'claude-add-form'}
				<div class="modal">
					<b>Add custom connector</b>
					{@render field('Name', 'BuildOS')}
					{@render field('Remote MCP server URL', BUILDOS_MCP_URL)}
					<div class="right mt">
						<span class="btn lt">Cancel</span> <span class="btn hot">Add</span>
					</div>
				</div>
			{:else if draw.scene === 'claude-connectors'}
				<span class="hd">Connectors</span>
				<div class="box row mt">
					<span><b>BuildOS</b><br /><span class="gry">Custom</span></span><span
						class="btn hot">Connect</span
					>
				</div>
				<div class="box row mt">
					<span class="gry">Google Drive</span><span class="ok">Connected</span>
				</div>
			{:else if draw.scene === 'claude-chat-connectors'}
				<div class="box composer low">What is on my plate today?</div>
				<div class="menu up">
					<div class="gry">+ › Plugins › Connectors</div>
					<div class="row hot">BuildOS <span class="sw"></span></div>
					<div class="row">Google Drive <span class="sw off"></span></div>
				</div>
			{:else if draw.scene === 'gemini-settings'}
				<div class="gem">
					<div class="gside">
						<div>Theme</div>
						<div>Channels</div>
						<div class="hot">&lt;/&gt; Developer Mode</div>
						<div>Keyboard shortcuts</div>
						<div class="gry">⚙ Your name</div>
					</div>
					<div class="gry">Where should we start?</div>
				</div>
			{:else if draw.scene === 'gemini-apps'}
				<div class="modal">
					<b>Choose an app</b>
					<div class="box gry mt">Search apps</div>
					<p class="gry">No custom MCP servers yet.</p>
					<div class="right">
						<span class="btn lt">Cancel</span>
						<span class="btn lt hot">＋ Create new</span>
					</div>
				</div>
			{:else if draw.scene === 'gemini-add-form'}
				<div class="modal">
					<b>Connect to an MCP server</b>
					{@render field('MCP Server URL', BUILDOS_MCP_URL, true)}
					<div class="gry small mt">Additional settings · Show more</div>
					<div class="right mt">
						<span class="btn lt">Cancel</span> <span class="btn">Next</span>
					</div>
				</div>
			{:else if draw.scene === 'mcp-add'}
				<span class="hd">MCP servers</span>
				<div class="box row mt">
					<span class="gry">github</span><span class="ok">on</span>
				</div>
				<div class="mt"><span class="btn lt hot">＋ Add new MCP server</span></div>
			{:else if draw.scene === 'mcp-add-form'}
				<div class="modal">
					<b>Add MCP server</b>
					{@render field('Name', 'buildos')}
					{@render field('Type', 'HTTP ▾')}
					{@render field('URL', BUILDOS_MCP_URL, true)}
				</div>
			{:else if draw.scene === 'bos-profile'}
				<div class="row mb">
					<span class="logo">Build<b>OS</b></span><span class="gry small"
						>History · Knowledge · <span class="hot pad">Your name ▾</span></span
					>
				</div>
				<div class="bosrow">
					<div class="side">
						<div>Account</div>
						<div>Brief settings</div>
						<div class="gry small">Connections</div>
						<div class="hot cur">People &amp; agents</div>
						<div>Calendar</div>
						<div>Email</div>
					</div>
					<div class="gry">Find someone…</div>
				</div>
			{:else if draw.scene === 'bos-agents'}
				<div class="row wrap">
					<span
						><b>Agents</b><br /><span class="gry small"
							>Connect an app or generate a key</span
						></span
					>
					<span
						><span class="btn dk">Refresh</span>
						<span class="btn dk hot">Generate a key</span>
						<span class="btn or">Connect an agent</span></span
					>
				</div>
				<div class="box mt">
					<b>Connected agents</b>
					<div class="gry mt">Claude Code · Read &amp; write · Last used 3h ago</div>
				</div>
			{:else if draw.scene === 'bos-key-form'}
				<div class="modal dkm">
					<b>Generate a BuildOS key</b>
					{@render field('Client profile', 'Claude Code ▾')}
					{@render field('Installation name', 'Claude Code on my laptop')}
					<div class="opt sel dsel">
						<span class="rad"></span>Author docs + tasks (recommended)
					</div>
					<div class="right mt"><span class="btn or hot">Generate key</span></div>
				</div>
			{:else if draw.scene === 'bos-key-ready'}
				<div class="modal dkm">
					<b>✓ Your new key is ready</b>
					<div class="warnline">Copy it now. This secret is shown only once.</div>
					<div class="row box mt mono">
						<span>bos_7Hq2…</span><span class="btn or hot">Copy</span>
					</div>
				</div>
			{/if}
		{/snippet}
		{@render browser(
			draw.url,
			sceneBody,
			draw.scene.endsWith('-form') ||
				draw.scene === 'chatgpt-warning' ||
				draw.scene === 'gemini-apps'
				? draw.scene.startsWith('bos')
					? 'bdk'
					: 'dim'
				: draw.scene.startsWith('bos')
					? 'bdk'
					: ''
		)}
	{/if}
</div>

<style>
	.drawn {
		font-size: 13px;
		line-height: 1.35;
		text-align: left;
	}
	.win {
		overflow: hidden;
		border: 1px solid rgb(0 0 0 / 0.12);
		border-radius: 12px;
		background: #fff;
		color: #222;
		box-shadow: 0 10px 30px rgb(0 0 0 / 0.14);
	}
	.bar {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 8px 10px;
		background: #ecebe8;
	}
	.bar i {
		width: 10px;
		height: 10px;
		border-radius: 50%;
		background: #cfccc6;
	}
	.url {
		flex: 1;
		min-width: 0;
		margin-left: 8px;
		padding: 3px 10px;
		overflow: hidden;
		border-radius: 6px;
		background: #fff;
		color: #555;
		font-size: 12px;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.pg {
		position: relative;
		min-height: 250px;
		padding: 16px;
	}
	.dim {
		background: #d9d8d4;
	}
	.bos {
		background: #faf9f7;
		color: #17171a;
	}
	.bdk {
		background: #232220;
		color: #ece9e4;
	}
	.bdk .gry {
		color: #a29d95;
	}
	.bdk .box {
		border-color: #3a3835;
	}
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}
	.wrap {
		flex-wrap: wrap;
	}
	.hd {
		font-size: 16px;
		font-weight: 700;
	}
	.gry {
		color: #777;
	}
	.small {
		font-size: 12px;
	}
	.mt {
		margin-top: 10px;
	}
	.mb {
		margin-bottom: 12px;
	}
	.right {
		text-align: right;
	}
	.box {
		padding: 8px 10px;
		border: 1px solid #ddd;
		border-radius: 8px;
	}
	.grid3 {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 8px;
		margin-top: 12px;
	}
	.tile {
		height: 54px;
		border-radius: 8px;
		background: #f3f2ef;
	}
	.btn {
		display: inline-block;
		padding: 6px 12px;
		border-radius: 8px;
		background: #222;
		color: #fff;
		font-weight: 600;
		white-space: nowrap;
	}
	.btn.lt {
		background: #f1f0ed;
		color: #222;
	}
	.btn.or {
		background: #e8844a;
		color: #fff;
	}
	.btn.dk {
		background: #3a3835;
		color: #ece9e4;
	}
	.menu {
		position: absolute;
		top: 50px;
		right: 16px;
		width: 210px;
		padding: 6px;
		border-radius: 10px;
		background: #fff;
		color: #222;
		box-shadow: 0 8px 28px rgb(0 0 0 / 0.2);
	}
	.menu.up {
		top: auto;
		right: auto;
		bottom: 64px;
		left: 16px;
	}
	.menu > div {
		padding: 7px 9px;
		border-radius: 6px;
	}
	.modal {
		max-width: 340px;
		margin: 10px auto 0;
		padding: 14px;
		border-radius: 12px;
		background: #fff;
		box-shadow: 0 10px 30px rgb(0 0 0 / 0.2);
	}
	.modal p {
		margin: 6px 0 10px;
	}
	.dkm {
		max-width: none;
		margin: 0;
		background: #2b2a28;
		color: #ece9e4;
		box-shadow: none;
	}
	.dkm .fld > div {
		border-color: #4a4845;
	}
	.fld {
		margin-top: 8px;
	}
	.fld > span {
		display: block;
		margin-bottom: 2px;
		color: #888;
		font-size: 11px;
	}
	.fld > div {
		padding: 6px 8px;
		overflow-wrap: anywhere;
		border: 1px solid #ccc;
		border-radius: 6px;
	}
	.logo {
		font-weight: 800;
		letter-spacing: -0.02em;
	}
	.logo b {
		color: #e8844a;
	}
	.ask {
		margin-top: 10px;
		font-weight: 700;
	}
	.opt {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-top: 6px;
		padding: 7px 9px;
		border: 1px solid #ddd;
		border-radius: 8px;
	}
	.opt.sel {
		border-color: #b8571a;
		background: #fbf1ea;
	}
	.opt.dsel {
		border-color: #e8844a;
		background: #3a2a20;
	}
	.tick {
		display: grid;
		flex: none;
		place-items: center;
		width: 14px;
		height: 14px;
		border-radius: 3px;
		background: #222;
		color: #fff;
		font-size: 10px;
	}
	.rad {
		flex: none;
		width: 12px;
		height: 12px;
		border: 2px solid #999;
		border-radius: 50%;
	}
	.sel .rad {
		border-color: #b8571a;
		background: radial-gradient(#b8571a 40%, transparent 45%);
	}
	.ok,
	.chip {
		display: inline-block;
		padding: 3px 8px;
		border-radius: 999px;
		background: #e5f4ec;
		color: #1f7a4d;
		font-size: 12px;
		font-weight: 600;
	}
	.sw {
		position: relative;
		display: inline-block;
		width: 28px;
		height: 16px;
		border-radius: 9px;
		background: #b8571a;
	}
	.sw::after {
		position: absolute;
		top: 2px;
		right: 2px;
		width: 12px;
		height: 12px;
		border-radius: 50%;
		background: #fff;
		content: '';
	}
	.sw.off {
		background: #ccc;
	}
	.sw.off::after {
		right: auto;
		left: 2px;
	}
	.hello {
		margin-top: 50px;
		font-size: 18px;
		text-align: center;
	}
	.composer {
		margin-top: 40px;
	}
	.composer.low {
		margin-top: 150px;
	}
	.gem {
		display: flex;
		gap: 12px;
		min-height: 220px;
	}
	.gside {
		display: flex;
		width: 32%;
		flex-direction: column;
		justify-content: flex-end;
		padding: 8px;
		border-radius: 8px;
		background: #f3f2ef;
	}
	.gside > div {
		padding: 6px;
	}
	.bosrow {
		display: flex;
		gap: 12px;
	}
	.side {
		display: grid;
		width: 44%;
		gap: 2px;
		padding: 8px;
		border-radius: 10px;
		background: #2b2a28;
	}
	.side > div {
		padding: 6px 8px;
		border-radius: 6px;
		color: #c9c4bc;
	}
	.side .cur {
		background: #3a3835;
		color: #fff;
	}
	.pad {
		padding: 2px 6px;
		color: #ece9e4;
	}
	.warnline {
		margin-top: 4px;
		color: #f0b46a;
		font-size: 12px;
	}
	.mono {
		font-family: ui-monospace, Menlo, monospace;
	}
	.spot {
		display: grid;
		align-content: center;
		place-items: center;
		gap: 10px;
	}
	.search {
		width: 80%;
		background: #fff;
		font-size: 16px;
	}
	.term {
		overflow: hidden;
		border-radius: 12px;
		background: #18181b;
		color: #e4e4e7;
		font:
			12.5px/1.6 ui-monospace,
			Menlo,
			monospace;
		box-shadow: 0 10px 30px rgb(0 0 0 / 0.2);
	}
	.term .bar {
		background: #27272a;
	}
	.term .bar i {
		background: #52525b;
	}
	.term .pg {
		min-height: 220px;
		padding: 14px;
	}
	.tl {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.tl.dim {
		color: #a1a1aa;
	}
	.tl.ok {
		color: #86efac;
	}
	.tl.warn {
		color: #fcd34d;
	}
	.hot {
		position: relative;
		border-radius: 8px;
		box-shadow: 0 0 0 3px #f08a45;
		animation: ring 1.6s ease-out infinite;
	}
	@keyframes ring {
		from {
			box-shadow:
				0 0 0 3px #f08a45,
				0 0 0 3px rgb(240 138 69 / 0.4);
		}
		to {
			box-shadow:
				0 0 0 3px #f08a45,
				0 0 0 14px rgb(240 138 69 / 0);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.hot {
			animation: none;
		}
	}
</style>
