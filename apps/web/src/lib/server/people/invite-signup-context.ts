// apps/web/src/lib/server/people/invite-signup-context.ts
//
// The sign-up page says who invited the person and to what, when they arrive from an
// email invite (/invites/<token>) or an invite link (/join/<token>). It uses the same
// signed-out previews the invite pages show, and never fails the page: any problem
// just means the generic subtitle.
import { createHash } from 'crypto';
import {
	hashInviteToken,
	INVITE_LINK_TOKEN_SHAPE,
	readInviteLinkPreview
} from '$lib/server/people/invite-links';

export type InviteSignupContext = { inviterName: string | null; projectName: string };

type InviteRedirect = { kind: 'invite' | 'link'; token: string };

/** Which invite, if any, a sign-up redirect points back to. */
export function inviteFromRedirect(redirect: string | null | undefined): InviteRedirect | null {
	if (!redirect) return null;
	let path: string;
	try {
		path = new URL(redirect, 'https://build-os.com').pathname;
	} catch {
		return null;
	}
	const match = /^\/(invites|join)\/([^/]+)\/?$/.exec(path);
	if (!match) return null;
	const token = decodeURIComponent(match[2] ?? '').trim();
	if (!token || token.length > 256) return null;
	if (match[1] === 'join') {
		return INVITE_LINK_TOKEN_SHAPE.test(token) ? { kind: 'link', token } : null;
	}
	return { kind: 'invite', token };
}

function text(value: unknown): string | null {
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** The one line under "Join BuildOS" for someone who came from an invite. */
export function inviteSignupLine(context: InviteSignupContext): string {
	return context.inviterName
		? `${context.inviterName} invited you to ${context.projectName}. Create your account to join.`
		: `You’re invited to ${context.projectName}. Create your account to join.`;
}

export async function loadInviteSignupContext(
	supabase: App.Locals['supabase'],
	redirect: string | null | undefined
): Promise<InviteSignupContext | null> {
	const invite = inviteFromRedirect(redirect);
	if (!invite) return null;
	try {
		if (invite.kind === 'link') {
			const { data, error } = await supabase.rpc('get_project_invite_link_preview', {
				p_token_hash: hashInviteToken(invite.token)
			});
			if (error) return null;
			const preview = readInviteLinkPreview(data);
			if (preview.status !== 'active') return null;
			return { inviterName: preview.inviter_name, projectName: preview.project_name };
		}
		const { data, error } = await supabase.rpc('get_project_invite_preview', {
			p_token_hash: createHash('sha256').update(invite.token).digest('hex')
		});
		if (error) return null;
		const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
		const projectName = text(row?.project_name);
		if (!projectName || row?.status !== 'pending') return null;
		return { inviterName: text(row?.invited_by_name), projectName };
	} catch {
		return null;
	}
}
