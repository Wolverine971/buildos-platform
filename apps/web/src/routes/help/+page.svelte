<!-- apps/web/src/routes/help/+page.svelte -->
<script lang="ts">
	import type { Snapshot } from '@sveltejs/kit';
	import { ArrowRight, BookOpen, ChevronDown, Search } from '$lib/icons/lucide';
	import TextInput from '$lib/components/ui/TextInput.svelte';
	import SEOHead from '$lib/components/SEOHead.svelte';
	import { BRAND_DESCRIPTION } from '$lib/constants/brand';
	import { SITE_URL } from '$lib/constants/seo';
	import { listDocSections } from '$lib/utils/docs';

	// Search all guides, including the ones outside the four starting points.
	const guides = listDocSections();
	const featured = ['getting-started', 'projects-tasks-plans', 'calendar', 'daily-briefs'];
	const faqs = [
		{
			question: 'What is BuildOS?',
			answer: BRAND_DESCRIPTION
		},
		{
			question: 'What should I bring to my first project?',
			answer: 'Start with a goal, a few rough notes, and anything blocking you. Paste them into chat or record a voice note. You can review and edit the tasks and documents BuildOS creates.'
		},
		{
			question: 'Can I work with other people?',
			answer: 'Open a project and choose Share to invite someone. Choose what they can see or change. You can manage invitations and connections in Settings under People & agents.'
		},
		{
			question: 'Does BuildOS sync with Google Calendar?',
			answer: 'Yes. Connect Google Calendar in Settings to see your events and schedule work around them. You can also use BuildOS without connecting a calendar.'
		},
		{
			question: 'Where do I find my daily brief?',
			answer: 'Open Today on your home screen to see your brief. Use Brief settings to adjust the schedule and Notifications to choose how you receive it.'
		},
		{
			question: 'How do I reset my password?',
			answer: 'On the sign-in page, choose Forgot password and enter your account email. If you’re signed in, go to Settings, open Account, and select Password.'
		},
		{
			question: 'How much does BuildOS cost?',
			answer: 'The Pricing page shows the current price, trial terms, and whether paid billing is available. Creating an account alone does not start a paid subscription.',
			href: '/pricing',
			label: 'View pricing'
		}
	];

	const faqJsonLd = {
		'@context': 'https://schema.org',
		'@type': 'FAQPage',
		'@id': `${SITE_URL}/help#faqpage`,
		url: `${SITE_URL}/help`,
		mainEntity: faqs.map((faq) => ({
			'@type': 'Question',
			name: faq.question,
			acceptedAnswer: { '@type': 'Answer', text: faq.answer }
		}))
	};

	let query = $state('');
	// Back from a guide should bring the reader back to their results.
	export const snapshot: Snapshot<string> = {
		capture: () => query,
		restore: (value) => (query = value)
	};

	function clearSearch() {
		query = '';
		document.getElementById('help-search')?.focus();
	}

	const terms = $derived(query.trim().toLowerCase().split(/\s+/).filter(Boolean));
	function matches(text: string) {
		const searchable = text.toLowerCase();
		return terms.every((term) => searchable.includes(term));
	}

	const results = $derived(
		guides.filter((guide) =>
			terms.length
				? matches(`${guide.title} ${guide.summary}`)
				: featured.includes(guide.slug)
		)
	);
	const questions = $derived(faqs.filter((faq) => matches(`${faq.question} ${faq.answer}`)));
	const count = $derived(results.length + questions.length);
</script>

<SEOHead
	title="BuildOS Help Center — Guides and common questions"
	description="Find help with your first project, tasks, Google Calendar, daily briefs, and agent connections."
	canonical="https://build-os.com/help"
	jsonLd={faqJsonLd}
/>

<div class="min-h-screen bg-background text-foreground">
	<div class="mx-auto max-w-6xl px-3 py-6 sm:px-6 sm:py-10">
		<header
			class="rounded-xl border border-border bg-card px-4 py-7 shadow-ink tx tx-frame tx-weak sm:p-10"
		>
			<div class="mx-auto max-w-2xl text-center">
				<p class="micro-label text-accent">BuildOS Help Center</p>
				<h1 class="mt-3 text-balance text-3xl font-semibold tracking-tight sm:text-4xl">
					How can we help?
				</h1>
				<div class="mt-5 text-left">
					<TextInput
						id="help-search"
						type="search"
						aria-label="Search guides and questions"
						placeholder="Search guides and questions"
						enterkeyhint="search"
						icon={Search}
						bind:value={query}
					/>
				</div>
				<div
					class="mt-3 flex min-h-11 items-center justify-center gap-2 text-sm text-muted-foreground"
				>
					<p role="status">
						{#if terms.length}
							{count === 0
								? 'No results'
								: count === 1
									? '1 result'
									: `${count} results`}
						{:else}
							Try “calendar”, “voice notes”, or “daily brief”.
						{/if}
					</p>
					{#if terms.length}
						<button
							type="button"
							class="min-h-11 rounded px-1 py-2 font-medium text-accent underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring"
							onclick={clearSearch}>Clear search</button
						>
					{/if}
				</div>
			</div>
		</header>

		{#if count === 0}
			<p class="py-8 text-center text-muted-foreground">
				Try a shorter search or <a
					class="font-medium text-accent underline underline-offset-4"
					href="/docs">browse all guides</a
				>.
			</p>
		{:else}
			<div
				class={['mt-8 grid gap-8', results.length && questions.length && 'lg:grid-cols-2']}
			>
				{#if results.length}
					<section aria-labelledby="guides-heading">
						<div class="mb-3 flex items-center justify-between gap-2">
							<h2 id="guides-heading" class="text-xl font-semibold tracking-tight">
								{terms.length ? 'Guides' : 'Popular guides'}
							</h2>
							<a
								href="/docs"
								class="inline-flex min-h-11 items-center gap-1 rounded text-sm font-medium text-accent hover:underline focus-visible:ring-2 focus-visible:ring-ring"
							>
								All docs <ArrowRight class="h-4 w-4" aria-hidden="true" />
							</a>
						</div>
						<ul
							class="divide-y divide-border rounded-lg border border-border bg-card shadow-ink"
						>
							{#each results as guide (guide.slug)}
								<li>
									<a
										href={`/docs/${guide.slug}`}
										class="group flex items-start gap-3 rounded-lg p-4 transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
									>
										<BookOpen
											class="mt-0.5 h-5 w-5 shrink-0 text-accent"
											aria-hidden="true"
										/>
										<span class="min-w-0 grow">
											<span class="block font-medium group-hover:underline"
												>{guide.title}</span
											>
											<span
												class="mt-1 block text-sm leading-relaxed text-muted-foreground"
												>{guide.summary}</span
											>
										</span>
										<ArrowRight
											class="mt-1 h-4 w-4 shrink-0 text-muted-foreground group-hover:text-accent"
											aria-hidden="true"
										/>
									</a>
								</li>
							{/each}
						</ul>
					</section>
				{/if}

				{#if questions.length}
					<section aria-labelledby="questions-heading">
						<h2
							id="questions-heading"
							class="mb-3 flex min-h-11 items-center text-xl font-semibold tracking-tight"
						>
							Frequently asked questions
						</h2>
						<div class="space-y-2">
							{#each questions as faq (faq.question)}
								<details
									class="group rounded-lg border border-border bg-card shadow-ink"
								>
									<summary
										class="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-lg p-4 font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden"
									>
										{faq.question}
										<ChevronDown
											class="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
											aria-hidden="true"
										/>
									</summary>
									<p
										class="px-4 pb-4 pt-1 text-sm leading-relaxed text-muted-foreground"
									>
										{faq.answer}
										{#if faq.href}
											<a
												class="font-medium text-accent underline underline-offset-4"
												href={faq.href}>{faq.label}</a
											>
										{/if}
									</p>
								</details>
							{/each}
						</div>
					</section>
				{/if}
			</div>
		{/if}

		<section
			class="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-border py-5"
		>
			<h2 class="text-lg font-semibold">Still need help?</h2>
			<div class="flex flex-wrap items-center gap-4 text-sm font-medium">
				<a
					href="/contact"
					class="inline-flex min-h-11 items-center rounded hover:underline focus-visible:ring-2 focus-visible:ring-ring"
					>Contact us</a
				>
				<a
					href="/feedback"
					class="inline-flex min-h-11 items-center rounded-lg border border-border bg-card px-4 shadow-ink hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
					>Send feedback</a
				>
			</div>
		</section>
	</div>
</div>
