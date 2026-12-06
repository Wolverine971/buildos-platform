<!-- apps/web/src/routes/design-system/home-shots/claude-web/+page.svelte -->
<!-- Screenshot harness for the homepage: a Claude chat on the web (claude.ai) asking BuildOS what
     is going on in [your project] through the BuildOS connector, then moving one task. An HTML
     recreation of claude.ai's chat look (we can't screenshot a live session for this). Tool names
     are the real BuildOS MCP names (get_onto_project_status, update_onto_task). Captured at 620px
     wide to static/home/claude-web.webp and at phone width to claude-web-phone.webp. Light only,
     like claude.ai's default theme. No network, no database: the connector icon is the local
     /brain-bolt-80.png that BuildOS already serves as its connector icon. -->
<script lang="ts">
	import { CLAUDE_PATH } from '$lib/components/agent-setup/connect/brand-icons';
</script>

<svelte:head><meta name="robots" content="noindex" /></svelte:head>

{#snippet spark(size: number)}
	<svg class="spark" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
		<path d={CLAUDE_PATH} fill="currentColor" />
	</svg>
{/snippet}

{#snippet chevron(open: boolean)}
	<svg class="chev" class:open width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="m6 9 6 6 6-6"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
		/>
	</svg>
{/snippet}

{#snippet actions()}
	<div class="actions" aria-hidden="true">
		<!-- copy -->
		<svg width="16" height="16" viewBox="0 0 24 24"
			><rect x="9" y="9" width="12" height="12" rx="2" /><path
				d="M5 15V5a2 2 0 0 1 2-2h10"
			/></svg
		>
		<!-- thumbs up -->
		<svg width="16" height="16" viewBox="0 0 24 24"
			><path
				d="M7 10v11H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h3Zm0 0 4-7a2 2 0 0 1 3 1.7V9h5.3a2 2 0 0 1 2 2.4l-1.6 8A2 2 0 0 1 17.7 21H7"
			/></svg
		>
		<!-- thumbs down -->
		<svg width="16" height="16" viewBox="0 0 24 24"
			><path
				d="M17 14V3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-3Zm0 0-4 7a2 2 0 0 1-3-1.7V15H4.7a2 2 0 0 1-2-2.4l1.6-8A2 2 0 0 1 6.3 3H17"
			/></svg
		>
		<!-- retry -->
		<span class="retry">
			<svg width="16" height="16" viewBox="0 0 24 24"
				><path
					d="M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.5 6.2L3 16M3 21v-5h5"
				/></svg
			>
			Retry
		</span>
	</div>
{/snippet}

<div class="shot-page">
	<div data-shot="claude-web" class="app">
		<!-- Collapsed sidebar rail, as claude.ai shows it with the sidebar closed. -->
		<nav class="rail" aria-hidden="true">
			<svg class="rail-icon" width="20" height="20" viewBox="0 0 24 24"
				><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16" /></svg
			>
			<span class="rail-new">
				<svg width="16" height="16" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>
			</span>
			<svg class="rail-icon" width="20" height="20" viewBox="0 0 24 24"
				><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg
			>
			<svg class="rail-icon" width="20" height="20" viewBox="0 0 24 24"
				><path
					d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
				/></svg
			>
			<span class="rail-spacer"></span>
			<span class="avatar">Y</span>
		</nav>

		<div class="main">
			<header class="top">
				<span class="phone-menu" aria-hidden="true">
					<svg width="20" height="20" viewBox="0 0 24 24"
						><path d="M4 7h16M4 12h16M4 17h10" /></svg
					>
				</span>
				<span class="chat-title"
					>What's going on in [your project] {@render chevron(false)}</span
				>
				<span class="share">Share</span>
			</header>

			<div class="thread">
				<div class="user-row">
					<p class="user-bubble">What's going on in [your project]?</p>
				</div>

				<div class="reply">
					<div class="tool open">
						<div class="tool-head">
							<img src="/brain-bolt-80.png" alt="" width="16" height="16" />
							<span>BuildOS: get_onto_project_status</span>
							{@render chevron(true)}
						</div>
						<div class="tool-body">
							<p class="tool-label">Request</p>
							<pre>{`{ "query": "[your project]" }`}</pre>
							<p class="tool-label">Response</p>
							<pre>14 open tasks, 3 changed since yesterday</pre>
						</div>
					</div>

					<p>Three things moved since yesterday:</p>
					<ul>
						<li><b>Maya</b> took the venue. It's hers now, due Friday.</li>
						<li><b>Jordan's Codex</b> shipped the pricing page and marked it done.</li>
						<li><b>Your Claude Code</b> drafted the launch email for you to review.</li>
					</ul>
					<p>Still open: nobody has picked a launch date.</p>
					{@render actions()}
				</div>

				<div class="user-row">
					<p class="user-bubble">Push the email review to Friday.</p>
				</div>

				<div class="reply">
					<div class="tool">
						<div class="tool-head">
							<img src="/brain-bolt-80.png" alt="" width="16" height="16" />
							<span>BuildOS: update_onto_task</span>
							{@render chevron(false)}
						</div>
					</div>
					<p>
						Moved <b>Review the launch email</b> to Friday. Maya and Jordan will see the
						new date in [your project].
					</p>
					<div class="reply-foot">
						{@render spark(24)}
					</div>
				</div>
			</div>

			<div class="composer-wrap">
				<div class="composer">
					<p class="placeholder">Reply to Claude...</p>
					<div class="composer-row" aria-hidden="true">
						<span class="c-btn">
							<svg width="16" height="16" viewBox="0 0 24 24"
								><path d="M12 5v14M5 12h14" /></svg
							>
						</span>
						<span class="c-btn">
							<svg width="16" height="16" viewBox="0 0 24 24"
								><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" /><circle
									cx="16"
									cy="6"
									r="2"
								/><circle cx="10" cy="12" r="2" /><circle
									cx="18"
									cy="18"
									r="2"
								/></svg
							>
						</span>
						<span class="c-spacer"></span>
						<span class="send">
							<svg width="16" height="16" viewBox="0 0 24 24"
								><path d="M12 19V5M5 12l7-7 7 7" /></svg
							>
						</span>
					</div>
				</div>
				<p class="disclaimer">Claude can make mistakes. Please double-check responses.</p>
			</div>
		</div>
	</div>
</div>

<style>
	.shot-page {
		min-height: 100vh;
		padding: 2rem;
		background: #e9e7e3;
	}
	.app {
		--bg: #faf9f5;
		--rail: #f5f4ee;
		--text: #141413;
		--muted: #73726c;
		--line: #e5e2d8;
		--bubble: #f0eee6;
		--orange: #d97757;
		width: 620px;
		max-width: 100%;
		display: flex;
		overflow: hidden;
		border-radius: 12px;
		border: 1px solid #dcd9ce;
		background: var(--bg);
		color: var(--text);
		font-family:
			-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, 'Helvetica Neue', Arial,
			sans-serif;
		font-size: 15px;
		line-height: 1.5;
		box-shadow: 0 18px 40px -18px rgb(0 0 0 / 0.35);
	}
	svg {
		flex: none;
	}
	.rail svg,
	.top svg,
	.actions svg,
	.composer svg {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.7;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	p {
		margin: 0;
	}

	/* Rail */
	.rail {
		width: 48px;
		flex: none;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 14px;
		padding: 14px 0 12px;
		background: var(--rail);
		border-right: 1px solid var(--line);
		color: #5e5d59;
	}
	.rail-new {
		display: grid;
		place-items: center;
		width: 28px;
		height: 28px;
		border-radius: 50%;
		background: var(--orange);
		color: #fff;
	}
	.rail-spacer {
		flex: 1;
	}
	.avatar {
		display: grid;
		place-items: center;
		width: 28px;
		height: 28px;
		border-radius: 50%;
		background: #3d3d3a;
		color: #fff;
		font-size: 12px;
		font-weight: 600;
	}

	/* Main column */
	.main {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.top {
		display: flex;
		align-items: center;
		gap: 10px;
		height: 48px;
		padding: 0 14px 0 20px;
		color: #3d3d3a;
		font-size: 14px;
	}
	.phone-menu {
		display: none;
	}
	.chat-title {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex: 1;
		min-width: 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.share {
		padding: 4px 12px;
		border: 1px solid var(--line);
		border-radius: 8px;
		background: #fff;
		font-size: 13px;
		font-weight: 500;
	}
	.chev {
		color: var(--muted);
		transition: none;
	}
	.chev.open {
		transform: rotate(180deg);
	}

	.thread {
		display: flex;
		flex-direction: column;
		gap: 22px;
		padding: 10px 28px 18px;
	}
	.user-row {
		display: flex;
		justify-content: flex-end;
	}
	.user-bubble {
		max-width: 82%;
		padding: 10px 16px;
		border-radius: 16px;
		background: var(--bubble);
		font-size: 15px;
	}
	.reply {
		display: flex;
		flex-direction: column;
		gap: 12px;
		font-family: ui-serif, Georgia, 'Times New Roman', serif;
		font-size: 16px;
		line-height: 1.6;
	}
	.reply ul {
		margin: -4px 0 0;
		padding-left: 1.35em;
		list-style: disc;
	}
	.reply li + li {
		margin-top: 4px;
	}
	.reply li::marker {
		color: var(--muted);
	}
	.reply b {
		font-weight: 600;
	}

	/* Connector tool use: a collapsed row that opens to show the request and response. */
	.tool {
		align-self: flex-start;
		max-width: 100%;
		border: 1px solid var(--line);
		border-radius: 10px;
		background: #fff;
		font-family:
			-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, 'Helvetica Neue', Arial,
			sans-serif;
		font-size: 13.5px;
		line-height: 1.4;
		color: #3d3d3a;
	}
	.tool.open {
		align-self: stretch;
	}
	.tool-head {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 7px 12px;
	}
	.tool-head img {
		border-radius: 4px;
	}
	.tool-head span {
		flex: 1;
	}
	.tool-body {
		padding: 2px 12px 12px;
		border-top: 1px solid var(--line);
	}
	.tool-label {
		margin-top: 10px;
		margin-bottom: 4px;
		font-size: 12px;
		color: var(--muted);
	}
	pre {
		margin: 0;
		padding: 8px 10px;
		border-radius: 6px;
		background: var(--bg);
		font-family: 'SF Mono', Menlo, Monaco, Consolas, ui-monospace, monospace;
		font-size: 12.5px;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}

	.actions {
		display: flex;
		align-items: center;
		gap: 14px;
		margin-top: -2px;
		color: var(--muted);
		font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
		font-size: 13px;
	}
	.retry {
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}
	.reply-foot {
		color: var(--orange);
	}

	/* Composer */
	.composer-wrap {
		padding: 0 20px 10px;
	}
	.composer {
		padding: 14px 14px 10px 16px;
		border: 1px solid #dedbd0;
		border-radius: 18px;
		background: #fff;
		box-shadow: 0 4px 18px -6px rgb(0 0 0 / 0.08);
	}
	.placeholder {
		color: #8f8d86;
		font-size: 15px;
	}
	.composer-row {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-top: 14px;
		color: #5e5d59;
	}
	.c-btn {
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		border: 1px solid var(--line);
		border-radius: 8px;
	}
	.c-spacer {
		flex: 1;
	}
	.send {
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		border-radius: 8px;
		background: #eba58c;
		color: #fff;
	}
	.disclaimer {
		margin-top: 8px;
		text-align: center;
		font-size: 11.5px;
		color: var(--muted);
	}

	/* Phone capture: the chat fills a phone-width window, no rail, a menu button in the top bar. */
	@media (max-width: 640px) {
		.shot-page {
			padding: 0;
		}
		.app {
			border: 0;
			border-radius: 0;
			box-shadow: none;
		}
		.rail {
			display: none;
		}
		.phone-menu {
			display: grid;
		}
		.top {
			padding: 0 12px;
		}
		.chat-title {
			justify-content: center;
		}
		.thread {
			gap: 18px;
			padding: 6px 16px 16px;
		}
		.share {
			display: none;
		}
		.user-bubble {
			max-width: 88%;
		}
		.composer-wrap {
			padding: 0 10px 10px;
		}
	}
</style>
