<!-- apps/web/src/lib/components/artifacts/ArtifactFrame.svelte -->
<!--
	Shows one artifact (an interactive page a model wrote) inside its lock.

	The page never becomes part of this app's own page. It is assembled into one self-contained
	document (BuildOS's page shell + the data + the model's body) and handed to a locked frame
	that holds a second locked frame: see the note at the top of
	packages/shared-agent-ops/src/artifacts/shell.ts for what each lock stops.

	Do not add anything to the sandbox value, do not render the body with {@html}, and do not
	give the frame a real address. apps/web/scripts/artifact-lab/frame-lock-check.mjs proves
	the lock with a hostile page; run it after changing this file or the shell.

	The only thing that comes back out of the frame is three kinds of message (ready, height,
	error), read as plain numbers and short text.
-->
<script lang="ts" module>
	import { ARTIFACT_CHART_LIBRARY } from '@buildos/shared-agent-ops/artifacts';

	let chartLibrary: Promise<string> | null = null;

	/** The pinned chart library, fetched once. The browser refuses it if one byte differs. */
	function loadChartLibrary(): Promise<string> {
		chartLibrary ??= fetch(ARTIFACT_CHART_LIBRARY.path, {
			integrity: `sha512-${ARTIFACT_CHART_LIBRARY.sha512}`
		})
			.then((response) => {
				if (!response.ok) throw new Error('chart library unavailable');
				return response.text();
			})
			.catch((error) => {
				chartLibrary = null;
				throw error;
			});
		return chartLibrary;
	}
</script>

<script lang="ts">
	import { untrack } from 'svelte';
	import { LoaderCircle, TriangleAlert } from '$lib/icons/lucide';
	import {
		ARTIFACT_FRAME_SANDBOX,
		assembleArtifactFrame,
		assembleArtifactPage,
		readArtifactPageMessage
	} from '@buildos/shared-agent-ops/artifacts';

	let {
		title,
		body,
		dataJson,
		maxHeight = 560,
		fill = false,
		class: className = ''
	}: {
		title: string;
		/** The model-written body. Only ever placed inside the locked frame. */
		body: string;
		/** The data the page reads, as JSON text. */
		dataJson: string;
		/** The frame grows with the page up to this many pixels, then the page scrolls inside. */
		maxHeight?: number;
		/** Fill the parent's height instead of following the page's height. */
		fill?: boolean;
		class?: string;
	} = $props();

	const MIN_HEIGHT = 160;
	const START_TIMEOUT_MS = 12_000;

	let srcdoc = $state<string | null>(null);
	let status = $state<'loading' | 'ready' | 'failed'>('loading');
	let height = $state(320);
	let pageErrors = $state(0);
	let leftPage = $state(false);
	let chartsMissing = $state(false);
	let dark = $state(false);

	// Follow the app's light or dark look.
	$effect(() => {
		const root = document.documentElement;
		const read = () => (dark = root.classList.contains('dark'));
		read();
		const observer = new MutationObserver(read);
		observer.observe(root, { attributes: true, attributeFilter: ['class'] });
		return () => observer.disconnect();
	});

	// Build the document whenever the page or the look changes.
	$effect(() => {
		const page = {
			title,
			body,
			dataJson,
			theme: dark ? ('dark' as const) : ('light' as const)
		};
		let cancelled = false;
		untrack(() => {
			status = 'loading';
			pageErrors = 0;
			leftPage = false;
			chartsMissing = false;
		});
		// "Chart" as a whole word is the global the chart library defines.
		const wantsCharts = /\bChart\b/.test(body);
		const build = (chartLibrarySource: string) => {
			if (cancelled) return;
			srcdoc = assembleArtifactFrame(assembleArtifactPage({ ...page, chartLibrarySource }));
		};
		if (wantsCharts) {
			loadChartLibrary().then(build, () => {
				if (cancelled) return;
				chartsMissing = true;
				build('');
			});
		} else {
			build('');
		}
		const timer = setTimeout(() => {
			if (!cancelled && status === 'loading') status = 'failed';
		}, START_TIMEOUT_MS);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	});

	/** Attached to the frame: hears the three messages a page may send, only from this frame. */
	function listen(frame: HTMLIFrameElement) {
		const onMessage = (event: MessageEvent) => {
			if (event.source !== frame.contentWindow) return;
			const message = readArtifactPageMessage(event.data);
			if (!message) return;
			if (message.type === 'page:error') {
				if (message.message === 'left_page') leftPage = true;
				else pageErrors += 1;
				return;
			}
			if (message.type === 'page:ready') status = 'ready';
			if (message.height > 0) height = Math.max(MIN_HEIGHT, message.height);
		};
		window.addEventListener('message', onMessage);
		return () => window.removeEventListener('message', onMessage);
	}

	const frameHeight = $derived(fill ? null : Math.min(height, maxHeight));
</script>

<div
	class="relative min-w-0 overflow-hidden bg-background {fill ? 'h-full' : ''} {className}"
	data-testid="artifact-frame"
	data-status={leftPage ? 'left' : status}
>
	{#if leftPage}
		<p class="flex items-start gap-2 px-3 py-6 text-xs text-muted-foreground">
			<TriangleAlert class="mt-px h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
			<span>
				This page tried to open a link, so it was closed. Links are switched off inside
				artifacts.
			</span>
		</p>
	{:else if srcdoc !== null}
		<iframe
			{@attach listen}
			{srcdoc}
			sandbox={ARTIFACT_FRAME_SANDBOX}
			referrerpolicy="no-referrer"
			title="Artifact: {title}"
			class="block w-full border-0 {fill ? 'h-full' : ''}"
			style:height={frameHeight === null ? undefined : `${frameHeight}px`}
		></iframe>
	{/if}

	{#if !leftPage && status === 'loading'}
		<p
			class="absolute inset-0 flex items-center justify-center gap-2 bg-background text-xs text-muted-foreground"
			role="status"
		>
			<LoaderCircle
				class="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
				aria-hidden="true"
			/>
			Opening the page…
		</p>
	{:else if !leftPage && status === 'failed'}
		<p
			class="absolute inset-0 flex items-center justify-center gap-2 bg-background px-3 text-center text-xs text-muted-foreground"
			role="status"
		>
			<TriangleAlert class="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
			This page didn’t start. Ask for it again, or ask for a simpler version.
		</p>
	{/if}

	{#if !leftPage && status === 'ready' && (pageErrors > 0 || chartsMissing)}
		<p
			class="flex items-start gap-1.5 border-t border-border bg-card px-3 py-1.5 text-2xs text-muted-foreground"
			data-testid="artifact-frame-warning"
		>
			<TriangleAlert class="mt-px h-3 w-3 shrink-0 text-warning" aria-hidden="true" />
			{chartsMissing
				? 'The charts couldn’t load, so parts of this page may be empty. Reload to try again.'
				: 'Part of this page hit an error, so something may be missing. You can ask for a fix.'}
		</p>
	{/if}
</div>
