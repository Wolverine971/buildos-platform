<!-- apps/web/src/lib/components/knowledge/KnowledgeEntityCard.svelte -->
<!--
	One entry in the personal knowledge graph: who or what it is, how to reach it, what it's
	connected to (each relationship drills into the next card), where it shows up in BuildOS,
	what research found, and where every detail came from. "Find more" opens the "What should we
	look for?" dialog (the page owns it); progress shows here and in the research tray, both fed by
	the page's one research poll, and the card reloads when its research finishes (tasker 164).
	"Ask in chat" opens chat with the entry named. Tasker 160.
	"Not this one" (tasker 164): when research latched onto a different entity with the same name,
	one action retracts everything that research run added and remembers what this entry is not,
	so the next research skips it.
	Filing (tasker 174): an organization can be filed under another ("File under…") and a person
	can have been part of one ("Was part of…"). An organization's card then shows the way up as a
	breadcrumb, one People list for it and everything filed under it, saved contacts whose name
	carries its name, and "Show connections" (the map). All of that comes from one extra read
	(the tree); when it is missing or fails the card shows exactly what it did before.
	"Tidy up…" on your own organization opens KnowledgeTidyDialog: one list of the entries that
	are the same thing or belong under it, to approve in one go.
-->
<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import {
		ArrowLeft,
		Check,
		ChevronDown,
		ChevronRight,
		Copy,
		Eye,
		EyeOff,
		FolderTree,
		GitMerge,
		Globe,
		Info,
		Linkedin,
		ListChecks,
		Loader2,
		Lock,
		MessageSquare,
		Network,
		Pencil,
		Plus,
		Share2,
		Sparkles,
		Trash2,
		Users,
		X
	} from '$lib/icons/lucide';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import Modal from '$lib/components/ui/Modal.svelte';
	import { toastService } from '$lib/stores/toast.store';
	import { safeHref } from '$lib/components/tables/table-cell-format';
	import {
		CONTACT_PREDICATES,
		contactAction,
		contactHref,
		contactLabel,
		addDetailOptions,
		profileOf,
		DETAIL_PREDICATES,
		displayValue,
		KIND_ICON,
		KIND_LABEL,
		KIND_OPTIONS,
		knowledgeApi,
		knownVia,
		qualifierNote,
		type KnowledgeEntityPayload,
		type KnowledgeFactView,
		type KnowledgeKind,
		type KnowledgeOrgContext,
		type KnowledgeOrgContextPerson
	} from './knowledge-client';
	import { isActiveTarget, researchStatusLine, type ResearchTarget } from './research-tray';
	import KnowledgeConnectionChips from './KnowledgeConnectionChips.svelte';
	import KnowledgeNameUpdates from './KnowledgeNameUpdates.svelte';
	import KnowledgeSharePanel from './KnowledgeSharePanel.svelte';
	import KnowledgeSimilarPeople from './KnowledgeSimilarPeople.svelte';
	import KnowledgeAddDetail from './KnowledgeAddDetail.svelte';
	import KnowledgeAddLink from './KnowledgeAddLink.svelte';
	import KnowledgeCompanyQuestion from './KnowledgeCompanyQuestion.svelte';
	import { companyLocate } from './company-locate.svelte';
	import type { CompanyQuestionChoice } from './company-locate-client';
	import { exploreHref } from './explore-types';

	interface Props {
		entityId: string;
		/** Open another entry (drill in). */
		onOpen: (id: string) => void;
		/** Go back one card, when there is one. */
		onBack?: () => void;
		onClose?: () => void;
		/** Something changed that the list should reflect. */
		onChanged?: () => void;
		onAskChat?: (entity: { id: string; name: string; kind: KnowledgeKind }) => void;
		/** Host content under the card's name and actions (a project's "In this project"). */
		lead?: Snippet;
		/**
		 * Move focus to the name once loaded (default). Off in a side pane, where focus belongs to
		 * the list you're browsing or the search you're typing in.
		 */
		focusOnLoad?: boolean;
		/** This entry's latest research from the page's research queue, if any. */
		research?: ResearchTarget | null;
		/** Open the "What should we look for?" dialog for this entry. */
		onFindMore?: (entity: {
			id: string;
			name: string;
			kind: KnowledgeKind;
			researched_at: string | null;
		}) => void;
		/**
		 * "All people" / "All organizations": show every entry of this kind with this one picked.
		 * Without it the button links to /knowledge?kind=…&e=…, which does the same on arrival.
		 */
		onBrowseKind?: (entity: { id: string; kind: KnowledgeKind }) => void;
		/** This entry was hidden or deleted here (a task card then stops pointing at it). */
		onRemoved?: (id: string) => void;
		/**
		 * "Merge…": combine this entry with another (the page's merge dialog). `with` names entries
		 * to start the dialog with (a same-name entry found when this one's type was changed).
		 */
		onMerge?: (entity: {
			id: string;
			name: string;
			kind: KnowledgeKind;
			with?: string[];
		}) => void;
	}

	let {
		entityId,
		onOpen,
		onBack,
		onClose,
		onChanged,
		onAskChat,
		lead,
		focusOnLoad = true,
		research = null,
		onFindMore,
		onBrowseKind,
		onRemoved,
		onMerge
	}: Props = $props();

	let detail = $state<KnowledgeEntityPayload | null>(null);
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let openSource = $state<string | null>(null);
	let editingName = $state(false);
	let nameDraft = $state('');
	/** The add form is open, on this choice ("email", "profile_url:linkedin"). */
	let adding = $state<string | null>(null);
	/** The "File under…" / "Was part of…" form is open (instead of the add form). */
	let linking = $state(false);
	/**
	 * What sits around this entry: for an organization the ways up, what is filed under it and
	 * everyone in any of it; for a person the organizations they are tied to. Null until it
	 * loads and whenever it can't be read, and then the card shows what it always did.
	 */
	let tree = $state.raw<KnowledgeOrgContext | null>(null);
	let loadingPeople = $state(false);
	/** The last "Show more" brought nobody new: stop offering it. */
	let peopleDone = $state(false);
	/** "Not these" on the name suggestions: hidden until the card is opened again. */
	let namesDismissed = $state(false);
	/** Suggested contacts already answered "Yes" on this card. */
	let namesAnswered = $state.raw<Set<string>>(new Set());
	let namesBusy = $state(false);
	let mapOpen = $state(false);
	let tidyOpen = $state(false);
	let confirmDelete = $state(false);
	let confirmNotThis = $state(false);
	let rejecting = $state(false);
	let heading = $state<HTMLElement | null>(null);

	const entity = $derived(detail?.entity ?? null);
	const isOwn = $derived(entity?.scope === 'private');
	const Icon = $derived(entity ? KIND_ICON[entity.kind] : null);
	const researching = $derived(research ? isActiveTarget(research) : false);
	const lastResearchedAt = $derived(
		entity?.enriched_at ??
			detail?.enrichment.find((t) => t.status === 'done')?.finished_at ??
			null
	);

	const visibleFacts = $derived(
		(detail?.facts ?? []).filter((f) => f.status === 'active' || f.status === 'disputed')
	);
	const suggestions = $derived((detail?.facts ?? []).filter((f) => f.status === 'suggested'));
	/** Several companies share this organization's name and the lookup is waiting on the user. */
	const companyQuestion = $derived(
		entity?.kind === 'org' && isOwn ? (companyLocate.byEntity.get(entityId) ?? null) : null
	);
	const contacts = $derived(
		visibleFacts.filter((f) => !f.entity && CONTACT_PREDICATES.includes(f.predicate))
	);
	const details = $derived(
		visibleFacts
			.filter((f) => !f.entity && DETAIL_PREDICATES.includes(f.predicate))
			.filter((f) => !(f.predicate === 'headline' && f.value === entity?.summary))
	);
	const notes = $derived(visibleFacts.filter((f) => f.predicate === 'note'));
	/** The latest research run that still has details on this entry (for "Not this one"). */
	const researchRun = $derived.by(() => {
		const runs: Record<string, { runId: string; count: number; at: string }> = {};
		for (const fact of detail?.facts ?? []) {
			if (fact.created_via !== 'enrichment' || !fact.run_id) continue;
			if (fact.status === 'retracted' || fact.status === 'superseded') continue;
			const run = (runs[fact.run_id] ??= { runId: fact.run_id, count: 0, at: '' });
			run.count++;
			if (fact.observed_at > run.at) run.at = fact.observed_at;
		}
		return Object.values(runs).sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
	});

	type Group = { label: string; facts: KnowledgeFactView[] };
	function group(facts: KnowledgeFactView[]): Group[] {
		const map = new Map<string, KnowledgeFactView[]>();
		for (const fact of facts) map.set(fact.label, [...(map.get(fact.label) ?? []), fact]);
		return [...map].map(([label, list]) => ({ label, facts: list }));
	}
	const outgoing = $derived(group(visibleFacts.filter((f) => f.entity && !f.entity.is_self)));
	/** "You know them" comes from the user's own entity; shown as a chip, not a row. */
	const knownFact = $derived(
		(detail?.incoming ?? []).find((f) => f.predicate === 'knows' && f.entity?.is_self) ?? null
	);
	const ownedFact = $derived(
		(detail?.incoming ?? []).find((f) => f.predicate === 'owns' && f.entity?.is_self) ?? null
	);
	/** How a person is tied to an organization; the People section lists these. */
	const ORG_TIES = ['works_at', 'educated_at', 'member_of'];
	const orgTree = $derived(entity?.kind === 'org' ? tree : null);
	/** One People list for this organization and everything filed under it is showing. */
	const rolledUp = $derived(
		Boolean(orgTree && orgTree.people_total > 0 && orgTree.people.length)
	);
	/** Something is filed under this organization, so People covers more than this card. */
	const hasFiledUnder = $derived.by(() => {
		const around = orgTree;
		return around ? around.links.some((link) => link.parent_id === around.center.id) : false;
	});
	// While People shows, the same people are left out of the groups below it.
	const incoming = $derived(
		group(
			(detail?.incoming ?? []).filter(
				(f) => !f.entity?.is_self && !(rolledUp && ORG_TIES.includes(f.predicate))
			)
		)
	);
	const nameSuggestions = $derived(
		orgTree && !namesDismissed
			? orgTree.suggestions.filter((person) => !namesAnswered.has(person.id))
			: []
	);
	/** There is something to draw on the map. */
	const mapContext = $derived(
		tree &&
			(entity?.kind === 'org' || entity?.kind === 'person') &&
			(tree.orgs.length > 1 || tree.people_total > 0 || tree.ties.length > 0)
			? tree
			: null
	);
	/** "File under…" for organizations and places, "Was part of…" for people. */
	const linkMode = $derived(
		entity?.kind === 'person'
			? ('member_of' as const)
			: entity?.kind === 'org' || entity?.kind === 'place'
				? ('part_of' as const)
				: null
	);
	/** A person with no LinkedIn yet: offer to find theirs among the LinkedIn people. */
	const needsLinkedIn = $derived(
		entity?.kind === 'person' &&
			!entity.is_self &&
			!visibleFacts.some((f) => profileOf(f)?.platform === 'linkedin')
	);

	let treeSeq = 0;
	/** Never blocks the card; a failure only means the card looks the way it did before. */
	async function loadTree(id: string, kind: KnowledgeKind) {
		const seq = ++treeSeq;
		if (kind !== 'org' && kind !== 'person') {
			tree = null;
			return;
		}
		try {
			const next = await knowledgeApi.tree(id);
			if (seq !== treeSeq) return;
			tree = next.unavailable ? null : next;
			peopleDone = false;
		} catch {
			if (seq === treeSeq) tree = null;
		}
	}

	/** "Show more" under People: the next page, added to the ones already showing. */
	async function morePeople() {
		const current = tree;
		if (!current || loadingPeople) return;
		loadingPeople = true;
		try {
			const next = await knowledgeApi.tree(current.center.id, current.people.length);
			// The tree was reloaded meanwhile: that answer is the fresh one.
			if (tree !== current) return;
			const have = new Set(current.people.map((person) => person.id));
			const fresh = next.people.filter((person) => !have.has(person.id));
			peopleDone = fresh.length === 0;
			tree = { ...current, people: [...current.people, ...fresh] };
		} catch (error) {
			toastService.error(
				error instanceof Error ? error.message : 'Could not load more people'
			);
		} finally {
			loadingPeople = false;
		}
	}

	async function load(id: string, quiet = false) {
		if (!quiet) {
			loading = true;
			// Another entry: its surroundings are not this one's.
			treeSeq += 1;
			tree = null;
		}
		loadError = null;
		try {
			const next = await knowledgeApi.get(id);
			detail = next;
			// Reloaded with the entry, so a link added, removed or undone shows up here too.
			void loadTree(id, next.entity.kind);
		} catch (error) {
			loadError = error instanceof Error ? error.message : 'Could not load this entry';
		} finally {
			loading = false;
		}
	}

	// The parent keys this card by entity id, so each entry gets a fresh card: load it once and
	// move focus to its name (unless the host keeps focus).
	$effect(() => {
		const focus = untrack(() => focusOnLoad);
		// preventScroll: the card may sit off-screen beside a long list or inside a task's popover.
		void load(entityId).then(() => {
			if (focus) heading?.focus({ preventScroll: true });
		});
	});

	// When this entry's research finishes (the page's queue sees it), reload to show what it
	// found. Plain variable: only the transition matters, not a reactive value.
	let lastResearchStatus: string | null = null;
	$effect(() => {
		const status = research?.status ?? null;
		const was = lastResearchStatus;
		lastResearchStatus = status;
		if (was && (was === 'queued' || was === 'running') && status && !researching) {
			// The page refreshes the list itself when research settles.
			void load(entityId, true);
		}
	});

	async function copy(text: string) {
		try {
			await navigator.clipboard.writeText(text);
			toastService.success('Copied');
		} catch {
			toastService.error('Could not copy');
		}
	}

	async function saveName() {
		if (!entity) return;
		const name = nameDraft.trim();
		if (!name || name === entity.name) {
			editingName = false;
			return;
		}
		const { id, kind } = entity;
		try {
			const { rename } = await knowledgeApi.update(id, { name });
			editingName = false;
			await load(id, true);
			onChanged?.();
			const widened = rename?.widened ?? 0;
			if (widened)
				toastService.success(
					`Now underlining “${name}” in full in ${widened} place${widened === 1 ? '' : 's'}`
				);
			// Another card already has this name: almost always one thing saved twice.
			const twins = rename?.same_name ?? [];
			if (twins.length) onMerge?.({ id, name, kind, with: twins.map((twin) => twin.id) });
		} catch (error) {
			toastService.error(error instanceof Error ? error.message : 'Could not rename');
		}
	}

	let changingKind = $state(false);
	/** "This organization is really a person": change what the entry is. */
	async function changeKind(kind: KnowledgeKind) {
		if (!entity || changingKind || kind === entity.kind) return;
		changingKind = true;
		const { id, name } = entity;
		try {
			const { kind_change } = await knowledgeApi.update(id, { kind });
			const dropped = kind_change?.retracted ?? 0;
			toastService.success(
				`${name} moved to ${KIND_LABEL[kind].many}` +
					(dropped
						? `. ${dropped} detail${dropped === 1 ? '' : 's'} that no longer fit${dropped === 1 ? 's' : ''} ${dropped === 1 ? 'was' : 'were'} removed.`
						: '')
			);
			await load(id, true);
			onChanged?.();
			// The same name already exists as that type: almost always one thing saved twice.
			const twins = kind_change?.same_name ?? [];
			if (twins.length) onMerge?.({ id, name, kind, with: twins.map((twin) => twin.id) });
		} catch (error) {
			toastService.error(
				error instanceof Error ? error.message : 'Could not change the type'
			);
			await load(id, true);
		} finally {
			changingKind = false;
		}
	}

	async function answerCompany(choice: CompanyQuestionChoice) {
		if (!companyQuestion) return;
		try {
			await companyLocate.answer(companyQuestion, choice);
			await load(entityId, true);
			onChanged?.();
		} catch (error) {
			toastService.error(
				error instanceof Error ? error.message : 'Could not save that answer'
			);
		}
	}

	async function setFact(fact: KnowledgeFactView, status: 'active' | 'retracted') {
		try {
			await knowledgeApi.setFactStatus(fact.id, status);
			await load(entityId, true);
		} catch (error) {
			toastService.error(error instanceof Error ? error.message : 'Could not update');
		}
	}

	async function removeFact(fact: KnowledgeFactView) {
		try {
			await knowledgeApi.deleteFact(fact.id);
			await load(entityId, true);
			onChanged?.();
		} catch (error) {
			toastService.error(error instanceof Error ? error.message : 'Could not remove');
		}
	}

	/** A link was added from the form, or taken back with Undo. */
	function linkSaved() {
		linking = false;
		void load(entityId, true);
		onChanged?.();
	}

	/** "Yes" on saved contacts whose name carries this organization's name. */
	async function confirmNames(people: Array<{ id: string; name: string }>) {
		if (!entity || namesBusy || !people.length) return;
		const id = entity.id;
		namesBusy = true;
		try {
			for (const person of people) {
				await knowledgeApi.addFacts(person.id, [{ predicate: 'member_of', object_id: id }]);
				namesAnswered = new Set([...namesAnswered, person.id]);
			}
		} catch (error) {
			toastService.error(error instanceof Error ? error.message : 'Could not save that');
		} finally {
			namesBusy = false;
		}
		// The last one is answered: show them under People.
		if (!nameSuggestions.length) {
			void load(id, true);
			onChanged?.();
		}
	}

	function dismissNames() {
		namesDismissed = true;
		if (!namesAnswered.size) return;
		void load(entityId, true);
		onChanged?.();
	}

	const TIE_HERE = {
		works_at: 'Works here',
		member_of: 'Was part of this',
		educated_at: 'Studied here'
	} as const;
	const TIE_AT = {
		works_at: 'Works at',
		member_of: 'Was part of',
		educated_at: 'Studied at'
	} as const;
	/** "Works here · Engineer", "Was part of Recon · past +1": how a person is tied in. */
	function tieNote(person: KnowledgeOrgContextPerson, centerId: string): string | null {
		const tie =
			(person.direct ? person.ties.find((t) => t.org_id === centerId) : undefined) ??
			person.ties[0];
		if (!tie) return person.summary ?? null;
		let note = person.direct ? TIE_HERE[tie.how] : `${TIE_AT[tie.how]} ${tie.org}`;
		if (tie.title) note += ` · ${tie.title}`;
		if (!tie.current) note += ' · past';
		if (person.ties.length > 1) note += ` +${person.ties.length - 1}`;
		return note;
	}

	async function notThisOne() {
		if (!entity || !researchRun || rejecting) return;
		rejecting = true;
		try {
			const result = await knowledgeApi.rejectResearch(entity.id, researchRun.runId);
			confirmNotThis = false;
			toastService.success(
				`Removed ${result.retracted} detail${result.retracted === 1 ? '' : 's'}.` +
					(result.hint ? ` Next research will skip ${result.hint.label}.` : '')
			);
			await load(entity.id, true);
			onChanged?.();
		} catch (error) {
			toastService.error(
				error instanceof Error ? error.message : 'Could not undo that research'
			);
		} finally {
			rejecting = false;
		}
	}

	/** The user's answer to the sorter: part of my world, or only mentioned in passing. */
	// circle is only sent for the viewer's own entries (a shared one belongs to someone else).
	const sortable = $derived(
		Boolean(
			entity &&
				entity.circle !== undefined &&
				(entity.kind === 'person' || entity.kind === 'org')
		)
	);
	const droppedAsNotName = $derived(
		entity?.status === 'hidden' && entity.hidden_reason === 'not_a_name'
	);
	let sorting = $state(false);
	async function setCircle(circle: 'inner' | 'public') {
		if (!entity || sorting) return;
		sorting = true;
		try {
			await knowledgeApi.update(entity.id, {
				circle,
				...(droppedAsNotName ? { status: 'active' as const } : {})
			});
			toastService.success(
				circle === 'public'
					? `${entity.name} moved to Just mentioned`
					: `${entity.name} is part of your world`
			);
			await load(entity.id, true);
			onChanged?.();
		} catch (error) {
			toastService.error(error instanceof Error ? error.message : 'Could not move this');
		} finally {
			sorting = false;
		}
	}

	async function hide() {
		if (!entity) return;
		try {
			await knowledgeApi.update(entity.id, { status: 'hidden' });
			toastService.success(`Hid ${entity.name}`);
			onRemoved?.(entity.id);
			onChanged?.();
			onClose?.();
		} catch (error) {
			toastService.error(error instanceof Error ? error.message : 'Could not hide');
		}
	}

	async function remove() {
		if (!entity) return;
		try {
			await knowledgeApi.remove(entity.id);
			toastService.success(`Deleted ${entity.name}`);
			onRemoved?.(entity.id);
			onChanged?.();
			onClose?.();
		} catch (error) {
			toastService.error(error instanceof Error ? error.message : 'Could not delete');
		}
	}

	function sourceLine(fact: KnowledgeFactView): string {
		if (!fact.sources.length) {
			return fact.created_via === 'manual'
				? 'Added by you'
				: fact.created_via === 'chat'
					? 'From a chat'
					: 'No source recorded';
		}
		const first = fact.sources[0]!;
		const where =
			first.title || (first.url ? first.url.replace(/^https?:\/\//, '') : first.type);
		const when = new Date(first.captured_at).toLocaleDateString(undefined, {
			month: 'short',
			day: 'numeric',
			year: 'numeric'
		});
		return `${where} · ${when}${fact.sources.length > 1 ? ` · +${fact.sources.length - 1} more` : ''}`;
	}

	const rowClass =
		'flex min-h-9 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm text-foreground pressable hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:fine)]:min-h-8';
	const iconButton =
		'inline-grid h-8 w-8 shrink-0 place-items-center rounded-md text-muted-foreground pressable hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
	const footerLink =
		'inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground pressable hover:bg-muted hover:text-foreground';
	const quietAnswer =
		'inline-flex min-h-8 shrink-0 items-center rounded-md px-2 text-xs font-medium text-foreground pressable hover:bg-muted disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
</script>

{#snippet sourceToggle(fact: KnowledgeFactView)}
	<button
		type="button"
		class={iconButton}
		aria-label="Where this came from"
		aria-expanded={openSource === fact.id}
		title="Source"
		onclick={() => (openSource = openSource === fact.id ? null : fact.id)}
	>
		<Info class="h-3.5 w-3.5" />
	</button>
{/snippet}

{#snippet sourceDetail(fact: KnowledgeFactView)}
	{#if openSource === fact.id}
		<div
			class="mx-2 mb-1 rounded-md border border-border bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground"
		>
			<p>{sourceLine(fact)}</p>
			{#each fact.sources as source (source.id)}
				{#if source.quote}<p class="mt-1 italic text-foreground/80">
						“{source.quote}”
					</p>{/if}
				{#if safeHref(source.url)}
					<a
						href={safeHref(source.url)}
						target="_blank"
						rel="noopener noreferrer"
						class="mt-1 block truncate text-accent underline-offset-2 hover:underline"
						>{source.url}</a
					>
				{/if}
			{/each}
			{#if isOwn || fact.scope === 'private'}
				<div class="mt-1.5 flex gap-3">
					<button
						type="button"
						class="font-medium text-foreground hover:underline"
						onclick={() => void removeFact(fact)}
					>
						Remove
					</button>
				</div>
			{/if}
		</div>
	{/if}
{/snippet}

<div class="flex min-w-0 flex-col gap-4 p-4" aria-busy={loading}>
	<div class="flex items-start gap-2">
		{#if onBack}
			<button type="button" class="{iconButton} -ml-1.5" aria-label="Back" onclick={onBack}>
				<ArrowLeft class="h-4 w-4" />
			</button>
		{/if}
		{#if entity && Icon}
			<span
				class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
				aria-hidden="true"
			>
				<Icon class="h-4 w-4" />
			</span>
		{/if}
		<div class="min-w-0 flex-1">
			{#if entity}
				{#if editingName}
					<form
						class="flex items-center gap-1"
						onsubmit={(e) => {
							e.preventDefault();
							void saveName();
						}}
					>
						<input
							class="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-base font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
							bind:value={nameDraft}
							aria-label="Name"
							maxlength="300"
						/>
						<button type="submit" class={iconButton} aria-label="Save name"
							><Check class="h-4 w-4" /></button
						>
						<button
							type="button"
							class={iconButton}
							aria-label="Cancel"
							onclick={() => (editingName = false)}
						>
							<X class="h-4 w-4" />
						</button>
					</form>
				{:else}
					<div class="flex min-w-0 items-center gap-1">
						<h2
							bind:this={heading}
							tabindex="-1"
							class="truncate text-base font-semibold leading-snug text-foreground focus:outline-none"
						>
							{entity.name}
						</h2>
						{#if isOwn}
							<button
								type="button"
								class="{iconButton} h-7 w-7"
								aria-label="Rename"
								onclick={() => {
									nameDraft = entity.name;
									editingName = true;
								}}
							>
								<Pencil class="h-3.5 w-3.5" />
							</button>
						{/if}
					</div>
				{/if}
				<p
					class="flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-muted-foreground"
				>
					{#if isOwn && !entity.is_self}
						<!-- What the entry is. A list read from other people's names gets this wrong
						     (a person filed as an organization), so it is one click to fix.
						     bg-none drops @tailwindcss/forms' painted arrow (the ChevronDown below is
						     the only one); field-sizing hugs the chosen label instead of the longest
						     option; the ring shows for keyboard focus only, not after a click. -->
						<label
							class="relative inline-flex items-center rounded hover:text-foreground has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
						>
							<span class="sr-only">Type of entry</span>
							<select
								class="cursor-pointer appearance-none border-0 bg-transparent bg-none py-0.5 pl-0 pr-4 text-xs text-inherit [field-sizing:content] focus:outline-none focus:ring-0 disabled:cursor-wait"
								value={entity.kind}
								disabled={changingKind}
								title="Change what this is"
								onchange={(event) =>
									void changeKind(event.currentTarget.value as KnowledgeKind)}
							>
								{#each KIND_OPTIONS as option (option)}
									<option value={option} class="bg-card text-foreground"
										>{KIND_LABEL[option].one}</option
									>
								{/each}
							</select>
							<ChevronDown
								class="pointer-events-none absolute right-0 h-3 w-3"
								aria-hidden="true"
							/>
						</label>
					{:else}
						<span>{KIND_LABEL[entity.kind].one}</span>
					{/if}
					{#if entity.summary}<span aria-hidden="true">·</span><span class="truncate"
							>{entity.summary}</span
						>{/if}
				</p>
			{:else if loading}
				<div
					class="h-5 w-40 animate-pulse rounded bg-muted motion-reduce:animate-none"
				></div>
				<div
					class="mt-1.5 h-3 w-24 animate-pulse rounded bg-muted motion-reduce:animate-none"
				></div>
			{/if}
		</div>
		{#if onClose}
			<button type="button" class="{iconButton} -mr-1.5" aria-label="Close" onclick={onClose}>
				<X class="h-4 w-4" />
			</button>
		{/if}
	</div>

	{#if entity && orgTree?.paths.length}
		<!-- What this organization is filed under: each way up, top first. -->
		<nav
			class="-mt-2 flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground"
			aria-label="Filed under"
		>
			{#each orgTree.paths.slice(0, 2) as path, index (index)}
				<p class="flex min-w-0 flex-wrap items-center gap-x-1">
					{#each path as crumb (crumb.id)}
						<button
							type="button"
							class="max-w-full truncate rounded font-medium underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							onclick={() => onOpen(crumb.id)}>{crumb.name}</button
						>
						<span aria-hidden="true">›</span>
					{/each}
					<span class="min-w-0 truncate text-foreground" aria-current="page"
						>{entity.name}</span
					>
				</p>
			{/each}
			{#if orgTree.paths.length > 2}
				<p>+{orgTree.paths.length - 2} more ways up</p>
			{/if}
		</nav>
	{/if}

	{#if entity && isOwn}
		<!-- Tags still spelling another full name (after a rename or a fold, tasker 167). -->
		<KnowledgeNameUpdates entityId={entity.id} name={entity.name} />
	{/if}

	{#if loadError}
		<p
			class="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground"
		>
			{loadError}
		</p>
	{/if}

	{#if entity && detail}
		{#if detail.sharing}
			<KnowledgeSharePanel
				part="asks"
				entityId={entity.id}
				entityName={entity.name}
				sharing={detail.sharing}
				predicates={detail.facts.map((f) => f.predicate)}
				onChanged={() => void load(entity.id, true)}
			/>
		{/if}
		<div class="flex flex-wrap items-center gap-2">
			<span
				class="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground"
				title={isOwn
					? detail.sharing?.projects.length
						? 'Your notes and contact details are only yours. People in your shared projects see the public details; see "Who can see this".'
						: 'Only you can see this entry'
					: 'A shared entry. Your notes and contact details on it stay private.'}
			>
				{#if isOwn}<Lock class="h-3 w-3" aria-hidden="true" /> Only you{:else}<Share2
						class="h-3 w-3"
						aria-hidden="true"
					/> Shared entry{/if}
			</span>
			{#if knownFact}
				<span
					class="inline-flex items-center gap-1 rounded-full bg-accent/10 px-2 py-0.5 text-xs font-medium text-accent"
				>
					{knownVia(knownFact)}
				</span>
			{/if}
			{#if ownedFact}
				<span
					class="inline-flex items-center gap-1 rounded-full bg-accent/10 px-2 py-0.5 text-xs font-medium text-accent"
				>
					Yours
				</span>
			{/if}
		</div>

		<div class="flex flex-wrap gap-2">
			<button
				type="button"
				class="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-sm font-medium text-foreground pressable hover:bg-muted disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				disabled={researching || !onFindMore}
				onclick={() =>
					onFindMore?.({
						id: entity.id,
						name: entity.name,
						kind: entity.kind,
						researched_at: lastResearchedAt
					})}
			>
				{#if researching}
					<Loader2
						class="h-4 w-4 animate-spin motion-reduce:animate-none"
						aria-hidden="true"
					/> Researching…
				{:else}
					<Sparkles class="h-4 w-4 text-accent" aria-hidden="true" /> Find more
				{/if}
			</button>
			{#if onAskChat}
				<button
					type="button"
					class="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-sm font-medium text-foreground pressable hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					onclick={() =>
						onAskChat?.({ id: entity.id, name: entity.name, kind: entity.kind })}
				>
					<MessageSquare class="h-4 w-4" aria-hidden="true" /> Ask in chat
				</button>
			{/if}
			{#if mapContext}
				<button
					type="button"
					class="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-sm font-medium text-foreground pressable hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					aria-haspopup="dialog"
					onclick={() => (mapOpen = true)}
				>
					<Network class="h-4 w-4" aria-hidden="true" /> Show connections
				</button>
			{/if}
			{#if Icon}
				<a
					href="/knowledge?kind={entity.kind}&e={entity.id}"
					class="inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 text-sm font-medium text-muted-foreground pressable hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					onclick={(event) => {
						if (!onBrowseKind) return;
						event.preventDefault();
						onBrowseKind({ id: entity.id, kind: entity.kind });
					}}
				>
					<Icon class="h-4 w-4" aria-hidden="true" />
					All {KIND_LABEL[entity.kind].many.toLowerCase()}
					<ChevronRight class="h-3.5 w-3.5" aria-hidden="true" />
				</a>
			{/if}
		</div>
		{#if research}
			<p
				class="-mt-2 text-xs {research.status === 'failed'
					? 'text-destructive'
					: 'text-muted-foreground'}"
				role="status"
			>
				{researching
					? `${researchStatusLine(research)} New details land here with their sources.`
					: `Last research: ${researchStatusLine(research)}`}
			</p>
		{/if}
		{#if researchRun && !researching}
			<p class="-mt-2 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
				<span
					>{researchRun.count} detail{researchRun.count === 1 ? '' : 's'} from the last research.</span
				>
				<button
					type="button"
					class="font-medium text-foreground underline-offset-2 hover:underline disabled:opacity-60"
					disabled={rejecting}
					title="Research found a different {entity.kind === 'person'
						? 'person'
						: 'one'} with the same name"
					onclick={() => (confirmNotThis ? void notThisOne() : (confirmNotThis = true))}
					onblur={() => (confirmNotThis = false)}
				>
					{confirmNotThis
						? `Remove ${researchRun.count === 1 ? 'it' : `all ${researchRun.count}`}?`
						: 'Not this one'}
				</button>
			</p>
		{/if}

		{@render lead?.()}

		{#if companyQuestion}
			<section class="min-w-0 rounded-md border border-accent/30 bg-accent/5 p-3">
				<KnowledgeCompanyQuestion
					question={companyQuestion}
					compact
					onAnswer={answerCompany}
				/>
			</section>
		{/if}

		{#if suggestions.length}
			<section
				class="flex min-w-0 flex-col gap-1 rounded-md border border-accent/30 bg-accent/5 p-2"
			>
				<p class="micro-label px-1 text-accent">Unconfirmed · check these</p>
				<ul class="flex min-w-0 flex-col gap-0.5">
					{#each suggestions as fact (fact.id)}
						<li class="flex min-w-0 flex-col">
							<div class="flex min-w-0 items-center gap-1 px-1">
								<span class="w-20 shrink-0 text-xs text-muted-foreground"
									>{fact.label}</span
								>
								<span class="min-w-0 flex-1 truncate text-sm text-foreground"
									>{fact.entity?.name ?? displayValue(fact)}</span
								>
								{@render sourceToggle(fact)}
								<button
									type="button"
									class={iconButton}
									aria-label="Keep {fact.label}"
									title="Keep"
									onclick={() => void setFact(fact, 'active')}
								>
									<Check class="h-4 w-4" />
								</button>
								<button
									type="button"
									class={iconButton}
									aria-label="Wrong {fact.label}"
									title="Wrong"
									onclick={() => void setFact(fact, 'retracted')}
								>
									<X class="h-4 w-4" />
								</button>
							</div>
							{@render sourceDetail(fact)}
						</li>
					{/each}
				</ul>
			</section>
		{/if}

		{#if nameSuggestions.length}
			{@const count = nameSuggestions.length}
			<!-- Saved contacts named after this organization ("Sam Recon") and not tied to it yet. -->
			<section
				class="flex min-w-0 flex-col gap-1 rounded-md border border-accent/30 bg-accent/5 p-2"
				aria-label="Contacts named after {entity.name}"
				aria-busy={namesBusy}
			>
				<p class="px-1 text-sm text-foreground">
					{count === 1 ? '1 saved contact has' : `${count} saved contacts have`}
					"{entity.name}" in their name. Were they part of it?
				</p>
				<ul class="flex max-h-56 min-w-0 flex-col gap-0.5 overflow-y-auto">
					{#each nameSuggestions as person (person.id)}
						<li class="flex min-w-0 items-center gap-1 px-1">
							<span class="min-w-0 flex-1 truncate text-sm text-foreground"
								>{person.name}</span
							>
							<button
								type="button"
								class={quietAnswer}
								aria-label="Yes, {person.name} was part of {entity.name}"
								disabled={namesBusy}
								onclick={() => void confirmNames([person])}
							>
								Yes
							</button>
						</li>
					{/each}
				</ul>
				<div class="flex flex-wrap items-center gap-1 px-1">
					{#if count > 1}
						<button
							type="button"
							class="{quietAnswer} border border-border bg-card"
							disabled={namesBusy}
							onclick={() => void confirmNames(nameSuggestions)}
						>
							{#if namesBusy}
								<Loader2
									class="mr-1 h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
									aria-hidden="true"
								/>
							{/if}
							Yes, all {count}
						</button>
					{/if}
					<button
						type="button"
						class="{quietAnswer} text-muted-foreground"
						disabled={namesBusy}
						onclick={dismissNames}
					>
						Not these
					</button>
				</div>
			</section>
		{/if}

		{#if contacts.length}
			<section class="flex min-w-0 flex-col gap-1" aria-label="Contact">
				<ul class="-mx-2 flex min-w-0 flex-col gap-0.5">
					{#each contacts as fact (fact.id)}
						{@const href = contactHref(fact.predicate, fact.value ?? '')}
						{@const note = qualifierNote(fact)}
						<li class="flex min-w-0 flex-col">
							<div class="flex min-w-0 items-center gap-1">
								<a
									{href}
									target={href?.startsWith('http') ? '_blank' : undefined}
									rel={href?.startsWith('http')
										? 'noopener noreferrer'
										: undefined}
									class="{rowClass} flex-1"
								>
									<span class="w-16 shrink-0 text-xs text-muted-foreground"
										>{contactLabel(fact)}</span
									>
									<span class="min-w-0 flex-1 truncate">{displayValue(fact)}</span
									>
									{#if note}<span
											class="max-w-[35%] shrink truncate text-xs text-muted-foreground"
											>{note}</span
										>{/if}
									{#if href}<span class="shrink-0 text-xs font-medium text-accent"
											>{contactAction(fact.predicate)}</span
										>{/if}
								</a>
								<button
									type="button"
									class={iconButton}
									aria-label="Copy {displayValue(fact)}"
									title="Copy"
									onclick={() =>
										void copy(
											fact.predicate === 'profile_url'
												? (fact.value ?? '')
												: displayValue(fact)
										)}
								>
									<Copy class="h-3.5 w-3.5" />
								</button>
								{@render sourceToggle(fact)}
							</div>
							{@render sourceDetail(fact)}
						</li>
					{/each}
				</ul>
			</section>
		{/if}

		{#if details.length}
			<section class="flex min-w-0 flex-col gap-1">
				<p class="micro-label text-muted-foreground">About</p>
				<ul class="-mx-2 flex min-w-0 flex-col gap-0.5">
					{#each details as fact (fact.id)}
						<li class="flex min-w-0 flex-col">
							<div class="flex min-w-0 items-start gap-1">
								<div
									class="flex min-h-9 min-w-0 flex-1 items-start gap-2 px-2 py-1.5 text-sm [@media(pointer:fine)]:min-h-8"
								>
									<span class="w-16 shrink-0 pt-px text-xs text-muted-foreground"
										>{fact.label}</span
									>
									<span class="min-w-0 flex-1 text-foreground"
										>{displayValue(fact)}</span
									>
								</div>
								{@render sourceToggle(fact)}
							</div>
							{@render sourceDetail(fact)}
						</li>
					{/each}
				</ul>
			</section>
		{/if}

		{#if entity.kind === 'person' && !entity.is_self}
			<!-- Who else is at their company or in their town (tasker 166). -->
			{#key entity.id}
				<KnowledgeConnectionChips entityId={entity.id} {onOpen} />
			{/key}
		{/if}

		{#if rolledUp && orgTree}
			<!-- Everyone tied to this organization or to anything filed under it, direct ties first. -->
			<ErrorBoundary area="knowledge card people">
				<section class="flex min-w-0 flex-col gap-1">
					<p class="micro-label text-muted-foreground">
						People · {orgTree.people_total}
					</p>
					{#if hasFiledUnder}
						<p class="text-xs text-muted-foreground">
							Here and in everything filed under it
						</p>
					{/if}
					<ul class="-mx-2 flex min-w-0 flex-col gap-0.5">
						{#each orgTree.people as person (person.id)}
							{@const PersonIcon = KIND_ICON.person}
							{@const note = tieNote(person, orgTree.center.id)}
							<li {@attach staggerIn()}>
								<button
									type="button"
									class={rowClass}
									onclick={() => onOpen(person.id)}
								>
									<PersonIcon
										class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
										aria-hidden="true"
									/>
									<span class="min-w-0 flex-1 truncate">{person.name}</span>
									{#if note}<span
											class="max-w-[55%] shrink truncate text-xs text-muted-foreground"
											>{note}</span
										>{/if}
									<ChevronRight
										class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
										aria-hidden="true"
									/>
								</button>
							</li>
						{/each}
					</ul>
					{#if !peopleDone && orgTree.people.length < orgTree.people_total}
						<button
							type="button"
							class="{footerLink} w-fit disabled:opacity-60"
							disabled={loadingPeople}
							onclick={() => void morePeople()}
						>
							{#if loadingPeople}
								<Loader2
									class="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
									aria-hidden="true"
								/>
							{/if}
							Show more
						</button>
					{/if}
				</section>
			</ErrorBoundary>
		{/if}

		{#each [...outgoing, ...incoming] as section (section.label)}
			<section class="flex min-w-0 flex-col gap-1">
				<p class="micro-label text-muted-foreground">{section.label}</p>
				<ul class="-mx-2 flex min-w-0 flex-col gap-0.5">
					{#each section.facts as fact (fact.id)}
						{@const other = fact.entity!}
						{@const OtherIcon = KIND_ICON[other.kind]}
						{@const note = qualifierNote(fact) ?? other.summary}
						<li>
							<button type="button" class={rowClass} onclick={() => onOpen(other.id)}>
								<OtherIcon
									class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
									aria-hidden="true"
								/>
								<span class="min-w-0 flex-1 truncate">{other.name}</span>
								{#if note}<span
										class="max-w-[45%] shrink truncate text-xs text-muted-foreground"
										>{note}</span
									>{/if}
								<ChevronRight
									class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
									aria-hidden="true"
								/>
							</button>
						</li>
					{/each}
				</ul>
			</section>
		{/each}
		{#if detail.incoming_truncated}
			<p class="text-xs text-muted-foreground">
				{rolledUp
					? 'Showing the 200 most recent other connections.'
					: 'Showing the 200 most recent connections.'}
			</p>
		{/if}

		{#if notes.length}
			<section class="flex min-w-0 flex-col gap-1">
				<p class="micro-label text-muted-foreground">Notes</p>
				{#each notes as fact (fact.id)}
					<p
						class="whitespace-pre-line rounded-md bg-muted/40 px-3 py-2 text-sm text-foreground"
					>
						{fact.value}
					</p>
				{/each}
			</section>
		{/if}

		{#if detail.records.length}
			<section class="flex min-w-0 flex-col gap-1">
				<p class="micro-label text-muted-foreground">In your work</p>
				<ul class="-mx-2 flex min-w-0 flex-col gap-0.5">
					{#each detail.records as record (record.id)}
						<li>
							<a href={record.href ?? undefined} class={rowClass}>
								<span class="min-w-0 flex-1 truncate">{record.title}</span>
								{#if record.project_name}<span
										class="max-w-[45%] shrink truncate text-xs text-muted-foreground"
										>{record.project_name}</span
									>{/if}
								<ChevronRight
									class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
									aria-hidden="true"
								/>
							</a>
						</li>
					{/each}
				</ul>
			</section>
		{/if}

		{#if detail.sharing}
			<KnowledgeSharePanel
				part="who"
				entityId={entity.id}
				entityName={entity.name}
				sharing={detail.sharing}
				predicates={detail.facts.map((f) => f.predicate)}
				onChanged={() => void load(entity.id, true)}
			/>
		{/if}

		{#if linking && linkMode}
			{#key linkMode}
				<KnowledgeAddLink
					entity={{ id: entity.id, name: entity.name, kind: entity.kind }}
					mode={linkMode}
					onSaved={linkSaved}
					onCancel={() => (linking = false)}
				/>
			{/key}
		{:else if adding}
			{#key adding}
				<KnowledgeAddDetail
					entity={{ id: entity.id, name: entity.name, kind: entity.kind }}
					initial={adding}
					canMerge={isOwn && !entity.is_self}
					onSaved={() => {
						adding = null;
						void load(entity.id, true);
						onChanged?.();
					}}
					onCancel={() => (adding = null)}
					onMerge={onMerge
						? (otherId) => {
								adding = null;
								onMerge?.({
									id: entity.id,
									name: entity.name,
									kind: entity.kind,
									with: [otherId]
								});
							}
						: undefined}
				/>
			{/key}
		{/if}

		<div class="flex flex-wrap items-center gap-1 border-t border-border pt-3">
			<button
				type="button"
				class="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground pressable hover:bg-muted hover:text-foreground"
				onclick={() => {
					linking = false;
					adding = addDetailOptions(entity.kind)[0]?.key ?? null;
				}}
			>
				<Plus class="h-3.5 w-3.5" aria-hidden="true" /> Add detail
			</button>
			{#if needsLinkedIn && adding !== 'profile_url:linkedin'}
				<button
					type="button"
					class="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground pressable hover:bg-muted hover:text-foreground"
					title="Find them among your LinkedIn people, or paste their link"
					onclick={() => {
						linking = false;
						adding = 'profile_url:linkedin';
					}}
				>
					<Linkedin class="h-3.5 w-3.5" aria-hidden="true" /> LinkedIn…
				</button>
			{/if}
			{#if sortable}
				{#if droppedAsNotName || entity?.circle === 'public'}
					<button
						type="button"
						class="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground pressable hover:bg-muted hover:text-foreground disabled:opacity-60"
						disabled={sorting}
						title="Show it in Your world"
						onclick={() => void setCircle('inner')}
					>
						<Eye class="h-3.5 w-3.5" aria-hidden="true" />
						{droppedAsNotName ? 'Show again' : 'Part of my world'}
					</button>
				{:else}
					<button
						type="button"
						class="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground pressable hover:bg-muted hover:text-foreground disabled:opacity-60"
						disabled={sorting}
						title="Only mentioned in passing: keep it searchable, off your list"
						onclick={() => void setCircle('public')}
					>
						<Globe class="h-3.5 w-3.5" aria-hidden="true" /> Just a mention
					</button>
				{/if}
			{/if}
			{#if linkMode}
				<button
					type="button"
					class={footerLink}
					title={linkMode === 'part_of'
						? 'Put it inside a bigger one, like a team inside its company'
						: 'A group they belonged to: a team, a unit, a club'}
					onclick={() => {
						adding = null;
						linking = true;
					}}
				>
					{#if linkMode === 'part_of'}
						<FolderTree class="h-3.5 w-3.5" aria-hidden="true" /> File under…
					{:else}
						<Users class="h-3.5 w-3.5" aria-hidden="true" /> Was part of…
					{/if}
				</button>
			{/if}
			{#if isOwn && entity.kind === 'org'}
				<button
					type="button"
					class={footerLink}
					title="Find the entries that are the same thing or belong under it, and approve one list"
					onclick={() => (tidyOpen = true)}
				>
					<ListChecks class="h-3.5 w-3.5" aria-hidden="true" /> Tidy up…
				</button>
			{/if}
			{#if isOwn}
				{#if onMerge && !entity.is_self}
					<button
						type="button"
						class="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground pressable hover:bg-muted hover:text-foreground"
						onclick={() =>
							onMerge?.({ id: entity.id, name: entity.name, kind: entity.kind })}
					>
						<GitMerge class="h-3.5 w-3.5" aria-hidden="true" /> Merge…
					</button>
				{/if}
				<button
					type="button"
					class="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground pressable hover:bg-muted hover:text-foreground"
					onclick={() => void hide()}
				>
					<EyeOff class="h-3.5 w-3.5" aria-hidden="true" /> Hide
				</button>
				<button
					type="button"
					class="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground pressable hover:bg-muted hover:text-destructive"
					onclick={() => (confirmDelete ? void remove() : (confirmDelete = true))}
					onblur={() => (confirmDelete = false)}
				>
					<Trash2 class="h-3.5 w-3.5" aria-hidden="true" />
					{confirmDelete ? 'Delete for good?' : 'Delete'}
				</button>
			{/if}
			{#if lastResearchedAt}
				<span class="ml-auto text-xs text-muted-foreground">
					Researched {new Date(lastResearchedAt).toLocaleDateString(undefined, {
						month: 'short',
						day: 'numeric'
					})}
				</span>
			{/if}
		</div>

		{#if entity.kind === 'person' && !entity.is_self}
			<!-- The same person under another spelling: phone, LinkedIn, tasks. -->
			{#key entity.id}
				<KnowledgeSimilarPeople
					entityId={entity.id}
					entityName={entity.name}
					{onOpen}
					onMerge={isOwn && onMerge
						? (otherId) =>
								onMerge?.({
									id: entity.id,
									name: entity.name,
									kind: entity.kind,
									with: [otherId]
								})
						: undefined}
				/>
			{/key}
		{/if}

		{#if mapOpen && mapContext}
			<!-- The map: this entry, what it is filed under, what is filed under it, and the people. -->
			<Modal
				isOpen={true}
				onClose={() => (mapOpen = false)}
				title="Connections of {entity.name}"
				size="lg"
				enableGestures={false}
				customClasses="knowledge-map-modal"
			>
				<div class="h-[60vh] min-h-80">
					{#await import('./KnowledgeNeighborhood.svelte')}
						<p
							class="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground"
						>
							<Loader2
								class="h-4 w-4 animate-spin motion-reduce:animate-none"
								aria-hidden="true"
							/> Drawing the map…
						</p>
					{:then { default: KnowledgeNeighborhood }}
						<ErrorBoundary area="knowledge connections map">
							<KnowledgeNeighborhood
								context={mapContext}
								onOpen={(id) => {
									mapOpen = false;
									onOpen(id);
								}}
							/>
						</ErrorBoundary>
					{:catch}
						<p
							class="flex h-full items-center justify-center px-4 text-center text-sm text-muted-foreground"
						>
							The map did not load. Close this and try again.
						</p>
					{/await}
				</div>
				<!-- The map above is the close-up; the explorer is the whole picture, on its own page. -->
				<p class="border-t border-border px-3 py-2 text-sm">
					<a
						href={exploreHref(
							entity.kind === 'person' ||
								entity.kind === 'org' ||
								entity.kind === 'place'
								? entity.kind
								: 'other',
							entity.id
						)}
						class="inline-flex items-center gap-1 rounded font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						onclick={() => (mapOpen = false)}
					>
						See everything tied to {entity.name}
						<ChevronRight class="h-4 w-4 shrink-0" aria-hidden="true" />
					</a>
				</p>
			</Modal>
		{/if}

		{#if tidyOpen}
			<!-- Loaded on first use, like the map. -->
			{#await import('./KnowledgeTidyDialog.svelte') then { default: KnowledgeTidyDialog }}
				<KnowledgeTidyDialog
					entity={{ id: entity.id, name: entity.name }}
					onClose={() => (tidyOpen = false)}
					onDone={() => {
						void load(entityId, true);
						onChanged?.();
					}}
					onMergedInto={(personId) => {
						tidyOpen = false;
						onChanged?.();
						onOpen(personId);
					}}
				/>
			{:catch}
				<Modal
					isOpen={true}
					onClose={() => (tidyOpen = false)}
					title="Tidy up"
					size="sm"
					customClasses="knowledge-map-modal"
				>
					<p class="p-4 text-sm text-muted-foreground">
						Tidy up did not load. Close this and try again.
					</p>
				</Modal>
			{/await}
		{/if}
	{/if}
</div>

<style>
	/* The card can sit in a floating popover, which is layered above dialogs (z-index 10001).
	   The map opens from inside that popover, so its dialog has to sit above it. (The "Tidy up
	   did not load" notice borrows the class for the same reason.) */
	:global(body > .modal-root:has(.knowledge-map-modal)) {
		z-index: 10002;
	}
</style>
