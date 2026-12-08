<!-- apps/web/src/lib/components/agent-setup/connect/ConnectLiveCheck.svelte -->
<!-- Watch for a trusted connection using the selected setup method. Some OAuth clients
     share a provider identity, so show their reported name when the app is ambiguous. -->
<script lang="ts">
	import { untrack } from 'svelte';
	import { CircleCheck, LoaderCircle } from '$lib/icons/lucide';
	import { connectApp, type ConnectAppId, type ConnectMethod } from './connect-guides';

	type Caller = {
		id: string;
		provider: string;
		method: ConnectMethod;
		created_at: string;
		last_used_at: string | null;
		installation_name: string | null;
		client_name?: string | null;
		name_verified: boolean;
	};

	let {
		appId,
		method,
		since,
		active,
		helpHref,
		compact = false,
		onConnected
	}: {
		appId: ConnectAppId;
		method: ConnectMethod;
		since: number;
		active: boolean;
		helpHref?: string;
		compact?: boolean;
		onConnected?: (name: string) => void;
	} = $props();
	const appName = $derived(connectApp(appId)?.name ?? 'your app');
	const keyProviders: Partial<Record<ConnectAppId, string>> = {
		'claude-code': 'claude-code',
		codex: 'codex-cli',
		gemini: 'gemini'
	};

	const POLL_MS = 4000;
	const SLOW_AFTER_MS = 3 * 60_000;
	const IDLE_MS = 10 * 60_000;

	let status = $state<'loading' | 'waiting' | 'connected' | 'detected' | 'signed-out' | 'error'>(
		'loading'
	);
	let connectedName = $state('');
	let slow = $state(false);
	let baseline: Map<string, string | null> | null = null;
	let baselineSince = 0;

	async function loadCallers(signal: AbortSignal): Promise<Caller[] | 'signed-out'> {
		const response = await fetch('/api/agent-call/callers?view=connection-status', {
			cache: 'no-store',
			signal
		});
		if (response.status === 401) return 'signed-out';
		if (!response.ok) throw new Error('Connection lookup failed');
		const body = await response.json();
		if (!Array.isArray(body?.data?.callers)) throw new Error('Missing connection status');
		return body.data.callers;
	}

	function appMatch(caller: Caller, id: ConnectAppId, name: string): 'yes' | 'unknown' | 'no' {
		if (id === 'other') return 'unknown';
		if (caller.method === 'key') return caller.provider === keyProviders[id] ? 'yes' : 'no';
		if (caller.name_verified && caller.client_name?.toLowerCase() === name.toLowerCase())
			return 'yes';
		if (caller.provider === 'claude' && id !== 'claude' && id !== 'claude-code') return 'no';
		if (caller.provider === 'chatgpt' && id !== 'chatgpt' && id !== 'codex') return 'no';
		return 'unknown';
	}

	$effect(() => {
		const start = since;
		const watching = active;
		const selectedApp = appId;
		const selectedName = appName;
		const selectedMethod = method;
		if (!start) return;
		if (baselineSince !== start) {
			baseline = null;
			baselineSince = start;
		}
		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout>;
		const watchStarted = Date.now();

		async function poll() {
			let delay = POLL_MS;
			try {
				const callers = await loadCallers(controller.signal);
				if (controller.signal.aborted) return;
				if (callers === 'signed-out') {
					status = 'signed-out';
					delay = 30_000;
				} else {
					const before = (baseline ??= new Map(
						callers.map((c) => [c.id, c.last_used_at])
					));
					if (!watching) return;
					const candidates = callers.filter((c) => {
						if (c.method !== selectedMethod) return false;
						const fresh = !before.has(c.id) || Date.parse(c.created_at) >= start;
						const used = c.last_used_at ? Date.parse(c.last_used_at) : 0;
						const previous = before.get(c.id);
						const resumed =
							(!previous || Date.parse(previous) < start - IDLE_MS) && used >= start;
						return fresh ? selectedMethod === 'signin' || used >= start : resumed;
					});
					const matches = candidates.filter(
						(c) => appMatch(c, selectedApp, selectedName) === 'yes'
					);
					const found = matches.find(
						(c) => c.last_used_at && Date.parse(c.last_used_at) >= start
					);
					if (found) {
						connectedName = found.installation_name || selectedName;
						status = 'connected';
						onConnected?.(connectedName);
						return;
					}
					const detected =
						matches[0] ??
						candidates.find(
							(c) => appMatch(c, selectedApp, selectedName) === 'unknown'
						);
					connectedName = detected?.installation_name || 'a new connection';
					status = detected ? 'detected' : 'waiting';
				}
			} catch {
				if (controller.signal.aborted) return;
				status = 'error';
			}
			slow = Date.now() - watchStarted > SLOW_AFTER_MS;
			if (watching) timer = setTimeout(poll, delay);
		}

		status = 'loading';
		slow = false;
		if (watching || !baseline) void untrack(poll);
		return () => {
			controller.abort();
			clearTimeout(timer);
		};
	});
</script>

{#if compact}
	<div
		class="flex items-start gap-3 rounded-lg border px-4 py-3 {status === 'connected'
			? 'border-success/40 bg-success/10'
			: 'border-border bg-card'}"
		aria-live="polite"
	>
		{#if status === 'connected'}
			<CircleCheck class="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
			<p class="text-sm">
				<span class="font-semibold">{appName} is connected.</span>
				<span class="text-muted-foreground">BuildOS sees "{connectedName}".</span>
			</p>
		{:else if status === 'detected'}
			<p class="text-sm text-muted-foreground">
				BuildOS sees "{connectedName}". Ask {appName} to list your BuildOS projects to confirm
				it can use the connection.
			</p>
		{:else if status === 'signed-out'}
			<p class="text-sm text-muted-foreground">
				Ask {appName}: "Use BuildOS to list my projects." If it answers, you're connected.
			</p>
		{:else}
			<LoaderCircle
				class="mt-0.5 h-5 w-5 shrink-0 animate-spin text-accent motion-reduce:animate-none"
				aria-hidden="true"
			/>
			<p class="text-sm">
				<span class="font-semibold">Waiting for {appName} to connect…</span>
				<span class="text-muted-foreground">
					{method === 'key'
						? 'This turns green the first time it uses your key.'
						: 'After approval, ask it to list your BuildOS projects.'}
				</span>
				{#if slow || status === 'error'}
					<span class="mt-1 block">
						Not seeing it? Ask {appName}: "Use BuildOS to list my projects."
						{#if helpHref}
							<a
								class="font-medium text-accent underline underline-offset-4"
								href={helpHref}>See fixes</a
							>
						{/if}
					</span>
				{/if}
			</p>
		{/if}
	</div>
{:else}
	<div
		class="grid min-h-[240px] place-items-center gap-3 rounded-xl border border-border bg-card p-6 text-center shadow-ink"
		aria-live="polite"
	>
		{#if status === 'connected'}
			<CircleCheck class="h-12 w-12 text-success" aria-hidden="true" />
			<p class="text-lg font-semibold">{appName} is connected</p>
			<p class="max-w-sm text-sm text-muted-foreground">
				BuildOS sees "{connectedName}". Ask it: "What is on my plate today?"
			</p>
			<a
				class="text-sm font-medium text-accent underline underline-offset-4"
				href="/profile?tab=people#agents">See it in People &amp; agents</a
			>
		{:else if status === 'detected'}
			<p class="text-sm text-muted-foreground">
				BuildOS sees "{connectedName}". Ask {appName} to list your BuildOS projects to confirm
				it can use the connection.
			</p>
		{:else if status === 'signed-out'}
			<p class="text-lg font-semibold">Check it in {appName}</p>
			<p class="max-w-sm text-sm text-muted-foreground">
				Ask {appName}: "Use BuildOS to list my projects." If it answers with your projects,
				you are connected.
			</p>
			<a
				class="text-sm font-medium text-accent underline underline-offset-4"
				href="/auth/login"
				target="_blank"
				rel="noreferrer">Sign in to BuildOS to watch for it here</a
			>
		{:else}
			<LoaderCircle
				class="h-10 w-10 animate-spin text-accent motion-reduce:animate-none"
				aria-hidden="true"
			/>
			<p class="text-lg font-semibold">Waiting for {appName} to check in…</p>
			<p class="max-w-sm text-sm text-muted-foreground">
				{method === 'key'
					? `Ask ${appName} something about your projects. This turns green the first time it uses your key.`
					: 'After approval, ask it to list your BuildOS projects.'}
			</p>
			{#if slow || status === 'error'}
				<p class="max-w-sm text-sm">
					Not seeing it? Ask {appName}: "Use BuildOS to list my projects."
					{#if helpHref}
						If that fails, <a
							class="font-medium text-accent underline underline-offset-4"
							href={helpHref}>see fixes for common problems</a
						>.
					{/if}
				</p>
			{/if}
		{/if}
	</div>
{/if}
