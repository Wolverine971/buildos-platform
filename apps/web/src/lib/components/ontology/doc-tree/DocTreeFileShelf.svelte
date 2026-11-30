<!-- apps/web/src/lib/components/ontology/doc-tree/DocTreeFileShelf.svelte -->
<!--
	Files shelf at the top of the document tree, beside the Images shelf.

	Lists the project's PDFs. A PDF is kept as a file: the worker reads every page, and
	opening one shows the page reader (PdfReaderModal). The shelf loads its own list and
	keeps checking while a file is still being read.

	Someone who can edit always sees the shelf, so "Add PDF" has a home. A read-only
	viewer sees it only when the project has files.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { browser } from '$app/environment';
	import { AlertTriangle, FilePlus, FileText, LoaderCircle, RefreshCw } from '$lib/icons/lucide';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import { toastService } from '$lib/stores/toast.store';
	import { projectImageEvents } from '$lib/stores/projectImageEvents';
	import { dataMutationEvents, mutationAffectsProject } from '$lib/stores/projectDataMutations';
	import {
		attachPdfToChat,
		CHAT_PDF_MAX_BYTES,
		type ChatPdfStep
	} from '$lib/utils/chat-pdf-attach';

	interface Props {
		projectId: string;
		canEdit: boolean;
	}

	let { projectId, canEdit }: Props = $props();

	/** The columns of an `onto_assets` PDF row this shelf shows. */
	type ShelfFile = {
		id: string;
		original_filename: string | null;
		caption: string | null;
		ocr_status: string | null;
		ocr_error: string | null;
		extraction_metadata?: {
			pdf?: { page_count?: number | null; picture_pages?: number | null } | null;
		} | null;
	};
	type Upload = { key: number; name: string; step: ChatPdfStep; assetId: string | null };

	const LIST_POLL_MS = 3_000;
	/** Ten minutes of checks; a file stuck longer shows on the next visit or refresh. */
	const LIST_MAX_POLLS = 200;

	const quietButton =
		'inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none pressable';

	// Replaced whole on every load, never edited in place.
	let files = $state.raw<ShelfFile[]>([]);
	let loaded = $state(false);
	let loadError = $state<string | null>(null);
	let uploads = $state<Upload[]>([]);
	let rereadingIds = $state<string[]>([]);
	let fileInput = $state<HTMLInputElement | null>(null);
	let readerAssetId = $state<string | null>(null);
	let readerOpen = $state(false);

	let listRequest = 0;
	let uploadSeq = 0;

	const isReading = (file: ShelfFile) =>
		file.ocr_status === 'pending' || file.ocr_status === 'processing';

	// A file still being saved has its own "Saving" or "Reading" line; its row waits.
	const uploadingIds = $derived(new Set(uploads.map((upload) => upload.assetId)));
	const shownFiles = $derived(files.filter((file) => !uploadingIds.has(file.id)));
	const anyReading = $derived(files.some(isReading));
	const showShelf = $derived(canEdit || shownFiles.length > 0);

	function fileName(file: ShelfFile): string {
		return file.caption?.trim() || file.original_filename?.trim() || 'Untitled PDF';
	}

	function count(value: unknown): number | null {
		return typeof value === 'number' && Number.isFinite(value) ? value : null;
	}

	/** "82 pages" plus "12 with charts or scans" only when there are some. */
	function fileFacts(file: ShelfFile): string {
		const pdf = file.extraction_metadata?.pdf;
		const pageCount = count(pdf?.page_count);
		const picturePages = count(pdf?.picture_pages) ?? 0;
		const parts: string[] = [];
		if (pageCount !== null) {
			parts.push(
				`${pageCount.toLocaleString('en-US')} ${pageCount === 1 ? 'page' : 'pages'}`
			);
		}
		if (picturePages > 0) {
			parts.push(`${picturePages.toLocaleString('en-US')} with charts or scans`);
		}
		return parts.join(' · ') || 'PDF';
	}

	async function loadFiles() {
		if (!browser) return;
		const request = ++listRequest;
		// The server's own words when it answers; a dropped connection gets the plain line.
		let failure = 'Files could not be loaded.';
		try {
			const params = new URLSearchParams({
				project_id: projectId,
				kind: 'pdf',
				limit: '200'
			});
			const response = await fetch(`/api/onto/assets?${params.toString()}`);
			const payload = await response.json().catch(() => null);
			if (request !== listRequest) return;
			if (!response.ok) {
				if (typeof payload?.error === 'string') failure = payload.error;
				throw new Error(failure);
			}
			files = Array.isArray(payload?.data?.assets) ? payload.data.assets : [];
			loaded = true;
			loadError = null;
		} catch {
			if (request !== listRequest) return;
			// A failed refresh keeps the last good list; only a first load shows the error.
			if (!loaded) loadError = failure;
		}
	}

	// First load, and again if the shelf is handed another project.
	$effect(() => {
		void projectId;
		untrack(() => {
			files = [];
			loaded = false;
			loadError = null;
			void loadFiles();
		});
	});

	// While any file is still being read, check the list every few seconds; stop when none are.
	$effect(() => {
		if (!anyReading) return;
		let polls = 0;
		const timer = setInterval(() => {
			if (document.visibilityState !== 'visible') return;
			polls += 1;
			if (polls > LIST_MAX_POLLS) {
				clearInterval(timer);
				return;
			}
			void loadFiles();
		}, LIST_POLL_MS);
		return () => clearInterval(timer);
	});

	// A chat upload or an agent write can add or change this project's files.
	$effect(() => {
		let first = true;
		const unsubscribeUploads = projectImageEvents.subscribe((event) => {
			if (first || !event || event.projectId !== projectId) return;
			void loadFiles();
		});
		const unsubscribeMutations = dataMutationEvents.subscribe((event) => {
			if (first || !event || !mutationAffectsProject(event.summary, projectId)) return;
			void loadFiles();
		});
		first = false;
		return () => {
			unsubscribeUploads();
			unsubscribeMutations();
		};
	});

	function isPdf(file: File): boolean {
		return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
	}

	function onFilesPicked(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const picked = Array.from(input.files ?? []);
		input.value = '';
		for (const file of picked) {
			const name = file.name || 'document.pdf';
			if (!isPdf(file)) {
				toastService.error(`${name} is not a PDF.`);
			} else if (file.size > CHAT_PDF_MAX_BYTES) {
				toastService.error(`${name} is over 25 MB. Choose a smaller PDF.`);
			} else {
				void uploadPdf(file, name);
			}
		}
	}

	async function uploadPdf(file: File, name: string) {
		const key = ++uploadSeq;
		uploads.push({ key, name, step: 'uploading', assetId: null });
		const mine = () => uploads.find((upload) => upload.key === key);
		// Learn the new file's id as soon as its row exists, so a list refresh that lands
		// mid-upload does not show the same file twice.
		const watchingFetch: typeof fetch = async (input, init) => {
			const response = await fetch(input, init);
			if (init?.method === 'POST' && String(input) === '/api/onto/assets' && response.ok) {
				const payload = await response
					.clone()
					.json()
					.catch(() => null);
				const upload = mine();
				const assetId = payload?.data?.asset?.id;
				if (upload && typeof assetId === 'string') upload.assetId = assetId;
			}
			return response;
		};
		try {
			await attachPdfToChat(file, {
				projectId,
				fetch: watchingFetch,
				onStep: (step) => {
					const upload = mine();
					if (upload) upload.step = step;
				}
			});
		} catch (error) {
			toastService.error(
				error instanceof Error ? error.message : `${name} could not be saved.`
			);
		} finally {
			// Load the list before dropping the line, so the file never blinks out between them.
			await loadFiles();
			uploads = uploads.filter((upload) => upload.key !== key);
		}
	}

	/** Have the worker read a failed file again. */
	async function readAgain(file: ShelfFile) {
		if (!canEdit || rereadingIds.includes(file.id)) return;
		rereadingIds = [...rereadingIds, file.id];
		try {
			const response = await fetch(`/api/onto/assets/${file.id}/ocr/reprocess`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ force_overwrite: false })
			});
			const payload = await response.json().catch(() => null);
			if (!response.ok) {
				throw new Error(payload?.error ?? `${fileName(file)} could not be read again.`);
			}
			await loadFiles();
		} catch (error) {
			toastService.error(
				error instanceof Error
					? error.message
					: `${fileName(file)} could not be read again.`
			);
		} finally {
			rereadingIds = rereadingIds.filter((id) => id !== file.id);
		}
	}

	function openFile(file: ShelfFile) {
		readerAssetId = file.id;
		readerOpen = true;
	}
</script>

{#if showShelf}
	<section class="border-b border-border px-1 pb-2 pt-1" aria-label="Project files">
		<div class="flex min-h-[44px] items-center gap-2 px-2">
			<FileText class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
			<h3 class="text-xs font-medium text-muted-foreground">Files</h3>
			{#if shownFiles.length > 0}
				<span class="font-mono text-xs tabular-nums text-muted-foreground"
					>{shownFiles.length}</span
				>
			{/if}
			{#if canEdit}
				<button
					type="button"
					onclick={() => fileInput?.click()}
					class="{quietButton} ml-auto"
				>
					<FilePlus class="h-3.5 w-3.5" aria-hidden="true" />
					Add PDF
				</button>
				<input
					bind:this={fileInput}
					type="file"
					accept=".pdf,application/pdf"
					multiple
					class="hidden"
					tabindex="-1"
					aria-label="Choose PDFs to add"
					onchange={onFilesPicked}
				/>
			{/if}
		</div>

		{#if uploads.length > 0}
			<div class="px-2 pb-1" role="status" aria-label="PDFs being added">
				{#each uploads as upload (upload.key)}
					<p class="flex min-h-9 items-center gap-2 px-2 text-xs text-muted-foreground">
						<LoaderCircle
							class="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none"
							aria-hidden="true"
						/>
						<span class="min-w-0 truncate"
							>{upload.step === 'reading' ? 'Reading' : 'Saving'} {upload.name}</span
						>
					</p>
				{/each}
			</div>
		{/if}

		{#if shownFiles.length > 0}
			<ErrorBoundary area="doc-tree-file-shelf">
				<ul class="px-1 pb-1" aria-label="PDFs in this project">
					{#each shownFiles as file (file.id)}
						{@const name = fileName(file)}
						{@const failed = file.ocr_status === 'failed'}
						<li class="flex min-w-0 items-center gap-1">
							<button
								type="button"
								onclick={() => openFile(file)}
								class="group flex min-h-[44px] min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1 text-left transition-colors hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none pressable"
								aria-label={`Open ${name}`}
								title={name}
							>
								<FileText
									class="h-4 w-4 shrink-0 {failed
										? 'text-destructive'
										: 'text-muted-foreground'}"
									aria-hidden="true"
								/>
								<span class="min-w-0 flex-1">
									<span class="block truncate text-sm text-foreground"
										>{name}</span
									>
									{#if isReading(file)}
										<span
											class="flex items-center gap-1 text-xs text-muted-foreground"
										>
											<LoaderCircle
												class="h-3 w-3 shrink-0 animate-spin motion-reduce:animate-none"
												aria-hidden="true"
											/>
											Reading…
										</span>
									{:else if failed}
										<span class="block break-words text-xs text-destructive">
											{file.ocr_error?.trim() ||
												'This PDF could not be read.'}
										</span>
									{:else}
										<span class="block truncate text-xs text-muted-foreground">
											{fileFacts(file)}
										</span>
									{/if}
								</span>
							</button>
							{#if failed && canEdit}
								<button
									type="button"
									onclick={() => readAgain(file)}
									disabled={rereadingIds.includes(file.id)}
									class={quietButton}
									aria-label={`Read ${name} again`}
								>
									<RefreshCw
										class="h-3.5 w-3.5 {rereadingIds.includes(file.id)
											? 'animate-spin motion-reduce:animate-none'
											: ''}"
										aria-hidden="true"
									/>
									Read again
								</button>
							{/if}
						</li>
					{/each}
				</ul>
			</ErrorBoundary>
		{:else if loadError}
			<div class="flex items-center gap-2 px-2 pb-1">
				<AlertTriangle class="h-3.5 w-3.5 shrink-0 text-destructive" aria-hidden="true" />
				<p class="min-w-0 flex-1 text-xs text-foreground">{loadError}</p>
				<button type="button" class={quietButton} onclick={() => void loadFiles()}>
					<RefreshCw class="h-3.5 w-3.5" aria-hidden="true" />
					Retry
				</button>
			</div>
		{:else if !loaded}
			<p class="px-2 pb-1 text-xs text-muted-foreground" role="status">Loading files…</p>
		{:else if uploads.length === 0}
			<p class="px-2 pb-1 text-xs text-muted-foreground">
				PDFs you add here or attach in chat are kept here
			</p>
		{/if}
	</section>
{/if}

{#if readerAssetId}
	{#await import('$lib/components/ontology/PdfReaderModal.svelte') then { default: PdfReaderModal }}
		<PdfReaderModal
			bind:isOpen={readerOpen}
			assetId={readerAssetId}
			{canEdit}
			onChanged={() => void loadFiles()}
		/>
	{/await}
{/if}
