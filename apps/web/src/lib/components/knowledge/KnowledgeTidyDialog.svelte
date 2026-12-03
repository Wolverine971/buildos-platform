<!-- apps/web/src/lib/components/knowledge/KnowledgeTidyDialog.svelte -->
<!--
	"Tidy up around one entry" (tasker 174). From one organization: find the saved entries that
	are the same thing under another name, the ones that belong under it and the ones saved by
	mistake, and show all of it as one list to approve.

	Four steps. Intro says what it does and what it costs (Start is the only paid press, plus
	"Try again" after a failure). Working shows the run as it goes, one row per step (what the
	free scan found, what the AI picked, the candidates being sorted), and can be cancelled.
	Review is two columns: what is suggested, with a checkbox on each change, and the picture of
	the entry after Apply; the run's steps stay behind "How this was found". Apply sends one
	batch; one Undo (in the toast) puts the whole batch back. When some of the batch could not
	be done the dialog stays open and says which.

	What is ticked and what it turns into lives in tidy-plan.ts; the words for each step of the
	run live in tidy-progress.ts. Mount this only while open (the
	parent wraps it in {#if}). `onDone` runs after an apply and again after an undo, so the
	parent can reload.
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import type { Attachment } from 'svelte/attachments';
	import Modal from '$lib/components/ui/Modal.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import {
		AlertTriangle,
		Check,
		ChevronDown,
		ChevronRight,
		ListChecks,
		Loader2,
		Undo2
	} from '$lib/icons/lucide';
	import { toastService } from '$lib/stores/toast.store';
	import KnowledgeWrongKind from './KnowledgeWrongKind.svelte';
	import {
		knowledgeApi,
		type TidyApplyResult,
		type TidyProgress,
		type TidyProposal,
		type WrongKindSuspect
	} from './knowledge-client';
	import { tidyProgressRows, tidyProgressSummary, type TidyProgressRow } from './tidy-progress';
	import {
		TIDY_NAME_MAX,
		editTidyRename,
		fileTidyHideInstead,
		fileTidyMergeEntryInstead,
		formatTidyCost,
		initialTidySelection,
		pickTidyMergeName,
		setTidyUnsure,
		tidyCountsHint,
		tidyDoneLine,
		tidyMergeEntryChoice,
		tidyMergedEntries,
		tidyMergeName,
		tidyNameOptions,
		tidyPlan,
		tidyTree,
		toggleTidyFile,
		toggleTidyHide,
		toggleTidyMergeEntry,
		toggleTidyMergeGroup,
		toggleTidyRename,
		type TidySelection,
		type TidyTreeNode
	} from './tidy-plan';

	interface Props {
		/** The organization to tidy up around. */
		entity: { id: string; name: string };
		onClose: () => void;
		/** Called after a batch is applied, and again after it is undone. */
		onDone?: (result: TidyApplyResult) => void;
		/**
		 * The start screen found it was a person you have, and you merged it in: the organization
		 * is gone. The dialog closes; the parent can open that person.
		 */
		onMergedInto?: (personId: string) => void;
	}

	let { entity, onClose, onDone, onMergedInto }: Props = $props();

	const uid = $props.id();

	type Step = 'intro' | 'working' | 'failed' | 'review' | 'leftover';
	let step = $state<Step>('intro');
	/** How many runs are left today and what one costs. Null when it could not be read. */
	let status = $state.raw<{
		runs_left: number;
		daily_runs: number;
		estimate_usd: number;
		/** Free: this organization looks like a person you have ("Holland" and Steve Holland). */
		wrong_kind?: WrongKindSuspect | null;
	} | null>(null);
	let statusLoading = $state(true);
	/** What the run has reported so far, in order. Kept after it finishes, for the review. */
	let events = $state.raw<TidyProgress[]>([]);
	/** "How this was found" is opened up on the review. */
	let trailOpen = $state(false);
	let error = $state<string | null>(null);
	let proposal = $state.raw<TidyProposal | null>(null);
	let selection = $state.raw<TidySelection | null>(null);
	let applying = $state(false);
	/** A batch that applied with some of it left over. */
	let result = $state.raw<TidyApplyResult | null>(null);
	/** Ticked changes that did not fit in the batch that was sent. */
	let heldBack = $state(0);
	let undoing = $state(false);

	const busy = $derived(step === 'working' || applying || undoing);
	const liveRows = $derived(tidyProgressRows(events));
	const doneRows = $derived(tidyProgressRows(events, true));
	const foundLine = $derived(tidyProgressSummary(events));
	const noRuns = $derived(status !== null && status.runs_left <= 0);
	const cost = $derived(status ? formatTidyCost(status.estimate_usd) : null);
	const plan = $derived(proposal && selection ? tidyPlan(proposal, selection) : null);
	const tree = $derived(proposal && selection ? tidyTree(proposal, selection) : null);
	/**
	 * The name a filing's parent will carry: a card that is about to take others in is shown
	 * by the name picked for it, so the row reads the way the result will.
	 */
	function parentName(row: { parent_id: string; parent_name: string }): string {
		const group = proposal?.merges.find((merge) => merge.keep.id === row.parent_id);
		if (!group || !selection || !tidyMergedEntries(group, selection).length)
			return row.parent_name;
		return tidyMergeName(group, selection);
	}
	const nothingFound = $derived(
		proposal !== null &&
			!proposal.merges.length &&
			!proposal.file.length &&
			!proposal.rename.length &&
			!proposal.hide.length &&
			!proposal.unsure.length
	);
	const wide = $derived(step === 'review' && !nothingFound);

	function plural(n: number, one: string, many = `${one}s`) {
		return `${n.toLocaleString()} ${n === 1 ? one : many}`;
	}

	/** The quiet line under the list: what was looked at and deliberately not touched. */
	function leftAlone(found: TidyProposal): string {
		const parts: string[] = [];
		if (found.left_alone) {
			const sample = found.left_alone_sample.slice(0, 3);
			const names = sample.length
				? ` (${sample.join(', ')}${found.left_alone > sample.length ? '…' : ''})`
				: '';
			parts.push(
				found.left_alone === 1
					? `1 other shares a record or a name word and is not related${names}. Left alone.`
					: `${found.left_alone.toLocaleString()} others share a record or a name word and are not related${names}. Left alone.`
			);
		}
		if (found.already_filed)
			parts.push(`${found.already_filed.toLocaleString()} already filed under it.`);
		return parts.join(' ');
	}

	/** The whole screen when there is nothing to suggest. */
	function nothingLine(found: TidyProposal): string {
		const looked = plural(found.looked_at, 'entry', 'entries');
		return found.already_filed
			? `Nothing to tidy here. ${looked} looked at: ${found.already_filed.toLocaleString()} ${found.already_filed === 1 ? 'is' : 'are'} already filed under it and nothing else belongs with it.`
			: `Nothing to tidy here. ${looked} looked at and none belong with it.`;
	}

	let statusSeq = 0;
	async function loadStatus() {
		const seq = ++statusSeq;
		try {
			const next = await knowledgeApi.tidyStatus(entity.id);
			if (seq === statusSeq) status = next;
		} catch {
			// Without it the line about today's runs is hidden and Start still works.
			if (seq === statusSeq) status = null;
		} finally {
			if (seq === statusSeq) statusLoading = false;
		}
	}

	onMount(() => void loadStatus());

	let runSeq = 0;
	let running: AbortController | null = null;

	/** The paid press: read around the entry and come back with one list. */
	async function start() {
		if (step === 'working' || statusLoading || noRuns) return;
		const seq = ++runSeq;
		const controller = new AbortController();
		running = controller;
		error = null;
		events = [];
		trailOpen = false;
		step = 'working';
		try {
			const answer = await knowledgeApi.tidyLive(
				entity.id,
				(progress) => {
					// A cancelled run may still be talking: only the current one is shown.
					if (seq === runSeq) events = [...events, progress];
				},
				controller.signal
			);
			if (seq !== runSeq) return;
			proposal = answer.proposal;
			selection = initialTidySelection(answer.proposal);
			if (status) status = { ...status, runs_left: answer.runs_left };
			step = 'review';
		} catch (err) {
			if (seq !== runSeq) return;
			error = err instanceof Error && err.message ? err.message : 'Something went wrong.';
			step = 'failed';
			// A failed run may still have used one of today's.
			void loadStatus();
		} finally {
			if (seq === runSeq) running = null;
		}
	}

	function cancelRun() {
		runSeq += 1;
		running?.abort();
		running = null;
		step = 'intro';
		void loadStatus();
	}

	onDestroy(() => {
		runSeq += 1;
		running?.abort();
	});

	/** "12 s" while the run goes. The timer lives and dies with the element showing it. */
	const elapsedClock: Attachment<HTMLElement> = (node) => {
		const started = Date.now();
		const show = () => {
			node.textContent = `${Math.floor((Date.now() - started) / 1000)} s`;
		};
		show();
		const timer = setInterval(show, 1000);
		return () => clearInterval(timer);
	};

	function change(next: TidySelection) {
		selection = next;
		error = null;
	}

	function doneToast(done: TidyApplyResult, callback: Props['onDone'], held: number) {
		const line = tidyDoneLine(done);
		if (!line) {
			toastService.info('Nothing needed changing.');
			return;
		}
		const more = held ? ' Run Tidy up again for the rest.' : '';
		const batch = done.undoable ? done.batch_id : null;
		if (!batch) {
			toastService.success(
				`Tidied up: ${line}. Undo is not available for this one yet.${more}`,
				{ duration: 8000 }
			);
			return;
		}
		toastService.success(`Tidied up: ${line}.${more}`, {
			duration: 15000,
			action: { label: 'Undo', onClick: () => void undoBatch(batch, done, callback) }
		});
	}

	/** Put a whole batch back. True when the undo ran (even if it reported something left). */
	async function undoBatch(
		batch: string,
		done: TidyApplyResult,
		callback: Props['onDone']
	): Promise<boolean> {
		try {
			const undone = await knowledgeApi.undoTidy(batch);
			callback?.(done);
			if (undone.problems.length) toastService.error(undone.problems[0]!);
			else toastService.success('Tidy-up undone');
			return true;
		} catch (err) {
			toastService.error(
				err instanceof Error && err.message ? err.message : 'Could not undo'
			);
			return false;
		}
	}

	async function apply() {
		if (!plan || !plan.sending || applying) return;
		// Held here: the parent unmounts this dialog when it closes.
		const close = onClose;
		const callback = onDone;
		const held = plan.held;
		applying = true;
		error = null;
		try {
			const done = await knowledgeApi.applyTidy(plan.input);
			if (done.problems.length) {
				// Stay open: say what was done and what was not.
				result = done;
				heldBack = held;
				step = 'leftover';
				callback?.(done);
				return;
			}
			close();
			callback?.(done);
			doneToast(done, callback, held);
		} catch (err) {
			error = `Not applied. ${err instanceof Error && err.message ? err.message : 'Something went wrong.'}`;
		} finally {
			applying = false;
		}
	}

	async function undoAll() {
		const batch = result?.undoable ? result.batch_id : null;
		if (!result || !batch || undoing) return;
		const close = onClose;
		undoing = true;
		const ran = await undoBatch(batch, result, onDone);
		undoing = false;
		if (ran) close();
	}

	// Each step replaces the one before it, button included: keep keyboard focus in the dialog.
	// Runs again whenever the step changes; the first step leaves focus where the dialog put it.
	let stepShown: Step = 'intro';
	const keepFocus: Attachment<HTMLElement> = (node) => {
		if (step === stepShown) return;
		stepShown = step;
		node.focus();
	};

	const check =
		'mt-0.5 h-4 w-4 shrink-0 rounded border-border text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
	const quiet =
		'inline-flex min-h-9 items-center gap-1.5 rounded-md px-3 text-sm text-muted-foreground pressable hover:bg-muted hover:text-foreground disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
	const primary =
		'inline-flex min-h-9 items-center gap-1.5 rounded-md bg-accent px-4 text-sm font-medium text-accent-foreground pressable disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';
	const choice =
		'inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-xs pressable disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:fine)]:min-h-8';
	const choiceOn = 'border-accent bg-accent font-medium text-accent-foreground';
	const choiceOff = 'border-border bg-card text-foreground hover:bg-muted';
	const pill = 'rounded-full px-2 py-0.5 text-xs font-medium';
</script>

{#snippet groupHead(label: string, tone: string, title: string, note: string)}
	<div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
		<span class="{pill} {tone}">{label}</span>
		<h3 class="text-sm font-semibold text-foreground">{title}</h3>
		<span class="text-xs text-muted-foreground">{note}</span>
	</div>
{/snippet}

{#snippet evidence(context: string | null, why: string | null)}
	{#if context}
		<p class="text-xs text-muted-foreground">
			Your records: <span class="italic">“{context}”</span>
		</p>
	{:else if why}
		<p class="text-xs text-muted-foreground">{why}</p>
	{/if}
{/snippet}

{#snippet costLine()}
	<p class="text-sm text-muted-foreground">
		{#if cost}
			It uses AI and costs about <span class="stamp text-foreground">{cost}</span> (a fraction
			of a cent).
		{:else}
			It uses AI and costs a fraction of a cent.
		{/if}
	</p>
	{#if status}
		<p class="text-sm text-muted-foreground">
			{#if noRuns}
				You have used all {status.daily_runs.toLocaleString()} of today's tidy-ups. They come
				back tomorrow.
			{:else}
				<span class="stamp text-foreground"
					>{status.runs_left.toLocaleString()} of {status.daily_runs.toLocaleString()}</span
				> left today
			{/if}
		</p>
	{/if}
{/snippet}

{#snippet branch(nodes: TidyTreeNode[])}
	<ul class="ml-2 flex flex-col border-l border-border pl-3">
		{#each nodes as node (node.id)}
			<li class="pt-1.5">
				<p class="flex items-baseline gap-2 text-sm text-foreground">
					<span class="min-w-0 break-words">{node.name}</span>
					<span class="{pill} shrink-0 bg-success/15 text-success">new</span>
				</p>
				{#if node.parentName}
					<p class="text-xs text-muted-foreground">under {node.parentName}</p>
				{/if}
				{#if node.aka.length}
					<p class="text-xs text-muted-foreground">
						Also known as: {node.aka.join(', ')}
					</p>
				{/if}
				{#if node.children.length}
					{@render branch(node.children)}
				{/if}
			</li>
		{/each}
	</ul>
{/snippet}

<!-- The run, one row per step. `live` while it is still going: new steps are read out, and
	the candidates being sorted take turns lighting up. -->
{#snippet trail(rows: TidyProgressRow[], live: boolean)}
	<ol
		class="flex flex-col"
		aria-label={live ? 'What the tidy-up is doing' : 'What the tidy-up did'}
		aria-live={live ? 'polite' : undefined}
	>
		{#each rows as row, index (row.key)}
			{@const working = row.state === 'active'}
			{@const last = index === rows.length - 1}
			<li class="flex gap-2.5" data-state={row.state} {@attach staggerIn()}>
				<div class="flex w-4 shrink-0 flex-col items-center pt-0.5" aria-hidden="true">
					{#if working}
						<Loader2
							class="h-4 w-4 shrink-0 animate-spin text-accent motion-reduce:animate-none"
						/>
					{:else}
						<Check class="h-4 w-4 shrink-0 text-success" />
					{/if}
					{#if !last}
						<span class="mt-1 w-px flex-1 bg-border"></span>
					{/if}
				</div>
				<div class="min-w-0 flex-1 {last ? '' : 'pb-3'}">
					<p
						class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm text-foreground {working
							? 'font-medium'
							: ''}"
					>
						<span class="sr-only">{working ? 'Working:' : 'Done:'}</span>
						<span class="min-w-0 break-words">{row.title}</span>
						{#if row.free}
							<span
								class="{pill} bg-muted text-muted-foreground"
								title="This step uses no AI and costs nothing">free</span
							>
						{/if}
					</p>
					{#if row.detail}
						<p class="break-words text-xs text-muted-foreground">{row.detail}</p>
					{/if}
					{#if row.chips?.length}
						{@const cycling = live && working}
						<!-- While they cycle they are decoration: the row's title already says what
							is happening, and a screen reader should not hear two dozen names. -->
						<ul
							class="mt-1.5 flex flex-wrap gap-1"
							aria-hidden={cycling ? 'true' : undefined}
							style:--tidy-chips={row.chips.length}
						>
							{#each row.chips as chip, at (at)}
								<li
									class={[
										'max-w-full truncate rounded-full border border-border px-2 py-0.5 text-[0.6875rem] leading-4 text-muted-foreground',
										{ 'tidy-chip-live': cycling }
									]}
									style:--tidy-chip={at}
								>
									{chip}
								</li>
							{/each}
							{#if row.more}
								<li
									class="px-1 py-0.5 text-[0.6875rem] leading-4 text-muted-foreground"
								>
									and {row.more.toLocaleString()} more
								</li>
							{/if}
						</ul>
					{/if}
				</div>
			</li>
		{/each}
	</ol>
{/snippet}

<!-- The finished run in one line, opening to the same rows. Nothing when no steps were heard. -->
{#snippet howFound(frame: string)}
	{#if foundLine}
		<div class={frame}>
			<button
				type="button"
				class="-ml-1 inline-flex min-h-8 max-w-full items-start gap-1 rounded-md px-1 py-1.5 text-left text-xs text-muted-foreground pressable hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				aria-expanded={trailOpen}
				aria-controls="{uid}-trail"
				onclick={() => (trailOpen = !trailOpen)}
			>
				{#if trailOpen}
					<ChevronDown class="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
				{:else}
					<ChevronRight class="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
				{/if}
				<span class="min-w-0">How this was found: {foundLine}</span>
			</button>
			{#if trailOpen}
				<div id="{uid}-trail" class="max-w-2xl pb-2 pl-1 pt-1.5">
					{@render trail(doneRows, false)}
				</div>
			{/if}
		</div>
	{/if}
{/snippet}

{#snippet applyBar()}
	{#if plan}
		<div
			class="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-4 py-3 sm:px-5"
		>
			<button
				type="button"
				class={primary}
				disabled={!plan.sending || applying}
				onclick={() => void apply()}
			>
				{#if applying}
					<Loader2
						class="h-4 w-4 animate-spin motion-reduce:animate-none"
						aria-hidden="true"
					/>
					Applying…
				{:else}
					Apply {plural(plan.sending, 'change')}
				{/if}
			</button>
			<p class="min-w-0 flex-1 text-sm text-muted-foreground">
				{#if plan.held}
					More is ticked than one go can take: the first {plan.sending.toLocaleString()}
					will be applied. Run Tidy up again for the rest.
				{:else}
					One Undo puts the whole batch back.
				{/if}
			</p>
			{#if error}
				<p class="w-full text-sm text-destructive" role="alert">{error}</p>
			{/if}
		</div>
	{/if}
{/snippet}

<Modal
	isOpen={true}
	{onClose}
	onBeforeClose={() => !busy}
	title="Tidy up around {entity.name}"
	size={wide ? 'xl' : 'md'}
	showCloseButton={!busy}
	closeOnBackdrop={!wide}
	enableGestures={false}
	customClasses="knowledge-tidy-modal"
	footer={wide ? applyBar : undefined}
>
	<div {@attach keepFocus} tabindex="-1" class="outline-none">
		{#if step === 'intro'}
			<div class="flex flex-col gap-3 p-4 sm:p-5">
				{#if status?.wrong_kind}
					<KnowledgeWrongKind
						suspect={status.wrong_kind}
						onResolved={(answer, personId) => {
							if (answer === 'merged' && personId) {
								onMergedInto?.(personId);
								onClose();
							} else if (status) status = { ...status, wrong_kind: null };
						}}
					/>
				{/if}
				<p class="text-sm text-foreground">
					<span class="font-medium">{entity.name}</span> is saved as an organization, so it
					looks through your other organizations for:
				</p>
				<ul class="flex list-disc flex-col gap-0.5 pl-5 text-sm text-foreground">
					<li>Other names for it, like USMC and Marine Corps</li>
					<li>Parts of it: teams, branches, programs, courses</li>
					<li>Bigger groups it belongs to</li>
				</ul>
				<p class="text-sm text-foreground">
					It does not look at people. You get one list to approve, and nothing changes
					until you press Apply.
				</p>
				{@render costLine()}
				<div class="flex flex-wrap justify-end gap-2 pt-1">
					<button type="button" class={quiet} onclick={onClose}>Cancel</button>
					<button
						type="button"
						class={primary}
						disabled={statusLoading || noRuns}
						onclick={() => void start()}
					>
						<ListChecks class="h-4 w-4" aria-hidden="true" /> Start
					</button>
				</div>
			</div>
		{:else if step === 'working'}
			<div class="flex flex-col gap-3 p-4 sm:p-5">
				<div class="rounded-lg border border-border bg-card p-3 sm:p-4">
					{@render trail(liveRows, true)}
				</div>
				<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
					<p class="text-xs text-muted-foreground">
						<span class="stamp text-foreground" {@attach elapsedClock}>0 s</span>
						· Usually about 20 seconds.
					</p>
					<button type="button" class={quiet} onclick={cancelRun}>Cancel</button>
				</div>
			</div>
		{:else if step === 'failed'}
			<div class="flex flex-col gap-3 p-4 sm:p-5">
				<p class="flex items-start gap-2 text-sm text-destructive" role="alert">
					<AlertTriangle class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
					<span>{error}</span>
				</p>
				<p class="text-sm text-foreground">Nothing was changed.</p>
				{@render costLine()}
				<div class="flex flex-wrap justify-end gap-2 pt-1">
					<button type="button" class={quiet} onclick={onClose}>Cancel</button>
					<button
						type="button"
						class={primary}
						disabled={statusLoading || noRuns}
						onclick={() => void start()}
					>
						Try again
					</button>
				</div>
			</div>
		{:else if step === 'leftover' && result}
			{@const line = tidyDoneLine(result)}
			<div class="flex flex-col gap-3 p-4 sm:p-5">
				<h3 class="text-base font-semibold text-foreground">Done, with a few left over</h3>
				<p class="text-sm text-foreground">
					{line ? `Done: ${line}.` : 'Nothing was changed.'}
				</p>
				<div class="flex flex-col gap-1.5">
					<p class="text-sm text-muted-foreground">
						{result.problems.length === 1 ? 'Not done:' : 'Not done, and why:'}
					</p>
					<ul class="flex flex-col gap-1.5" aria-label="What could not be done">
						{#each result.problems as problem, index (index)}
							<li
								class="flex items-start gap-2 rounded-md bg-muted/60 p-2.5 text-sm text-foreground"
							>
								<AlertTriangle
									class="mt-0.5 h-4 w-4 shrink-0 text-warning"
									aria-hidden="true"
								/>
								<span class="min-w-0 break-words">{problem}</span>
							</li>
						{/each}
					</ul>
				</div>
				{#if heldBack}
					<p class="text-sm text-muted-foreground">
						{plural(heldBack, 'more change')} did not fit in one go. Run Tidy up again for
						the rest.
					</p>
				{/if}
				{#if !result.undoable || !result.batch_id}
					<p class="text-sm text-muted-foreground">
						Undo is not available for this one yet.
					</p>
				{/if}
				<div class="flex flex-wrap justify-end gap-2 pt-1">
					{#if result.undoable && result.batch_id}
						<button
							type="button"
							class="{quiet} border border-border"
							disabled={undoing}
							onclick={() => void undoAll()}
						>
							{#if undoing}
								<Loader2
									class="h-4 w-4 animate-spin motion-reduce:animate-none"
									aria-hidden="true"
								/>
							{:else}
								<Undo2 class="h-4 w-4" aria-hidden="true" />
							{/if}
							Undo all
						</button>
					{/if}
					<button type="button" class={primary} disabled={undoing} onclick={onClose}
						>Close</button
					>
				</div>
			</div>
		{:else if step === 'review' && proposal && nothingFound}
			<div class="flex flex-col gap-3 p-4 sm:p-5">
				<p class="text-sm text-foreground">{nothingLine(proposal)}</p>
				{@render howFound('')}
				<div class="flex justify-end">
					<button type="button" class={primary} onclick={onClose}>Close</button>
				</div>
			</div>
		{:else if step === 'review' && proposal && selection && plan && tree}
			{@const picks = selection}
			<ErrorBoundary area="knowledge tidy up" context={{ entity_id: proposal.entity.id }}>
				{@render howFound('border-b border-border px-4 py-1 sm:px-5')}
				<p class="border-b border-border px-4 py-2.5 text-sm text-muted-foreground sm:px-5">
					<span class="stamp text-foreground">{proposal.looked_at.toLocaleString()}</span>
					{proposal.looked_at === 1 ? 'entry' : 'entries'} looked at ·
					<span class="stamp text-foreground">{plan.count.toLocaleString()}</span>
					{plan.count === 1 ? 'change' : 'changes'} ticked ·
					<span class="stamp text-foreground">{proposal.left_alone.toLocaleString()}</span
					>
					left alone
				</p>
				<div class="grid grid-cols-1 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
					<fieldset
						class="m-0 min-w-0 divide-y divide-border border-0 border-border p-0 lg:border-r"
						disabled={applying}
					>
						<legend class="sr-only">Suggested changes</legend>

						{#if proposal.merges.length}
							<section class="flex flex-col gap-2.5 px-4 py-3.5 sm:px-5">
								{@render groupHead(
									'merge',
									'bg-accent/15 text-accent',
									'Same thing: make these one card',
									'different names for one organization'
								)}
								{#each proposal.merges as group (group.keep.id)}
									{@const merged = tidyMergedEntries(group, picks)}
									{@const on = merged.length > 0}
									<div
										class="flex flex-col gap-2 rounded-md border border-border p-3"
										{@attach staggerIn()}
									>
										<div class="flex items-start gap-2.5">
											<input
												type="checkbox"
												id="{uid}-merge-{group.keep.id}"
												class={check}
												checked={on}
												onchange={() =>
													change(
														toggleTidyMergeGroup(picks, group.keep.id)
													)}
											/>
											<label
												for="{uid}-merge-{group.keep.id}"
												class="text-sm text-foreground"
											>
												<span class="font-medium"
													>Merge {(on
														? merged.length
														: group.entries.length) + 1} cards into one</span
												>, named:
											</label>
										</div>
										<div
											class="flex flex-wrap gap-1.5 pl-[1.625rem]"
											role="group"
											aria-label="Name for the merged card"
										>
											{#each tidyNameOptions(group, picks) as option (option.name)}
												<button
													type="button"
													class="{choice} {option.picked && on
														? choiceOn
														: choiceOff}"
													aria-pressed={option.picked && on}
													disabled={!on || !option.available}
													onclick={() =>
														change(
															pickTidyMergeName(
																picks,
																group.keep.id,
																option.name
															)
														)}
												>
													{option.name}
													{#if option.hint}
														<span
															class="stamp text-[0.6875rem] opacity-70"
															>{option.hint}</span
														>
													{/if}
												</button>
											{/each}
										</div>
										<ul class="flex flex-col gap-1.5 pl-[1.625rem]">
											{#each group.entries as entry (entry.id)}
												{@const state = tidyMergeEntryChoice(
													picks,
													group.keep.id,
													entry.id
												)}
												<li class="flex items-start gap-2.5">
													<input
														type="checkbox"
														id="{uid}-merge-{group.keep.id}-{entry.id}"
														class={check}
														checked={state === 'merge'}
														aria-label="Merge {entry.name} in"
														onchange={() =>
															change(
																toggleTidyMergeEntry(
																	picks,
																	group.keep.id,
																	entry.id
																)
															)}
													/>
													<div class="min-w-0 flex-1">
														<label
															for="{uid}-merge-{group.keep
																.id}-{entry.id}"
															class="break-words text-sm text-foreground {state ===
															'off'
																? 'opacity-60'
																: ''}"
														>
															{entry.name}
															{#if tidyCountsHint(entry)}
																<span
																	class="stamp text-xs text-muted-foreground"
																	>{tidyCountsHint(entry)}</span
																>
															{/if}
														</label>
														{#if entry.why}
															<p
																class="text-xs text-muted-foreground"
															>
																{entry.why}
															</p>
														{/if}
														{#if state === 'file'}
															<p class="text-xs text-foreground">
																Stays its own card, filed under {group
																	.keep.name}.
															</p>
														{/if}
														<button
															type="button"
															class="-ml-1 inline-flex min-h-7 items-center rounded-md px-1 text-xs font-medium pressable focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring {state ===
															'file'
																? 'text-accent'
																: 'text-muted-foreground hover:text-foreground'}"
															aria-pressed={state === 'file'}
															aria-label="File {entry.name} under {group
																.keep.name} instead"
															onclick={() =>
																change(
																	fileTidyMergeEntryInstead(
																		picks,
																		group.keep.id,
																		entry.id
																	)
																)}
														>
															File under instead
														</button>
													</div>
												</li>
											{/each}
										</ul>
										<p class="pl-[1.625rem] text-xs text-muted-foreground">
											The names you do not pick stay as also known as, so
											searching them still finds it.
										</p>
									</div>
								{/each}
							</section>
						{/if}

						{#if proposal.file.length}
							<section class="flex flex-col gap-2.5 px-4 py-3.5 sm:px-5">
								{@render groupHead(
									'file',
									'bg-success/15 text-success',
									'File under it',
									'parts of it: teams, branches, programs, courses'
								)}
								<ul class="flex flex-col gap-2">
									{#each proposal.file as row (row.id)}
										<li class="flex items-start gap-2.5" {@attach staggerIn()}>
											<input
												type="checkbox"
												id="{uid}-file-{row.id}"
												class={check}
												checked={picks.file[row.id] ?? false}
												aria-label="File {row.name} under {parentName(row)}"
												onchange={() =>
													change(toggleTidyFile(picks, row.id))}
											/>
											<div
												class="min-w-0 flex-1 {picks.file[row.id]
													? ''
													: 'opacity-60'}"
											>
												<label
													for="{uid}-file-{row.id}"
													class="break-words text-sm text-foreground"
												>
													<span class="font-medium">{row.name}</span>
													<span class="text-muted-foreground"
														>→ {parentName(row)}</span
													>
												</label>
												{@render evidence(row.context, row.why)}
											</div>
										</li>
									{/each}
								</ul>
							</section>
						{/if}

						{#if proposal.rename.length}
							<section class="flex flex-col gap-2.5 px-4 py-3.5 sm:px-5">
								{@render groupHead(
									'rename',
									'bg-info/15 text-info',
									'Clearer names',
									'AI guesses. Check each one before ticking. The old name stays as also known as.'
								)}
								<ul class="flex flex-col gap-2">
									{#each proposal.rename as row (row.id)}
										{@const pick = picks.rename[row.id]}
										<li class="flex items-start gap-2.5" {@attach staggerIn()}>
											<input
												type="checkbox"
												id="{uid}-rename-{row.id}"
												class="{check} mt-2.5"
												checked={pick?.on ?? false}
												aria-label="Rename {row.name}"
												onchange={() =>
													change(toggleTidyRename(picks, row.id))}
											/>
											<div
												class="grid min-w-0 flex-1 grid-cols-1 items-center gap-x-2 gap-y-1 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1.6fr)]"
											>
												<label
													for="{uid}-rename-{row.id}"
													class="break-words text-sm text-foreground {pick?.on
														? ''
														: 'opacity-60'}">{row.name}</label
												>
												<span
													class="hidden text-sm text-muted-foreground sm:inline"
													aria-hidden="true">→</span
												>
												<input
													type="text"
													id="{uid}-rename-{row.id}-name"
													class="h-9 w-full min-w-0 rounded-md border border-border bg-background px-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
													aria-label="New name for {row.name}"
													maxlength={TIDY_NAME_MAX}
													autocomplete="off"
													value={pick?.text ?? row.new_name}
													oninput={(event) =>
														change(
															editTidyRename(
																picks,
																row.id,
																event.currentTarget.value
															)
														)}
												/>
											</div>
										</li>
									{/each}
								</ul>
							</section>
						{/if}

						{#if proposal.hide.length}
							<section class="flex flex-col gap-2.5 px-4 py-3.5 sm:px-5">
								{@render groupHead(
									'hide',
									'bg-muted text-muted-foreground',
									'Not a real organization? Hide',
									'Saved by mistake from a sentence. Hiding takes it off your list.'
								)}
								<ul class="flex flex-col gap-2">
									{#each proposal.hide as row (row.id)}
										{@const filing = picks.hideFile?.[row.id] ?? false}
										<li class="flex items-start gap-2.5" {@attach staggerIn()}>
											<input
												type="checkbox"
												id="{uid}-hide-{row.id}"
												class={check}
												checked={picks.hide[row.id] ?? false}
												aria-label="Hide {row.name}"
												onchange={() =>
													change(toggleTidyHide(picks, row.id))}
											/>
											<div class="min-w-0 flex-1">
												<div
													class={picks.hide[row.id] || filing
														? ''
														: 'opacity-60'}
												>
													<label
														for="{uid}-hide-{row.id}"
														class="break-words text-sm font-medium text-foreground"
														>{row.name}</label
													>
													{@render evidence(row.context, row.why)}
												</div>
												{#if filing}
													<p class="text-xs text-foreground">
														Stays its own card, filed under {proposal
															.entity.name}.
													</p>
												{/if}
												<button
													type="button"
													class="-ml-1 inline-flex min-h-7 items-center rounded-md px-1 text-xs font-medium pressable focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring {filing
														? 'text-accent'
														: 'text-muted-foreground hover:text-foreground'}"
													aria-pressed={filing}
													aria-label="File {row.name} under {proposal
														.entity.name} instead"
													onclick={() =>
														change(fileTidyHideInstead(picks, row.id))}
												>
													File under {proposal.entity.name} instead
												</button>
											</div>
										</li>
									{/each}
								</ul>
							</section>
						{/if}

						{#if proposal.unsure.length}
							<section class="flex flex-col gap-2.5 px-4 py-3.5 sm:px-5">
								{@render groupHead(
									'ask',
									'bg-warning/15 text-warning',
									'Not sure: your call',
									'left alone until you choose'
								)}
								<ul class="flex flex-col gap-2.5">
									{#each proposal.unsure as row (row.id)}
										{@const answer = picks.unsure[row.id] ?? 'leave'}
										<li class="flex flex-col gap-1" {@attach staggerIn()}>
											<p
												class="break-words text-sm font-medium text-foreground"
											>
												{row.name}
											</p>
											{@render evidence(row.context, null)}
											<div
												class="flex flex-wrap gap-1.5 pt-0.5"
												role="group"
												aria-label="What to do with {row.name}"
											>
												<button
													type="button"
													class="{choice} {answer === 'file'
														? choiceOn
														: choiceOff}"
													aria-pressed={answer === 'file'}
													onclick={() =>
														change(
															setTidyUnsure(picks, row.id, 'file')
														)}
												>
													File under {proposal.entity.name}
												</button>
												<button
													type="button"
													class="{choice} {answer === 'leave'
														? choiceOn
														: choiceOff}"
													aria-pressed={answer === 'leave'}
													onclick={() =>
														change(
															setTidyUnsure(picks, row.id, 'leave')
														)}
												>
													Leave it
												</button>
											</div>
										</li>
									{/each}
								</ul>
							</section>
						{/if}

						{#if leftAlone(proposal)}
							<p class="px-4 py-3 text-xs text-muted-foreground sm:px-5">
								{leftAlone(proposal)}
							</p>
						{/if}
					</fieldset>

					<aside
						class="flex min-w-0 flex-col gap-2.5 border-t border-border px-4 py-3.5 sm:px-5 lg:sticky lg:top-0 lg:self-start lg:border-t-0"
						aria-label="After you apply"
					>
						<h3
							class="text-xs font-medium uppercase tracking-wide text-muted-foreground"
						>
							After you apply
						</h3>
						<div>
							<p
								class="break-words rounded-md border border-accent bg-accent/5 px-3 py-2 text-sm font-semibold text-foreground"
							>
								{tree.root.name}
							</p>
							{#if tree.root.aka.length}
								<p class="px-3 pt-1 text-xs text-muted-foreground">
									Also known as: {tree.root.aka.join(', ')}
								</p>
							{/if}
							{#if tree.root.children.length}
								{@render branch(tree.root.children)}
							{:else}
								<p class="px-3 pt-1.5 text-xs text-muted-foreground">
									Nothing new is ticked to go under it.
								</p>
							{/if}
						</div>
						{#if tree.elsewhere.length}
							<div>
								<p class="text-xs text-muted-foreground">
									Filed under another card:
								</p>
								{@render branch(tree.elsewhere)}
							</div>
						{/if}
						<p class="text-xs text-muted-foreground">
							Only what this tidy-up adds is shown. What is already filed under it
							stays where it is.
						</p>
					</aside>
				</div>
			</ErrorBoundary>
		{/if}
	</div>
</Modal>

<style>
	/* The card can sit in a floating popover, which is layered above dialogs (z-index 10001).
	   This opens from that card, so its dialog has to sit above it. */
	:global(body > .modal-root:has(.knowledge-tidy-modal)) {
		z-index: 10002;
	}

	/* The candidates being sorted light up one after another, a full pass every few seconds.
	   Each chip waits its turn (--tidy-chip of --tidy-chips). CSS only: it stops with the row. */
	.tidy-chip-live {
		--tidy-pass: max(calc(var(--tidy-chips, 1) * 320ms), 4s);
		animation: tidy-chip-turn var(--tidy-pass) ease-in-out infinite backwards;
		animation-delay: calc(var(--tidy-pass) / var(--tidy-chips, 1) * var(--tidy-chip, 0));
	}

	@keyframes tidy-chip-turn {
		0%,
		16%,
		100% {
			border-color: hsl(var(--border));
			background-color: transparent;
			color: hsl(var(--muted-foreground));
		}
		5% {
			border-color: hsl(var(--accent));
			background-color: hsl(var(--accent) / 0.12);
			color: hsl(var(--foreground));
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.tidy-chip-live {
			animation: none;
		}
	}
</style>
