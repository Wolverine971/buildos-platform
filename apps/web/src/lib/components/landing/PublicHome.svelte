<!-- apps/web/src/lib/components/landing/PublicHome.svelte -->
<!-- The marketing homepage: what a signed-out visitor sees at the bare address. A signed-in
     person gets the app there instead (workspace/AppHome.svelte); src/routes/+page.ts picks. -->
<script lang="ts">
	import { BRAND_TAGLINE, BRAND_DESCRIPTION } from '$lib/constants/brand';
	import {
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
		HOME_PAGE_LAST_MODIFIED,
		SITE_NAME,
		SITE_URL
	} from '$lib/constants/seo';
	import HomepageV2 from '$lib/components/landing/HomepageV2.svelte';
	import { serializeJsonLd } from '$lib/utils/json-ld';

	let { data }: { data: { stripeEnabled?: boolean } } = $props();

	const homeTitle = `BuildOS — ${BRAND_TAGLINE}`;
	const homeDescription = BRAND_DESCRIPTION;

	let landingStructuredData = $derived.by(() =>
		serializeJsonLd({
			'@context': 'https://schema.org',
			'@type': 'SoftwareApplication',
			'@id': `${SITE_URL}/#software-application`,
			name: SITE_NAME,
			description: homeDescription,
			applicationCategory: 'ProductivityApplication',
			operatingSystem: 'Web',
			...(data.stripeEnabled
				? {
						offers: {
							'@type': 'Offer',
							price: '20.00',
							priceCurrency: 'USD',
							availability: 'https://schema.org/InStock',
							url: `${SITE_URL}/pricing`,
							description: 'BuildOS Pro monthly plan with a 14-day free trial.'
						}
					}
				: {}),
			author: {
				'@id': DEFAULT_ORGANIZATION_ID
			},
			publisher: {
				'@id': DEFAULT_ORGANIZATION_ID
			},
			image: DEFAULT_SOCIAL_IMAGE_OBJECT,
			featureList: [
				'Rough input to project structure',
				'Persistent project context',
				'Chat-based project organization',
				'Voice note capture',
				'Task and milestone organization',
				'Research and document organization',
				'Daily briefs and next-step visibility',
				'Google Calendar synchronization',
				'Shared project context for people and AI agents'
			],
			url: SITE_URL,
			sameAs: DEFAULT_ORGANIZATION_SOCIAL_PROFILES,
			dateModified: HOME_PAGE_LAST_MODIFIED,
			mainEntityOfPage: SITE_URL
		})
	);
</script>

<svelte:head>
	<title>{homeTitle}</title>
	<meta name="description" content={homeDescription} />
	<meta
		name="keywords"
		content="project workspace, conversational project management, project chat, project memory, creator workflow, author workflow, YouTube workflow, AI agents, task organization, daily briefs, voice notes"
	/>
	<link rel="canonical" href="https://build-os.com/" />

	<meta property="og:type" content="website" />
	<meta property="og:url" content="https://build-os.com/" />
	<meta property="og:title" content={homeTitle} />
	<meta property="og:description" content={homeDescription} />
	<meta property="og:image" content={DEFAULT_SOCIAL_IMAGE_URL} />
	<meta property="og:image:secure_url" content={DEFAULT_SOCIAL_IMAGE_URL} />
	<meta property="og:image:type" content={DEFAULT_SOCIAL_IMAGE_TYPE} />
	<meta property="og:image:width" content={String(DEFAULT_SOCIAL_IMAGE_WIDTH)} />
	<meta property="og:image:height" content={String(DEFAULT_SOCIAL_IMAGE_HEIGHT)} />
	<meta property="og:image:alt" content={DEFAULT_SOCIAL_IMAGE_ALT} />
	<meta property="og:site_name" content="BuildOS" />
	<meta property="og:locale" content="en_US" />
	<link rel="image_src" href={DEFAULT_SOCIAL_IMAGE_URL} />

	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:site" content={DEFAULT_TWITTER_SITE} />
	<meta name="twitter:creator" content={DEFAULT_TWITTER_CREATOR} />
	<meta name="twitter:title" content={homeTitle} />
	<meta name="twitter:description" content={homeDescription} />
	<meta name="twitter:image" content={DEFAULT_SOCIAL_IMAGE_URL} />
	<meta name="twitter:image:alt" content={DEFAULT_SOCIAL_IMAGE_ALT} />

	<meta name="robots" content="index, follow" />
	<meta name="author" content="DJ Wayne" />

	<!-- eslint-disable-next-line svelte/no-at-html-tags -- serializeJsonLd escapes the homepage structured data. -->
	{@html '<script type="application/ld+json">' + landingStructuredData + '</script>'}
</svelte:head>

<HomepageV2 />
