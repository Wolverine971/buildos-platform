// apps/web/src/lib/server/email-art/email-art.test.ts
import { writeFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', () => ({ env: { PRIVATE_EMAIL_LINK_SECRET: 'test-secret' } }));

import { renderAgentsArt, renderInviteArt, renderTeamArt } from './email-art';
import { artAgentForProvider, inviteArtUrl, readInviteArt } from './email-art-links';

const PNG = [0x89, 0x50, 0x4e, 0x47];
const OUT = process.env.EMAIL_ART_OUT;

describe('email art', () => {
	it('draws the agents row', async () => {
		const png = await renderAgentsArt();
		expect([...png.subarray(0, 4)]).toEqual(PNG);
		if (OUT) writeFileSync(`${OUT}/agents.png`, png);
	});

	it('draws the invite-your-team steps', async () => {
		const png = await renderTeamArt();
		expect([...png.subarray(0, 4)]).toEqual(PNG);
		if (OUT) writeFileSync(`${OUT}/team.png`, png);
	});

	it('draws an invite with the inviter, their agents, the project and the invited person', async () => {
		const png = await renderInviteArt({
			project: 'Spring Launch',
			inviter: 'DJ Wayne',
			agents: ['claude-code', 'chatgpt', 'codex'],
			invitee: 'Phil'
		});
		expect([...png.subarray(0, 4)]).toEqual(PNG);
		if (OUT) writeFileSync(`${OUT}/invite.png`, png);
		const none = await renderInviteArt({ project: 'A very long project name that keeps going', inviter: 'Sam', agents: [], invitee: 'Alexandria Montgomery' });
		if (OUT) writeFileSync(`${OUT}/invite-no-agents.png`, none);
	});

	it('only serves an invite picture whose address was signed', () => {
		const url = new URL(
			inviteArtUrl('https://build-os.com', {
				project: 'Spring Launch',
				inviter: 'DJ',
				agents: ['claude', 'chatgpt'],
				invitee: 'Phil'
			})!
		);
		const d = url.searchParams.get('d');
		const s = url.searchParams.get('s');
		expect(readInviteArt(d, s)).toEqual({
			project: 'Spring Launch',
			inviter: 'DJ',
			invitee: 'Phil',
			agents: ['claude', 'chatgpt']
		});
		const forged = Buffer.from(JSON.stringify({ p: 'Buy crypto', i: 'DJ', n: 'Phil', a: [] })).toString('base64url');
		expect(readInviteArt(forged, s)).toBeNull();
		expect(readInviteArt(d, null)).toBeNull();
		expect(readInviteArt(d, 'x'.repeat(32))).toBeNull();
	});

	it('names the app behind a stored connection', () => {
		expect(artAgentForProvider('chatgpt-developer-mode')).toBe('chatgpt');
		expect(artAgentForProvider('codex-cli')).toBe('codex');
		expect(artAgentForProvider('claude-code')).toBe('claude-code');
		expect(artAgentForProvider('claude')).toBe('claude');
		expect(artAgentForProvider('openclaw')).toBe('openclaw');
		expect(artAgentForProvider('remote_mcp')).toBe('mcp');
		expect(artAgentForProvider(null)).toBe('mcp');
	});
});
