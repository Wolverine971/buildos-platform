<!-- apps/web/src/lib/components/knowledge/KnowledgeAddLink.svelte -->
<!--
	"File under…" and "Was part of…" on a knowledge card (tasker 174). One search box: type to
	find an entry you already have, or pick the Create row to add a new one on the spot.
	"File under…" puts an organization inside another organization (or a place inside a place).
	"Was part of…" ties a person to an organization, with an optional role and years.
	Saving shows a toast with Undo. A refusal from the server ("that would make a loop") shows
	in the form, which stays open.
-->
<script lang="ts">
	import type { Attachment } from 'svelte/attachments';
	import { Plus, Search } from '$lib/icons/lucide';
	import { toastService } from '$lib/stores/toast.store';
	import { KIND_LABEL, knowledgeApi, type KnowledgeKind } from './knowledge-client';

	interface Props {
		entity: { id: string; name: string; kind: KnowledgeKind };
		/** part_of: file this entry under another. member_of: this person was part of a group. */
		mode: 'part_of' | 'member_of';
		/** Called after a save, and again if the save is undone from the toast. */
		onSaved: () => void;
		onCancel: () => void;
	}

	let { entity, mode, onSaved, onCancel }: Props = $props();

	/** A match, or (id null) the "Create" row for the typed name. */
	interface Row {
		id: string | null;
		name: string;
		summary: string | null;
	}

	const uid = $props.id();
	const listId = `${uid}-matches`;
	const YEAR = /^\d{4}$/;

	const targetKind = $derived<KnowledgeKind>(mode === 'part_of' ? entity.kind : 'org');
	const heading = $derived(
		mode === 'part_of' ? `File "${entity.name}" under…` : `"${entity.name}" was part of…`
	);
	const searchLabel = $derived(
		`Search your ${KIND_LABEL[targetKind].many.toLowerCase()}, or type a new one`
	);

	let query = $state('');
	let rows = $state.raw<Row[]>([]);
	let index = $state(0);
	let searching = $state(false);
	let picked = $state.raw<Row | null>(null);
	let role = $state('');
	let from = $state('');
	let to = $state('');
	let saving = $state(false);
	let error = $state<string | null>(null);

	let timer: ReturnType<typeof setTimeout> | undefined;
	let seq = 0;

	/** The search box takes focus when the form opens. */
	const focusOnOpen: Attachment<HTMLInputElement> = (node) => {
		node.focus({ preventScroll: true });
	};
	$effect(() => () => clearTimeout(timer));

	/** Matches for the typed text, plus the Create row when nothing has exactly that name. */
	function show(typed: string, found: Row[], exact: boolean) {
		rows =
			typed.length >= 2 && !exact
				? [...found, { id: null, name: typed, summary: null }]
				: found;
		index = 0;
	}

	// Debounced; a slower answer for older text is dropped (seq).
	function onInput(text: string) {
		query = text;
		picked = null;
		error = null;
		clearTimeout(timer);
		const typed = text.trim();
		const mine = ++seq;
		const kind = targetKind;
		const self = entity.id;
		if (!typed) {
			rows = [];
			searching = false;
			return;
		}
		searching = true;
		timer = setTimeout(() => {
			knowledgeApi
				.list({ q: typed, kind, view: 'all', limit: 8 })
				.then((result) => {
					if (mine !== seq) return;
					// The entry's own name counts as taken, so it is never offered as new either.
					const exact = result.entities.some(
						(row) => row.name.trim().toLowerCase() === typed.toLowerCase()
					);
					show(
						typed,
						result.entities
							.filter((row) => row.id !== self)
							.map((row) => ({ id: row.id, name: row.name, summary: row.summary })),
						exact
					);
				})
				.catch(() => {
					if (mine === seq) show(typed, [], false);
				})
				.finally(() => {
					if (mine === seq) searching = false;
				});
		}, 200);
	}

	function pick(row: Row) {
		clearTimeout(timer);
		seq += 1;
		searching = false;
		picked = row;
		query = row.name;
		rows = [];
		error = null;
	}

	/** Escape closes this form only, not the card or dialog it sits in. */
	function cancelOnEscape(event: KeyboardEvent): boolean {
		if (event.key !== 'Escape') return false;
		event.preventDefault();
		event.stopPropagation();
		onCancel();
		return true;
	}

	function onSearchKeydown(event: KeyboardEvent) {
		if (cancelOnEscape(event)) return;
		// Once something is picked, Enter saves the form.
		if (picked) return;
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			index = Math.min(index + 1, Math.max(rows.length - 1, 0));
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			index = Math.max(index - 1, 0);
		} else if (event.key === 'Enter') {
			event.preventDefault();
			const row = rows[index];
			if (row) pick(row);
		}
	}

	/** Role and years for "was part of", empty ones left out; a message when a year is off. */
	function readQualifiers(): { qualifiers?: Record<string, string> } | { error: string } {
		if (mode !== 'member_of') return {};
		const start = from.trim();
		const end = to.trim();
		if ((start && !YEAR.test(start)) || (end && !YEAR.test(end)))
			return { error: 'Years are 4 digits, like 2014. Leave one empty if you are not sure.' };
		if (start && end && end < start)
			return { error: 'The "To" year is before the "From" year.' };
		const qualifiers: Record<string, string> = {};
		if (role.trim()) qualifiers.role = role.trim();
		if (start) qualifiers.start = start;
		if (end) qualifiers.end = end;
		return Object.keys(qualifiers).length ? { qualifiers } : {};
	}

	async function save(event: SubmitEvent) {
		event.preventDefault();
		const target = picked;
		if (saving || !target) return;
		const extra = readQualifiers();
		if ('error' in extra) {
			error = extra.error;
			return;
		}
		// Held here: the card closes this form on save, and Undo calls back after that.
		const done = onSaved;
		const self = { id: entity.id, name: entity.name };
		const filing = mode === 'part_of';
		saving = true;
		error = null;
		try {
			const result = await knowledgeApi.addFacts(self.id, [
				{
					predicate: mode,
					...(target.id
						? { object_id: target.id }
						: { object_new: { kind: targetKind, name: target.name } }),
					...extra
				}
			]);
			const link = result.links?.[0];
			if (result.facts.added > 0) {
				// What something is filed under is worth keeping on your list. This fails
				// harmlessly for a shared entry, which is not yours to move.
				const parentId = link?.object_id ?? target.id;
				if (filing && parentId)
					await knowledgeApi.update(parentId, { circle: 'inner' }).catch(() => {});
				toastService.success(
					filing
						? `Filed "${self.name}" under "${target.name}"`
						: `"${self.name}" was part of "${target.name}"`,
					{
						duration: 8000,
						...(link
							? {
									action: {
										label: 'Undo',
										onClick: () =>
											void knowledgeApi
												.deleteFact(link.fact_id)
												.then(() => done())
												.catch((err) =>
													toastService.error(
														err instanceof Error
															? err.message
															: 'Could not undo'
													)
												)
									}
								}
							: {})
					}
				);
			} else if (result.facts.existing > 0) {
				toastService.info(
					filing
						? `"${self.name}" is already filed under "${target.name}"`
						: `"${self.name}" is already part of "${target.name}"`
				);
			} else {
				error = result.problems?.[0]?.message ?? 'That could not be saved.';
				return;
			}
			done();
		} catch (err) {
			error = err instanceof Error ? err.message : 'Could not save';
		} finally {
			saving = false;
		}
	}
</script>

<form
	class="flex min-w-0 flex-col gap-2 rounded-md border border-border p-2.5"
	aria-label={heading}
	onsubmit={save}
>
	<p class="px-1 text-sm font-medium text-foreground">{heading}</p>

	<label class="relative block">
		<span class="sr-only">{searchLabel}</span>
		<Search
			class="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
			aria-hidden="true"
		/>
		<input
			{@attach focusOnOpen}
			type="text"
			role="combobox"
			class="w-full min-w-0 rounded-md border border-border bg-background py-1.5 pl-8 pr-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
			placeholder={searchLabel}
			value={query}
			aria-expanded={rows.length > 0}
			aria-controls={rows.length ? listId : undefined}
			aria-autocomplete="list"
			aria-activedescendant={rows.length ? `${uid}-option-${index}` : undefined}
			aria-invalid={error ? 'true' : undefined}
			maxlength="300"
			autocomplete="off"
			spellcheck="false"
			oninput={(event) => onInput(event.currentTarget.value)}
			onkeydown={onSearchKeydown}
		/>
	</label>

	{#if rows.length}
		<ul id={listId} class="flex min-w-0 flex-col" role="listbox" aria-label="Matches">
			{#each rows as row, i (row.id ?? 'new')}
				<li
					id="{uid}-option-{i}"
					role="option"
					aria-selected={i === index}
					tabindex="-1"
					class="flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm pressable hover:bg-muted [@media(pointer:fine)]:min-h-8 {i ===
					index
						? 'bg-muted'
						: ''}"
					onmousedown={(event) => {
						// Keep the cursor in the search box.
						event.preventDefault();
					}}
					onclick={() => pick(row)}
					onkeydown={(event) => {
						if (event.key === 'Enter') {
							event.preventDefault();
							pick(row);
						}
					}}
				>
					{#if row.id === null}
						<Plus class="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
						<span class="min-w-0 truncate font-medium text-foreground"
							>Create "{row.name}"</span
						>
					{:else}
						<span class="min-w-0 truncate font-medium text-foreground">{row.name}</span>
						{#if row.summary}
							<span class="min-w-0 truncate text-xs text-muted-foreground"
								>{row.summary}</span
							>
						{/if}
					{/if}
				</li>
			{/each}
		</ul>
	{:else if searching}
		<p class="px-1 text-xs text-muted-foreground" role="status">Searching…</p>
	{:else if picked && picked.id === null}
		<p class="px-1 text-xs text-muted-foreground">
			"{picked.name}" will be added as a new {KIND_LABEL[targetKind].one.toLowerCase()}.
		</p>
	{:else if query.trim() && !picked}
		<p class="px-1 text-xs text-muted-foreground" role="status">Nothing matches yet.</p>
	{/if}

	{#if mode === 'member_of' && picked}
		<div class="flex min-w-0 flex-wrap gap-2">
			<label class="flex min-w-32 flex-1 flex-col gap-0.5 text-xs text-muted-foreground">
				Role
				<input
					class="min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
					bind:value={role}
					placeholder="Optional"
					maxlength="120"
					autocomplete="off"
					onkeydown={cancelOnEscape}
				/>
			</label>
			<label class="flex w-20 flex-col gap-0.5 text-xs text-muted-foreground">
				From (year)
				<input
					class="min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
					bind:value={from}
					oninput={() => (error = null)}
					placeholder="2010"
					inputmode="numeric"
					maxlength="4"
					autocomplete="off"
					onkeydown={cancelOnEscape}
				/>
			</label>
			<label class="flex w-20 flex-col gap-0.5 text-xs text-muted-foreground">
				To (year)
				<input
					class="min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
					bind:value={to}
					oninput={() => (error = null)}
					placeholder="2014"
					inputmode="numeric"
					maxlength="4"
					autocomplete="off"
					onkeydown={cancelOnEscape}
				/>
			</label>
		</div>
	{/if}

	{#if error}
		<p class="px-1 text-xs text-destructive" role="alert">{error}</p>
	{/if}

	<div class="flex items-center justify-end gap-2">
		<button
			type="button"
			class="rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:bg-muted"
			onclick={onCancel}>Cancel</button
		>
		<button
			type="submit"
			class="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-60"
			disabled={saving || !picked}
		>
			Save
		</button>
	</div>
</form>
