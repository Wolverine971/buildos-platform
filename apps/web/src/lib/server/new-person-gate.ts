// apps/web/src/lib/server/new-person-gate.ts
//
// The Workspace is home. A brand-new person who lands on it (bare domain, logo, bookmark) is sent
// into setup instead of an empty screen: /onboarding is where the first structured win is made.
// People who explored or skipped have onboarding_completed_at set, and returning people who
// already have projects (some with the flag still null) stay put.
//
// Exception: a chat launch (`open=agent-chat` with a skill or drafted prompt, e.g. a public
// "Try in BuildOS" link, or a `?chat=` link to their own chat) means they came to try one
// specific thing. They stay, with the launch params intact so Navigation opens the chat; setup
// waits for the next visit. This used to live on the Today page, which was home before.
import { redirect, type Cookies } from '@sveltejs/kit';
import { needsOnboarding } from '$lib/server/project-visibility';
import { readChatResumeSessionId } from '$lib/utils/agent-chat-resume';
import { isAgentChatLaunch } from '$lib/utils/agent-chat-launch';

// Set when a new person arrives with a chat launch. Navigation strips the launch params with a
// real navigation, which re-runs the load without them; the cookie keeps that re-run (and any
// refresh during the chat) from bouncing them to /onboarding mid-conversation.
export const CHAT_LAUNCH_GRACE_COOKIE = 'buildos_chat_launch_grace';
const CHAT_LAUNCH_GRACE_SECONDS = 60 * 60;

async function ownsChatSession(
	supabase: App.Locals['supabase'],
	userId: string,
	chatId: string
): Promise<boolean> {
	const { data, error } = await supabase
		.from('chat_sessions')
		.select('id')
		.eq('id', chatId)
		.eq('user_id', userId)
		.maybeSingle();
	if (error) console.error('[Workspace] Failed to check the resumed chat:', error);
	return Boolean(data);
}

/** Throws a redirect to /onboarding when this person still needs setup; otherwise returns. */
export async function sendNewPersonToSetup({
	supabase,
	user,
	url,
	cookies,
	untrack
}: {
	supabase: App.Locals['supabase'];
	user: { id: string; onboarding_completed_at?: string | null };
	url: URL;
	cookies: Cookies;
	/** The load's `untrack`: launch params are one-time, so removing them must not re-run it. */
	untrack: <T>(fn: () => T) => T;
}): Promise<void> {
	// Finished setup: nothing to check, and no launch cookie to manage.
	if (user.onboarding_completed_at) return;

	const launch = untrack(() => ({
		isLaunch: isAgentChatLaunch(url.searchParams),
		resumeChatId: readChatResumeSessionId(url)
	}));
	const hadLaunchGrace = cookies.get(CHAT_LAUNCH_GRACE_COOKIE) === '1';
	// A `?chat=` link only earns the grace when the chat is the visitor's own; any well-formed
	// UUID would otherwise skip setup. Skipped when the grace is already running.
	const arrivedWithLaunch =
		launch.isLaunch ||
		(!hadLaunchGrace &&
			launch.resumeChatId !== null &&
			(await ownsChatSession(supabase, user.id, launch.resumeChatId)));
	if (arrivedWithLaunch) {
		cookies.set(CHAT_LAUNCH_GRACE_COOKIE, '1', {
			path: '/projects',
			httpOnly: true,
			sameSite: 'lax',
			maxAge: CHAT_LAUNCH_GRACE_SECONDS
		});
	}
	if (arrivedWithLaunch || hadLaunchGrace) return;
	if (await needsOnboarding(supabase, user)) {
		throw redirect(303, '/onboarding');
	}
}
