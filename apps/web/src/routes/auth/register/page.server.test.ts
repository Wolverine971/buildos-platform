import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CURRENT_POLICY_VERSIONS } from '$lib/legal/policy-versions';
import { createLegalAcceptanceIntent } from '$lib/server/legal-acceptance';
import { actions } from './+page.server';

vi.mock('$lib/server/legal-acceptance', () => ({ createLegalAcceptanceIntent: vi.fn() }));

const destination = '/invites/project-invite';
const defaults = {
	name: 'New member',
	email: 'new@example.com',
	password: 'SignupPass123',
	confirmPassword: 'SignupPass123',
	legalAccepted: 'yes',
	termsVersion: CURRENT_POLICY_VERSIONS.terms,
	privacyVersion: CURRENT_POLICY_VERSIONS.privacy
};

function submit(
	fetch: typeof globalThis.fetch,
	changes: Partial<Record<keyof typeof defaults, string>> = {},
	target = destination
) {
	const url = new URL('https://build-os.com/auth/register');
	url.searchParams.set('redirect', target);
	const request = new Request(url, {
		method: 'POST',
		body: new URLSearchParams({ ...defaults, ...changes })
	});
	return actions.default({ url, request, fetch } as Parameters<typeof actions.default>[0]);
}

describe('native email sign-up from a project invitation', () => {
	beforeEach(() => {
		vi.resetAllMocks();
		vi.mocked(createLegalAcceptanceIntent).mockResolvedValue({
			token: 'recorded-intent',
			acceptedAt: '',
			expiresAt: ''
		});
	});

	it.each([
		{ legalAccepted: '' },
		{ privacyVersion: 'previous' },
		{ confirmPassword: 'different' }
	])(
		'keeps invalid submissions out of registration and retains only non-secret fields',
		async (changes) => {
			const fetch = vi.fn();
			const result = await submit(fetch, changes);
			expect(result).toMatchObject({
				status: 400,
				data: { email: defaults.email, name: defaults.name }
			});
			expect(JSON.stringify(result)).not.toContain(defaults.password);
			expect(createLegalAcceptanceIntent).not.toHaveBeenCalled();
			expect(fetch).not.toHaveBeenCalled();
		}
	);

	it.each([true, false])(
		'preserves the invitation with email confirmation required = %s',
		async (requiresEmailConfirmation) => {
			const fetch = vi
				.fn<typeof globalThis.fetch>()
				.mockResolvedValue(Response.json({ data: { requiresEmailConfirmation } }));
			const location = requiresEmailConfirmation
				? '/auth/register?notice=check_email&redirect=%2Finvites%2Fproject-invite'
				: destination;
			await expect(submit(fetch)).rejects.toMatchObject({ status: 303, location });
			expect(fetch).toHaveBeenCalledTimes(1);
			expect(fetch.mock.calls[0]?.[0]).toBe('/api/auth/register');
			expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
				email: defaults.email,
				password: defaults.password,
				name: defaults.name,
				redirect: destination,
				legalAcceptanceToken: 'recorded-intent'
			});
		}
	);

	it('shows an existing-account error on the registration form', async () => {
		const fetch = vi
			.fn()
			.mockResolvedValue(
				Response.json(
					{ code: 'ALREADY_EXISTS', error: 'Sign in instead.' },
					{ status: 409 }
				)
			);
		expect(await submit(fetch)).toMatchObject({
			status: 409,
			data: { existingAccount: true, error: 'Sign in instead.' }
		});
	});
});
