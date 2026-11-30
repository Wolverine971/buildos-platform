<!-- apps/web/src/lib/components/ontology/PdfReaderModal.svelte -->
<!--
	Page reader for a PDF kept as a project file: a page strip, the open page as a
	picture, and what BuildOS read from that page beside it.

	A page that carries a chart, picture or scan is read by a paid vision model the
	first time someone opens it, and the reading is saved. This component is the only
	place in the interface that asks for that read, so the rules live here:
	- only the open page is ever read, and only when it is still unread;
	- a page is asked for once, however often the person flips away and back;
	- a page whose read failed waits for the person to press "Try again".
-->
<script lang="ts" module>
	// Pages this interface has already asked to be read, and asks still out, shared by
	// every reader on the page. Keys are `${assetId}:${pageNumber}`.
	const requestedReads = new Set<string>();
	const inflightReads = new Set<string>();
</script>

<script lang="ts">
	import { untrack } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { resolve } from '$app/paths';
	import Modal from '$lib/components/ui/Modal.svelte';
	import ConfirmationModal from '$lib/components/ui/ConfirmationModal.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import { toastService } from '$lib/stores/toast.store';
	import {
		AlertTriangle,
		BarChart3,
		Check,
		ChevronDown,
		ChevronLeft,
		ChevronRight,
		Download,
		List,
		LoaderCircle,
		MoreHorizontal,
		Pencil,
		RefreshCw,
		Trash2,
		X
	} from '$lib/icons/lucide';
	import type { PdfFileView, PdfPagePictureRead, PdfPageView } from '$lib/types/pdf-file';

	interface Props {
		assetId: string;
		isOpen?: boolean;
		canEdit: boolean;
		initialPage?: number;
		onClose?: () => void;
		/** After a rename, a delete, or "Read again". */
		onChanged?: () => void;
	}

	let {
		assetId,
		isOpen = $bindable(false),
		canEdit,
		initialPage,
		onClose,
		onChanged
	}: Props = $props();

	/** What the panel shows for the picture on one page. */
	type PictureState = {
		/**
		 * reading: our read is out. busy: someone else's read is out, check back.
		 * stalled: asked for already and still unread, so only the person can ask again.
		 * none: the page turned out to carry nothing to read.
		 */
		status: 'reading' | 'busy' | 'read' | 'failed' | 'stalled' | 'none';
		text: string;
		checks: number;
	};
	type PageDetail = {
		status: 'loading' | 'ready' | 'failed';
		text: string;
		/** The page's picture kind as the server last reported it for this page. */
		kind: string | null;
	};

	const FILE_POLL_MS = 3_000;
	const BUSY_CHECK_MS = 4_000;
	const BUSY_MAX_CHECKS = 5;

	const PICTURE_COPY: Record<string, { label: string; title: string; reading: string }> = {
		image: {
			label: 'picture',
			title: 'Picture on this page',
			reading: 'Reading the picture…'
		},
		drawing: {
			label: 'chart or drawing',
			title: 'Chart on this page',
			reading: 'Reading the chart…'
		},
		scan: { label: 'scan', title: 'Scanned page', reading: 'Reading the scan…' }
	};
	const FALLBACK_PICTURE_COPY = PICTURE_COPY.image!;
	const pictureCopy = (kind: string) => PICTURE_COPY[kind] ?? FALLBACK_PICTURE_COPY;

	// One look for every header control, the same set the image viewer uses.
	const controlButton =
		'relative inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none';
	const menuItemBase =
		'flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium transition-colors focus-visible:outline-none focus-visible:bg-muted disabled:cursor-not-allowed disabled:opacity-50';
	const menuItem = `${menuItemBase} text-foreground hover:bg-muted`;
	const dangerMenuItem = `${menuItemBase} text-destructive hover:bg-destructive/10`;
	const quietButton =
		'inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none pressable';

	const pageImageSrc = (id: string, page: number) => `/api/onto/assets/${id}/pages/${page}/image`;
	const pageThumbSrc = (id: string, page: number) =>
		`/api/onto/assets/${id}/pages/${page}/image?width=160`;

	// Replaced whole on every load, never edited in place.
	let file = $state.raw<PdfFileView | null>(null);
	let pages = $state.raw<PdfPageView[]>([]);
	let loadError = $state<string | null>(null);
	let currentPage = $state(1);
	let details = $state<Record<number, PageDetail>>({});
	let pictures = $state<Record<number, PictureState>>({});

	let zoomed = $state(false);
	let loadedImagePage = $state<number | null>(null);
	let brokenImagePage = $state<number | null>(null);
	let showContents = $state(false);
	let showMenu = $state(false);
	let showDeleteConfirm = $state(false);
	let name = $state('');
	let jumpValue = $state('1');
	let saving = $state(false);
	let rereading = $state(false);
	let deleting = $state(false);

	let menuRef = $state<HTMLDivElement | null>(null);
	let nameInput = $state<HTMLInputElement | null>(null);
	let stripRef = $state<HTMLDivElement | null>(null);
	let stageRef = $state<HTMLDivElement | null>(null);
	let panelRef = $state<HTMLElement | null>(null);

	// Plain bookkeeping, never rendered. `session` changes whenever the reader opens,
	// closes or switches file, so an answer that arrives late is dropped.
	let session = 0;
	let startPage = 1;
	let fileTimer: ReturnType<typeof setTimeout> | undefined;
	let busyTimer: ReturnType<typeof setTimeout> | undefined;
	/** The newest server view of each page opened in this session. */
	const latestPages = new Map<number, PdfPageView>();
	const warmedImages = new Set<string>();

	const uid = $props.id();
	const readHeadingId = `${uid}-read`;
	const pictureHeadingId = `${uid}-picture`;
	const contentsId = `${uid}-contents`;

	const phase = $derived.by(() => {
		if (!file) return loadError ? 'error' : 'loading';
		if (file.status === 'pending' || file.status === 'processing') return 'reading';
		if (file.status === 'failed') return 'failed';
		return pages.length > 0 ? 'ready' : 'empty';
	});
	const pageByNumber = $derived(new Map(pages.map((page) => [page.page_number, page])));
	const currentIndex = $derived(pages.findIndex((page) => page.page_number === currentPage));
	const totalPages = $derived(file?.page_count ?? pages[pages.length - 1]?.page_number ?? 0);
	const displayName = $derived(file?.name ?? 'PDF');
	const outline = $derived(file?.outline ?? []);

	const detail = $derived(details[currentPage] ?? null);
	const picture = $derived(pictures[currentPage] ?? null);
	const pictureKind = $derived(
		detail?.kind ?? pageByNumber.get(currentPage)?.picture_kind ?? 'none'
	);
	const currentCopy = $derived(pictureCopy(pictureKind));
	// Hidden when the page has nothing to read, and while the page itself failed to load
	// (its "Load text again" comes first; the picture is decided once the page is known).
	const showPicture = $derived(
		pictureKind !== 'none' &&
			picture?.status !== 'none' &&
			!(picture === null && detail?.status === 'failed')
	);
	const busy = $derived(saving || rereading || deleting);

	const readKey = (id: string, page: number) => `${id}:${page}`;

	function closeModal() {
		if (deleting) return;
		isOpen = false;
		onClose?.();
	}

	function resetReader() {
		session += 1;
		clearTimeout(fileTimer);
		clearTimeout(busyTimer);
		latestPages.clear();
		file = null;
		pages = [];
		loadError = null;
		details = {};
		pictures = {};
		currentPage = 1;
		jumpValue = '1';
		zoomed = false;
		loadedImagePage = null;
		brokenImagePage = null;
		showContents = false;
		showMenu = false;
		showDeleteConfirm = false;
	}

	// Opening (or switching file while open) starts a fresh session; closing ends it.
	$effect(() => {
		const id = assetId;
		if (!isOpen || !id) return;
		untrack(() => {
			resetReader();
			startPage = initialPage ?? 1;
			void loadFile(id, session);
		});
		return () => {
			session += 1;
			clearTimeout(fileTimer);
			clearTimeout(busyTimer);
		};
	});

	async function loadFile(id: string, token: number) {
		// The server's own words when it answers; a dropped connection gets the plain line.
		let failure = 'This PDF could not be opened.';
		try {
			const response = await fetch(`/api/onto/assets/${id}/pages`);
			const payload = await response.json().catch(() => null);
			if (token !== session) return;
			const nextFile: PdfFileView | null = payload?.data?.file ?? null;
			if (!response.ok || !nextFile) {
				if (typeof payload?.error === 'string') failure = payload.error;
				throw new Error(failure);
			}
			const nextPages: PdfPageView[] = Array.isArray(payload?.data?.pages)
				? payload.data.pages
				: [];
			file = nextFile;
			pages = nextPages;
			loadError = null;
			if (!nameInput || document.activeElement !== nameInput) name = nextFile.name;

			if (nextFile.status === 'pending' || nextFile.status === 'processing') {
				fileTimer = setTimeout(() => void loadFile(id, token), FILE_POLL_MS);
				return;
			}
			if (nextFile.status === 'failed' || nextPages.length === 0) return;

			// Readings saved earlier show at once; nothing here asks for a new one.
			pictures = {};
			for (const page of nextPages) syncPicture(id, page);
			const first = nextPages[0]!.page_number;
			const last = nextPages[nextPages.length - 1]!.page_number;
			currentPage = pageByNumber.has(startPage)
				? startPage
				: Math.min(last, Math.max(first, startPage));
			openPage(currentPage);
		} catch {
			if (token !== session) return;
			if (file && (file.status === 'pending' || file.status === 'processing')) {
				// A dropped check while the worker reads: keep checking.
				fileTimer = setTimeout(() => void loadFile(id, token), FILE_POLL_MS);
				return;
			}
			loadError = failure;
		}
	}

	async function fetchPage(id: string, page: number): Promise<PdfPageView> {
		const response = await fetch(`/api/onto/assets/${id}/pages/${page}`);
		const payload = await response.json().catch(() => null);
		const view: PdfPageView | null = payload?.data?.page ?? null;
		if (!response.ok || !view) {
			throw new Error(payload?.error ?? 'This page could not be loaded.');
		}
		return view;
	}

	/** Show what the server says about a page's picture. Never asks for a read. */
	function syncPicture(id: string, page: PdfPageView) {
		const n = page.page_number;
		if (page.picture_kind === 'none') {
			delete pictures[n];
			return;
		}
		const key = readKey(id, n);
		if (inflightReads.has(key)) {
			// Our own ask is still out (it can outlive a close and reopen). Its answer, or
			// a later check, settles this page.
			if (!pictures[n]) pictures[n] = { status: 'busy', text: '', checks: 0 };
			return;
		}
		switch (page.picture_status) {
			case 'read':
				pictures[n] = { status: 'read', text: page.picture_text ?? '', checks: 0 };
				break;
			case 'failed':
				pictures[n] = { status: 'failed', text: '', checks: 0 };
				break;
			case 'reading':
				pictures[n] = { status: 'busy', text: '', checks: pictures[n]?.checks ?? 0 };
				break;
			case 'unread':
				// Unread and never asked for: the read starts when the person opens the page.
				// Unread although we asked: do not ask again without the person.
				if (requestedReads.has(key)) {
					pictures[n] = { status: 'stalled', text: '', checks: 0 };
				} else {
					delete pictures[n];
				}
				break;
			default:
				pictures[n] = { status: 'none', text: '', checks: 0 };
		}
	}

	function openPage(n: number) {
		clearTimeout(busyTimer);
		jumpValue = String(n);
		const known = details[n];
		if (!known || known.status === 'failed') void loadPage(n);
		else if (known.status === 'ready') settlePicture(n);

		// Warm the next page's picture so the arrow feels instant. Showing a page is free;
		// only reading its picture is paid, and that waits until the page is opened.
		const next = pages[currentIndex + 1]?.page_number;
		const id = assetId;
		if (next !== undefined && !warmedImages.has(readKey(id, next))) {
			warmedImages.add(readKey(id, next));
			new Image().src = pageImageSrc(id, next);
		}
	}

	async function loadPage(n: number) {
		const id = assetId;
		const token = session;
		details[n] = { status: 'loading', text: '', kind: null };
		try {
			const page = await fetchPage(id, n);
			if (token !== session) return;
			latestPages.set(n, page);
			details[n] = { status: 'ready', text: page.text ?? '', kind: page.picture_kind };
			syncPicture(id, page);
		} catch {
			if (token !== session) return;
			details[n] = { status: 'failed', text: '', kind: null };
			return;
		}
		settlePicture(n);
	}

	/**
	 * The one place a read starts by itself: the page is the open one, the server just
	 * said its picture is unread, and this interface has never asked for it.
	 */
	function settlePicture(n: number) {
		if (currentPage !== n) return;
		const state = pictures[n];
		if (state?.status === 'busy') {
			scheduleBusyCheck(n);
			return;
		}
		const page = latestPages.get(n);
		if (state || !page || page.picture_kind === 'none') return;
		if (page.picture_status === 'unread' && !requestedReads.has(readKey(assetId, n))) {
			void readPicture(n);
		}
	}

	async function readPicture(n: number) {
		const id = assetId;
		const key = readKey(id, n);
		if (inflightReads.has(key)) return;
		inflightReads.add(key);
		requestedReads.add(key);
		const token = session;
		if (currentPage === n) clearTimeout(busyTimer);
		pictures[n] = { status: 'reading', text: '', checks: 0 };

		let next: PictureState = { status: 'failed', text: '', checks: 0 };
		try {
			const response = await fetch(`/api/onto/assets/${id}/pages/${n}/read`, {
				method: 'POST'
			});
			const payload = await response.json().catch(() => null);
			const result: PdfPagePictureRead | null = payload?.data?.picture ?? null;
			if (response.ok && result) {
				if (result.status === 'read') {
					next = { status: 'read', text: result.text ?? '', checks: 0 };
				} else if (result.status === 'busy') {
					next = { status: 'busy', text: '', checks: 0 };
				} else if (result.status === 'none') {
					next = { status: 'none', text: '', checks: 0 };
				}
			}
		} catch {
			// Shown as "could not be read"; the person decides whether to try again.
		} finally {
			inflightReads.delete(key);
		}
		if (token !== session) return;
		pictures[n] = next;
		if (currentPage === n) scheduleBusyCheck(n);
	}

	/** Someone else is reading this page: look again in a few seconds, a few times. */
	function scheduleBusyCheck(n: number) {
		clearTimeout(busyTimer);
		const state = pictures[n];
		if (!state || state.status !== 'busy') return;
		if (state.checks >= BUSY_MAX_CHECKS) {
			pictures[n] = { status: 'stalled', text: '', checks: 0 };
			return;
		}
		const id = assetId;
		const token = session;
		busyTimer = setTimeout(async () => {
			if (token !== session || currentPage !== n) return;
			const waiting = pictures[n];
			if (!waiting || waiting.status !== 'busy') return;
			waiting.checks += 1;
			try {
				const page = await fetchPage(id, n);
				if (token !== session) return;
				latestPages.set(n, page);
				details[n] = { status: 'ready', text: page.text ?? '', kind: page.picture_kind };
				syncPicture(id, page);
			} catch {
				if (token !== session) return;
				// A dropped check counts; the next one tries again.
			}
			// Still busy: wait again, or stop saying "Reading…" once the checks run out.
			settlePicture(n);
		}, BUSY_CHECK_MS);
	}

	function goTo(n: number) {
		if (phase !== 'ready' || deleting) return;
		if (n === currentPage || !pageByNumber.has(n)) {
			jumpValue = String(currentPage);
			return;
		}
		showMenu = false;
		zoomed = false;
		currentPage = n;
		stageRef?.scrollTo?.({ top: 0, left: 0 });
		panelRef?.scrollTo?.({ top: 0 });
		openPage(n);
	}

	function step(delta: number) {
		const next = pages[currentIndex + delta];
		if (next) goTo(next.page_number);
	}

	function commitJump() {
		const wanted = Number.parseInt(jumpValue, 10);
		const first = pages[0]?.page_number;
		const last = pages[pages.length - 1]?.page_number;
		if (!Number.isFinite(wanted) || first === undefined || last === undefined) {
			jumpValue = String(currentPage);
			return;
		}
		goTo(Math.min(last, Math.max(first, wanted)));
		jumpValue = String(currentPage);
	}

	function handleJumpKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			event.preventDefault();
			commitJump();
		} else if (event.key === 'Escape') {
			// Put the number back instead of closing the reader.
			event.preventDefault();
			jumpValue = String(currentPage);
			(event.currentTarget as HTMLInputElement).blur();
		}
	}

	// Keep the open page's thumbnail in view. Scrolls the strip only, on whichever axis
	// it runs (down the side on a wide screen, across under the page on a phone).
	$effect(() => {
		const strip = stripRef;
		const n = currentPage;
		if (!strip || phase !== 'ready') return;
		const thumb = strip.querySelector<HTMLElement>(`[data-page="${n}"]`);
		if (!thumb) return;
		strip.scrollTo?.({
			left: thumb.offsetLeft - strip.clientWidth / 2 + thumb.clientWidth / 2,
			top: thumb.offsetTop - strip.clientHeight / 2 + thumb.clientHeight / 2,
			behavior: prefersReducedMotion.current ? 'auto' : 'smooth'
		});
	});

	/** Save the name on blur or Enter; a blank name falls back to the file's own name. */
	async function commitName() {
		const current = file;
		if (!current || !canEdit) return;
		const id = current.id;
		const nextCaption = name.trim() || null;
		if (nextCaption === current.name) {
			name = current.name;
			return;
		}
		saving = true;
		try {
			const response = await fetch(`/api/onto/assets/${id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ caption: nextCaption })
			});
			const payload = await response.json().catch(() => null);
			if (!response.ok) throw new Error(payload?.error ?? 'This PDF could not be renamed.');
			const saved = payload?.data?.asset;
			const nextName =
				(typeof saved?.caption === 'string' && saved.caption.trim()) ||
				(typeof saved?.original_filename === 'string' && saved.original_filename) ||
				nextCaption ||
				current.name;
			if (file?.id === id) {
				file = { ...file, name: nextName };
				name = nextName;
			}
			onChanged?.();
		} catch (error) {
			if (file?.id === id) name = file.name;
			toastService.error(
				error instanceof Error ? error.message : 'This PDF could not be renamed.'
			);
		} finally {
			saving = false;
		}
	}

	function handleNameKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			event.preventDefault();
			nameInput?.blur();
		} else if (event.key === 'Escape') {
			// Put the name back instead of closing the reader (Modal skips handled Escapes).
			event.preventDefault();
			name = file?.name ?? '';
			nameInput?.blur();
		}
	}

	function startRename() {
		showMenu = false;
		nameInput?.focus();
		nameInput?.select();
	}

	/** Have the worker read the whole file again. Picture readings already paid for are kept. */
	async function readFileAgain() {
		showMenu = false;
		const id = assetId;
		if (!id || !canEdit || rereading) return;
		rereading = true;
		try {
			const response = await fetch(`/api/onto/assets/${id}/ocr/reprocess`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ force_overwrite: false })
			});
			const payload = await response.json().catch(() => null);
			if (!response.ok) {
				throw new Error(payload?.error ?? 'This PDF could not be read again.');
			}
			toastService.success('Reading this PDF again');
			onChanged?.();
			if (id !== assetId || !isOpen) return;
			// Same session, back to "Reading this PDF…", and return to this page after.
			clearTimeout(fileTimer);
			clearTimeout(busyTimer);
			startPage = currentPage;
			latestPages.clear();
			details = {};
			if (file) file = { ...file, status: 'pending', error: null };
			void loadFile(id, session);
		} catch (error) {
			toastService.error(
				error instanceof Error ? error.message : 'This PDF could not be read again.'
			);
		} finally {
			rereading = false;
		}
	}

	async function handleDeleteConfirmed() {
		const id = assetId;
		if (!id || !canEdit) return;
		deleting = true;
		try {
			const response = await fetch(`/api/onto/assets/${id}`, { method: 'DELETE' });
			const payload = await response.json().catch(() => null);
			if (!response.ok) throw new Error(payload?.error ?? 'This PDF could not be deleted.');
			toastService.success('PDF deleted');
			showDeleteConfirm = false;
			onChanged?.();
			deleting = false;
			closeModal();
		} catch (error) {
			toastService.error(
				error instanceof Error ? error.message : 'This PDF could not be deleted.'
			);
		} finally {
			deleting = false;
		}
	}

	function handleWindowClick(event: MouseEvent) {
		if (showMenu && menuRef && !menuRef.contains(event.target as Node)) {
			showMenu = false;
		}
	}

	function handleWindowKeydown(event: KeyboardEvent) {
		if (!isOpen || phase !== 'ready' || showDeleteConfirm || showMenu) return;
		if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
		const target = event.target;
		if (
			target instanceof Element &&
			target.closest('input, textarea, select, [contenteditable="true"]')
		) {
			return;
		}
		switch (event.key) {
			case 'ArrowLeft':
			case 'ArrowUp':
			case 'PageUp':
				step(-1);
				break;
			case 'ArrowRight':
			case 'ArrowDown':
			case 'PageDown':
				step(1);
				break;
			case 'Home':
				if (pages[0]) goTo(pages[0].page_number);
				break;
			case 'End': {
				const last = pages[pages.length - 1];
				if (last) goTo(last.page_number);
				break;
			}
			default:
				return;
		}
		event.preventDefault();
	}

	function countLabel(count: number, one: string, many: string) {
		return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
	}
</script>

<svelte:window onclick={handleWindowClick} onkeydown={handleWindowKeydown} />

<Modal
	bind:isOpen
	size="full"
	variant="bottom-sheet"
	presentation="immersive"
	enableGestures={false}
	showDragHandle={false}
	contentScrollable={false}
	onClose={closeModal}
	onBeforeClose={() => !deleting}
	ariaLabel={displayName}
>
	{#snippet header()}
		<div
			class="relative z-10 flex flex-shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-muted px-3 py-2 sm:px-4"
		>
			<div class="order-1 min-w-0 flex-1">
				{#if file && canEdit}
					<div class="group relative flex items-center">
						<input
							bind:this={nameInput}
							bind:value={name}
							type="text"
							aria-label="File name"
							placeholder={file.name}
							disabled={deleting}
							onblur={commitName}
							onkeydown={handleNameKeydown}
							class="-ml-1.5 w-full truncate rounded-md border border-transparent bg-transparent py-0.5 pl-1.5 pr-7 text-base font-medium text-foreground outline-none transition-colors placeholder:text-foreground hover:border-border focus:border-accent focus:bg-background focus:ring-1 focus:ring-ring motion-reduce:transition-none"
						/>
						<Pencil
							class="pointer-events-none absolute right-2 h-3.5 w-3.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-0 motion-reduce:transition-none"
							aria-hidden="true"
						/>
					</div>
				{:else if file}
					<h2 class="truncate text-base font-medium text-foreground">{displayName}</h2>
				{:else}
					<div class="my-1 h-4 w-48 max-w-full animate-pulse rounded bg-card"></div>
				{/if}

				<div
					class="mt-1 flex min-h-4 min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground"
				>
					{#if phase === 'ready'}
						<span class="tabular-nums" aria-live="polite"
							>Page {currentPage} of {totalPages}</span
						>
						{#if file?.picture_pages}
							<span aria-hidden="true">·</span>
							<span class="tabular-nums"
								>{file.picture_pages.toLocaleString('en-US')} with charts or scans</span
							>
						{/if}
					{:else if phase === 'reading'}
						<span>Reading…</span>
					{/if}
				</div>
			</div>

			{#if phase === 'ready'}
				<div
					class="order-3 flex w-full items-center justify-center gap-1 lg:order-2 lg:w-auto"
				>
					<button
						type="button"
						class="{controlButton} w-11"
						onclick={() => step(-1)}
						disabled={currentIndex <= 0 || deleting}
						aria-label="Previous page"
						title="Previous page (←)"
					>
						<ChevronLeft class="h-5 w-5" aria-hidden="true" />
					</button>
					<input
						bind:value={jumpValue}
						type="text"
						inputmode="numeric"
						autocomplete="off"
						aria-label="Go to page"
						title="Go to page"
						onblur={commitJump}
						onkeydown={handleJumpKeydown}
						onfocus={(event) => event.currentTarget.select()}
						class="h-9 w-14 rounded-md border border-border bg-background px-1 text-center text-sm tabular-nums text-foreground shadow-ink-inner outline-none focus:border-accent focus:ring-1 focus:ring-ring"
					/>
					<span class="text-xs tabular-nums text-muted-foreground" aria-hidden="true"
						>of {totalPages}</span
					>
					<button
						type="button"
						class="{controlButton} w-11"
						onclick={() => step(1)}
						disabled={currentIndex >= pages.length - 1 || deleting}
						aria-label="Next page"
						title="Next page (→)"
					>
						<ChevronRight class="h-5 w-5" aria-hidden="true" />
					</button>
				</div>
			{/if}

			<div class="order-2 flex shrink-0 items-center gap-1 lg:order-3">
				{#if file}
					<a
						href={resolve('/api/onto/assets/[id]/render?download=1', { id: file.id })}
						download
						class="{controlButton} px-3 text-sm font-medium"
						aria-label="Download PDF"
						title="Download"
					>
						<Download class="h-4 w-4" aria-hidden="true" />
						<span class="hidden sm:inline">Download</span>
					</a>
				{/if}

				{#if file && canEdit}
					<div
						class="relative"
						bind:this={menuRef}
						onkeydown={(event) => {
							if (event.key === 'Escape' && showMenu) {
								event.preventDefault();
								showMenu = false;
							}
						}}
						role="presentation"
					>
						<button
							type="button"
							class="{controlButton} w-11"
							onclick={() => (showMenu = !showMenu)}
							disabled={busy}
							aria-label="More file actions"
							aria-haspopup="menu"
							aria-expanded={showMenu}
							title="More"
						>
							<MoreHorizontal class="h-4 w-4" aria-hidden="true" />
						</button>

						{#if showMenu}
							<div
								class="absolute right-0 top-full z-20 mt-1 w-52 overflow-hidden rounded-lg border border-border bg-card py-1 shadow-ink-strong tx tx-frame tx-weak"
								role="menu"
							>
								<button
									type="button"
									class={menuItem}
									role="menuitem"
									onclick={startRename}
								>
									<Pencil
										class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
										aria-hidden="true"
									/>
									Rename
								</button>
								<button
									type="button"
									class={menuItem}
									role="menuitem"
									onclick={readFileAgain}
									disabled={rereading || phase === 'reading'}
								>
									<RefreshCw
										class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
										aria-hidden="true"
									/>
									Read again
								</button>
								<div class="my-1 border-t border-border/60"></div>
								<button
									type="button"
									class={dangerMenuItem}
									role="menuitem"
									onclick={() => {
										showMenu = false;
										showDeleteConfirm = true;
									}}
								>
									<Trash2 class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
									Delete PDF
								</button>
							</div>
						{/if}
					</div>
				{/if}

				<button
					type="button"
					onclick={closeModal}
					class="{controlButton} w-11"
					aria-label="Close dialog"
				>
					<X class="h-4 w-4" aria-hidden="true" />
				</button>
			</div>
		</div>
	{/snippet}

	{#if phase === 'loading'}
		<div
			class="flex flex-1 items-center justify-center gap-2 p-8 text-sm text-muted-foreground"
			role="status"
		>
			<LoaderCircle
				class="h-4 w-4 animate-spin motion-reduce:animate-none"
				aria-hidden="true"
			/>
			Opening this PDF…
		</div>
	{:else if phase === 'error'}
		<div class="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
			<AlertTriangle class="h-5 w-5 text-destructive" aria-hidden="true" />
			<p class="text-sm text-foreground">{loadError}</p>
			<button
				type="button"
				class={quietButton}
				onclick={() => {
					loadError = null;
					void loadFile(assetId, session);
				}}
			>
				<RefreshCw class="h-3.5 w-3.5" aria-hidden="true" />
				Try again
			</button>
		</div>
	{:else if phase === 'reading'}
		<div
			class="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center"
			role="status"
		>
			<LoaderCircle
				class="h-5 w-5 animate-spin text-muted-foreground motion-reduce:animate-none"
				aria-hidden="true"
			/>
			<p class="text-sm text-foreground">Reading this PDF…</p>
			{#if file?.page_count && file.pages_read !== null}
				<p class="text-xs tabular-nums text-muted-foreground">
					{file.pages_read.toLocaleString('en-US')} of {countLabel(
						file.page_count,
						'page',
						'pages'
					)} read
				</p>
			{:else}
				<p class="text-xs text-muted-foreground">The pages show here when it is done.</p>
			{/if}
		</div>
	{:else if phase === 'failed'}
		<div class="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
			<AlertTriangle class="h-5 w-5 text-destructive" aria-hidden="true" />
			<p class="max-w-md text-sm text-foreground">
				{file?.error || 'This PDF could not be read.'}
			</p>
			{#if canEdit}
				<button
					type="button"
					class={quietButton}
					onclick={readFileAgain}
					disabled={rereading}
				>
					<RefreshCw class="h-3.5 w-3.5" aria-hidden="true" />
					Read again
				</button>
			{/if}
		</div>
	{:else if phase === 'empty'}
		<div class="flex flex-1 items-center justify-center p-8 text-center">
			<p class="text-sm text-muted-foreground">This PDF has no pages to show.</p>
		</div>
	{:else}
		<!-- Wide: strip | page | reading, each scrolling by itself. Phone: one column that
			 scrolls, page first, then the strip across, then the reading. -->
		<div class="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
			<nav
				class="order-2 flex shrink-0 flex-col border-y border-border bg-muted/30 lg:order-none lg:border-y-0 lg:border-r {showContents
					? 'lg:w-60'
					: 'lg:w-32'}"
				aria-label="Pages"
			>
				{#if outline.length > 0}
					<div class="border-b border-border">
						<button
							type="button"
							class="flex min-h-[44px] w-full items-center gap-2 px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
							onclick={() => (showContents = !showContents)}
							aria-expanded={showContents}
							aria-controls={contentsId}
						>
							<List class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
							Contents
							<ChevronDown
								class="ml-auto h-3.5 w-3.5 shrink-0 transition-transform motion-reduce:transition-none {showContents
									? 'rotate-180'
									: ''}"
								aria-hidden="true"
							/>
						</button>
						{#if showContents}
							<ol
								id={contentsId}
								class="max-h-48 overflow-y-auto px-1 pb-2 lg:max-h-64"
							>
								<!-- eslint-disable-next-line svelte/require-each-key -- Outline entries carry no id, and a title or page can repeat. -->
								{#each outline as entry}
									<li style:padding-left={`${Math.min(entry.depth, 3) * 0.5}rem`}>
										{#if entry.page !== null && pageByNumber.has(entry.page)}
											{@const target = entry.page}
											<button
												type="button"
												class="flex min-h-9 w-full items-baseline gap-2 rounded-md px-2 py-1 text-left text-xs text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
												onclick={() => goTo(target)}
												aria-label={`${entry.title}, page ${target}`}
											>
												<span class="min-w-0 flex-1 break-words"
													>{entry.title}</span
												>
												<span
													class="shrink-0 text-2xs tabular-nums text-muted-foreground"
													>{target}</span
												>
											</button>
										{:else}
											<span
												class="block px-2 py-1 text-xs break-words text-muted-foreground"
												>{entry.title}</span
											>
										{/if}
									</li>
								{/each}
							</ol>
						{/if}
					</div>
				{/if}

				<div
					bind:this={stripRef}
					class="relative flex gap-1 overflow-x-auto p-2 lg:min-h-0 lg:flex-1 lg:flex-col lg:overflow-x-hidden lg:overflow-y-auto"
				>
					{#each pages as page (page.page_number)}
						{@const n = page.page_number}
						{@const active = n === currentPage}
						{@const marked = page.picture_kind !== 'none'}
						<button
							type="button"
							data-page={n}
							class="group w-16 shrink-0 rounded-lg p-1 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none lg:w-24 lg:self-center {active
								? 'bg-accent/10'
								: 'hover:bg-muted'}"
							onclick={() => goTo(n)}
							disabled={deleting}
							aria-label={marked
								? `Go to page ${n}, has a ${pictureCopy(page.picture_kind).label}`
								: `Go to page ${n}`}
							aria-current={active ? 'page' : undefined}
						>
							<span
								class="relative block aspect-[3/4] overflow-hidden rounded border bg-card {active
									? 'border-accent ring-1 ring-accent'
									: 'border-border group-hover:border-foreground/20'}"
							>
								<img
									src={pageThumbSrc(assetId, n)}
									alt=""
									loading="lazy"
									decoding="async"
									class="h-full w-full object-contain"
								/>
								{#if marked}
									<span
										class="absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-accent text-accent-foreground shadow-ink"
									>
										<BarChart3 class="h-2.5 w-2.5" aria-hidden="true" />
									</span>
								{/if}
							</span>
							<span
								class="mt-1 block text-2xs tabular-nums {active
									? 'font-medium text-foreground'
									: 'text-muted-foreground'}">{n}</span
							>
						</button>
					{/each}
				</div>
			</nav>

			<div
				class="relative order-1 shrink-0 bg-muted/30 lg:order-none lg:min-h-0 lg:min-w-0 lg:flex-1 lg:shrink"
			>
				<div
					bind:this={stageRef}
					class="overflow-auto p-3 lg:absolute lg:inset-0 lg:p-4 {loadedImagePage ===
						currentPage || brokenImagePage === currentPage
						? ''
						: 'animate-pulse motion-reduce:animate-none'}"
					aria-busy={loadedImagePage !== currentPage && brokenImagePage !== currentPage}
				>
					{#if brokenImagePage === currentPage}
						<p class="p-6 text-center text-sm text-muted-foreground">
							The picture of this page could not be loaded.
						</p>
					{:else}
						{#key currentPage}
							{@const n = currentPage}
							{@const size = pageByNumber.get(n)}
							<button
								type="button"
								class="mx-auto block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring {zoomed
									? 'w-[200%] cursor-zoom-out lg:w-full'
									: 'w-full cursor-zoom-in lg:flex lg:h-full lg:items-start lg:justify-center'}"
								onclick={() => (zoomed = !zoomed)}
								aria-pressed={zoomed}
								title={zoomed ? 'Fit the page' : 'Zoom in'}
							>
								<img
									src={pageImageSrc(assetId, n)}
									alt={`Page ${n} of ${displayName}`}
									width={size?.image_width ?? undefined}
									height={size?.image_height ?? undefined}
									draggable="false"
									onload={() => (loadedImagePage = n)}
									onerror={() => (brokenImagePage = n)}
									class="h-auto w-full select-none rounded-lg border border-border bg-card shadow-ink transition-opacity duration-150 motion-reduce:transition-none {zoomed
										? ''
										: 'lg:max-h-full lg:w-auto lg:max-w-full lg:object-contain'} {loadedImagePage ===
									n
										? 'opacity-100'
										: 'opacity-0'}"
								/>
								<span class="sr-only">{zoomed ? 'Fit the page' : 'Zoom in'}</span>
							</button>
						{/key}
					{/if}
				</div>
			</div>

			<aside
				bind:this={panelRef}
				class="order-3 border-border bg-card p-4 lg:order-none lg:w-[22rem] lg:shrink-0 lg:overflow-y-auto lg:border-l"
				aria-label={`What BuildOS read on page ${currentPage}`}
			>
				<ErrorBoundary area="pdf-reader-page" resetKey={currentPage}>
					<!-- What the picture shows comes first: the page text below can run long. -->
					{#if showPicture}
						<section
							class="mb-4 border-b border-border pb-4"
							aria-labelledby={pictureHeadingId}
						>
							<div class="flex items-center gap-2">
								<BarChart3
									class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
									aria-hidden="true"
								/>
								<h3
									id={pictureHeadingId}
									class="text-xs font-medium text-muted-foreground"
								>
									{currentCopy.title}
								</h3>
								{#if picture?.status === 'read'}
									<span
										class="ml-auto inline-flex items-center gap-1 text-2xs font-medium text-success"
									>
										<Check class="h-3 w-3" aria-hidden="true" />
										Read
									</span>
								{/if}
							</div>

							{#if picture?.status === 'read'}
								{#if picture.text.trim()}
									<p
										class="mt-2 select-text whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground"
									>
										{picture.text}
									</p>
									<p class="mt-2 text-2xs text-muted-foreground">
										Read from the picture of this page. Check exact numbers
										against the page.
									</p>
								{:else}
									<p class="mt-2 text-sm text-muted-foreground">
										Nothing readable was found in it.
									</p>
								{/if}
							{:else if picture?.status === 'failed' || picture?.status === 'stalled'}
								<p class="mt-2 text-sm text-foreground">
									{picture.status === 'failed'
										? 'This picture could not be read.'
										: 'This picture has not been read yet.'}
								</p>
								<button
									type="button"
									class="{quietButton} mt-2"
									onclick={() => void readPicture(currentPage)}
								>
									<RefreshCw class="h-3.5 w-3.5" aria-hidden="true" />
									Try again
								</button>
							{:else}
								<p
									class="mt-2 flex items-center gap-2 text-sm text-muted-foreground"
									role="status"
								>
									<LoaderCircle
										class="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none"
										aria-hidden="true"
									/>
									{picture?.status === 'busy' ? 'Reading…' : currentCopy.reading}
								</p>
							{/if}
						</section>
					{/if}
					<section aria-labelledby={readHeadingId}>
						<h3 id={readHeadingId} class="text-xs font-medium text-muted-foreground">
							What BuildOS read
						</h3>
						{#if detail?.status === 'ready'}
							{#if detail.text.trim()}
								<p
									class="mt-2 select-text whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground"
								>
									{detail.text}
								</p>
							{:else}
								<p class="mt-2 text-sm text-muted-foreground">
									No text was found on this page.
								</p>
							{/if}
						{:else if detail?.status === 'failed'}
							<p class="mt-2 text-sm text-foreground">
								The text of this page could not be loaded.
							</p>
							<button
								type="button"
								class="{quietButton} mt-2"
								onclick={() => void loadPage(currentPage)}
							>
								<RefreshCw class="h-3.5 w-3.5" aria-hidden="true" />
								Load text again
							</button>
						{:else}
							<div
								class="mt-3 space-y-2"
								role="status"
								aria-label="Loading page text"
							>
								<div class="h-3 w-full animate-pulse rounded bg-muted"></div>
								<div class="h-3 w-11/12 animate-pulse rounded bg-muted"></div>
								<div class="h-3 w-2/3 animate-pulse rounded bg-muted"></div>
							</div>
						{/if}
					</section>
				</ErrorBoundary>
			</aside>
		</div>
	{/if}
</Modal>

<ConfirmationModal
	isOpen={showDeleteConfirm}
	title="Delete PDF"
	confirmText="Delete PDF"
	confirmVariant="danger"
	loading={deleting}
	loadingText="Deleting"
	icon="danger"
	onconfirm={handleDeleteConfirmed}
	oncancel={() => (showDeleteConfirm = false)}
>
	{#snippet content()}
		<p class="text-sm text-muted-foreground">
			This permanently deletes {displayName}, its pages, and what was read from them.
		</p>
	{/snippet}
</ConfirmationModal>
