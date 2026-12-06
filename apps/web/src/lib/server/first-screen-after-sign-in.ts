// apps/web/src/lib/server/first-screen-after-sign-in.ts
// Where a sign-in lands when nothing more specific was asked for. A brand-new person goes
// straight to setup instead of loading the Workspace only to be redirected there: the
// Workspace's load makes the same check, so answering it here saves a whole page round trip on
// their very first screen.
import { APP_HOME_PATH } from '$lib/config/app-home';
import { needsOnboarding, type ProjectVisibilityPreflight } from '$lib/server/project-visibility';

export type FirstScreenAfterSignIn = '/onboarding' | typeof APP_HOME_PATH;

/**
 * '/onboarding' when this person hasn't finished setup and has no projects yet (exactly when
 * the Workspace would redirect them), otherwise the Workspace. Any failure answers the
 * Workspace, which still routes correctly, just with the extra hop.
 */
export async function firstScreenAfterSignIn(
	supabase: App.Locals['supabase'],
	user: { id: string; onboarding_completed_at?: string | null } | null | undefined
): Promise<FirstScreenAfterSignIn> {
	if (!user?.id) return APP_HOME_PATH;
	try {
		let profile: { id: string; onboarding_completed_at?: string | null } = user;
		if (!('onboarding_completed_at' in user)) {
			const { data, error } = await supabase
				.from('users')
				.select('id, onboarding_completed_at')
				.eq('id', user.id)
				.maybeSingle();
			if (error || !data) return APP_HOME_PATH;
			profile = data;
		}
		return (await needsOnboarding(supabase, profile)) ? '/onboarding' : APP_HOME_PATH;
	} catch (error) {
		console.warn('[first-screen-after-sign-in] falling back to the Workspace:', error);
		return APP_HOME_PATH;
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
	if (profile.onboarding_completed_at) return APP_HOME_PATH;
	try {
		return (await projectCheck).hasProjects ? APP_HOME_PATH : '/onboarding';
	} catch {
		return APP_HOME_PATH;
	}
}
