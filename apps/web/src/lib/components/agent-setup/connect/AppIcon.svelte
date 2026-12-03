<!-- apps/web/src/lib/components/agent-setup/connect/AppIcon.svelte -->
<!-- The app's own mark on a tile, so people spot "their" app at a glance. -->
<script lang="ts">
	import { Key } from '$lib/icons/lucide';
	import { CLAUDE_PATH, GEMINI_PATH, OPENAI_PATH } from './brand-icons';
	import type { ConnectAppId } from './connect-guides';

	let { app, size = 'md' }: { app: ConnectAppId; size?: 'sm' | 'md' } = $props();
	const gradientId = $props.id();
	const terminal = $derived(app === 'claude-code' || app === 'codex');
</script>

<span class="tile {size}" data-app={app} aria-hidden="true">
	{#if app === 'chatgpt' || app === 'codex'}
		<svg viewBox="0 0 24 24"><path fill="currentColor" d={OPENAI_PATH} /></svg>
	{:else if app === 'claude' || app === 'claude-code'}
		<svg viewBox="0 0 24 24"><path fill="currentColor" d={CLAUDE_PATH} /></svg>
	{:else if app === 'gemini'}
		<svg viewBox="0 0 24 24">
			<defs>
				<linearGradient id={gradientId} x1="0" y1="1" x2="1" y2="0">
					<stop offset="0" stop-color="#1c7df2" />
					<stop offset="0.55" stop-color="#9168f0" />
					<stop offset="1" stop-color="#e86f9a" />
				</linearGradient>
			</defs>
			<path fill="url(#{gradientId})" d={GEMINI_PATH} />
		</svg>
	{:else}
		<Key class="h-[55%] w-[55%]" />
	{/if}
	{#if terminal && size === 'md'}<span class="badge">&gt;_</span>{/if}
</span>

<style>
	.tile {
		position: relative;
		display: inline-grid;
		flex: none;
		place-items: center;
		width: 2.625rem;
		height: 2.625rem;
		border-radius: 0.7rem;
	}
	.tile.sm {
		width: 2rem;
		height: 2rem;
		border-radius: 0.55rem;
	}
	.tile svg {
		width: 57%;
		height: 57%;
	}
	[data-app='chatgpt'] {
		background: #0d0d0d;
		color: #fff;
	}
	[data-app='claude'] {
		background: #f4ede4;
		color: #d97757;
	}
	[data-app='claude-code'] {
		background: #d97757;
		color: #fff;
	}
	[data-app='codex'],
	[data-app='gemini'] {
		background: #fff;
		color: #0d0d0d;
		box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.12);
	}
	[data-app='other'] {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}
	.badge {
		position: absolute;
		right: -0.3rem;
		bottom: -0.3rem;
		display: grid;
		place-items: center;
		width: 1.2rem;
		height: 1.2rem;
		border-radius: 0.35rem;
		background: #17171a;
		color: #fff;
		font:
			700 0.55rem/1 ui-monospace,
			Menlo,
			monospace;
		box-shadow: 0 0 0 2px hsl(var(--card));
	}
</style>
