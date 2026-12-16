// apps/web/src/routes/artifacts/[id]/+page.server.ts
//
// The full-size page of one saved artifact, with its version history. ?v=<number> shows an
// older version. Read as the signed-in person: an artifact they cannot read is a 404.
import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { redirectToLogin } from '$lib/server/auth-redirects';
import { loadArtifactView } from '$lib/server/artifacts/artifact.service';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user) redirectToLogin(url);
	if (!UUID_PATTERN.test(params.id)) error(404, 'This page was not found.');

	const requested = Number(url.searchParams.get('v'));
	const version = Number.isInteger(requested) && requested >= 1 ? requested : null;
	let artifact: Awaited<ReturnType<typeof loadArtifactView>>;
	try {
		artifact = await loadArtifactView(locals.supabase, params.id.toLowerCase(), version);
	} catch (cause) {
		console.error('[artifacts] page load failed', cause);
		error(500, 'This page could not be loaded. Try again.');
	}
	if (!artifact) error(404, 'This page was not found, or you don’t have access to it.');
	return { artifact };
};
