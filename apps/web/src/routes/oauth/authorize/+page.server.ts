// apps/web/src/routes/oauth/authorize/+page.server.ts
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { getSecurityEventLogOptions } from '$lib/server/security-event-logger';
import {
	approveOAuthAuthorization,
	loadRetainedOAuthAccess,
	approveRetainedOAuthAccess,
	buildOAuthRedirect,
	loadOAuthAuthorizationRequest,
	loadVisibleProjectsForOAuth,
	OAuthConnectorError
} from '$lib/server/agent-call/oauth-connector.service';

function currentPathWithSearch(url: URL): string {
	return `${url.pathname}${url.search}`;
}

function authorizationUrlFromForm(form: FormData, origin: string): URL {
	const authUrl = new URL('/oauth/authorize', origin);
	for (const key of [
		'client_id',
		'redirect_uri',
		'response_type',
		'scope',
		'state',
		'code_challenge',
		'code_challenge_method',
		'resource'
	]) {
		const value = form.get(key);
		if (typeof value === 'string' && value.length > 0) {
			authUrl.searchParams.set(key, value);
		}
	}
	return authUrl;
}

function redirectHost(redirectUri: string): string {
	try {
		return new URL(redirectUri).host;
	} catch {
		return redirectUri;
	}
}

export const load: PageServerLoad = async ({ locals, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user) {
		throw redirect(
			303,
			`/auth/login?redirect=${encodeURIComponent(currentPathWithSearch(url))}`
		);
	}

	const admin = createAdminSupabaseClient();
	try {
		const authorizationRequest = await loadOAuthAuthorizationRequest(admin, url);
		const projects = await loadVisibleProjectsForOAuth(admin, user.id);

		return {
			retainedAccess: await loadRetainedOAuthAccess(admin, user.id, authorizationRequest),
			authorization: {
				client_id: authorizationRequest.clientId,
				client_name: authorizationRequest.client.client_name,
				client_uri: authorizationRequest.client.client_uri,
				logo_uri: authorizationRequest.client.logo_uri,
				redirect_uri: authorizationRequest.redirectUri,
				// Shown on the consent screen: the name is self-chosen for self-registered
				// clients, so the person also sees where the approval code will be sent.
				redirect_host: redirectHost(authorizationRequest.redirectUri),
				name_verified: ['static', 'admin', 'anthropic_held'].includes(
					String(authorizationRequest.client.registration_source)
				),
				response_type: authorizationRequest.responseType,
				scope: authorizationRequest.scope,
				state: authorizationRequest.state,
				code_challenge: authorizationRequest.codeChallenge,
				code_challenge_method: authorizationRequest.codeChallengeMethod,
				resource: authorizationRequest.resource
			},
			projects: projects.map((project) => ({
				id: project.id,
				name: project.name,
				description: project.description ?? null,
				is_shared: project.is_shared,
				kind: project.kind ?? null
			})),
			userEmail: user.email ?? null
		};
	} catch (err) {
		if (err instanceof OAuthConnectorError) {
			throw error(err.status, err.description);
		}
		console.error('[OAuth Authorize] Failed to load consent screen:', err);
		throw error(500, 'Failed to load OAuth consent screen');
	}
};

export const actions: Actions = {
	authorize: async ({ request, locals, url, platform }) => {
		const { user } = await locals.safeGetSession();
		if (!user) {
			throw redirect(
				303,
				`/auth/login?redirect=${encodeURIComponent(currentPathWithSearch(url))}`
			);
		}

		const form = await request.formData();
		const decision = form.get('decision');
		if (!['approve', 'deny', 'retain_scoped'].some((value) => value === decision)) {
			return fail(400, { error: 'Choose whether to approve or deny this connection.' });
		}
		if (
			decision === 'approve' &&
			!['selected', 'all_unrestricted'].some((value) => value === form.get('project_scope'))
		) {
			return fail(400, { error: 'Choose which projects this connection may access.' });
		}
		const admin = createAdminSupabaseClient();
		const authorizationUrl = authorizationUrlFromForm(form, url.origin);
		let redirectTarget: string | null = null;

		try {
			const authorizationRequest = await loadOAuthAuthorizationRequest(
				admin,
				authorizationUrl
			);

			if (decision === 'deny') {
				redirectTarget = buildOAuthRedirect({
					redirectUri: authorizationRequest.redirectUri,
					issuer: authorizationUrl.origin,
					state: authorizationRequest.state,
					error: 'access_denied',
					errorDescription: 'The BuildOS connector request was denied.'
				});
			} else if (decision === 'retain_scoped') {
				const { code } = await approveRetainedOAuthAccess({
					admin,
					userId: user.id,
					authorizationRequest,
					grantId: String(form.get('grant_id')),
					expected: JSON.parse(String(form.get('retained_policy')))
				});
				redirectTarget = buildOAuthRedirect({
					redirectUri: authorizationRequest.redirectUri,
					issuer: authorizationUrl.origin,
					code,
					state: authorizationRequest.state
				});
			} else {
				const scopeMode =
					form.get('scope_mode') === 'read_write' ? 'read_write' : 'read_only';
				const projectScope =
					form.get('project_scope') === 'selected' ? 'selected' : 'all_unrestricted';
				const selectedProjectIds = form
					.getAll('project_ids')
					.filter(
						(value): value is string =>
							typeof value === 'string' && value.trim().length > 0
					);
				const allowedProjectIds =
					projectScope === 'selected' ? selectedProjectIds : undefined;

				const { code } = await approveOAuthAuthorization({
					admin,
					userId: user.id,
					authorizationRequest,
					scopeMode,
					allowTableCreate: form.get('allow_table_create') === 'on',
					allowedProjectIds,
					projectScopeMode: projectScope,
					securityEventOptions: getSecurityEventLogOptions(platform),
					request
				});

				redirectTarget = buildOAuthRedirect({
					redirectUri: authorizationRequest.redirectUri,
					issuer: authorizationUrl.origin,
					code,
					state: authorizationRequest.state
				});
			}
		} catch (err) {
			if (err instanceof OAuthConnectorError) {
				return fail(err.status, { error: err.description });
			}
			console.error('[OAuth Authorize] Approval failed:', err);
			return fail(500, { error: 'Failed to approve connector access' });
		}

		if (!redirectTarget) {
			return fail(500, { error: 'Failed to complete connector authorization' });
		}

		throw redirect(303, redirectTarget);
	}
};
