<!-- apps/web/src/routes/design-system/home-shots/claude-code/+page.svelte -->
<!-- Screenshot harness for the homepage: a Claude Code session in a terminal asking BuildOS what
     is going on in [your project] through the BuildOS connector. An HTML recreation of Claude
     Code's terminal look (we can't screenshot a live session for this). Tool arguments use the
     real BuildOS MCP names (project_id, title, due_at). Captured at 620px wide to
     static/home/claude-code-terminal.webp and at phone width to claude-code-terminal-phone.webp.
     Dark in both themes, like a terminal. -->
<svelte:head><meta name="robots" content="noindex" /></svelte:head>

<div class="shot-page">
	<div data-shot="claude-code" class="term">
		<div class="bar">
			<span class="lights" aria-hidden="true"><i></i><i></i><i></i></span>
			<span class="title">my-project: claude</span>
		</div>
		<div class="screen">
			<div class="welcome">
				<p><span class="orange">✻</span> Welcome to <b>Claude Code</b>!</p>
				<p class="dim indent">/help for help, /status for your current setup</p>
				<p class="dim indent">cwd: ~/my-project</p>
			</div>

			<p class="user"><span class="dim">&gt;</span> what's going on in [your project]?</p>

			<p class="row">
				<span class="dot">⏺</span><span>I'll check BuildOS for the latest on it.</span>
			</p>

			<p class="row">
				<span class="dot ok">⏺</span><span
					><b>buildos - get_onto_project_status</b> <span class="dim">(MCP)</span>(query:
					"[your project]")</span
				>
			</p>
			<p class="result">
				<span class="dim">⎿</span><span
					>[your project]: 14 tasks, 3 changed since yesterday</span
				>
			</p>
			<p class="result more">
				<span></span><span class="dim">… +36 lines (ctrl+o to expand)</span>
			</p>

			<p class="row">
				<span class="dot">⏺</span><span>Three things moved since yesterday:</span>
			</p>
			<ul class="answer">
				<li><span><b>Venue</b>: Maya took it. Due Friday.</span></li>
				<li>
					<span
						><b>Launch email</b>: drafted in your Claude Code session, waiting for your
						review.</span
					>
				</li>
				<li>
					<span><b>Pricing page</b>: Jordan's Codex shipped it and marked it done.</span>
				</li>
			</ul>
			<p class="indent">Still open: nobody has picked a launch date.</p>

			<p class="user next">
				<span class="dim">&gt;</span> add a task to [your project]: book the launch photographer,
				due next Friday
			</p>

			<p class="row">
				<span class="dot ok">⏺</span><span
					><b>buildos - create_onto_task</b> <span class="dim">(MCP)</span>(project_id:
					"8d1f2c07-…", title: "Book the launch photographer", due_at: "2026-12-11")</span
				>
			</p>
			<p class="result">
				<span class="dim">⎿</span><span
					>Created task "Book the launch photographer" in [your project]</span
				>
			</p>

			<p class="row">
				<span class="dot">⏺</span><span
					>Added to [your project], due next Friday (Dec 11). Maya and Jordan will see it.</span
				>
			</p>

			<div class="prompt">
				<span class="dim">&gt;</span> <span class="cursor"></span>
			</div>
			<p class="hint dim">? for shortcuts</p>
		</div>
	</div>
</div>

<style>
	.shot-page {
		min-height: 100vh;
		padding: 2rem;
		background: #e9e7e3;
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
	}
	.term {
		--bg: #1a1a1a;
		--fg: #e8e6e3;
		--dim: #8a8783;
		--orange: #d97757;
		--green: #4eba65;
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
		font-size: 14.5px;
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
		background: #2a2a2a;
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
		flex: 1;
		display: flex;
		flex-direction: column;
		padding: 14px 16px 12px;
		min-height: 0;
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
	.orange {
		color: var(--orange);
	}
	.indent {
		padding-left: 2ch;
	}
	.welcome {
		padding: 6px 12px 8px;
		border: 1px solid var(--orange);
		border-radius: 8px;
		margin-bottom: 18px;
	}
	.welcome .indent {
		padding-left: 2ch;
	}
	.welcome p:first-child {
		margin-bottom: 8px;
	}
	.user {
		margin-bottom: 14px;
		color: #b8b5b0;
	}
	.user.next {
		margin-top: 18px;
	}
	.row {
		display: grid;
		grid-template-columns: 2ch 1fr;
		margin-top: 14px;
	}
	.user + .row {
		margin-top: 0;
	}
	.dot {
		color: var(--fg);
	}
	.dot.ok {
		color: var(--green);
	}
	.result {
		display: grid;
		grid-template-columns: 2ch 3ch 1fr;
	}
	.result::before {
		content: '';
	}
	.result.more {
		grid-template-columns: 5ch 1fr;
	}
	.result.more::before {
		display: none;
	}
	.answer {
		margin: 6px 0 8px;
		padding-left: 2ch;
		list-style: none;
	}
	.answer li {
		display: grid;
		grid-template-columns: 2ch 1fr;
	}
	.answer li::before {
		content: '-';
	}
	.answer li + li {
		margin-top: 2px;
	}
	.prompt {
		margin-top: 22px;
		padding: 6px 10px;
		border: 1px solid #555;
		border-radius: 8px;
	}
	.cursor {
		display: inline-block;
		width: 1ch;
		height: 1.15em;
		vertical-align: text-bottom;
		background: var(--fg);
	}
	.hint {
		padding: 4px 10px 0;
		font-size: 12.5px;
	}
</style>
