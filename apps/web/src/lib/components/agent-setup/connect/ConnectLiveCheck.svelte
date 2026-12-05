<!-- apps/web/src/lib/components/agent-setup/connect/ConnectLiveCheck.svelte -->
<!-- The walkthrough's last step: watches the signed-in person's agent connections and turns
     green when the app shows up. When the walkthrough opens it notes the connections that already
     exist; after that, a brand-new connection counts (for a key, once it has been used), and so
     does an old one that had been idle and comes back to life (reconnecting a broken setup).
     An agent that is already busy every few minutes never counts, so it can't fake a success. -->
<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { CircleCheck, LoaderCircle } from '$lib/icons/lucide';

	type Caller = {
		id: string;
		status: string;
		created_at: string;
		updated_at: string;
		last_used_at: string | null;
		metadata?: Record<string, unknown> | null;
	};

	let {
		appName,
		method,
		since,
		active,
		helpHref,
		compact = false,
		onConnected
	}: {
		appName: string;
		method: 'signin' | 'key';
		/** When the walkthrough opened (ms). */
		since: number;
		/** Only poll while this step is on screen. */
		active: boolean;
		helpHref?: string;
		/** One status row instead of the walkthrough's big card (setup's start screen). */
		compact?: boolean;
		onConnected?: (name: string) => void;
	} = $props();

	const POLL_MS = 4000;
	const SLOW_AFTER_MS = 3 * 60_000;
	// A connection unused for this long before the walkthrough counts when it is used again.
	const IDLE_MS = 10 * 60_000;

	let status = $state<'loading' | 'waiting' | 'connected' | 'signed-out' | 'error'>('loading');
	let connectedName = $state('');
	let slow = $state(false);
	let timer: ReturnType<typeof setTimeout> | null = null;
	let startedWatching = 0;

	/** Connection id → when it was last used, as of the walkthrough opening. */
	let baseline: Map<string, string | null> | null = null;

	async function loadCallers(): Promise<Caller[] | 'signed-out'> {
		const response = await fetch('/api/agent-call/callers', { cache: 'no-store' });
		if (response.status === 401) return 'signed-out';
		const body = await response.json().catch(() => null);
		if (!response.ok || !body?.data) throw new Error('lookup failed');
		return (body.data.callers ?? []) as Caller[];
	}

	function match(callers: Caller[], before: Map<string, string | null>): Caller | undefined {
		return callers.find((caller) => {
			if (caller.status === 'revoked') return false;
			if (!before.has(caller.id)) return method === 'signin' || Boolean(caller.last_used_at);
			const then = before.get(caller.id);
			const wasIdle = !then || Date.parse(then) < since - IDLE_MS;
			return wasIdle && Boolean(caller.last_used_at) && caller.last_used_at !== then;
		});
	}

	// Note what exists as soon as the walkthrough opens (every slide mounts then).
	$effect(() => {
		if (!since || baseline) return;
		void loadCallers()
			.then((callers) => {
				if (callers === 'signed-out') status = 'signed-out';
				else baseline = new Map(callers.map((caller) => [caller.id, caller.last_used_at]));
			})
			.catch(() => {});
	});

	async function poll() {
		timer = null;
		try {
			const callers = await loadCallers();
			if (callers === 'signed-out') {
				status = 'signed-out';
				return;
			}
			if (!baseline) {
				// The opening snapshot failed; this first look becomes the starting point.
				baseline = new Map(callers.map((caller) => [caller.id, caller.last_used_at]));
			}
			const found = match(callers, baseline);
			if (found) {
				const name = found.metadata?.installation_name;
				connectedName = typeof name === 'string' ? name : appName;
				status = 'connected';
				onConnected?.(connectedName);
				return;
			}
			status = 'waiting';
		} catch {
			// One failed look-up is not worth alarming anyone; keep watching quietly.
			if (status === 'loading') status = 'error';
		}
		slow = Date.now() - startedWatching > SLOW_AFTER_MS;
		if (active) timer = setTimeout(poll, POLL_MS);
	}

	$effect(() => {
		if (!active) return;
		const done = untrack(() => status === 'connected' || status === 'signed-out');
		if (done) return;
		if (!startedWatching) startedWatching = Date.now();
		if (!timer) void poll();
		return () => {
			if (timer) clearTimeout(timer);
			timer = null;
		};
	});

	onDestroy(() => {
		if (timer) clearTimeout(timer);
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
						: 'This turns green on its own after you approve in BuildOS.'}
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
		{:else if status === 'signed-out'}
			<p class="text-lg font-semibold">Check it in {appName}</p>
			<p class="max-w-sm text-sm text-muted-foreground">
				Ask {appName}: "Use BuildOS to list my projects." If it answers with your projects,
				you are connected.
			</p>
			<a
				class="text-sm font-medium text-accent underline underline-offset-4"
				href="/auth/login">Sign in to BuildOS to watch for it here</a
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
					: 'Leave this open. It turns green on its own after you approve in BuildOS.'}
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
