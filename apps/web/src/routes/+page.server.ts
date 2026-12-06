// apps/web/src/routes/+page.server.ts
import { APP_HOME_PATH } from '$lib/config/app-home';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { needsOnboarding } from '$lib/server/project-visibility';
import { isAgentChatLaunch } from '$lib/utils/agent-chat-launch';

export const load: PageServerLoad = async ({ locals: { safeGetSession, supabase }, url }) => {
	const { user } = await safeGetSession();

	// Defense in depth for requests that bypass the early hook redirect. Same gate as the
	// Workspace: new users (flag unset, no projects) go into the flow rather than an empty
	// Workspace; completed users and returning users who already have projects land on it.
	// A chat launch (Try in BuildOS) always goes to the Workspace, which keeps new users out
	// of onboarding so the launch can open.
	if (user) {
		const dest =
			!isAgentChatLaunch(url.searchParams) && (await needsOnboarding(supabase, user))
				? '/onboarding'
				: APP_HOME_PATH;
		throw redirect(303, `${dest}${url.search}`);
	}

	return {};
};
