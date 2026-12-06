<!-- apps/web/src/routes/design-system/home-shots/chatgpt-web/+page.svelte -->
<!-- Screenshot harness for the homepage: a ChatGPT chat on the web (chatgpt.com) asking BuildOS
     what is going on in [your project] through the BuildOS app, then handing one task to Maya. An
     HTML recreation of chatgpt.com's chat look (we can't screenshot a live session for this). Tool
     names and arguments are the real BuildOS MCP ones (get_onto_project_status, update_onto_task
     with task_id and assignee_handles). Captured at 620px wide to static/home/chatgpt-web.webp and
     at phone width to chatgpt-web-phone.webp. Light only. No network, no database: the app icon
     is the local /brain-bolt-80.png that BuildOS already serves as its connector icon. -->
<script lang="ts">
	import { OPENAI_PATH } from '$lib/components/agent-setup/connect/brand-icons';
</script>

<svelte:head><meta name="robots" content="noindex" /></svelte:head>

{#snippet chevron(dir: 'down' | 'right')}
	<svg class="chev {dir}" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
		<path d="m6 9 6 6 6-6" />
	</svg>
{/snippet}

{#snippet actions()}
	<div class="actions" aria-hidden="true">
		<!-- copy -->
		<svg width="18" height="18" viewBox="0 0 24 24"
			><rect x="9" y="9" width="12" height="12" rx="2" /><path
				d="M5 15V5a2 2 0 0 1 2-2h10"
			/></svg
		>
		<!-- thumbs up -->
		<svg width="18" height="18" viewBox="0 0 24 24"
			><path
				d="M7 10v11H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h3Zm0 0 4-7a2 2 0 0 1 3 1.7V9h5.3a2 2 0 0 1 2 2.4l-1.6 8A2 2 0 0 1 17.7 21H7"
			/></svg
		>
		<!-- thumbs down -->
		<svg width="18" height="18" viewBox="0 0 24 24"
			><path
				d="M17 14V3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-3Zm0 0-4 7a2 2 0 0 1-3-1.7V15H4.7a2 2 0 0 1-2-2.4l1.6-8A2 2 0 0 1 6.3 3H17"
			/></svg
		>
		<!-- share -->
		<svg width="18" height="18" viewBox="0 0 24 24"
			><path d="M12 15V3M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" /></svg
		>
		<!-- regenerate -->
		<svg width="18" height="18" viewBox="0 0 24 24"
			><path
				d="M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.5 6.2L3 16M3 21v-5h5"
			/></svg
		>
	</div>
{/snippet}

<div class="shot-page">
	<div data-shot="chatgpt-web" class="app">
		<!-- Collapsed sidebar rail, as chatgpt.com shows it with the sidebar closed. -->
		<nav class="rail" aria-hidden="true">
			<svg class="logo" width="22" height="22" viewBox="0 0 24 24"
				><path d={OPENAI_PATH} /></svg
			>
			<svg class="line-icon" width="20" height="20" viewBox="0 0 24 24"
				><path d="M12 20h9M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4Z" /></svg
			>
			<svg class="line-icon" width="20" height="20" viewBox="0 0 24 24"
				><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg
			>
			<svg class="line-icon" width="20" height="20" viewBox="0 0 24 24"
				><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect
					x="14"
					y="3"
					width="7"
					height="7"
					rx="1.5"
				/><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect
					x="14"
					y="14"
					width="7"
					height="7"
					rx="1.5"
				/></svg
			>
			<span class="rail-spacer"></span>
			<span class="avatar">Y</span>
		</nav>

		<div class="main">
			<header class="top">
				<span class="phone-menu" aria-hidden="true">
					<svg class="line-icon" width="20" height="20" viewBox="0 0 24 24"
						><path d="M4 8h16M4 16h10" /></svg
					>
				</span>
				<span class="model">ChatGPT {@render chevron('down')}</span>
				<span class="top-right" aria-hidden="true">
					<span class="share">
						<svg class="line-icon" width="16" height="16" viewBox="0 0 24 24"
							><path
								d="M12 15V3M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"
							/></svg
						>
						Share
					</span>
					<svg class="line-icon" width="18" height="18" viewBox="0 0 24 24"
						><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle
							cx="19"
							cy="12"
							r="1"
						/></svg
					>
				</span>
			</header>

			<div class="thread">
				<div class="user-row">
					<p class="user-bubble">
						catch me up on [your project]. what happened since yesterday?
					</p>
				</div>

				<div class="reply">
					<div class="called">
						<img src="/brain-bolt-80.png" alt="" width="18" height="18" />
						<span>Called BuildOS</span>
						{@render chevron('right')}
					</div>
					<p>Here's what changed in [your project] since yesterday:</p>
					<ul>
						<li><b>Maya</b> claimed the venue. She's on it, due Friday.</li>
						<li><b>Jordan's Codex</b> shipped the pricing page and closed the task.</li>
						<li>
							<b>Your Claude Code</b> drafted the launch email, ready for you to read.
						</li>
					</ul>
					<p>One thing has no owner yet: <b>Pick a launch date</b>.</p>
					{@render actions()}
				</div>

				<div class="user-row">
					<p class="user-bubble">give the launch date one to Maya</p>
				</div>

				<div class="reply">
					<div class="called open">
						<div class="called-head">
							<img src="/brain-bolt-80.png" alt="" width="18" height="18" />
							<span>Called BuildOS</span>
							{@render chevron('down')}
						</div>
						<div class="called-body">
							<p class="call-name">update_onto_task</p>
							<pre>{`{
  "task_id": "c41e9a20-…",
  "assignee_handles": ["@maya"]
}`}</pre>
						</div>
					</div>
					<p>
						Done. <b>Pick a launch date</b> is Maya's now. She and Jordan will see it in
						[your project].
					</p>
				</div>
			</div>

			<div class="composer-wrap">
				<div class="composer">
					<span class="c-plus" aria-hidden="true">
						<svg class="line-icon" width="20" height="20" viewBox="0 0 24 24"
							><path d="M12 5v14M5 12h14" /></svg
						>
					</span>
					<span class="placeholder">Ask anything</span>
					<span class="c-mic" aria-hidden="true">
						<svg class="line-icon" width="18" height="18" viewBox="0 0 24 24"
							><rect x="9" y="3" width="6" height="11" rx="3" /><path
								d="M5 11a7 7 0 0 0 14 0M12 18v3"
							/></svg
						>
					</span>
					<span class="c-voice" aria-hidden="true">
						<svg width="18" height="18" viewBox="0 0 24 24"
							><path
								d="M6 10v4M10 7v10M14 5v14M18 9v6"
								fill="none"
								stroke="currentColor"
								stroke-width="2.2"
								stroke-linecap="round"
							/></svg
						>
					</span>
				</div>
				<p class="disclaimer">ChatGPT can make mistakes. Check important info.</p>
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
		--text: #0d0d0d;
		--muted: #5d5d5d;
		--faint: #8f8f8f;
		--line: #e5e5e5;
		--bubble: #f4f4f4;
		width: 620px;
		max-width: 100%;
		display: flex;
		overflow: hidden;
		border-radius: 12px;
		border: 1px solid #d9d9d9;
		background: #fff;
		color: var(--text);
		font-family:
			-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, 'Helvetica Neue', Arial,
			sans-serif;
		font-size: 15.5px;
		line-height: 1.6;
		box-shadow: 0 18px 40px -18px rgb(0 0 0 / 0.35);
	}
	svg {
		flex: none;
	}
	.line-icon,
	.actions svg,
	.chev {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.8;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	p {
		margin: 0;
	}

	/* Rail */
	.rail {
		width: 52px;
		flex: none;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 18px;
		padding: 14px 0 12px;
		background: #f9f9f9;
		border-right: 1px solid #ededed;
		color: #5d5d5d;
	}
	.logo {
		fill: var(--text);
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
		background: #6b4fbb;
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
		height: 52px;
		padding: 0 14px 0 18px;
	}
	.phone-menu {
		display: none;
		color: #5d5d5d;
	}
	.model {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex: 1;
		font-size: 17px;
		font-weight: 500;
	}
	.model .chev {
		color: var(--faint);
	}
	.top-right {
		display: inline-flex;
		align-items: center;
		gap: 14px;
		color: #5d5d5d;
	}
	.share {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 5px 12px;
		border-radius: 999px;
		font-size: 14px;
		color: var(--text);
	}
	.chev.right {
		transform: rotate(-90deg);
	}

	.thread {
		display: flex;
		flex-direction: column;
		gap: 22px;
		padding: 8px 32px 20px;
	}
	.user-row {
		display: flex;
		justify-content: flex-end;
	}
	.user-bubble {
		max-width: 75%;
		padding: 9px 16px;
		border-radius: 18px;
		background: var(--bubble);
	}
	.reply {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.reply ul {
		margin: -2px 0 0;
		padding-left: 1.4em;
		list-style: disc;
	}
	.reply li + li {
		margin-top: 4px;
	}
	.reply b {
		font-weight: 600;
	}

	/* App call: a small muted row, opens to show the tool and its arguments. */
	.called,
	.called-head {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		align-self: flex-start;
		color: var(--muted);
		font-size: 14px;
	}
	.called img {
		border-radius: 5px;
	}
	.called.open {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 8px;
		align-self: stretch;
	}
	.called-body {
		margin-left: 8px;
		padding-left: 16px;
		border-left: 2px solid var(--line);
	}
	.call-name {
		margin-bottom: 4px;
		font-size: 13px;
		color: var(--muted);
		font-family: 'SF Mono', Menlo, Monaco, Consolas, ui-monospace, monospace;
	}
	pre {
		margin: 0;
		padding: 10px 12px;
		border-radius: 10px;
		background: #f9f9f9;
		color: #2d2d2d;
		font-family: 'SF Mono', Menlo, Monaco, Consolas, ui-monospace, monospace;
		font-size: 12.5px;
		line-height: 1.5;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}

	.actions {
		display: flex;
		gap: 12px;
		margin-top: 2px;
		color: var(--muted);
	}

	/* Composer */
	.composer-wrap {
		padding: 0 20px 10px;
	}
	.composer {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 10px 10px 10px 14px;
		border: 1px solid #e3e3e3;
		border-radius: 28px;
		background: #fff;
		box-shadow: 0 4px 16px -4px rgb(0 0 0 / 0.1);
	}
	.c-plus {
		display: grid;
		color: var(--text);
	}
	.placeholder {
		flex: 1;
		color: var(--faint);
		font-size: 16px;
	}
	.c-mic {
		display: grid;
		color: var(--text);
	}
	.c-voice {
		display: grid;
		place-items: center;
		width: 36px;
		height: 36px;
		border-radius: 50%;
		background: #0d0d0d;
		color: #fff;
	}
	.disclaimer {
		margin-top: 8px;
		text-align: center;
		font-size: 12px;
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
		.share {
			display: none;
		}
		.thread {
			padding: 6px 16px 16px;
		}
		.user-bubble {
			max-width: 85%;
		}
		.composer-wrap {
			padding: 0 10px 10px;
		}
	}
</style>
