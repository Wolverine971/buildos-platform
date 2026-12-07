// apps/web/src/routes/page.server.test.ts
//
// The bare address is one page with two faces: the app when signed in, the marketing
// homepage when not. (What the app loads is covered in __tests__/authenticated-pages.test.ts;
// sending brand-new people to setup in $lib/server/new-person-gate.test.ts.)
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadAppHome } = vi.hoisted(() => ({ loadAppHome: vi.fn() }));
vi.mock('$lib/server/app-home', () => ({ loadAppHome }));

const signedOut = () => vi.fn(async () => ({ session: null, user: null }));
const USER = { id: 'user-1', onboarding_completed_at: '2026-01-01T00:00:00.000Z' };

describe('home (the bare address)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		loadAppHome.mockResolvedValue({ projectCount: 2, actorId: 'actor-1' });
	});

	it('shows the marketing homepage to a signed-out visitor', async () => {
		const { load } = await import('./+page.server');
		const setHeaders = vi.fn();

		const result = await load({
			locals: { safeGetSession: signedOut() },
			url: new URL('https://build-os.com/'),
			setHeaders
		} as any);

		expect(result).toEqual({ app: false });
		expect(loadAppHome).not.toHaveBeenCalled();
		// Only the app is marked, so the installed app never saves the marketing page as "home".
		expect(setHeaders).not.toHaveBeenCalled();
	});

	it('keeps campaign and "Try in BuildOS" links on the marketing page when signed out', async () => {
		const { load } = await import('./+page.server');

		for (const search of [
			'?utm_source=newsletter',
			'?open=agent-chat&skill=going_viral',
			'?message=Welcome'
		]) {
			await expect(
				load({
					locals: { safeGetSession: signedOut() },
					url: new URL(`https://build-os.com/${search}`),
					setHeaders: vi.fn()
				} as any)
			).resolves.toEqual({ app: false });
		}
	});

	it.each([
		'?open=task:12345678-1234-4321-9876-123456789abc',
		'?open=project:12345678-1234-4321-9876-123456789abc&view=work',
		'?briefDate=2026-12-07',
		'?activated_project=12345678-1234-4321-9876-123456789abc',
		'?billing=activated'
	])('asks a signed-out visitor to sign in for a link into the app (%s)', async (search) => {
		const { load } = await import('./+page.server');

		await expect(
			load({
				locals: { safeGetSession: signedOut() },
				url: new URL(`https://build-os.com/${search}`),
				setHeaders: vi.fn()
			} as any)
		).rejects.toMatchObject({
			status: 303,
			location: `/auth/login?redirect=${encodeURIComponent(`/${search}`)}`
		});
	});

	it('shows the app to a signed-in person, marked and never shared-cached', async () => {
		const { load } = await import('./+page.server');
		const setHeaders = vi.fn();
		const event = {
			locals: { safeGetSession: vi.fn(async () => ({ session: {}, user: USER })) },
			url: new URL('https://build-os.com/?open=agent-chat&skill=going_viral'),
			setHeaders
		};

		const result = await load(event as any);

		expect(result).toEqual({ app: true, projectCount: 2, actorId: 'actor-1' });
		expect(loadAppHome).toHaveBeenCalledWith(event, USER);
		expect(setHeaders).toHaveBeenCalledWith({
			'x-buildos-home': 'app',
			'cache-control': 'private, no-store'
		});
	});

	it('lets the setup redirect for a brand-new person through', async () => {
		const { load } = await import('./+page.server');
		loadAppHome.mockRejectedValue({ status: 303, location: '/onboarding' });

		await expect(
			load({
				locals: {
					safeGetSession: vi.fn(async () => ({ session: {}, user: { id: 'new' } }))
				},
				url: new URL('https://build-os.com/'),
				setHeaders: vi.fn()
			} as any)
		).rejects.toMatchObject({ status: 303, location: '/onboarding' });
	});
});

describe('/projects (where the app used to live)', () => {
	it('forwards a signed-in person home and keeps the link', async () => {
		const { load } = await import('./projects/+page.server');

		await expect(
			load({
				locals: { safeGetSession: vi.fn(async () => ({ session: {}, user: USER })) },
				url: new URL('https://build-os.com/projects?open=task:t1&source=pwa')
			} as any)
		).rejects.toMatchObject({ status: 307, location: '/?open=task%3At1&source=pwa' });

		await expect(
			load({
				locals: { safeGetSession: vi.fn(async () => ({ session: {}, user: USER })) },
				url: new URL('https://build-os.com/projects')
			} as any)
		).rejects.toMatchObject({ status: 307, location: '/' });
	});

	it('asks a signed-out visitor to sign in, then lands them on home (not the marketing page)', async () => {
		const { load } = await import('./projects/+page.server');

		await expect(
			load({
				locals: { safeGetSession: signedOut() },
				url: new URL('https://build-os.com/projects')
			} as any)
		).rejects.toMatchObject({ status: 303, location: '/auth/login?redirect=%2F' });
	});
});
