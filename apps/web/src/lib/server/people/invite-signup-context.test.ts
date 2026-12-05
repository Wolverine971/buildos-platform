// apps/web/src/lib/server/people/invite-signup-context.test.ts
import { describe, expect, it, vi } from 'vitest';
import {
	inviteFromRedirect,
	inviteSignupLine,
	loadInviteSignupContext
} from './invite-signup-context';

const LINK_TOKEN = 'a'.repeat(32);

describe('inviteFromRedirect', () => {
	it('reads email invites and invite links', () => {
		expect(inviteFromRedirect('/invites/abc123')).toEqual({ kind: 'invite', token: 'abc123' });
		expect(inviteFromRedirect(`/join/${LINK_TOKEN}`)).toEqual({
			kind: 'link',
			token: LINK_TOKEN
		});
	});

	it('ignores other paths and malformed link tokens', () => {
		expect(inviteFromRedirect(null)).toBeNull();
		expect(inviteFromRedirect('/today')).toBeNull();
		expect(inviteFromRedirect('/invites')).toBeNull();
		expect(inviteFromRedirect('/join/short')).toBeNull();
		expect(inviteFromRedirect('/@djwayne?intent=follow')).toBeNull();
	});
});

describe('inviteSignupLine', () => {
	it('names the inviter when known', () => {
		expect(inviteSignupLine({ inviterName: 'DJ Wayne', projectName: 'Spring Launch' })).toBe(
			'DJ Wayne invited you to Spring Launch. Create your account to join.'
		);
		expect(inviteSignupLine({ inviterName: null, projectName: 'Spring Launch' })).toBe(
			'You’re invited to Spring Launch. Create your account to join.'
		);
	});
});

describe('loadInviteSignupContext', () => {
	const client = (result: unknown) =>
		({ rpc: vi.fn().mockResolvedValue(result) }) as unknown as App.Locals['supabase'];

	it('returns a pending email invite', async () => {
		const supabase = client({
			data: [
				{ project_name: 'Spring Launch', invited_by_name: 'DJ Wayne', status: 'pending' }
			],
			error: null
		});
		await expect(loadInviteSignupContext(supabase, '/invites/abc')).resolves.toEqual({
			inviterName: 'DJ Wayne',
			projectName: 'Spring Launch'
		});
	});

	it('returns nothing for a closed invite or an error', async () => {
		const closed = client({
			data: { project_name: 'Spring Launch', status: 'expired' },
			error: null
		});
		await expect(loadInviteSignupContext(closed, '/invites/abc')).resolves.toBeNull();
		const failed = client({ data: null, error: { message: 'Invite not found' } });
		await expect(loadInviteSignupContext(failed, '/invites/abc')).resolves.toBeNull();
	});

	it('returns an active invite link', async () => {
		const supabase = client({
			data: {
				status: 'active',
				project_name: 'Spring Launch',
				inviter_name: 'DJ Wayne',
				role_key: 'viewer',
				agent_access: 'read'
			},
			error: null
		});
		await expect(loadInviteSignupContext(supabase, `/join/${LINK_TOKEN}`)).resolves.toEqual({
			inviterName: 'DJ Wayne',
			projectName: 'Spring Launch'
		});
	});
});
