// apps/web/src/lib/server/first-screen-after-sign-in.ts
// Where a sign-in lands when nothing more specific was asked for. A brand-new person goes
// straight to setup instead of loading Today only to be redirected there: Today's load makes the
// same check, so answering it here saves a whole page round trip on their very first screen.
import { needsOnboarding, type ProjectVisibilityPreflight } from '$lib/server/project-visibility';

export type FirstScreenAfterSignIn = '/onboarding' | '/today';

/**
 * '/onboarding' when this person hasn't finished setup and has no projects yet (exactly when
 * /today would redirect them), otherwise '/today'. Any failure answers '/today', which still
 * routes correctly, just with the extra hop.
 */
export async function firstScreenAfterSignIn(
	supabase: App.Locals['supabase'],
	user: { id: string; onboarding_completed_at?: string | null } | null | undefined
): Promise<FirstScreenAfterSignIn> {
	if (!user?.id) return '/today';
	try {
		let profile: { id: string; onboarding_completed_at?: string | null } = user;
		if (!('onboarding_completed_at' in user)) {
			const { data, error } = await supabase
				.from('users')
				.select('id, onboarding_completed_at')
				.eq('id', user.id)
				.maybeSingle();
			if (error || !data) return '/today';
			profile = data;
		}
		return (await needsOnboarding(supabase, profile)) ? '/onboarding' : '/today';
	} catch (error) {
		console.warn('[first-screen-after-sign-in] falling back to /today:', error);
		return '/today';
	}
}

/**
 * The same answer from a project check the caller started earlier (login runs it beside the
 * profile lookup so a brand-new person doesn't wait for it afterwards).
 */
export async function firstScreenFromProjectCheck(
	profile: { onboarding_completed_at?: string | null },
	projectCheck: Promise<ProjectVisibilityPreflight>
): Promise<FirstScreenAfterSignIn> {
	if (profile.onboarding_completed_at) return '/today';
	try {
		return (await projectCheck).hasProjects ? '/today' : '/onboarding';
	} catch {
		return '/today';
	}
}
