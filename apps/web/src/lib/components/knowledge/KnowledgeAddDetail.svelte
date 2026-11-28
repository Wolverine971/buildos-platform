<!-- apps/web/src/lib/components/knowledge/KnowledgeAddDetail.svelte -->
<!--
	"Add detail" on a knowledge card. Social profiles (LinkedIn, Instagram, X, YouTube, TikTok…)
	take a handle ("@djwayne") or a pasted link and are saved as a clean profile link with its
	platform, so the card shows "Instagram · @djwayne · Open". A link to a known platform pasted
	under Website or Other profile link is filed under that platform.

	LinkedIn on a person searches the LinkedIn people already in BuildOS: look-alikes first
	("Matt Solo" → "Matt Solowynsky"), then name matches as you type. Picking one opens the merge
	dialog, so this card keeps its phone number and gains their LinkedIn link, headline and job.
	Pasting a LinkedIn link saves it as a link instead. Free: names only, no model.
-->
<script lang="ts">
	import { GitMerge, Loader2 } from '$lib/icons/lucide';
	import { toastService } from '$lib/stores/toast.store';
	import {
		addDetailOptions,
		knowledgeApi,
		parseSocialProfile,
		socialProfileFromUrl,
		type KnowledgeKind,
		type LinkedInCandidate
	} from './knowledge-client';

	interface Props {
		entity: { id: string; name: string; kind: KnowledgeKind };
		/** Which choice to open on ("profile_url:linkedin"); the first one otherwise. */
		initial?: string;
		/** May the LinkedIn picker offer merging (own entries only)? */
		canMerge?: boolean;
		onSaved: () => void;
		onCancel: () => void;
		/** "This is them": open the merge dialog with this entry and `otherId`. */
		onMerge?: (otherId: string) => void;
	}

	let { entity, initial, canMerge = false, onSaved, onCancel, onMerge }: Props = $props();

	const options = $derived(addDetailOptions(entity.kind));
	/** Email, phone and website first, then social profiles, then everything else. */
	const LEAD = ['email', 'phone', 'homepage'];
	const lead = $derived(options.filter((o) => o.group === 'detail' && LEAD.includes(o.key)));
	const social = $derived(options.filter((o) => o.group === 'social'));
	const rest = $derived(options.filter((o) => o.group === 'detail' && !LEAD.includes(o.key)));
	// svelte-ignore state_referenced_locally
	let choice = $state(initial ?? addDetailOptions(entity.kind)[0]?.key ?? '');
	let value = $state('');
	let saving = $state(false);
	let error = $state<string | null>(null);
	let input = $state<HTMLInputElement | null>(null);

	const option = $derived(options.find((o) => o.key === choice) ?? null);
	/** LinkedIn on a person: the box searches their LinkedIn people until it holds a link. */
	const picking = $derived(
		option?.platform === 'linkedin' && entity.kind === 'person' && Boolean(onMerge) && canMerge
	);
	const typedLink = $derived(value.includes('/'));
	const searching = $derived(picking && !typedLink);

	let candidates = $state.raw<LinkedInCandidate[]>([]);
	let loadingCandidates = $state(false);

	// Look-alikes on open, then name matches as they type (debounced; stale replies dropped).
	$effect(() => {
		if (!searching) {
			candidates = [];
			return;
		}
		const query = value.trim();
		const controller = new AbortController();
		const timer = setTimeout(
			() => {
				loadingCandidates = true;
				knowledgeApi
					.linkedinMatches(entity.id, query, controller.signal)
					.then((result) => {
						candidates = result.people;
					})
					.catch(() => {
						if (!controller.signal.aborted) candidates = [];
					})
					.finally(() => {
						if (!controller.signal.aborted) loadingCandidates = false;
					});
			},
			query ? 200 : 0
		);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	});

	$effect(() => {
		input?.focus({ preventScroll: true });
	});

	function pick(next: string) {
		choice = next;
		error = null;
		input?.focus({ preventScroll: true });
	}

	/** What to save for the current choice and text; a message when it can't be read. */
	function planFact():
		| {
				fact: { predicate: string; value: string; qualifiers?: Record<string, unknown> };
				label: string;
		  }
		| { error: string } {
		const text = value.trim();
		if (!option) return { error: 'Pick what to add.' };
		if (option.platform) {
			const profile = parseSocialProfile(option.platform, text);
			if (!profile)
				return {
					error: `That doesn't look like a ${option.label} ${option.platform === 'linkedin' ? 'link' : 'handle or link'}.`
				};
			return {
				fact: {
					predicate: 'profile_url',
					value: profile.url,
					qualifiers: { platform: profile.platform }
				},
				label: profile.label
			};
		}
		// A link to a known platform pasted under Website or Other profile link: file it there.
		if (option.predicate === 'homepage' || option.predicate === 'profile_url') {
			const profile = socialProfileFromUrl(text);
			if (profile)
				return {
					fact: {
						predicate: 'profile_url',
						value: profile.url,
						qualifiers: { platform: profile.platform }
					},
					label: profile.label
				};
		}
		return { fact: { predicate: option.predicate, value: text }, label: option.label };
	}

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (saving || !value.trim() || searching) return;
		const plan = planFact();
		if ('error' in plan) {
			error = plan.error;
			return;
		}
		saving = true;
		error = null;
		try {
			const result = await knowledgeApi.addFacts(entity.id, [plan.fact]);
			if (!result.facts.added && result.facts.existing)
				toastService.info(`${plan.label} was already on ${entity.name}`);
			else toastService.success(`Added ${plan.label}`);
			value = '';
			onSaved();
		} catch (err) {
			error = err instanceof Error ? err.message : 'Could not save';
		} finally {
			saving = false;
		}
	}

	function aboutLine(person: LinkedInCandidate): string {
		const parts: string[] = [];
		const lead = person.summary ?? person.about?.details[0];
		if (lead) parts.push(lead);
		if (person.reason) parts.push(person.reason);
		return parts.join(' · ');
	}
</script>

<form class="flex min-w-0 flex-col gap-2 rounded-md border border-border p-2.5" onsubmit={save}>
	<div class="flex min-w-0 gap-2">
		<select
			class="w-36 shrink-0 rounded-md border border-border bg-background px-2 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
			value={choice}
			onchange={(event) => pick(event.currentTarget.value)}
			aria-label="What to add"
		>
			{#if social.length}
				{#each lead as item (item.key)}
					<option value={item.key}>{item.label}</option>
				{/each}
				<optgroup label="Social">
					{#each social as item (item.key)}
						<option value={item.key}>{item.label}</option>
					{/each}
				</optgroup>
				<optgroup label="More">
					{#each rest as item (item.key)}
						<option value={item.key}>{item.label}</option>
					{/each}
				</optgroup>
			{:else}
				{#each options as item (item.key)}
					<option value={item.key}>{item.label}</option>
				{/each}
			{/if}
		</select>
		<input
			bind:this={input}
			class="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
			bind:value
			oninput={() => (error = null)}
			aria-label={searching ? 'Search your LinkedIn people or paste their link' : 'Value'}
			aria-invalid={error ? 'true' : undefined}
			placeholder={picking
				? 'Search your LinkedIn people, or paste a link'
				: (option?.placeholder ?? 'Value')}
			maxlength="2000"
			autocomplete="off"
			spellcheck="false"
		/>
	</div>

	{#if error}
		<p class="px-1 text-xs text-destructive" role="alert">{error}</p>
	{/if}

	{#if searching}
		<div class="flex min-w-0 flex-col gap-0.5" aria-live="polite">
			<p class="micro-label flex items-center gap-1 px-1 text-muted-foreground">
				{value.trim() ? 'Your LinkedIn people' : `Could be ${entity.name} on LinkedIn`}
				{#if loadingCandidates}
					<Loader2 class="h-3 w-3 animate-spin" aria-hidden="true" />
				{/if}
			</p>
			{#if candidates.length}
				<ul class="-mx-1 flex min-w-0 flex-col gap-0.5">
					{#each candidates as person (person.id)}
						{@const line = aboutLine(person)}
						<li>
							<button
								type="button"
								class="flex min-h-10 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left pressable hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
								title="Same person: merge {person.name} into this card"
								onclick={() => onMerge?.(person.id)}
							>
								<span class="flex min-w-0 flex-1 flex-col">
									<span class="truncate text-sm text-foreground"
										>{person.name}</span
									>
									{#if line}<span class="truncate text-xs text-muted-foreground"
											>{line}</span
										>{/if}
								</span>
								<span
									class="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-accent"
								>
									<GitMerge class="h-3.5 w-3.5" aria-hidden="true" /> Same person
								</span>
							</button>
						</li>
					{/each}
				</ul>
			{:else if !loadingCandidates}
				<p class="px-1 text-xs text-muted-foreground">
					{value.trim()
						? 'None of your LinkedIn people go by that name. Paste their profile link instead.'
						: 'Type a name to search your LinkedIn people, or paste their profile link.'}
				</p>
			{/if}
		</div>
	{/if}

	<div class="flex items-center justify-end gap-2">
		{#if picking && !searching}
			<span class="mr-auto px-1 text-xs text-muted-foreground"
				>Saves as their LinkedIn link</span
			>
		{/if}
		<button
			type="button"
			class="rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:bg-muted"
			onclick={onCancel}>Cancel</button
		>
		{#if !searching}
			<button
				type="submit"
				class="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-60"
				disabled={saving || !value.trim()}
			>
				Save
			</button>
		{/if}
	</div>
</form>
