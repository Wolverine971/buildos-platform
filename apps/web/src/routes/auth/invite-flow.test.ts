// apps/web/src/routes/auth/invite-flow.test.ts
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';

const {
	gotoMock,
	replaceStateMock,
	toastSuccessMock,
	toastErrorMock,
	logAuthClientErrorMock,
	logOntologyClientErrorMock,
	pageState,
	setPageUrl
} = vi.hoisted(() => {
	const pageState = {
		url: new URL('http://localhost/auth/login')
	};

	return {
		gotoMock: vi.fn(),
		replaceStateMock: vi.fn(),
		toastSuccessMock: vi.fn(),
		toastErrorMock: vi.fn(),
		logAuthClientErrorMock: vi.fn(),
		logOntologyClientErrorMock: vi.fn(),
		pageState,
		setPageUrl(url: string) {
			pageState.url = new URL(url);
		}
	};
});

vi.mock('$app/state', () => ({
	page: pageState
}));

vi.mock('$app/navigation', () => ({
	goto: gotoMock,
	replaceState: replaceStateMock,
	preloadCode: vi.fn().mockResolvedValue(undefined),
	afterNavigate: (callback: () => void) => callback()
}));

vi.mock('$env/static/public', () => ({
	PUBLIC_GOOGLE_CLIENT_ID: 'google-client-id'
}));

vi.mock('$lib/stores/toast.store', () => ({
	toastService: {
		success: toastSuccessMock,
		error: toastErrorMock,
		warning: vi.fn()
	}
}));

vi.mock('$lib/utils/auth-client-logger', () => ({
	logAuthClientError: logAuthClientErrorMock
}));

vi.mock('$lib/utils/ontology-client-logger', () => ({
	logOntologyClientError: logOntologyClientErrorMock
}));

import LoginPage from './login/+page.svelte';
import RegisterPage from './register/+page.svelte';
import { AUTH_ERROR_COPY, AUTH_NOTICE_COPY, GENERIC_AUTH_ERROR } from '$lib/utils/auth-status';

const PHISHING_TEXT = 'Your account is locked. Verify at evil.co';
const CLEAN_URL_OPTIONS = { replaceState: true, keepFocus: true, noScroll: true };

function okJson(payload: Record<string, unknown>) {
	return Promise.resolve({
		ok: true,
		status: 200,
		json: async () => payload
	} as Response);
}

describe('Auth invite flow', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		global.fetch = vi.fn();
		window.scrollTo = vi.fn();
		window.matchMedia = vi.fn().mockImplementation(() => ({
			matches: false,
			media: '(prefers-reduced-motion: reduce)',
			onchange: null,
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			addListener: vi.fn(),
			removeListener: vi.fn(),
			dispatchEvent: vi.fn()
		}));
	});

	it('renders a native password POST and submits values entered before listeners attach', async () => {
		const target = '/oauth/authorize?client_id=desktop&state=keep-me';
		setPageUrl('http://localhost/auth/login?redirect=' + encodeURIComponent(target));
		vi.mocked(fetch).mockResolvedValueOnce(await okJson({ success: true, data: {} }));
		render(LoginPage);
		const form = screen.getByRole<HTMLFormElement>('form');
		expect(form.method).toBe('post');
		expect(form.getAttribute('action')).toBe('/api/auth/login');
		screen.getByLabelText<HTMLInputElement>(/^email$/i).value = 'invitee@example.com';
		screen.getByLabelText<HTMLInputElement>(/^password$/i).value = 'form-password';
		expect(Object.fromEntries(new FormData(form))).toEqual({
			email: 'invitee@example.com',
			password: 'form-password',
			redirect: target
		});
		await fireEvent.submit(form);
		await waitFor(() => expect(gotoMock).toHaveBeenCalledWith(target, { invalidateAll: true }));
		expect(vi.mocked(fetch).mock.calls[0]?.[1]?.body).toBe(
			JSON.stringify({ email: 'invitee@example.com', password: 'form-password' })
		);
	});

	it('sends users back to the invite page after login when an invite redirect is present', async () => {
		setPageUrl('http://localhost/auth/login?redirect=/invites/invite-token');
		(global.fetch as any).mockImplementation((input: RequestInfo | URL) => {
			const url = String(input);
			if (url === '/api/auth/login') {
				return okJson({
					success: true,
					data: {
						user: { id: 'user-1', email: 'invitee@example.com' }
					}
				});
			}
			throw new Error(`Unhandled fetch: ${url}`);
		});

		render(LoginPage);

		await fireEvent.input(screen.getByLabelText(/email/i), {
			target: { value: 'invitee@example.com' }
		});
		await fireEvent.input(screen.getByLabelText(/^password/i), {
			target: { value: 'Password1' }
		});
		await fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

		await waitFor(() => {
			expect(gotoMock).toHaveBeenCalledWith('/invites/invite-token', {
				invalidateAll: true
			});
		});
		expect(global.fetch).toHaveBeenCalledTimes(1);
	});

	it('falls back to the pending invites list after login when no explicit redirect is present', async () => {
		setPageUrl('http://localhost/auth/login');
		(global.fetch as any).mockImplementation((input: RequestInfo | URL) => {
			const url = String(input);
			if (url === '/api/auth/login') {
				return okJson({
					success: true,
					data: {
						user: { id: 'user-1', email: 'invitee@example.com' },
						hasPendingInvites: true
					}
				});
			}
			throw new Error(`Unhandled fetch: ${url}`);
		});

		render(LoginPage);

		await fireEvent.input(screen.getByLabelText(/email/i), {
			target: { value: 'invitee@example.com' }
		});
		await fireEvent.input(screen.getByLabelText(/^password/i), {
			target: { value: 'Password1' }
		});
		await fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

		await waitFor(() => {
			expect(gotoMock).toHaveBeenCalledWith(
				'/invites?message=You%20have%20project%20invites%20to%20review',
				{
					invalidateAll: true
				}
			);
		});
		// The login response answers the invite check; no second round trip before navigating.
		expect(global.fetch).toHaveBeenCalledTimes(1);
	});

	it('lands on /projects after login when there is no redirect or pending invite', async () => {
		setPageUrl('http://localhost/auth/login');
		(global.fetch as any).mockImplementation((input: RequestInfo | URL) => {
			const url = String(input);
			if (url === '/api/auth/login') {
				return okJson({
					success: true,
					data: {
						user: { id: 'user-1', email: 'user@example.com' },
						hasPendingInvites: false
					}
				});
			}
			throw new Error(`Unhandled fetch: ${url}`);
		});

		render(LoginPage);

		await fireEvent.input(screen.getByLabelText(/email/i), {
			target: { value: 'user@example.com' }
		});
		await fireEvent.input(screen.getByLabelText(/^password/i), {
			target: { value: 'Password1' }
		});
		await fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

		await waitFor(() => {
			expect(gotoMock).toHaveBeenCalledWith('/', { invalidateAll: true });
		});
	});

	it('shows the signed-out state and URL errors inline, then clears them from history', async () => {
		setPageUrl(
			'http://localhost/auth/login?signed_out=1&error=state_mismatch&redirect=/projects'
		);

		render(LoginPage);

		expect(screen.getByRole('heading', { name: /you’re signed out/i })).toBeInTheDocument();
		expect(screen.getByRole('alert')).toHaveTextContent(AUTH_ERROR_COPY.state_mismatch);
		// A replacing goto (not shallow replaceState) so Back can't bring the status back.
		await waitFor(() => {
			expect(gotoMock).toHaveBeenCalledWith(
				'/auth/login?redirect=%2Fprojects',
				CLEAN_URL_OPTIONS
			);
		});
		expect(replaceStateMock).not.toHaveBeenCalled();
		expect(toastErrorMock).not.toHaveBeenCalled();
	});

	it('never renders URL text as a sign-in notice or error', async () => {
		const params = new URLSearchParams({ message: PHISHING_TEXT, error: PHISHING_TEXT });
		setPageUrl(`http://localhost/auth/login?${params}`);

		render(LoginPage);

		expect(screen.queryByText(PHISHING_TEXT)).not.toBeInTheDocument();
		expect(screen.queryByRole('status')).not.toBeInTheDocument();
		expect(screen.getByRole('alert')).toHaveTextContent(GENERIC_AUTH_ERROR);
		await waitFor(() => {
			expect(gotoMock).toHaveBeenCalledWith('/auth/login', CLEAN_URL_OPTIONS);
		});
	});

	it('shows known notice codes with fixed copy and ignores unknown ones', async () => {
		setPageUrl('http://localhost/auth/login?notice=account_exists');
		const { unmount } = render(LoginPage);
		expect(screen.getByRole('status')).toHaveTextContent(AUTH_NOTICE_COPY.account_exists);
		unmount();

		setPageUrl(`http://localhost/auth/login?notice=${encodeURIComponent(PHISHING_TEXT)}`);
		render(LoginPage);
		expect(screen.queryByRole('status')).not.toBeInTheDocument();
		expect(screen.queryByText(PHISHING_TEXT)).not.toBeInTheDocument();
	});

	it('maps register error codes to fixed copy and never shows URL text', async () => {
		setPageUrl('http://localhost/auth/register?error=policy_unverified&redirect=/projects');
		const { unmount } = render(RegisterPage);
		await waitFor(() => {
			expect(screen.getByText(AUTH_ERROR_COPY.policy_unverified)).toBeInTheDocument();
		});
		await waitFor(() => {
			expect(gotoMock).toHaveBeenCalledWith(
				'/auth/register?redirect=%2Fprojects',
				CLEAN_URL_OPTIONS
			);
		});
		unmount();

		setPageUrl(`http://localhost/auth/register?error=${encodeURIComponent(PHISHING_TEXT)}`);
		render(RegisterPage);
		await waitFor(() => {
			expect(screen.getByText(GENERIC_AUTH_ERROR)).toBeInTheDocument();
		});
		expect(screen.queryByText(PHISHING_TEXT)).not.toBeInTheDocument();
		expect(toastSuccessMock).not.toHaveBeenCalled();
	});

	it('lands on /projects after an instant registration with no redirect or pending invite', async () => {
		setPageUrl('http://localhost/auth/register');
		(global.fetch as any).mockImplementation((input: RequestInfo | URL) => {
			const url = String(input);
			if (url === '/api/legal/acceptance-intent') {
				return okJson({ success: true, data: { token: 'legal-token' } });
			}
			if (url === '/api/auth/register') {
				return okJson({ success: true, data: { requiresEmailConfirmation: false } });
			}
			if (url === '/api/onto/invites/pending') {
				return okJson({ success: true, data: { invites: [] } });
			}
			throw new Error(`Unhandled fetch: ${url}`);
		});

		render(RegisterPage);

		await fireEvent.input(screen.getByLabelText(/email address/i), {
			target: { value: 'new@example.com' }
		});
		await fireEvent.input(screen.getByLabelText(/^password/i), {
			target: { value: 'Password1' }
		});
		await fireEvent.input(screen.getByLabelText(/confirm password/i), {
			target: { value: 'Password1' }
		});
		await fireEvent.click(screen.getByRole('button', { name: /^create account$/i }));

		// Home is /projects; it sends a brand-new account on into onboarding.
		await waitFor(() => {
			expect(gotoMock).toHaveBeenCalledWith('/', { invalidateAll: true });
		});
	});

	it('records terms acceptance with the form, says so in a line, and has no box to tick', async () => {
		setPageUrl('http://localhost/auth/register?redirect=%2Finvites%2Finvite-token');
		render(RegisterPage);
		const submit = screen.getByRole<HTMLButtonElement>('button', { name: /^create account$/i });
		const form = submit.form!;
		expect(form.method).toBe('post');
		expect(screen.queryByRole('checkbox')).toBeNull();
		expect(screen.getByText(/by continuing, you agree to the/i)).toBeInTheDocument();
		expect(screen.getByRole('link', { name: /terms of use/i })).toHaveAttribute(
			'href',
			'/terms'
		);
		expect(
			screen.getByRole<HTMLButtonElement>('button', { name: /continue with google/i })
				.disabled
		).toBe(false);
		const fields = new FormData(form);
		expect(fields.get('legalAccepted')).toBe('yes');
		for (const name of [
			'email',
			'password',
			'confirmPassword',
			'termsVersion',
			'privacyVersion'
		]) {
			expect(fields.has(name)).toBe(true);
		}
	});

	it('asks for a handle only when someone came to claim one', () => {
		setPageUrl('http://localhost/auth/register?redirect=%2Finvites%2Finvite-token');
		const { unmount } = render(RegisterPage);
		expect(screen.queryByLabelText(/pick your handle/i)).toBeNull();
		unmount();
		setPageUrl('http://localhost/auth/register?handle=matt');
		render(RegisterPage);
		expect(screen.getByLabelText(/pick your handle/i)).toHaveValue('matt');
	});

	it('shows only the check-your-email step, naming the address and the project, after an email sign-up', async () => {
		setPageUrl('http://localhost/auth/register?redirect=/invites/invite-token');
		(global.fetch as any).mockImplementation((input: RequestInfo | URL) => {
			const url = String(input);
			if (url === '/api/legal/acceptance-intent') {
				return okJson({
					success: true,
					data: { token: 'legal-token' }
				});
			}
			if (url === '/api/auth/register') {
				return okJson({
					success: true,
					data: {
						requiresEmailConfirmation: true
					},
					message:
						'Registration successful! Please check your email to confirm your account before signing in.'
				});
			}
			throw new Error(`Unhandled fetch: ${url}`);
		});

		render(RegisterPage, {
			props: {
				data: {
					inviteContext: { inviterName: 'DJ Wayne', projectName: 'Spring Launch' },
					inviteLine:
						'DJ Wayne invited you to Spring Launch. Create your account to join.'
				}
			} as never
		});

		await fireEvent.input(screen.getByLabelText(/email address/i), {
			target: { value: 'invitee@example.com' }
		});
		await fireEvent.input(screen.getByLabelText(/^password/i), {
			target: { value: 'Password1' }
		});
		await fireEvent.input(screen.getByLabelText(/confirm password/i), {
			target: { value: 'Password1' }
		});
		await fireEvent.click(screen.getByRole('button', { name: /^create account$/i }));

		await waitFor(() => {
			expect(screen.getByRole('heading', { name: 'Check your email' })).toBeInTheDocument();
		});
		expect(screen.getByText('invitee@example.com')).toBeInTheDocument();
		expect(screen.getByText(/open it to join spring launch/i)).toBeInTheDocument();
		// The form and its buttons are gone: nothing to press until the email is opened.
		expect(screen.queryByRole('button', { name: /^create account$/i })).toBeNull();
		expect(screen.queryByRole('button', { name: /continue with google/i })).toBeNull();
		expect(screen.queryByRole('link', { name: /go to sign in/i })).toBeNull();
	});

	it('names the invite on the sign-in page too', () => {
		setPageUrl('http://localhost/auth/login?redirect=%2Finvites%2Finvite-token');
		render(LoginPage, {
			props: {
				data: { inviteContext: { inviterName: 'DJ Wayne', projectName: 'Spring Launch' } }
			} as never
		});
		expect(
			screen.getByText('DJ Wayne invited you to Spring Launch. Sign in to join.')
		).toBeInTheDocument();
	});

	it('names who invited them and to what when they come from an invite', () => {
		render(RegisterPage, {
			props: {
				data: {
					inviteContext: { inviterName: 'DJ Wayne', projectName: 'Spring Launch' },
					inviteLine:
						'DJ Wayne invited you to Spring Launch. Create your account to join.'
				}
			} as never
		});
		expect(
			screen.getByText('DJ Wayne invited you to Spring Launch. Create your account to join.')
		).toBeInTheDocument();
	});
});
