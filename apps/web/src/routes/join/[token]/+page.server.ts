// apps/web/src/routes/join/[token]/+page.server.ts
//
// The page behind a project's quick invite link. Works signed out: it shows the
// project, who invited them, and their role, then sends them to sign in or create an
// account and back here to finish. The preview reveals nothing else about the project.

import type { Actions, PageServerLoad } from './$types';
import { fail, redirect } from '@sveltejs/kit';
import { redirectToLogin } from '$lib/server/auth-redirects';
import { projectArrivalHref } from '$lib/components/people/project-arrival';
import { inviteLinkProblem } from '$lib/components/people/people-copy';
import { ErrorLoggerService } from '$lib/services/errorLogger.service';
import {
	hashInviteToken,
	INVITE_LINK_TOKEN_SHAPE,
	readInviteLinkPreview,
	type InviteLinkPreview
} from '$lib/server/people/invite-links';

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const token = params.token?.trim() ?? '';
	const { user } = await locals.safeGetSession();
	const viewer = user ? { email: user.email ?? null, name: user.name ?? null } : null;
	// A new account opens the "You're in <project>" setup start after joining.
	const needsSetup = Boolean(
		user && !user.onboarding_completed_at && !user.onboarding_project_id
	);
	const base = { token, viewer, redirectTo: url.pathname, needsSetup };

	if (!INVITE_LINK_TOKEN_SHAPE.test(token)) {
		return { ...base, preview: { status: 'not_found' } as InviteLinkPreview, loadError: false };
	}

	const tokenHash = hashInviteToken(token);
	const { data, error } = await locals.supabase.rpc('get_project_invite_link_preview', {
		p_token_hash: tokenHash
	});

	if (error) {
		await ErrorLoggerService.getInstance(locals.supabase).logError(error, {
			endpoint: '/join/:token',
			httpMethod: 'GET',
			operationType: 'project_invite_link_preview',
			metadata: { tokenHashPrefix: tokenHash.slice(0, 8) }
		});
		return { ...base, preview: { status: 'not_found' } as InviteLinkPreview, loadError: true };
	}

	return { ...base, preview: readInviteLinkPreview(data), loadError: false };
};

export const actions = {
	join: async ({ params, locals, fetch, url }) => {
		const { user } = await locals.safeGetSession();
		if (!user) redirectToLogin(new URL(url.pathname, url));
		const response = await fetch('/api/onto/invite-links/join', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ token: params.token })
		});
		if (response.status === 401) redirectToLogin(new URL(url.pathname, url));
		const payload = await response.json().catch(() => null);
		const result = payload?.data;
		if (!response.ok || !result) {
			return fail(response.ok ? 500 : response.status, {
				error: payload?.error || 'Joining didn’t work. Try again.'
			});
		}
		switch (result.status) {
			case 'joined':
			case 'rejoined':
			case 'already_member':
				if (!result.project_id)
					return fail(500, { error: 'The project could not be opened.' });
				return redirect(
					303,
					projectArrivalHref(
						result.project_id,
						result.status,
						result.agent_access,
						!user.onboarding_completed_at && !user.onboarding_project_id
					)
				);
			case 'rejoin_requested':
			case 'rejoin_pending':
				// The preview now shows the pending request, including after a refresh.
				return redirect(303, url.pathname);
			default:
				return { problem: inviteLinkProblem(result.status, result.project_name) };
		}
	}
} satisfies Actions;
