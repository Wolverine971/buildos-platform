// apps/web/src/routes/docs/[slug]/+page.ts
import type { PageLoad } from './$types';
import { loadDocPage, getSiblingDocs } from '$lib/utils/docs';

export const load: PageLoad = async ({ params }) => {
	return { ...(await loadDocPage(params.slug)), ...getSiblingDocs(params.slug) };
};
