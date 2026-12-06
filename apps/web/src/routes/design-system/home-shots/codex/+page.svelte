<!-- apps/web/src/routes/design-system/home-shots/codex/+page.svelte -->
<!-- Screenshot harness for the homepage: an OpenAI Codex CLI session in a terminal asking BuildOS
     what changed in [your project] through the BuildOS MCP server, then marking one task done. An
     HTML recreation of the Codex CLI look (we can't screenshot a live session for this). Tool names
     and arguments are the real BuildOS MCP ones (get_onto_project_status with query,
     update_onto_task with task_id and state_key). Captured at 620px wide to
     static/home/codex-terminal.webp and at phone width to codex-terminal-phone.webp. Dark in both
     themes, like a terminal. -->
<svelte:head><meta name="robots" content="noindex" /></svelte:head>

<div class="shot-page">
	<div data-shot="codex" class="term">
		<div class="bar">
			<span class="lights" aria-hidden="true"><i></i><i></i><i></i></span>
			<span class="title">my-project: codex</span>
		</div>
		<div class="screen">
			<div class="header-box">
				<p><span class="dim">&gt;_</span> <b>OpenAI Codex</b></p>
				<p class="gap"><span class="dim">directory:</span> ~/my-project</p>
			</div>

			<p class="user">
				<span class="caret">›</span><span
					>what changed in [your project] since yesterday?</span
				>
			</p>

			<p class="row">
				<span class="ok">•</span><span
					><b>Called</b>
					<span class="call">buildos.get_onto_project_status</span><wbr /><span
						class="dim args">({`{"query":"[your project]"}`})</span
					></span
				>
			</p>
			<p class="result">
				<span class="dim">└</span><span class="dim"
					>[your project]: 14 open tasks, 3 changed since yesterday</span
				>
			</p>

			<p class="worked"><span>─ Worked for 6s </span></p>

			<p class="row"><span>•</span><span>Three changes since yesterday:</span></p>
			<ul class="answer">
				<li>
					<span><b>Pricing page</b>: Jordan's Codex shipped it. Task still open.</span>
				</li>
				<li><span><b>Venue</b>: Maya took it, due Friday.</span></li>
				<li>
					<span><b>Launch email</b>: your Claude drafted it, waiting on review.</span>
				</li>
			</ul>

			<p class="user next">
				<span class="caret">›</span><span>mark the pricing page task done</span>
			</p>

			<p class="row">
				<span class="ok">•</span><span
					><b>Called</b>
					<span class="call">buildos.update_onto_task</span><wbr /><span class="dim args"
						>({`{"task_id":"5b07e1d3-…","state_key":"done"}`})</span
					></span
				>
			</p>
			<p class="result">
				<span class="dim">└</span><span class="dim"
					>Updated task "Ship the pricing page" (done)</span
				>
			</p>

			<p class="row">
				<span>•</span><span
					>Marked "Ship the pricing page" done. Maya and Jordan will see it.</span
				>
			</p>

			<div class="prompt">
				<span class="caret">›</span><span class="cursor"></span>
			</div>
			<p class="hint dim">
				<span>⏎ send &nbsp; ⌃J newline &nbsp; ⌃T transcript &nbsp; ⌃C quit</span>
				<span class="ctx">96% context left</span>
			</p>
		</div>
	</div>
</div>

<style>
	.shot-page {
		min-height: 100vh;
		padding: 2rem;
		background: #e9e7e3;
	}
	.term {
		--bg: #0f0f10;
		--fg: #e6e6e6;
		--dim: #8b8b8b;
		--green: #3fb950;
		--cyan: #58c4dc;
		--user-bg: #232326;
		width: 620px;
		max-width: 100%;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		border-radius: 12px;
		border: 1px solid #3a3a3a;
		background: var(--bg);
		color: var(--fg);
		font-family: 'SF Mono', Menlo, Monaco, 'Cascadia Mono', Consolas, ui-monospace, monospace;
		font-size: 14px;
		line-height: 1.5;
		box-shadow: 0 18px 40px -18px rgb(0 0 0 / 0.55);
	}
	.bar {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		height: 34px;
		flex: none;
		background: #262628;
		border-bottom: 1px solid #111;
		font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
		font-size: 12.5px;
		font-weight: 600;
		color: #a9a6a2;
	}
	.lights {
		position: absolute;
		left: 12px;
		display: flex;
		gap: 8px;
	}
	.lights i {
		width: 12px;
		height: 12px;
		border-radius: 50%;
		background: #ff5f57;
	}
	.lights i:nth-child(2) {
		background: #febc2e;
	}
	.lights i:nth-child(3) {
		background: #28c840;
	}
	.screen {
		display: flex;
		flex-direction: column;
		padding: 14px 16px 12px;
	}
	p {
		margin: 0;
	}
	b {
		font-weight: 700;
	}
	.dim {
		color: var(--dim);
	}
	.header-box {
		align-self: flex-start;
		min-width: 40ch;
		max-width: 100%;
		padding: 4px 2ch 6px;
		border: 1px solid #5a5a5a;
		border-radius: 6px;
		margin-bottom: 18px;
	}
	.header-box .gap {
		margin-top: 12px;
	}
	.user {
		display: grid;
		grid-template-columns: 2ch 1fr;
		margin: 0 -16px 14px;
		padding: 6px 16px;
		background: var(--user-bg);
	}
	.user.next {
		margin-top: 18px;
	}
	.caret {
		color: var(--fg);
		font-weight: 700;
	}
	.row {
		display: grid;
		grid-template-columns: 2ch 1fr;
		margin-top: 12px;
	}
	.user + .row {
		margin-top: 0;
	}
	.ok {
		color: var(--green);
	}
	.call {
		color: var(--cyan);
	}
	.result {
		display: grid;
		grid-template-columns: 2ch 3ch 1fr;
	}
	.result::before {
		content: '';
	}
	.worked {
		display: flex;
		align-items: center;
		margin-top: 14px;
		color: var(--dim);
		white-space: nowrap;
	}
	.worked::after {
		content: '';
		flex: 1;
		border-top: 1px solid #3c3c3c;
	}
	.answer {
		margin: 4px 0 0;
		padding-left: 2ch;
		list-style: none;
	}
	.answer li {
		display: grid;
		grid-template-columns: 2ch 1fr;
	}
	.answer li::before {
		content: '-';
		color: var(--dim);
	}
	.answer li + li {
		margin-top: 2px;
	}
	.prompt {
		display: grid;
		grid-template-columns: 2ch 1fr;
		align-items: center;
		margin: 22px -16px 0;
		padding: 8px 16px;
		background: var(--user-bg);
	}
	.cursor {
		display: inline-block;
		width: 1ch;
		height: 1.15em;
		background: var(--fg);
	}
	.hint {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 2px 12px;
		padding: 6px 2ch 0;
		font-size: 12px;
	}

	/* Phone capture: the terminal fills a phone-width window and its lines wrap. */
	@media (max-width: 640px) {
		.shot-page {
			padding: 0;
		}
		.term {
			border-radius: 0;
			font-size: 13px;
		}
		.header-box {
			min-width: 0;
			align-self: stretch;
		}
		.args {
			word-break: break-all;
		}
	}
</style>
