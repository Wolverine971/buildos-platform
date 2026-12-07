// apps/web/src/routes/+page.ts
import type { Component } from 'svelte';
import type { PageLoad, PageServerData } from './$types';

// `any`: the two screens take different slices of `data`.
type HomeView = Component<any>;

/**
 * The bare address shows one of two screens (see +page.server.ts). Each is imported on
 * demand, so a visitor reading the marketing page never downloads the app's code and a
 * signed-in person never downloads the marketing page's.
 *
 * The return type is written out: the app screen types its `data` from this page, so
 * inferring it from the import would be circular.
 */
export const load: PageLoad = async ({ data }): Promise<PageServerData & { view: HomeView }> => {
	const module = data.app
		? await import('$lib/components/workspace/AppHome.svelte')
		: await import('$lib/components/landing/PublicHome.svelte');
	return { ...data, view: module.default as HomeView };
};
