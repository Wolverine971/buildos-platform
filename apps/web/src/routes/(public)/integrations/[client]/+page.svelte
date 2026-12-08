<!-- apps/web/src/routes/(public)/integrations/[client]/+page.svelte -->
<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import ClaudeBrowserSetup from '$lib/components/agent-setup/ClaudeBrowserSetup.svelte';
	import ClaudeTerminalSetup from '$lib/components/agent-setup/ClaudeTerminalSetup.svelte';
	import CodexTerminalSetup from '$lib/components/agent-setup/CodexTerminalSetup.svelte';
	import ChatGPTBrowserSetup from '$lib/components/agent-setup/ChatGPTBrowserSetup.svelte';
	import { onMount } from 'svelte';
	import { ArrowLeft, Copy, ExternalLink } from '$lib/icons/lucide';
	import AppIcon from '$lib/components/agent-setup/connect/AppIcon.svelte';
	import GuideSteps from '$lib/components/agent-setup/connect/GuideSteps.svelte';
	import ConnectLiveCheck from '$lib/components/agent-setup/connect/ConnectLiveCheck.svelte';
	import ConnectProblemForm from '$lib/components/agent-setup/connect/ConnectProblemForm.svelte';
	import {
		connectApp,
		type ConnectMethod
	} from '$lib/components/agent-setup/connect/connect-guides';
	import { clients } from '../clients';
	import SEOHead from '$lib/components/SEOHead.svelte';
	import { isValidUUID } from '$lib/utils/operations/validation-utils';
	import { copyTextToClipboard } from '$lib/utils/public-page-url';
	import type { PageData } from './$types';

	let { data }: { data: Pick<PageData, 'client'> } = $props();
	const walkthrough = $derived(connectApp(data.client.walkthrough));
	let method = $state<ConnectMethod>('signin');
	/** When this page opened: the live check only counts connections made after it. */
	let openedAt = $state(0);
	onMount(() => (openedAt = Date.now()));
	const problemApps = clients.map((client) => ({ value: client.slug, label: client.name }));
	const intents = [
		{ value: 'read', label: 'Find and read work' },
		{ value: 'write', label: 'Create and edit work' }
	] as const;
	const endpoint = 'https://build-os.com/mcp/buildos';
	const linkStyle = 'font-medium text-accent underline underline-offset-4';
	let context = $derived(new URLSearchParams(page.url.hash.slice(1)));
	let intent = $derived<'read' | 'write'>(context.get('intent') === 'write' ? 'write' : 'read');
	let copied = $state('');
	let cloud = $derived(data.client.slug === 'claude-code-web');
	let terminal = $derived(data.client.slug === 'claude-code' || data.client.slug === 'codex');
	let claudeBrowser = $derived(cloud || data.client.slug === 'claude-web');

	function changeIntent(value: 'read' | 'write') {
		const url = new URL(page.url);
		const fragment = new URLSearchParams(url.hash.slice(1));
		fragment.set('intent', value);
		url.hash = fragment.toString();
		copied = '';
		void goto(url, { replaceState: true, noScroll: true, keepFocus: true });
	}
	let project = $derived(context.get('project') ?? '');
	let target = $derived(
		isValidUUID(project)
			? 'project ID ' + project
			: 'the project at [paste your BuildOS project link here]'
	);
	let connection = $derived(
		data.client.slug === 'codex'
			? 'the buildos-actions MCP server in this terminal'
			: data.client.slug === 'claude-code'
				? 'the active BuildOS server in this Claude Code terminal'
				: 'the BuildOS connection in this chat'
	);
	let prompt = $derived(
		'Use ' +
			connection +
			' to check ' +
			target +
			'. ' +
			(data.client.slug === 'codex' ? 'Use its configured name if different. ' : '') +
			'Call check_project_access with intent ' +
			intent +
			'. ' +
			(intent === 'write'
				? 'Look for create_onto_task on that same server. Report the project, status, can_write and tool name with its server. '
				: 'Tell me the project and access status. ') +
			'If blocked, say what’s missing and who can fix it. Do not change anything or send an access request.'
	);
	let searchOnly = $derived(
		intent === 'read' && (data.client.slug === 'codex' || data.client.slug === 'chatgpt')
	);
	let readCheck = $derived(
		isValidUUID(project)
			? 'Use BuildOS to fetch the project record project:' +
					project +
					' and give me its title and link.'
			: 'Use the project UUID in [paste your BuildOS project link here] to fetch the BuildOS record project:<UUID>. Give me its title and link.'
	);

	async function copy(label: string, value: string) {
		copied = (await copyTextToClipboard(value))
			? label + ' copied'
			: 'Select the text and copy it manually.';
	}
</script>

<SEOHead
	title={'Connect ' + data.client.name + ' to BuildOS'}
	description={'Step-by-step setup and project permissions for ' + data.client.name + '.'}
	canonical={'https://build-os.com/integrations/' + data.client.slug}
/>

{#snippet copyBlock(label: string, value: string)}
	<div class="mt-3 rounded-lg border border-border bg-muted/40 px-3 py-2">
		<div class="flex items-center justify-between gap-3">
			<span class="text-xs font-semibold text-muted-foreground">{label}</span>
			<button
				type="button"
				aria-label={'Copy ' + label}
				class="inline-flex min-h-9 items-center gap-1.5 rounded px-2 text-xs text-accent hover:bg-muted focus-visible:outline-accent"
				onclick={() => copy(label, value)}
			>
				<Copy class="h-3.5 w-3.5" aria-hidden="true" />
				{copied === label + ' copied' ? 'Copied' : 'Copy'}
			</button>
		</div>
		<pre class="whitespace-pre-wrap break-words pb-2 font-mono text-sm text-foreground"><code
				>{value}</code
			></pre>
	</div>
{/snippet}

{#snippet connectorUrl()}
	{@render copyBlock(
		'Connector URL',
		data.client.slug === 'chatgpt' && intent === 'read'
			? endpoint + '?profile=chatgpt_data_app'
			: endpoint
	)}
{/snippet}

<div class="px-4 pb-16 pt-8 text-foreground sm:pt-12">
	<div class="mx-auto max-w-6xl">
		<a
			class="inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:underline"
			href={'/integrations' + page.url.hash}
			><ArrowLeft class="h-4 w-4" aria-hidden="true" /> All connection guides</a
		>
		<header class="mt-3 flex flex-wrap items-start gap-4">
			<span class="big-icon"><AppIcon app={data.client.icon} /></span>
			<div class="min-w-0 flex-1">
				<h1 class="text-3xl font-semibold tracking-tight [text-wrap:balance] sm:text-4xl">
					Connect {data.client.name} to BuildOS
				</h1>
				<p class="mt-2 max-w-2xl text-muted-foreground">{data.client.detail}</p>
				<ul class="facts">
					<li>{data.client.where}</li>
					<li>{data.client.how}</li>
					<li>About 2 minutes</li>
				</ul>
			</div>
		</header>
		{#if data.client.slug === 'claude-web' || data.client.slug === 'claude-code'}
			<p class="mt-4 text-sm">
				Using Claude Code at claude.ai/code?
				<a class={linkStyle} href={'/integrations/claude-code-web' + page.url.hash}
					>Open the cloud session guide</a
				>.
			</p>
		{/if}
		{#if data.client.slug === 'other-apps'}
			<p class="mt-4 text-sm">
				Using OpenClaw? <a class={linkStyle} href="/docs/integrations/openclaw/setup"
					>OpenClaw setup notes</a
				>. More clients and raw settings:
				<a class={linkStyle} href="/docs/connect-agents">Connect external agents</a>.
			</p>
		{/if}

		{#if walkthrough}
			<section class="mt-10" aria-labelledby="setup-title">
				<h2 id="setup-title" class="section-title">Set it up</h2>
				<p class="mt-1 text-muted-foreground">
					Every click, with a picture of where it is. Click a screenshot to see it full
					size.
				</p>
				<div class="mt-5">
					<GuideSteps app={walkthrough} bind:method />
				</div>
			</section>

			<section class="mt-12" aria-labelledby="worked-title">
				<h2 id="worked-title" class="section-title">Check it worked</h2>
				<p class="mt-1 max-w-2xl text-muted-foreground">
					Ask {data.client.name} to list your BuildOS projects. If you’re signed in to BuildOS
					in this browser, you can see when your connection checks in below.
				</p>
				<div class="mt-4 max-w-2xl">
					{#if openedAt}
						<ConnectLiveCheck
							compact
							appId={walkthrough.id}
							{method}
							since={openedAt}
							active={true}
							helpHref="#details-title"
						/>
					{/if}
				</div>
			</section>
		{/if}

		<section class="details mt-12" aria-labelledby="details-title">
			<h2 id="details-title" class="section-title">
				{walkthrough ? 'Plans, permissions and fixes' : 'Set it up'}
			</h2>
			<p class="mb-5 mt-1 text-muted-foreground">
				{walkthrough
					? 'The details: what your plan allows, shared projects, checking project access, and what to do when something is blocked.'
					: 'Each step, including shared projects and what to do when something is blocked.'}
			</p>
			<ol class="steps rounded-xl border border-border bg-card shadow-ink">
				<li>
					<h2>What should your agent do?</h2>
					<fieldset class="mt-2 flex flex-wrap gap-2">
						<legend class="sr-only">Choose what you want your agent to do</legend>
						{#each intents as option (option.value)}
							<label
								class="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-border px-3 text-sm has-[:checked]:border-accent has-[:checked]:bg-accent/5"
							>
								<input
									type="radio"
									name="intent"
									value={option.value}
									checked={intent === option.value}
									onchange={() => changeIntent(option.value)}
									class="accent-current"
								/>{option.label}
							</label>
						{/each}
					</fieldset>
					<button
						type="button"
						class="mt-3 text-sm text-accent underline underline-offset-4"
						onclick={() => document.getElementById('check-project-access')?.focus()}
						>Already connected? Check project access</button
					>
				</li>
				<li>
					{#if data.client.slug === 'claude-code'}
						<ClaudeTerminalSetup {endpoint} {copyBlock} />
					{:else if data.client.slug === 'codex'}
						<CodexTerminalSetup {intent} {endpoint} {copyBlock} />
					{:else if claudeBrowser}
						<ClaudeBrowserSetup {cloud} {endpoint} {connectorUrl} />
					{:else if data.client.slug === 'chatgpt'}
						<ChatGPTBrowserSetup {intent} {connectorUrl} />
					{:else}
						<h2>Connect BuildOS in {data.client.name}</h2>
						<p>Follow the steps in Set it up above, then approve and check below.</p>
					{/if}
				</li>
				<li>
					<h2>Approve access in BuildOS</h2>
					<p>
						Sign in as the person who owns or joined the project. Choose <strong
							>{intent === 'write' ? 'Read and write' : 'Read only'}</strong
						>. For a project someone shared with you, choose
						<strong>Only selected projects</strong>, check its name, and approve the
						connection. If you are replacing an existing approval, check every project
						this connection should keep.
					</p>
					{#if intent === 'write'}
						<p>
							In a shared project, the owner must give you editor access and allow
							your agents to write. Your agent can then add tasks and documents and
							edit work you created or are assigned to.
						</p>
					{/if}
				</li>
				<li>
					<h2 id="check-project-access" tabindex="-1">
						Check it in your {terminal ? 'terminal' : 'chat'}
					</h2>
					{#if cloud}
						<p>
							Open <a
								class={linkStyle}
								href="https://claude.ai/code"
								target="_blank"
								rel="noreferrer">Claude Code on the web</a
							>
							in the same Claude account and organization. Start a new cloud session, enable
							BuildOS if prompted, and run the check there. For BuildOS-only work, choose
							<strong>No repository</strong> if offered.
						</p>
					{:else if data.client.slug === 'claude-web'}
						<p>
							Open a new Claude chat or Cowork task in the same workspace. Use <strong
								>+ → Connectors</strong
							> to enable BuildOS for this conversation.
						</p>
					{/if}
					<p>
						{isValidUUID(project)
							? 'The prompt includes the project from your setup link.'
							: 'Copy the prompt and enter your BuildOS project link.'}
					</p>
					{#if searchOnly}
						{@render copyBlock('Project lookup', readCheck)}
						<p>
							The title and link of the project you requested confirm read access,
							even in an empty project.
						</p>
					{:else}
						<p>
							{#if intent === 'write'}
								Your agent can add a task here when the same connection reports <strong
									>ready</strong
								>
								and <strong>can_write: true</strong> and offers
								<strong>create_onto_task</strong>.
							{:else}A <strong>ready</strong> result confirms project access.{/if}
						</p>
						{@render copyBlock('Access check', prompt)}
					{/if}
					<details>
						<summary>Connected, but still blocked?</summary>
						{#if data.client.slug === 'chatgpt'}
							<p>
								<strong>Only search and fetch?</strong> Those tools can read project
								records. For edits, use the write connection in a regular chat. If BuildOS
								reports write access but the tool is missing, ask your ChatGPT admin
								to review enabled actions and refresh or republish the plugin’s tool
								list.
							</p>
						{:else if cloud}
							<p>
								<strong>Using Remote Control?</strong> A session started on your
								computer uses that computer’s
								<a
									class={linkStyle}
									href={'/integrations/claude-code' + page.url.hash}
									>Claude Code setup</a
								>.
							</p>
							<p>
								<strong>Works in Claude chat only?</strong> Confirm BuildOS is enabled
								for this cloud session. Your Claude workspace owner can check organization
								tool controls and the cloud environment. Then start a new session.
							</p>
						{/if}
						<p>
							<strong>Project missing?</strong> Open the project link in BuildOS with
							the account you connected and accept any pending invitation. A
							<strong>needs_you</strong> result can include a grant link. Use it to add
							this project to an existing connection.
						</p>
						{#if intent === 'write' && !terminal}
							<p>
								<strong>Connection approved for reads?</strong> Start a fresh
								sign-in
								{#if claudeBrowser}from BuildOS in Claude Connectors (disconnect,
									then connect)
								{:else}from the action-enabled BuildOS plugin in ChatGPT{/if}.
								Approve
								<strong>Read and write</strong> and the projects to keep, then run the
								check in a fresh chat.
							</p>
						{/if}
						{#if terminal && intent === 'write'}
							<p>
								<strong>Ready, but the task tool is missing?</strong> Use the terminal
								setup above to check which server is active. If it only shows search
								and fetch, switch to the connection that offers BuildOS actions and repeat
								the check.
							</p>
						{/if}
						<p>
							<strong>Needs owner?</strong> The BuildOS project owner can review your role
							and agent access under Share. If a request is pending, check again after
							the owner answers.
						</p>
					</details>
				</li>
			</ol>
			<p aria-live="polite" class="mt-2 text-sm text-muted-foreground">{copied}</p>
		</section>

		<div class="mt-12 max-w-3xl">
			<ConnectProblemForm apps={problemApps} app={data.client.slug} />
		</div>
	</div>
</div>

<style>
	.big-icon :global(.tile) {
		width: 3.5rem;
		height: 3.5rem;
	}
	.facts {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin: 0.85rem 0 0;
		padding: 0;
		list-style: none;
	}
	.facts li {
		padding: 0.2rem 0.65rem;
		border-radius: 999px;
		background: hsl(var(--muted));
		font-size: 0.8rem;
		color: hsl(var(--muted-foreground));
	}
	.section-title {
		font-size: 1.5rem;
		font-weight: 600;
		letter-spacing: -0.01em;
	}
	.details {
		max-width: 48rem;
	}
	.steps {
		counter-reset: step;
	}
	.steps > li {
		position: relative;
		padding: 1.25rem 1rem 1.25rem 3.5rem;
		border-bottom: 1px solid hsl(var(--border));
		counter-increment: step;
	}
	.steps > li:last-child {
		border-bottom: 0;
	}
	.steps > li::before {
		content: counter(step);
		position: absolute;
		left: 1rem;
		top: 1.25rem;
		display: grid;
		place-items: center;
		width: 1.65rem;
		height: 1.65rem;
		border-radius: 50%;
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
		font: 600 0.8rem/1 monospace;
	}
	.steps h2 {
		font-size: 1.125rem;
		font-weight: 600;
	}
	.steps p {
		margin-top: 0.5rem;
		font-size: 0.9375rem;
		line-height: 1.55;
	}
	.steps details {
		margin-top: 0.8rem;
		font-size: 0.875rem;
	}
	.steps summary {
		width: fit-content;
		cursor: pointer;
		font-weight: 500;
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}
</style>
