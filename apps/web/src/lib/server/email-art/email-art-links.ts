// apps/web/src/lib/server/email-art/email-art-links.ts
// The light half of the email pictures: which app a stored connection is, and the picture
// addresses the welcome emails put in <img>. The invite picture carries names, so its address
// is signed: nobody can make build-os.com serve an image with words of their choosing.

import { createHmac, timingSafeEqual } from 'crypto';
import { env } from '$env/dynamic/private';

/** The AI apps we draw. */
export type ArtAgent = 'chatgpt' | 'claude' | 'claude-code' | 'codex' | 'gemini' | 'openclaw' | 'mcp';

export const AGENT_LABEL: Record<ArtAgent, string> = {
	chatgpt: 'ChatGPT',
	claude: 'Claude',
	'claude-code': 'Claude Code',
	codex: 'Codex',
	gemini: 'Gemini',
	openclaw: 'OpenClaw',
	mcp: 'Any MCP app'
};

/**
 * The app behind a stored connection, from its provider id (a structured identifier set when
 * the connection was made: 'chatgpt', 'claude', 'codex-cli', 'openclaw', 'remote_mcp', ...).
 */
export function artAgentForProvider(provider: string | null | undefined): ArtAgent {
	const id = (provider ?? '').toLowerCase();
	if (id.startsWith('chatgpt')) return 'chatgpt';
	if (id.startsWith('claude-code') || id.startsWith('claude_code')) return 'claude-code';
	if (id.startsWith('claude')) return 'claude';
	if (id.startsWith('codex')) return 'codex';
	if (id.startsWith('gemini')) return 'gemini';
	if (id.startsWith('openclaw')) return 'openclaw';
	return 'mcp';
}

export type InviteArt = {
	/** The shared project. */
	project: string;
	/** Who invited them (the project's owner). */
	inviter: string;
	/** The AI apps the inviter has connected (up to 3). */
	agents: ArtAgent[];
	/** The invited person. */
	invitee: string;
};

/** Trim to a length for the address; the drawing does the visible shortening. */
function clip(text: string, max: number): string {
	return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

function signingKey(): string | null {
	const base = env.PRIVATE_EMAIL_LINK_SECRET?.trim() || env.PRIVATE_SUPABASE_SERVICE_KEY?.trim();
	return base ? `email-art-v1:${base}` : null;
}

function sign(data: string): string | null {
	const key = signingKey();
	return key ? createHmac('sha256', key).update(data).digest('base64url').slice(0, 32) : null;
}

/** The picture's address, or null when the server can't sign (the email then skips it). */
export function inviteArtUrl(baseUrl: string, art: InviteArt): string | null {
	const data = Buffer.from(
		JSON.stringify({
			p: clip(art.project, 60),
			i: clip(art.inviter, 40),
			n: clip(art.invitee, 40),
			a: art.agents.slice(0, 3)
		})
	).toString('base64url');
	const signature = sign(data);
	return signature ? `${baseUrl}/api/public/email-art/invite.png?d=${data}&s=${signature}` : null;
}

export function agentsArtUrl(baseUrl: string): string {
	return `${baseUrl}/api/public/email-art/agents.png`;
}

/** Invite your friends, your agents, your friends' agents. */
export function teamArtUrl(baseUrl: string): string {
	return `${baseUrl}/api/public/email-art/team.png`;
}

/** A real screenshot of the BuildOS calendar's day list, with sample items (static/email). */
export function calendarArtUrl(baseUrl: string): string {
	return `${baseUrl}/email/calendar.png`;
}

/** A real screenshot of a daily brief, with sample projects (static/email). */
export function dailyBriefArtUrl(baseUrl: string): string {
	return `${baseUrl}/email/daily-brief.png`;
}

const ART_AGENTS = new Set<string>(Object.keys(AGENT_LABEL));

/** The invite picture's contents from a signed address, or null if anything is off. */
export function readInviteArt(data: string | null, signature: string | null): InviteArt | null {
	if (!data || !signature || data.length > 2000) return null;
	const expected = sign(data);
	if (!expected || expected.length !== signature.length) return null;
	if (!timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return null;
	try {
		const raw = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
		if (typeof raw?.p !== 'string' || typeof raw?.i !== 'string' || typeof raw?.n !== 'string')
			return null;
		const agents = Array.isArray(raw.a)
			? (raw.a.filter((a: unknown) => typeof a === 'string' && ART_AGENTS.has(a)) as ArtAgent[])
			: [];
		return { project: raw.p, inviter: raw.i, invitee: raw.n, agents };
	} catch {
		return null;
	}
}
