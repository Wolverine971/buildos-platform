// apps/web/src/routes/knowledge/explore/+page.server.ts
//
// The explorer (tasker 174, follow-on 2): one thing in the middle, everything tied to it around
// it. The address names the middle by id: `?e=` a saved entry, `?project=`, `?task=` or `?doc=`.
// With nothing chosen the middle is the signed-in person's own entry.
//
//   explore      the answer, or null when there is nothing to draw
//   missing      the address named something that does not exist or is not theirs to see
//   unavailable  a read failed; the page says so instead of showing an error page
import type { PageServerLoad } from './$types';
import type { ExploreParam, ExplorePayload } from '$lib/components/knowledge/explore-types';
import { redirectToLogin } from '$lib/server/auth-redirects';
import { findOwnEntryId, loadExplore } from '$lib/server/knowledge/explore.server';
import { UUID_PATTERN, knowledgeDb } from '$lib/server/knowledge/knowledge.server';

const PARAMS: readonly ExploreParam[] = ['e', 'project', 'task', 'doc'];

interface ExplorePageData {
	explore: ExplorePayload | null;
	missing: boolean;
	unavailable: boolean;
}

export const load: PageServerLoad = async ({ locals, url }): Promise<ExplorePageData> => {
	const { user } = await locals.safeGetSession();
	if (!user) redirectToLogin(url);

	const given = PARAMS.filter((param) => url.searchParams.has(param));
	const param = given[0];
	const id = param ? (url.searchParams.get(param) ?? '').trim() : '';
	// Two things named at once, or an id that is not an id: there is no such middle.
	if (given.length > 1 || (param && !UUID_PATTERN.test(id)))
		return { explore: null, missing: true, unavailable: false };

	try {
		const db = knowledgeDb(locals.supabase);
		if (param) {
			const explore = await loadExplore({ db, userId: user.id, target: { param, id } });
			return { explore, missing: !explore, unavailable: false };
		}
		const ownId = await findOwnEntryId(db, user.id);
		const explore = ownId
			? await loadExplore({ db, userId: user.id, target: { param: 'e', id: ownId } })
			: null;
		// No entry of their own yet is not an error: the page shows its empty state.
		return { explore, missing: false, unavailable: false };
	} catch (error) {
		console.error('[knowledge] explore load failed', error);
		return { explore: null, missing: false, unavailable: true };
	}
};
