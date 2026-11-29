<!-- apps/web/src/routes/blogs/[category]/[slug]/+page.svelte -->
<script lang="ts">
	import SkillExpertLink from '$lib/components/skills/SkillExpertLink.svelte';
	import SkillInstallSteps from '$lib/components/skills/SkillInstallSteps.svelte';
	import {
		DEFAULT_ORGANIZATION_LOGO_IMAGE,
		DEFAULT_ORGANIZATION_ID,
		DEFAULT_ORGANIZATION_SOCIAL_PROFILES,
		DEFAULT_SOCIAL_IMAGE_ALT,
		DEFAULT_SOCIAL_IMAGE_HEIGHT,
		DEFAULT_SOCIAL_IMAGE_OBJECT,
		DEFAULT_SOCIAL_IMAGE_TYPE,
		DEFAULT_SOCIAL_IMAGE_URL,
		DEFAULT_SOCIAL_IMAGE_WIDTH,
		DEFAULT_TWITTER_CREATOR,
		DEFAULT_TWITTER_SITE,
		SITE_URL,
		SITE_NAME
	} from '$lib/constants/seo';
	import type { PageData } from './$types';
	import {
		ArrowLeft,
		ArrowRight,
		Calendar,
		Clock,
		History,
		PlayCircle,
		Tag
	} from '$lib/icons/lucide';
	import {
		getSkillWorkflowPath,
		getTryInBuildOsPath,
		TRY_IN_BUILDOS_NEXT_STEP
	} from '$lib/skills/skill-gallery';
	import {
		getSkillExpertByName,
		getSkillExpertLineageRelationship,
		getSkillExpertPath,
		normalizeSkillExpertName,
		resolveSkillExperts,
		type SkillExpertLineageRelationship,
		type SkillExpertProfile
	} from '$lib/skills/skill-experts';
	import {
		AGENT_SKILLS_COLLECTION,
		formatBlogDate,
		getContentCollectionPath,
		getContentCollectionUrl,
		getContentPostPath,
		getContentPostUrl,
		parseBlogDate,
		type BlogLineageSource
	} from '$lib/utils/blog';
	import { serializeJsonLd } from '$lib/utils/json-ld';

	// The agent-skills route renders this page with a few extra fields (see its +page.server.ts).
	type AgentSkillPageExtras = {
		stackWithLinks?: Array<{ id: string; title: string; href: string }>;
		skillName?: string;
	};

	let { data }: { data: PageData & AgentSkillPageExtras } = $props();

	const publishedDate = $derived(parseBlogDate(data.post.date));
	const formattedDate = $derived(formatBlogDate(data.post.date, 'MMMM dd, yyyy'));
	const formattedLastmod = $derived(
		formatBlogDate(data.post.lastmod || data.post.date, 'MMMM dd, yyyy')
	);
	const showUpdatedDate = $derived((data.post.lastmod || data.post.date) !== data.post.date);
	const isAgentSkillPost = $derived(data.post.category === 'agent-skills');
	const isSourceAnalysisPost = $derived(data.post.category === 'source-analyses');
	const showSourceLineage = $derived(isAgentSkillPost || isSourceAnalysisPost);
	const categoryDisplayName = $derived(
		isAgentSkillPost
			? AGENT_SKILLS_COLLECTION.name
			: data.post.category.replace('-', ' ').replace(/\b\w/g, (l) => l.toUpperCase())
	);
	const categoryPath = $derived(getContentCollectionPath(data.post.category));
	const categoryUrl = $derived(getContentCollectionUrl(SITE_URL, data.post.category));

	const articleUrl = $derived(getContentPostUrl(SITE_URL, data.post));
	const portableSkillMarkdownUrl = $derived(`${articleUrl}/portable/SKILL.md`);
	const skillBundleUrl = $derived(`${articleUrl}/bundle.zip`);
	const agentSkillIndexUrl = `${SITE_URL}/agent-skills/index.json`;
	const tryInBuildOsPath = $derived(getTryInBuildOsPath(data.post));
	const skillWorkflowPath = $derived(getSkillWorkflowPath(data.post));
	// SEO meta title: prefer a trimmed `seoTitle` (kept under ~60 chars incl. " | BuildOS")
	// while the visible H1 keeps the full `title`. Falls back to `title` when unset.
	const metaTitle = $derived(`${data.post.seoTitle ?? data.post.title} | BuildOS`);
	// SEO meta description: `seoDescription` when set; the visible subtitle keeps `description`.
	const metaDescription = $derived(data.post.seoDescription ?? data.post.description);
	const lineageSources = $derived(data.post.lineageSources ?? []);
	const lineagePeople = $derived(data.post.lineagePeople ?? []);
	const resolvedLineagePeople = $derived(resolveSkillExperts(lineagePeople));
	const lineageStatEntries = $derived(Object.entries(data.post.lineageStats ?? {}));
	const stackWithLinks = $derived(data.stackWithLinks ?? []);
	const relatedSkills = $derived(data.post.relatedSkills ?? []);

	type JsonLdNode = Record<string, unknown>;

	function isYoutubeUrl(url?: string) {
		return Boolean(url && (url.includes('youtube.com') || url.includes('youtu.be')));
	}

	function getYoutubeVideoId(url?: string): string | null {
		if (!url) return null;
		try {
			const parsed = new URL(url);
			const host = parsed.hostname.replace(/^www\./, '');
			if (host === 'youtu.be') {
				const id = parsed.pathname.slice(1).split('/')[0] ?? '';
				return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
			}
			if (
				host === 'youtube.com' ||
				host === 'm.youtube.com' ||
				host === 'youtube-nocookie.com'
			) {
				const v = parsed.searchParams.get('v');
				if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
				const embedMatch = parsed.pathname.match(
					/^\/(?:embed|shorts|v)\/([a-zA-Z0-9_-]{11})/
				);
				if (embedMatch) return embedMatch[1] ?? null;
			}
			return null;
		} catch {
			return null;
		}
	}

	function getYoutubeStartSeconds(url?: string): number | null {
		if (!url) return null;
		try {
			const parsed = new URL(url);
			const raw = parsed.searchParams.get('t') ?? parsed.searchParams.get('start');
			if (!raw) return null;
			if (/^\d+$/.test(raw)) return Number.parseInt(raw, 10);
			const match = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
			if (!match) return null;
			const [, h, m, s] = match;
			const seconds =
				(Number.parseInt(h ?? '0', 10) || 0) * 3600 +
				(Number.parseInt(m ?? '0', 10) || 0) * 60 +
				(Number.parseInt(s ?? '0', 10) || 0);
			return seconds > 0 ? seconds : null;
		} catch {
			return null;
		}
	}

	function getLineageSourceId(source: BlogLineageSource, index: number) {
		return source.url ? `${source.url}#source` : `${articleUrl}#source-${index + 1}`;
	}

	function getLineageCreatorId(source: BlogLineageSource, index: number) {
		if (
			source.creator &&
			source.channelName &&
			source.creatorType === 'Organization' &&
			source.creator === source.channelName &&
			source.creatorUrl === source.channelUrl
		) {
			return getLineageChannelId(source, index);
		}

		return source.creatorUrl
			? `${source.creatorUrl}#creator`
			: `${articleUrl}#source-creator-${index + 1}`;
	}

	function getLineageChannelId(source: BlogLineageSource, index: number) {
		return source.channelUrl
			? `${source.channelUrl}#channel`
			: `${articleUrl}#source-channel-${index + 1}`;
	}

	function getLineageChannels(sources: BlogLineageSource[]) {
		const channels = new Map<string, { name: string; url?: string }>();

		for (const source of sources) {
			const name = source.channelName;
			if (!name) continue;

			const key = source.channelUrl ?? name;
			if (!channels.has(key)) {
				channels.set(key, { name, url: source.channelUrl });
			}
		}

		return [...channels.values()];
	}

	function getSourceExpertLinks(source: BlogLineageSource) {
		return resolvedLineagePeople.flatMap((person) => {
			if (!person.profile) return [];
			const relationship = getSkillExpertLineageRelationship(person.profile, source);
			return relationship ? [{ profile: person.profile, relationship }] : [];
		});
	}

	function getSourceExpert(
		source: BlogLineageSource,
		relationship: SkillExpertLineageRelationship
	): SkillExpertProfile | undefined {
		return getSourceExpertLinks(source).find((item) => item.relationship === relationship)
			?.profile;
	}

	function isSameLineageSource(source: BlogLineageSource, candidate: BlogLineageSource) {
		if (source.url && candidate.url) return source.url === candidate.url;
		return source.title.trim().toLowerCase() === candidate.title.trim().toLowerCase();
	}

	function buildLineageGraph(sources: BlogLineageSource[], people: string[]) {
		const nodesById = new Map<string, JsonLdNode>();
		const sourceRefs: JsonLdNode[] = [];
		const mentionRefs: JsonLdNode[] = [];
		const peopleByName = new Map<string, string>();

		const getPersonKey = normalizeSkillExpertName;

		for (const [index, source] of sources.entries()) {
			const sourceId = getLineageSourceId(source, index);
			const creatorExpert = source.creator ? getSkillExpertByName(source.creator) : undefined;
			const creatorId = source.creator
				? creatorExpert
					? `${SITE_URL}${getSkillExpertPath(creatorExpert)}#person`
					: getLineageCreatorId(source, index)
				: null;
			const channelId = source.channelName ? getLineageChannelId(source, index) : null;
			const sourceType =
				source.sourceType === 'youtube_video' || isYoutubeUrl(source.url)
					? 'VideoObject'
					: 'CreativeWork';

			if (source.creator && creatorId) {
				nodesById.set(creatorId, {
					'@type': source.creatorType ?? 'Person',
					'@id': creatorId,
					name: source.creator,
					url: creatorExpert
						? `${SITE_URL}${getSkillExpertPath(creatorExpert)}`
						: source.creatorUrl,
					sameAs: source.creatorUrl ? [source.creatorUrl] : undefined
				});
				mentionRefs.push({ '@id': creatorId });

				if ((source.creatorType ?? 'Person') === 'Person') {
					peopleByName.set(getPersonKey(source.creator), creatorId);
				}
			}

			if (source.channelName && channelId) {
				nodesById.set(channelId, {
					'@type': 'Organization',
					'@id': channelId,
					name: source.channelName,
					url: source.channelUrl,
					sameAs: source.channelUrl ? [source.channelUrl] : undefined
				});
				mentionRefs.push({ '@id': channelId });
			}

			const sourceNode: JsonLdNode = {
				'@type': sourceType,
				'@id': sourceId,
				name: source.title,
				url: source.url,
				creator: creatorId ? { '@id': creatorId } : source.creator,
				publisher: channelId ? { '@id': channelId } : undefined,
				isPartOf: channelId ? { '@id': channelId } : undefined
			};

			nodesById.set(sourceId, sourceNode);
			sourceRefs.push({ '@id': sourceId });
		}

		for (const person of people) {
			const personKey = getPersonKey(person);
			const existingPersonId = peopleByName.get(personKey);

			if (existingPersonId) {
				mentionRefs.push({ '@id': existingPersonId });
				continue;
			}

			const expert = getSkillExpertByName(person);
			const personId = expert
				? `${SITE_URL}${getSkillExpertPath(expert)}#person`
				: `${articleUrl}#mentioned-${person
						.toLowerCase()
						.replace(/[^a-z0-9]+/g, '-')
						.replace(/^-|-$/g, '')}`;
			if (!nodesById.has(personId)) {
				nodesById.set(personId, {
					'@type': 'Person',
					'@id': personId,
					name: person,
					url: expert ? `${SITE_URL}${getSkillExpertPath(expert)}` : undefined
				});
			}
			peopleByName.set(personKey, personId);
			mentionRefs.push({ '@id': personId });
		}

		const uniqueMentionRefs = [
			...new Map(mentionRefs.map((ref) => [String(ref['@id']), ref])).values()
		];

		return {
			nodes: [...nodesById.values()],
			sourceRefs,
			mentionRefs: uniqueMentionRefs
		};
	}

	const lineageChannels = $derived(getLineageChannels(lineageSources));

	const featuredYoutubeUrl = $derived.by(() => {
		if (getYoutubeVideoId(data.post.sourceUrl)) return data.post.sourceUrl;
		const fromLineage = lineageSources.find((source) => getYoutubeVideoId(source.url) !== null);
		return fromLineage?.url;
	});
	const featuredYoutubeId = $derived(getYoutubeVideoId(featuredYoutubeUrl));
	const featuredYoutubeStart = $derived(getYoutubeStartSeconds(featuredYoutubeUrl));
	const featuredYoutubeTitle = $derived(
		data.post.sourceTitle ||
			lineageSources.find((source) => source.url === featuredYoutubeUrl)?.title ||
			'YouTube video'
	);
	const featuredYoutubeEmbedSrc = $derived.by(() => {
		if (!featuredYoutubeId) return null;
		const params = new URLSearchParams({ rel: '0', modestbranding: '1' });
		if (featuredYoutubeStart) params.set('start', String(featuredYoutubeStart));
		return `https://www.youtube-nocookie.com/embed/${featuredYoutubeId}?${params.toString()}`;
	});

	const jsonLd = $derived.by(() => {
		const primarySource: BlogLineageSource | null = data.post.sourceTitle
			? {
					title: data.post.sourceTitle,
					creator: data.post.sourceCreator,
					url: data.post.sourceUrl,
					sourceType: isYoutubeUrl(data.post.sourceUrl)
						? 'youtube_video'
						: 'creative_work'
				}
			: null;
		const citationSources =
			primarySource &&
			!lineageSources.some((source) => isSameLineageSource(source, primarySource))
				? [...lineageSources, primarySource]
				: lineageSources;
		const lineageGraph = buildLineageGraph(citationSources, lineagePeople);
		const graphItems: Record<string, unknown>[] = [
			{
				'@type': 'BlogPosting',
				'@id': `${articleUrl}#article`,
				headline: data.post.title,
				description: data.post.description,
				image: DEFAULT_SOCIAL_IMAGE_OBJECT,
				url: articleUrl,
				datePublished: data.post.date,
				dateModified: data.post.lastmod || data.post.date,
				author: {
					'@type': 'Person',
					name: data.post.author || 'BuildOS Team',
					url: `${SITE_URL}/about`,
					sameAs: ['https://twitter.com/djwayne3', 'https://www.linkedin.com/in/djwayne3']
				},
				publisher: {
					'@type': 'Organization',
					'@id': DEFAULT_ORGANIZATION_ID,
					name: SITE_NAME,
					url: SITE_URL,
					logo: DEFAULT_ORGANIZATION_LOGO_IMAGE,
					sameAs: [...DEFAULT_ORGANIZATION_SOCIAL_PROFILES]
				},
				mainEntityOfPage: {
					'@type': 'WebPage',
					'@id': articleUrl
				},
				keywords: data.post.tags.join(', '),
				wordCount: data.wordCount || undefined,
				timeRequired: `PT${data.post.readingTime}M`,
				citation: lineageGraph.sourceRefs.length ? lineageGraph.sourceRefs : undefined,
				mentions: lineageGraph.mentionRefs.length ? lineageGraph.mentionRefs : undefined,
				articleSection: categoryDisplayName,
				inLanguage: 'en-US',
				about: relatedSkills.length
					? relatedSkills.map((skill) => ({
							'@type': 'DefinedTerm',
							name: skill,
							url: `${SITE_URL}/agent-skills/${skill}`
						}))
					: undefined,
				copyrightYear: publishedDate?.getFullYear(),
				copyrightHolder: {
					'@id': DEFAULT_ORGANIZATION_ID
				},
				speakable: {
					'@type': 'SpeakableSpecification',
					cssSelector: ['[data-speakable="headline"]', '[data-speakable="description"]']
				},
				isPartOf: isAgentSkillPost
					? {
							'@type': 'CollectionPage',
							'@id': `${categoryUrl}#collection`,
							name: `${SITE_NAME} Agent Skills`,
							url: categoryUrl
						}
					: {
							'@type': 'Blog',
							'@id': `${SITE_URL}/blogs#blog`,
							name: `${SITE_NAME} Blog`,
							url: `${SITE_URL}/blogs`
						}
			},
			{
				'@type': 'BreadcrumbList',
				'@id': `${articleUrl}#breadcrumb`,
				itemListElement: isAgentSkillPost
					? [
							{
								'@type': 'ListItem',
								position: 1,
								name: AGENT_SKILLS_COLLECTION.name,
								item: categoryUrl
							},
							{
								'@type': 'ListItem',
								position: 2,
								name: data.post.title
							}
						]
					: [
							{
								'@type': 'ListItem',
								position: 1,
								name: 'Blog',
								item: `${SITE_URL}/blogs`
							},
							{
								'@type': 'ListItem',
								position: 2,
								name: categoryDisplayName,
								item: categoryUrl
							},
							{
								'@type': 'ListItem',
								position: 3,
								name: data.post.title
							}
						]
			}
		];

		graphItems.push(...lineageGraph.nodes);

		if (data.post.faq?.length) {
			graphItems.push({
				'@type': 'FAQPage',
				'@id': `${articleUrl}#faq`,
				mainEntity: data.post.faq.map((item) => ({
					'@type': 'Question',
					name: item.q,
					acceptedAnswer: {
						'@type': 'Answer',
						text: item.a
					}
				}))
			});
		}

		return {
			'@context': 'https://schema.org',
			'@graph': graphItems
		};
	});
</script>

<svelte:head>
	<title>{metaTitle}</title>
	<meta name="description" content={metaDescription} />
	<meta name="author" content={data.post.author || 'BuildOS Team'} />
	<link rel="canonical" href={articleUrl} />

	<!-- Open Graph / Facebook -->
	<meta property="og:type" content="article" />
	<meta property="og:url" content={articleUrl} />
	<meta property="og:title" content={metaTitle} />
	<meta property="og:description" content={metaDescription} />
	<meta property="og:image" content={DEFAULT_SOCIAL_IMAGE_URL} />
	<meta property="og:image:secure_url" content={DEFAULT_SOCIAL_IMAGE_URL} />
	<meta property="og:image:type" content={DEFAULT_SOCIAL_IMAGE_TYPE} />
	<meta property="og:image:width" content={String(DEFAULT_SOCIAL_IMAGE_WIDTH)} />
	<meta property="og:image:height" content={String(DEFAULT_SOCIAL_IMAGE_HEIGHT)} />
	<meta property="og:image:alt" content={DEFAULT_SOCIAL_IMAGE_ALT} />
	<meta property="og:site_name" content="BuildOS" />
	<meta property="og:locale" content="en_US" />
	<link rel="image_src" href={DEFAULT_SOCIAL_IMAGE_URL} />

	<!-- Article specific Open Graph -->
	<meta property="article:author" content={data.post.author || 'BuildOS Team'} />
	<meta property="article:published_time" content={data.post.date} />
	<meta property="article:modified_time" content={data.post.lastmod || data.post.date} />
	<meta property="article:section" content={categoryDisplayName} />
	<!-- eslint-disable-next-line svelte/require-each-key -- Blog frontmatter preserves repeated tags. -->
	{#each data.post.tags as tag}
		<meta property="article:tag" content={tag} />
	{/each}

	<!-- Twitter -->
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:url" content={articleUrl} />
	<meta name="twitter:site" content={DEFAULT_TWITTER_SITE} />
	<meta name="twitter:creator" content={DEFAULT_TWITTER_CREATOR} />
	<meta name="twitter:title" content={metaTitle} />
	<meta name="twitter:description" content={metaDescription} />
	<meta name="twitter:image" content={DEFAULT_SOCIAL_IMAGE_URL} />
	<meta name="twitter:image:alt" content={DEFAULT_SOCIAL_IMAGE_ALT} />

	<!-- Additional Meta Tags -->
	<meta name="robots" content="index, follow" />

	<!-- JSON-LD Structured Data -->
	<!-- eslint-disable-next-line svelte/no-at-html-tags -- serializeJsonLd escapes the repo-authored blog metadata for this script. -->
	{@html '<script type="application/ld+json">' + serializeJsonLd(jsonLd) + '</script>'}
</svelte:head>

<div class="min-h-screen bg-background">
	<div class="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
		<!-- Breadcrumb -->
		<nav
			aria-label="Breadcrumb"
			class="flex items-center gap-1 border-b border-border py-2 text-xs text-muted-foreground"
		>
			{#if !isAgentSkillPost}
				<a
					href="/blogs"
					class="inline-flex min-h-11 items-center rounded-md px-2 transition-colors hover:bg-muted hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
					>Blog</a
				>
				<span aria-hidden="true">/</span>
			{/if}
			<a
				href={categoryPath}
				class="inline-flex min-h-11 items-center rounded-md px-2 transition-colors hover:bg-muted hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
			>
				{categoryDisplayName}
			</a>
		</nav>

		<!-- Article Header -->
		<header class="pt-8 sm:pt-12 pb-6 sm:pb-8">
			<div
				class="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground mb-4"
			>
				<span
					class="shrink-0 px-2 py-0.5 bg-accent/10 text-accent rounded-full font-medium border border-accent/20"
				>
					{categoryDisplayName}
				</span>
				<span class="flex shrink-0 items-center gap-1">
					<Calendar class="w-3 h-3" />
					Published {formattedDate}
				</span>
				{#if showUpdatedDate}
					<span class="flex shrink-0 items-center gap-1">
						<History class="w-3 h-3" />
						Updated {formattedLastmod}
					</span>
				{/if}
				<span class="flex shrink-0 items-center gap-1">
					<Clock class="w-3 h-3" />
					{data.post.readingTime} min read
				</span>
			</div>

			<h1
				class="text-2xl sm:text-3xl md:text-4xl font-bold text-foreground tracking-tight leading-[1.1]"
				data-speakable="headline"
			>
				{data.post.title}
			</h1>

			<p
				class="mt-3 text-base sm:text-lg text-muted-foreground leading-relaxed"
				data-speakable="description"
			>
				{data.post.description}
			</p>

			<div
				class="mt-5 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-6"
			>
				<span
					class="inline-flex shrink-0 whitespace-nowrap text-xs text-muted-foreground sm:pt-1"
				>
					By <span class="font-medium text-foreground"
						>{data.post.author || 'BuildOS Team'}</span
					>
				</span>

				{#if data.post.tags.length > 0}
					<div class="flex min-w-0 flex-wrap gap-1.5 sm:justify-end">
						<!-- eslint-disable-next-line svelte/require-each-key -- Blog frontmatter preserves repeated tags. -->
						{#each data.post.tags.slice(0, 3) as tag}
							<span
								class="inline-flex items-center rounded-full bg-muted px-2 py-1 text-2xs font-medium text-muted-foreground"
							>
								<Tag class="mr-1 h-3 w-3" aria-hidden="true" />
								{tag}
							</span>
						{/each}
						{#if data.post.tags.length > 3}
							<span
								class="inline-flex items-center px-1 text-2xs text-muted-foreground"
							>
								+{data.post.tags.length - 3} more
							</span>
						{/if}
					</div>
				{/if}
			</div>

			{#if isAgentSkillPost}
				<section
					aria-labelledby="run-in-buildos"
					class="mt-6 rounded-lg border border-accent/40 bg-card p-4 shadow-ink tx tx-bloom tx-weak"
				>
					<div
						class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
					>
						<div class="min-w-0">
							<h2 id="run-in-buildos" class="text-base font-semibold text-foreground">
								Run this in BuildOS
							</h2>
							<p class="mt-1 text-sm leading-6 text-muted-foreground">
								{TRY_IN_BUILDOS_NEXT_STEP}
							</p>
							<a
								href={skillWorkflowPath}
								class="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-accent hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							>
								Workflow and starter prompts
								<ArrowRight class="h-3.5 w-3.5" aria-hidden="true" />
							</a>
						</div>
						<a
							href={tryInBuildOsPath}
							class="pressable inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-md border border-accent bg-accent px-4 text-sm font-semibold text-accent-foreground shadow-ink transition-colors hover:bg-accent/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
						>
							<PlayCircle class="h-4 w-4" aria-hidden="true" />
							Try it in BuildOS
						</a>
					</div>
				</section>

				<div
					class="mt-4 rounded-lg border border-border bg-background p-4 text-sm text-muted-foreground shadow-ink"
				>
					<span class="micro-label block text-foreground">For agents</span>
					<div class="mt-2 flex flex-wrap gap-2">
						<a
							href={portableSkillMarkdownUrl}
							data-sveltekit-reload
							class="inline-flex min-h-11 items-center rounded-md border border-border bg-muted px-3 text-xs font-medium text-foreground transition-colors hover:border-accent hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
						>
							SKILL.md
						</a>
						<a
							href={skillBundleUrl}
							data-sveltekit-reload
							class="inline-flex min-h-11 items-center rounded-md border border-border bg-muted px-3 text-xs font-medium text-foreground transition-colors hover:border-accent hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
						>
							bundle.zip
						</a>
						<a
							href={agentSkillIndexUrl}
							data-sveltekit-reload
							class="inline-flex min-h-11 items-center rounded-md border border-border bg-muted px-3 text-xs font-medium text-foreground transition-colors hover:border-accent hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
						>
							index.json
						</a>
					</div>
					{#if data.skillName}
						<div class="mt-4">
							<SkillInstallSteps
								skillName={data.skillName}
								bundleUrl={skillBundleUrl}
							/>
						</div>
					{/if}
				</div>
			{/if}

			{#if showSourceLineage && (lineageSources.length || lineagePeople.length || relatedSkills.length)}
				<div
					class="mt-6 rounded-lg border border-border bg-muted/40 p-4 text-sm text-muted-foreground"
				>
					<span class="micro-label block text-foreground">
						{isSourceAnalysisPost ? 'Source Notes' : 'Source Lineage'}
					</span>
					{#if resolvedLineagePeople.length}
						<div class="mt-3">
							<p class="micro-label">People</p>
							<div class="mt-2 flex flex-wrap gap-2">
								<!-- eslint-disable-next-line svelte/require-each-key -- Frontmatter can credit a name twice, and some people have no profile. -->
								{#each resolvedLineagePeople as person}
									<SkillExpertLink {person} />
								{/each}
							</div>
						</div>
					{/if}
					{#if lineageStatEntries.length}
						<div class="mt-3 flex flex-wrap gap-1.5">
							{#each lineageStatEntries as [key, value] (key)}
								<span
									class="inline-flex items-center rounded border border-border bg-background px-2 py-0.5 text-xs text-muted-foreground"
								>
									<span class="font-medium text-foreground">{value}</span>
									<span class="ml-1"
										>{key.replace(/([A-Z])/g, ' $1').toLowerCase()}</span
									>
								</span>
							{/each}
						</div>
					{/if}
					{#if stackWithLinks.length}
						<p class="mt-2 text-xs">
							<span class="font-medium text-foreground">Stacks with:</span>
							{#each stackWithLinks as link, index (link.href)}
								{#if index > 0}<span>, </span>{/if}
								<a href={link.href} class="text-accent hover:underline">
									{link.title}
								</a>
							{/each}
						</p>
					{/if}
					{#if relatedSkills.length}
						<p class="mt-2 text-xs">
							<span class="font-medium text-foreground">Related skills:</span>
							<!-- eslint-disable-next-line svelte/require-each-key -- The relatedSkills frontmatter array can repeat a slug. -->
							{#each relatedSkills as skill, index}
								{#if index > 0}<span>, </span>{/if}
								<a
									href={`/agent-skills/${skill}`}
									class="text-accent hover:underline"
								>
									{skill}
								</a>
							{/each}
						</p>
					{/if}
					{#if lineageChannels.length}
						<p class="mt-2 text-xs">
							<span class="font-medium text-foreground">YouTube channels:</span>
							{#each lineageChannels as channel, index (channel.url ?? channel.name)}
								{#if index > 0}<span>, </span>{/if}
								{#if channel.url}
									<a
										href={channel.url}
										class="text-accent hover:underline"
										target="_blank"
										rel="noreferrer"
									>
										{channel.name}
									</a>
								{:else}
									<span>{channel.name}</span>
								{/if}
							{/each}
						</p>
					{/if}
					{#if lineageSources.length}
						<ul class="mt-2 space-y-1.5 text-xs">
							<!-- eslint-disable-next-line svelte/require-each-key -- Lineage sources can share or omit their URL. -->
							{#each lineageSources as source}
								{@const creatorExpert = getSourceExpert(source, 'creator')}
								{@const channelExpert = getSourceExpert(source, 'channel')}
								<li class="rounded-md border border-border bg-background p-3">
									{#if source.url}
										<a
											href={source.url}
											class="inline-flex min-h-[44px] items-center font-medium text-accent hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
											target="_blank"
											rel="noreferrer"
										>
											{source.title}
										</a>
									{:else}
										<span class="text-foreground">{source.title}</span>
									{/if}
									{#if source.creator}
										<span> by </span>
										{#if creatorExpert}
											<a
												href={getSkillExpertPath(creatorExpert)}
												class="inline-flex min-h-[44px] items-center font-semibold text-foreground hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
											>
												{creatorExpert.name}
											</a>
										{:else if source.creatorUrl}
											<a
												href={source.creatorUrl}
												target="_blank"
												rel="noreferrer"
												class="inline-flex min-h-[44px] items-center font-semibold text-foreground hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
											>
												{source.creator}
											</a>
										{:else}
											<span class="font-semibold text-foreground"
												>{source.creator}</span
											>
										{/if}
									{/if}
									{#if source.channelName && source.channelName !== source.creator}
										<span> on </span>
										{#if source.channelUrl}
											<a
												href={source.channelUrl}
												class="text-accent hover:underline"
												target="_blank"
												rel="noreferrer"
											>
												{source.channelName}
											</a>
										{:else}
											<span>{source.channelName}</span>
										{/if}
									{/if}
									{#if channelExpert}
										<span aria-hidden="true"> · </span>
										<a
											href={getSkillExpertPath(channelExpert)}
											class="inline-flex min-h-[44px] items-center font-semibold text-foreground hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
										>
											Host profile: {channelExpert.name}
										</a>
									{/if}
								</li>
							{/each}
						</ul>
					{/if}
				</div>
			{/if}
		</header>

		<!-- Divider -->
		<hr class="border-border" />

		<!-- Content -->
		<article class="py-8 sm:py-10">
			{#if featuredYoutubeEmbedSrc}
				<div class="mb-6 sm:mb-8">
					<div
						class="relative w-full overflow-hidden rounded-lg border border-border shadow-ink"
						style="aspect-ratio: 16 / 9;"
					>
						<iframe
							src={featuredYoutubeEmbedSrc}
							title={featuredYoutubeTitle}
							class="absolute inset-0 h-full w-full"
							loading="lazy"
							frameborder="0"
							allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
							referrerpolicy="strict-origin-when-cross-origin"
							allowfullscreen
						></iframe>
					</div>
				</div>
			{/if}
			<div
				class="prose prose-neutral max-w-none
				prose-headings:text-foreground prose-headings:tracking-tight
				prose-p:text-foreground/90 prose-p:leading-relaxed
				prose-li:text-foreground/90
				prose-strong:text-foreground prose-strong:font-semibold
				prose-a:text-accent prose-a:no-underline hover:prose-a:underline
				prose-blockquote:text-muted-foreground prose-blockquote:border-accent/30 prose-blockquote:not-italic
				prose-code:text-foreground prose-code:bg-muted prose-code:px-1 prose-code:py-0.5 prose-code:rounded prose-code:text-sm prose-code:before:content-none prose-code:after:content-none
				prose-pre:bg-muted prose-pre:border prose-pre:border-border prose-pre:rounded-lg
				prose-hr:border-border
				prose-img:rounded-lg prose-img:shadow-ink
				prose-th:text-foreground prose-td:text-foreground/90
				prose-h1:text-2xl prose-h2:text-xl prose-h3:text-lg"
			>
				{#if data.contentHtml}
					<!-- eslint-disable-next-line svelte/no-at-html-tags -- renderBlogMarkdown sanitizes the repo-authored src/content/blogs markdown. -->
					{@html data.contentHtml}
				{:else}
					<div class="text-center py-12">
						<p class="text-sm text-muted-foreground">Content not available.</p>
					</div>
				{/if}
			</div>
		</article>

		<!-- Divider -->
		<hr class="border-border" />

		<!-- Footer Navigation -->
		<div class="py-6 flex flex-col sm:flex-row gap-3">
			<a
				href={categoryPath}
				class="pressable inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg border border-border bg-muted px-4 text-sm font-medium text-foreground shadow-ink transition-colors hover:border-accent/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
			>
				<ArrowLeft class="w-3.5 h-3.5" />
				More {categoryDisplayName}
			</a>
			<a
				href="/blogs"
				class="pressable inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-accent px-4 text-sm font-medium text-accent-foreground shadow-ink transition-colors hover:bg-accent/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
			>
				All Articles
			</a>
		</div>
	</div>

	<!-- Related Articles -->
	{#if data.relatedPosts && data.relatedPosts.length > 0}
		<section class="border-t border-border bg-muted/30 py-8 sm:py-10">
			<div class="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
				<h2 class="text-base font-semibold text-foreground mb-4">Related Articles</h2>

				<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
					{#each data.relatedPosts as relatedPost (relatedPost.slug)}
						<a
							href={getContentPostPath(relatedPost)}
							class="pressable group block rounded-lg border border-border bg-card p-4 transition-colors hover:border-accent/40 hover:shadow-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
						>
							<span
								class="flex items-center gap-1 text-xs text-muted-foreground mb-2"
							>
								<Calendar class="w-2.5 h-2.5" />
								{formatBlogDate(relatedPost.date)}
							</span>

							<h3
								class="mb-1.5 line-clamp-2 text-sm font-medium text-foreground transition-colors group-hover:text-accent motion-reduce:transition-none"
							>
								{relatedPost.title}
							</h3>

							<p class="text-xs text-muted-foreground line-clamp-2">
								{relatedPost.description}
							</p>
						</a>
					{/each}
				</div>
			</div>
		</section>
	{/if}
</div>
