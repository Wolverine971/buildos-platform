// apps/web/src/lib/constants/brand.ts
import { APP_HOME_PATH } from '$lib/config/app-home';

// Public positioning and the prompts that teach the core project workflow.
export const BRAND_TAGLINE = 'A project workspace you can talk to.';
export const BRAND_DESCRIPTION =
	'BuildOS is a project workspace you can talk to. Organize rough notes into tasks, documents, and next steps. Tell it what changed and keep going.';
export const BRAND_EXPLAINER =
	'Paste your rough notes or tell BuildOS what you’re working on. It organizes the pieces into tasks, documents, and next steps. Tell it what changes as you go.';
export const START_PROJECT_CTA = 'Start with one project';

/** An invite or invite-link page: the signed-out nav sends people back to this invite. */
export function invitePagePath(pathname: string): string | null {
	return /^\/(invites|join)\/[^/]+\/?$/.test(pathname) ? pathname.replace(/\/$/, '') : null;
}

export function publicStartCta(
	pathname: string,
	signedIn = false
): { href: string; label: string } {
	if (signedIn) return { href: APP_HOME_PATH, label: 'Open workspace' };
	// On an invite page a generic "start a project" sign-up would drop the invite (2026-12-09).
	const invite = invitePagePath(pathname);
	if (invite) {
		return {
			href: `/auth/register?redirect=${encodeURIComponent(invite)}`,
			label: 'Create account to join'
		};
	}
	return { href: '/auth/register', label: START_PROJECT_CTA };
}

/** The nav's sign-in link, which also comes back to an invite page. */
export function publicLoginHref(pathname: string): string {
	const invite = invitePagePath(pathname);
	return invite ? `/auth/login?redirect=${encodeURIComponent(invite)}` : '/auth/login';
}
export const FIRST_PROJECT_PROMPT =
	"I'm working on ____. Here's what I have so far. Here's where I'm stuck.";
export const PROJECT_UPDATE_PROMPT =
	'Tell BuildOS one thing that changed: something you finished, a new idea, or a deadline that moved.';
