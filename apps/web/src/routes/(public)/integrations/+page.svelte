<!-- apps/web/src/routes/(public)/integrations/+page.svelte -->
<script lang="ts">
	import SEOHead from '$lib/components/SEOHead.svelte';
	import ConnectHub from '$lib/components/agent-setup/connect/ConnectHub.svelte';
</script>

<SEOHead
	title="Connect your AI to BuildOS"
	description="Connect ChatGPT, Claude, Claude Code, Codex, Gemini, or any MCP app to BuildOS. Step-by-step pictures show exactly where to click."
	canonical="https://build-os.com/integrations"
/>

<div class="bg-muted/30 px-4 py-10 text-foreground sm:py-16">
	<section class="mx-auto max-w-5xl">
		<h1 class="text-4xl font-semibold tracking-tight [text-wrap:balance] sm:text-5xl">
			Connect your AI to BuildOS
		</h1>
		<p class="mt-3 max-w-2xl text-base text-muted-foreground">
			Pick the AI app you already use. Once it's connected, you can ask it about your
			projects, tasks and docs, and it can add work for you.
		</p>
		<ConnectHub />
		<div class="mt-6 flex flex-wrap gap-x-6 gap-y-3 text-sm">
			<a class="underline underline-offset-4" href="/integrations/claude-code-web"
				>Claude Code on the web (claude.ai/code)</a
			>
			<a class="underline underline-offset-4" href="/docs/connect-agents"
				>OpenClaw, Cursor, and other clients</a
			>
			<a class="underline underline-offset-4" href="/profile?tab=people#agents"
				>Manage connections and agent keys</a
			>
		</div>
	</section>
</div>
