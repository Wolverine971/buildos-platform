// apps/web/src/lib/server/new-person-gate.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
const { needsOnboarding } = vi.hoisted(() => ({ needsOnboarding: vi.fn() }));
vi.mock('$lib/server/project-visibility', () => ({ needsOnboarding }));
import { CHAT_LAUNCH_GRACE_COOKIE, sendNewPersonToSetup } from './new-person-gate';

function fakeCookies(initial: Record<string, string> = {}) {
	const jar = new Map(Object.entries(initial));
	return {
		jar,
		get: vi.fn((name: string) => jar.get(name)),
		set: vi.fn((name: string, value: string) => void jar.set(name, value))
	};
}

const CHAT_ID = '12345678-1234-4321-9876-123456789abc';
const NEW_USER = { id: 'user-1', onboarding_completed_at: null };

/** A user-scoped client whose `chat_sessions` lookup finds `ownedChatId` only. */
function fakeSupabase(ownedChatId: string | null = null) {
	const filters: Record<string, unknown> = {};
	const query = {
		select: vi.fn(() => query),
		eq: vi.fn((column: string, value: unknown) => {
			filters[column] = value;
			return query;
		}),
		maybeSingle: vi.fn(async () => ({
			data:
				ownedChatId && filters.id === ownedChatId && filters.user_id === 'user-1'
					? { id: ownedChatId }
					: null,
			error: null
		}))
	};
	return { from: vi.fn(() => query), query };
}

function gate(
	user: { id: string; onboarding_completed_at?: string | null },
	url = 'https://example.test/projects',
	cookies = fakeCookies(),
	supabase: unknown = {}
) {
	return sendNewPersonToSetup({
		supabase: supabase as never,
		user,
		url: new URL(url),
		cookies: cookies as never,
		untrack: <T>(fn: () => T) => fn()
	});
}

describe('the Workspace sends brand-new people to setup', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		needsOnboarding.mockResolvedValue(true);
	});

	it('sends a new person with no projects into onboarding', async () => {
		await expect(gate(NEW_USER)).rejects.toMatchObject({
			status: 303,
			location: '/onboarding'
		});
		expect(needsOnboarding).toHaveBeenCalledWith({}, NEW_USER);
	});

	it('asks nothing of someone who finished setup', async () => {
		const supabase = fakeSupabase(CHAT_ID);
		const cookies = fakeCookies();
		await expect(
			gate(
				{ id: 'user-1', onboarding_completed_at: '2026-09-09' },
				`https://example.test/projects?chat=${CHAT_ID}`,
				cookies,
				supabase
			)
		).resolves.toBeUndefined();
		expect(needsOnboarding).not.toHaveBeenCalled();
		expect(supabase.from).not.toHaveBeenCalled();
		expect(cookies.set).not.toHaveBeenCalled();
	});

	it('keeps a returning person with projects, even when the flag is null', async () => {
		needsOnboarding.mockResolvedValue(false);
		await expect(gate(NEW_USER)).resolves.toBeUndefined();
	});

	it('lets a new person through when they arrive with a chat launch', async () => {
		const launch = new URLSearchParams({
			open: 'agent-chat',
			skill: 'going_viral',
			prompt: 'Use the Going Viral skill.\n\nStarting ask: help me',
			onboarding: 'true',
			new_user: 'true'
		});
		await expect(
			gate(NEW_USER, `https://example.test/projects?${launch}`)
		).resolves.toBeUndefined();
		expect(needsOnboarding).not.toHaveBeenCalled();
	});

	it('sets a grace cookie on a launch so the param-stripping re-run stays put', async () => {
		const cookies = fakeCookies();
		const launch = new URLSearchParams({
			open: 'agent-chat',
			skill: 'going_viral',
			prompt: 'hi'
		});
		await gate(NEW_USER, `https://example.test/projects?${launch}`, cookies);
		expect(cookies.set).toHaveBeenCalledWith(
			CHAT_LAUNCH_GRACE_COOKIE,
			'1',
			expect.objectContaining({ path: '/projects', httpOnly: true, maxAge: 3600 })
		);

		// Navigation removes the launch params; the re-run sees a bare address plus the cookie.
		await expect(
			gate(NEW_USER, 'https://example.test/projects', cookies)
		).resolves.toBeUndefined();
		expect(needsOnboarding).not.toHaveBeenCalled();
	});

	it('keeps a resumed chat through setup and URL cleanup', async () => {
		const cookies = fakeCookies();
		const supabase = fakeSupabase(CHAT_ID);
		await gate(NEW_USER, `https://example.test/projects?chat=${CHAT_ID}`, cookies, supabase);
		expect(supabase.from).toHaveBeenCalledWith('chat_sessions');
		expect(supabase.query.eq).toHaveBeenCalledWith('id', CHAT_ID);
		expect(supabase.query.eq).toHaveBeenCalledWith('user_id', 'user-1');
		expect(cookies.set).toHaveBeenCalledWith(
			CHAT_LAUNCH_GRACE_COOKIE,
			'1',
			expect.objectContaining({ maxAge: 3600 })
		);

		await expect(
			gate(NEW_USER, 'https://example.test/projects', cookies, supabase)
		).resolves.toBeUndefined();
		expect(needsOnboarding).not.toHaveBeenCalled();
	});

	it('does not skip setup for a chat link that is not the visitor’s', async () => {
		const cookies = fakeCookies();
		const supabase = fakeSupabase('someone-elses-chat');
		await expect(
			gate(NEW_USER, `https://example.test/projects?chat=${CHAT_ID}`, cookies, supabase)
		).rejects.toMatchObject({ status: 303, location: '/onboarding' });
		expect(supabase.query.maybeSingle).toHaveBeenCalledOnce();
		expect(cookies.set).not.toHaveBeenCalled();
	});

	it('only looks up the chat when a `?chat=` link is present and no grace is running', async () => {
		needsOnboarding.mockResolvedValue(false);
		const supabase = fakeSupabase(CHAT_ID);
		await gate(NEW_USER, 'https://example.test/projects', fakeCookies(), supabase);
		await gate(
			NEW_USER,
			`https://example.test/projects?chat=${CHAT_ID}`,
			fakeCookies({ [CHAT_LAUNCH_GRACE_COOKIE]: '1' }),
			supabase
		);
		expect(supabase.from).not.toHaveBeenCalled();
	});

	it('still sends a new person to setup when the launch has nothing to open', async () => {
		await expect(
			gate(NEW_USER, 'https://example.test/projects?open=agent-chat')
		).rejects.toMatchObject({ status: 303, location: '/onboarding' });
	});
});
