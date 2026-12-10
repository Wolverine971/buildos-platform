<!-- apps/web/src/routes/auth/register/+page.svelte -->
<script lang="ts">
	import { APP_HOME_PATH } from '$lib/config/app-home';
	import { onMount, untrack } from 'svelte';
	import { BRAND_TAGLINE } from '$lib/constants/brand';
	import { page } from '$app/state';
	import { afterNavigate, goto } from '$app/navigation';
	import { toastService } from '$lib/stores/toast.store';
	import { PUBLIC_GOOGLE_CLIENT_ID } from '$env/static/public';
	import FormField from '$lib/components/ui/FormField.svelte';
	import TextInput from '$lib/components/ui/TextInput.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import SEOHead from '$lib/components/SEOHead.svelte';
	import AuthShell from '$lib/components/auth/AuthShell.svelte';
	import BuildOSLogo from '$lib/components/layout/BuildOSLogo.svelte';
	import { validateEmailClient } from '$lib/utils/client-email-validation';
	import { normalizeRedirectPath } from '$lib/utils/auth-redirect';
	import { signupContextLine } from '$lib/builder-profile/format';
	import { authErrorMessage } from '$lib/utils/auth-status';
	import { logAuthClientError } from '$lib/utils/auth-client-logger';
	import { logOntologyClientError } from '$lib/utils/ontology-client-logger';
	import { getFirstTouchAttribution } from '$lib/services/posthog';
	import { CURRENT_POLICY_VERSIONS } from '$lib/legal/policy-versions';
	import { AtSign, Mail } from '$lib/icons/lucide';
	import {
		isValidHandle,
		normalizeHandleInput,
		saveSignupHandle
	} from '$lib/utils/onboarding-state';

	let { data, form = null } = $props();
	const submitted = untrack(() => form);
	let canSaveHandle = $state(false);
	onMount(() => {
		canSaveHandle = true;
	});

	let loading = $state(false);
	let googleLoading = $state(false);
	let email = $state(submitted?.email ?? '');
	let password = $state('');
	let confirmPassword = $state('');
	let name = $state(submitted?.name ?? '');
	// Optional. Held in this tab and claimed on the onboarding People step once the account exists.
	// Prefilled when someone claims a handle from a builder page (/auth/register?handle=…).
	let handle = $state(
		normalizeHandleInput(page.url.searchParams.get('handle') ?? '').slice(0, 24)
	);
	let handleTouched = $state(false);
	const handleError = $derived(
		handleTouched && handle.trim() && !isValidHandle(normalizeHandleInput(handle))
			? 'Use 3 to 24 lowercase letters, numbers, or hyphens.'
			: ''
	);
	// Only someone claiming a handle from a builder page (/auth/register?handle=…) sees the field.
	// Everyone else picks a handle later, from their profile (DJ, 2026-12-09).
	const claimingHandle = Boolean(page.url.searchParams.get('handle'));
	// The email the confirmation link went to, shown on the "Check your email" screen.
	let sentTo = $state('');
	let error = $state(submitted?.error ?? '');
	let showExistingAccountHint = $state(submitted?.existingAccount ?? false);
	let success = $state(new URL(page.url).searchParams.get('notice') === 'check_email');
	let emailError = $state('');
	let redirectParam = $derived(normalizeRedirectPath(page.url.searchParams.get('redirect')));
	// Sent here from Follow or Ask to join on someone's page: say what the account is for.
	const contextLine = $derived(signupContextLine(redirectParam));
	let redirectQuery = $derived(
		redirectParam ? `?redirect=${encodeURIComponent(redirectParam)}` : ''
	);

	function resolveRedirectTarget() {
		return normalizeRedirectPath(page.url.searchParams.get('redirect'));
	}

	// The state rides in a cookie (4 KB cap, and base64 adds a third). A long Try-launch draft
	// would push it over, the browser would drop the cookie, and Google signup would fail with a
	// state mismatch. Keep the skill and drop the draft instead; chat falls back to a short prompt.
	const MAX_OAUTH_STATE_REDIRECT_CHARS = 2000;

	function fitRedirectForOAuthState(redirectPath: string | null): string | null {
		if (!redirectPath || redirectPath.length <= MAX_OAUTH_STATE_REDIRECT_CHARS) {
			return redirectPath;
		}
		const url = new URL(redirectPath, window.location.origin);
		url.searchParams.delete('prompt');
		const trimmed = `${url.pathname}${url.search}`;
		return trimmed.length <= MAX_OAUTH_STATE_REDIRECT_CHARS ? trimmed : null;
	}

	function encodeOAuthState(redirectPath: string | null) {
		const payload = {
			nonce: crypto.randomUUID(),
			redirect: fitRedirectForOAuthState(redirectPath)
		};
		const json = JSON.stringify(payload);
		const base64 = btoa(json);
		return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
	}

	function persistOAuthState(state: string) {
		sessionStorage.setItem('oauth_state', state);
		const secure = window.location.protocol === 'https:' ? '; Secure' : '';
		document.cookie = `buildos_oauth_state=${state}; Max-Age=600; Path=/; SameSite=Lax${secure}`;
	}

	function getEmailDomain(value: string): string | null {
		const trimmed = value.trim().toLowerCase();
		const atIndex = trimmed.lastIndexOf('@');
		if (atIndex <= 0 || atIndex === trimmed.length - 1) return null;
		return trimmed.slice(atIndex + 1);
	}

	async function createAcceptanceIntent(surface: 'email_signup' | 'google_signup') {
		const response = await fetch('/api/legal/acceptance-intent', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				surface,
				accepted: true,
				termsVersion: CURRENT_POLICY_VERSIONS.terms,
				privacyVersion: CURRENT_POLICY_VERSIONS.privacy
			})
		});
		const payload = await response.json().catch(() => null);

		if (!response.ok || !payload?.data?.token) {
			throw new Error(payload?.error || 'Could not record policy acceptance');
		}

		return payload.data.token as string;
	}

	async function resolvePendingInviteRedirect() {
		let responseStatus: number | null = null;
		try {
			const response = await fetch('/api/onto/invites/pending');
			responseStatus = response.status;
			if (!response.ok) {
				void logOntologyClientError(new Error('Pending invite check failed'), {
					endpoint: '/api/onto/invites/pending',
					method: 'GET',
					entityType: 'project_invite',
					operation: 'project_invites_pending_check',
					metadata: {
						source: 'auth_register',
						status: responseStatus
					}
				});
				return null;
			}
			const payload = await response.json();
			const invites = payload?.data?.invites ?? [];
			if (invites.length > 0) {
				return `/invites?message=${encodeURIComponent('You have project invites to review')}`;
			}
		} catch (err) {
			console.warn('[Auth] Failed to check pending invites:', err);
			void logOntologyClientError(err, {
				endpoint: '/api/onto/invites/pending',
				method: 'GET',
				entityType: 'project_invite',
				operation: 'project_invites_pending_check',
				metadata: {
					source: 'auth_register',
					status: responseStatus
				}
			});
		}
		return null;
	}

	// URL status from OAuth callbacks. The URL carries only an error code; the copy comes from
	// a fixed table so a crafted link can't put its own words on this page. Errors render
	// inline (toasts are not mounted for signed-out visitors).
	afterNavigate(() => {
		const url = new URL(page.url);
		const urlError = url.searchParams.get('error');
		if (!urlError && !url.searchParams.has('message')) return;

		if (urlError) error = authErrorMessage(urlError) ?? '';

		url.searchParams.delete('message');
		url.searchParams.delete('error');
		// A replacing goto rewrites SvelteKit's own history entry, so Back can't restore the
		// status. The first afterNavigate runs just before the router has started; one
		// microtask later it is ready to navigate.
		queueMicrotask(() => {
			void goto(`${url.pathname}${url.search}${url.hash}`, {
				replaceState: true,
				keepFocus: true,
				noScroll: true
			});
		});
	});

	// Google OAuth remains the same
	async function handleGoogleSignUp() {
		if (googleLoading || loading) return;

		googleLoading = true;
		error = '';

		const googleClientId = PUBLIC_GOOGLE_CLIENT_ID;
		if (!googleClientId) {
			error = 'Google sign-up is temporarily unavailable';
			googleLoading = false;
			return;
		}

		try {
			await createAcceptanceIntent('google_signup');
			const redirectUri = `${page.url.origin}/auth/google/register-callback`;
			const state = encodeOAuthState(resolveRedirectTarget());

			const params = new URLSearchParams({
				client_id: googleClientId,
				redirect_uri: redirectUri,
				response_type: 'code',
				scope: 'email profile openid',
				access_type: 'offline',
				prompt: 'consent',
				state,
				include_granted_scopes: 'true'
			});

			persistOAuthState(state);
			saveSignupHandle(handle);
			window.location.href = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
		} catch (intentError) {
			error =
				intentError instanceof Error
					? intentError.message
					: 'Could not record policy acceptance';
			googleLoading = false;
		}
	}

	// Validate email on blur for instant feedback
	function validateEmail() {
		emailError = '';
		if (!email.trim()) {
			return;
		}

		const validation = validateEmailClient(email.trim());
		if (!validation.valid) {
			emailError = validation.error || 'Invalid email address';
		}
	}

	// Client-side validation before submission
	function validateForm() {
		error = '';
		emailError = '';

		// Trim inputs
		email = email.trim();
		name = name.trim();

		// Basic validation
		if (!email || !password || !confirmPassword) {
			error = 'Email, password, and confirm password are required';
			return false;
		}

		// Email validation (enhanced security)
		const emailValidation = validateEmailClient(email);
		if (!emailValidation.valid) {
			emailError = emailValidation.error || 'Invalid email address';
			error = emailValidation.error || 'Invalid email address';
			return false;
		}

		// Password match validation
		if (password !== confirmPassword) {
			error = 'Passwords do not match';
			return false;
		}

		return true;
	}

	async function handleRegister() {
		if (loading || googleLoading) return;

		if (!validateForm()) {
			return;
		}

		const emailDomain = getEmailDomain(email);
		let responseStatus: number | null = null;
		let responseCode: string | undefined;

		loading = true;
		error = '';
		success = false;

		try {
			const legalAcceptanceToken = await createAcceptanceIntent('email_signup');
			saveSignupHandle(handle);
			const response = await fetch('/api/auth/register', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					email: email.trim(),
					password,
					name: name || undefined,
					attribution: getFirstTouchAttribution() || undefined,
					// Lets the server tag Try-link signups and route the confirmation email back
					// to the same launch.
					redirect: resolveRedirectTarget() ?? undefined,
					legalAcceptanceToken
				})
			});

			responseStatus = response.status;
			const result = await response.json();
			responseCode = result?.code;

			if (!response.ok) {
				const errorMessage = result?.error || result?.message || 'Registration failed';
				void logAuthClientError(new Error(errorMessage), {
					endpoint: '/api/auth/register',
					method: 'POST',
					operation: 'auth_register',
					metadata: {
						status: responseStatus,
						code: responseCode,
						emailDomain,
						flow: 'password'
					}
				});

				// Handle specific error codes
				if (result?.code === 'ALREADY_EXISTS' || result?.code === 'USER_EXISTS') {
					error = errorMessage;
					showExistingAccountHint = true;
				} else {
					error = errorMessage;
					showExistingAccountHint = false;
				}
				return;
			}

			const requiresEmailConfirmation =
				result?.data?.requiresEmailConfirmation ??
				result?.requiresEmailConfirmation ??
				false;

			// Handle successful registration
			if (requiresEmailConfirmation) {
				// Show success message for email confirmation
				success = true;
				sentTo = email;

				// Clear form
				email = '';
				password = '';
				confirmPassword = '';
				name = '';
			} else {
				const redirectTarget = resolveRedirectTarget();
				const pendingRedirect = redirectTarget
					? null
					: await resolvePendingInviteRedirect();
				const destination = redirectTarget ?? pendingRedirect ?? APP_HOME_PATH;

				// Auto-login successful - navigate to destination
				await goto(destination, {
					invalidateAll: true
				});

				// Show welcome message after navigation
				toastService.success(
					result?.message ||
						'Welcome to BuildOS! Your account has been created successfully.'
				);
			}
		} catch (err: any) {
			console.error('Registration error:', err);
			void logAuthClientError(err, {
				endpoint: '/api/auth/register',
				method: 'POST',
				operation: 'auth_register',
				metadata: {
					status: responseStatus,
					code: responseCode,
					emailDomain,
					flow: 'password'
				}
			});
			error = err.message || 'Registration failed';
		} finally {
			loading = false;
		}
	}

	function handleSubmit(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
		event.preventDefault();
		const fields = new FormData(event.currentTarget);
		email = String(fields.get('email') ?? '');
		name = String(fields.get('name') ?? '');
		password = String(fields.get('password') ?? '');
		confirmPassword = String(fields.get('confirmPassword') ?? '');
		void handleRegister();
	}

	// Real-time password validation feedback
	let passwordStrength = $derived.by(() => {
		if (!password) {
			return null;
		}

		const checks = {
			length: password.length >= 8,
			uppercase: /[A-Z]/.test(password),
			lowercase: /[a-z]/.test(password),
			number: /\d/.test(password)
		};

		const score = Object.values(checks).filter(Boolean).length;
		return { checks, score };
	});

	let passwordsMatch = $derived(!confirmPassword || password === confirmPassword);
</script>

<SEOHead
	title="Create Your BuildOS Account"
	description="Create your BuildOS account and transform rough project input into structured projects with memory. Paid billing is not active, and creating an account does not charge you."
	canonical="https://build-os.com/auth/register"
	keywords="BuildOS sign up, early access, project workspace, project memory, project context app"
	noindex={true}
/>

<AuthShell width="md">
	<div class="text-center">
		<BuildOSLogo class="mx-auto w-12 rounded-lg" />
		<h1 class="mt-5 text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
			Join BuildOS
		</h1>
		{#if data?.inviteLine}
			<p class="mt-2 text-sm font-medium text-foreground sm:text-base">{data.inviteLine}</p>
		{:else}
			<p class="mt-2 text-sm text-muted-foreground sm:text-base">
				{contextLine ?? BRAND_TAGLINE}
			</p>
		{/if}
	</div>

	<!-- Form Section -->
	<div
		class="mt-6 rounded-lg border border-border bg-card p-5 shadow-ink sm:p-6 tx tx-grain tx-weak"
	>
		{#if success}
			<!-- Check your email: the only thing left to do, so nothing else on the card. -->
			<div class="py-2 text-center" role="status" aria-live="polite">
				<div
					class="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent/10 text-accent"
				>
					<Mail class="h-6 w-6" aria-hidden="true" />
				</div>
				<h2 class="mt-4 text-xl font-semibold text-foreground">Check your email</h2>
				<p class="mt-2 text-sm text-muted-foreground sm:text-base">
					We sent a link to <span class="font-medium text-foreground"
						>{sentTo || 'your email'}</span
					>. Open it to {data?.inviteContext
						? `join ${data.inviteContext.projectName}`
						: 'finish creating your account'}.
				</p>
				<p class="mt-3 text-sm text-muted-foreground">
					Not there in a minute? Check spam, or
					<button
						type="button"
						class="font-medium text-accent underline underline-offset-2"
						onclick={() => {
							success = false;
							sentTo = '';
						}}>use a different email</button
					>.
				</p>
			</div>
		{:else}
			{#if claimingHandle}
				<div class="mb-5">
					<FormField
						label="Pick your handle"
						labelFor="signup-handle"
						required={false}
						showOptional={true}
						error={handleError}
						hint="It's how people find you, invite you into their projects, and join yours."
					>
						<TextInput
							id="signup-handle"
							bind:value={handle}
							icon={AtSign}
							autocomplete="nickname"
							autocapitalize="none"
							spellcheck={false}
							enterkeyhint="next"
							disabled={!canSaveHandle || loading || googleLoading || success}
							placeholder="yourname"
							size="lg"
							error={Boolean(handleError)}
							onblur={() => (handleTouched = true)}
						/>
					</FormField>
				</div>
			{/if}

			<!-- Google OAuth Button -->
			<div class="mb-6">
				<button
					type="button"
					onclick={handleGoogleSignUp}
					disabled={googleLoading || loading}
					class="w-full px-6 py-3 text-base flex items-center justify-center rounded-lg border border-border bg-card text-foreground shadow-ink hover:bg-muted transition-colors disabled:opacity-50 disabled:cursor-not-allowed pressable focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
				>
					{#if !googleLoading}
						<svg
							class="w-5 h-5 mr-3"
							viewBox="0 0 24 24"
							aria-hidden="true"
							focusable="false"
						>
							<path
								fill="currentColor"
								d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
							/>
							<path
								fill="currentColor"
								d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
							/>
							<path
								fill="currentColor"
								d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
							/>
							<path
								fill="currentColor"
								d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
							/>
						</svg>
					{/if}
					{googleLoading ? 'Creating account...' : 'Continue with Google'}
				</button>
			</div>

			<!-- Divider -->
			<div class="relative mb-6">
				<div class="absolute inset-0 flex items-center">
					<div class="w-full border-t border-border"></div>
				</div>
				<div class="relative flex justify-center text-sm">
					<span class="px-2 bg-card text-muted-foreground"
						>Or create account with email</span
					>
				</div>
			</div>

			<form id="email-signup" method="POST" onsubmit={handleSubmit} class="space-y-6">
				<!-- Continuing is the acceptance; the line under the buttons says so. -->
				<input type="hidden" name="legalAccepted" value="yes" />
				<input type="hidden" name="termsVersion" value={CURRENT_POLICY_VERSIONS.terms} />
				<input
					type="hidden"
					name="privacyVersion"
					value={CURRENT_POLICY_VERSIONS.privacy}
				/>
				{#if error}
					<div
						class="rounded-lg border border-destructive/50 bg-destructive/10 text-destructive px-4 py-3 tx tx-static tx-weak"
						role="alert"
						aria-live="assertive"
					>
						<span class="sr-only">Error: </span>{error}
						{#if showExistingAccountHint}
							<p class="mt-2 text-sm">
								<a
									href={`/auth/login${redirectQuery}`}
									class="font-semibold underline underline-offset-2 hover:opacity-80 transition-opacity"
								>
									Sign in to your existing account &rarr;
								</a>
							</p>
						{/if}
					</div>
				{/if}

				<div class="space-y-5">
					<FormField
						label="Full name"
						labelFor="name"
						required={false}
						showOptional={true}
					>
						<TextInput
							id="name"
							name="name"
							bind:value={name}
							type="text"
							autocomplete="name"
							enterkeyhint="next"
							disabled={loading || googleLoading}
							placeholder="Enter your full name"
							size="lg"
						/>
					</FormField>

					<FormField label="Email address" labelFor="email" required={true}>
						<TextInput
							id="email"
							name="email"
							bind:value={email}
							type="email"
							autocomplete="email"
							inputmode="email"
							enterkeyhint="next"
							required
							disabled={loading || googleLoading}
							placeholder="Enter your email"
							size="lg"
							onblur={validateEmail}
						/>
						{#if emailError}
							<p class="mt-1 text-sm text-destructive">
								{emailError}
							</p>
						{/if}
					</FormField>

					<FormField label="Password" labelFor="password" required={true}>
						<TextInput
							id="password"
							name="password"
							bind:value={password}
							type="password"
							autocomplete="new-password"
							enterkeyhint="next"
							required
							disabled={loading || googleLoading}
							placeholder="Enter your password"
							size="lg"
						/>

						<!-- Password strength indicator -->
						{#if passwordStrength}
							<div class="mt-2 space-y-1">
								<div class="flex space-x-1">
									{#each Array(4) as _, i (i)}
										<div class="h-1 w-full rounded-full bg-muted">
											<div
												class="h-full rounded-full transition-colors {passwordStrength.score >
												i
													? passwordStrength.score === 4
														? 'bg-accent'
														: passwordStrength.score >= 2
															? 'bg-accent/60'
															: 'bg-destructive'
													: ''}"
											></div>
										</div>
									{/each}
								</div>
								<div class="text-xs text-muted-foreground">
									<span class="block">Password requirements:</span>
									<ul class="mt-1 space-y-0.5">
										<li
											class={passwordStrength.checks.length
												? 'text-accent'
												: ''}
										>
											✓ At least 8 characters
										</li>
										<li
											class={passwordStrength.checks.uppercase
												? 'text-accent'
												: ''}
										>
											✓ One uppercase letter
										</li>
										<li
											class={passwordStrength.checks.lowercase
												? 'text-accent'
												: ''}
										>
											✓ One lowercase letter
										</li>
										<li
											class={passwordStrength.checks.number
												? 'text-accent'
												: ''}
										>
											✓ One number
										</li>
									</ul>
								</div>
							</div>
						{/if}
					</FormField>

					<FormField
						label="Confirm password"
						labelFor="confirmPassword"
						required={true}
						error={confirmPassword && !passwordsMatch ? 'Passwords do not match' : ''}
					>
						<TextInput
							id="confirmPassword"
							name="confirmPassword"
							bind:value={confirmPassword}
							type="password"
							autocomplete="new-password"
							enterkeyhint="done"
							required
							disabled={loading || googleLoading}
							placeholder="Confirm your password"
							size="lg"
							error={Boolean(confirmPassword) && !passwordsMatch}
						/>
					</FormField>
				</div>

				<div>
					<Button
						type="submit"
						disabled={loading || googleLoading}
						{loading}
						fullWidth={true}
						variant="primary"
						size="lg"
						class=""
					>
						{loading ? 'Creating account...' : 'Create account'}
					</Button>
				</div>
			</form>

			<p class="mt-5 text-center text-xs text-muted-foreground">
				By continuing, you agree to the
				<a class="font-medium text-accent underline underline-offset-2" href="/terms"
					>Terms of Use</a
				>
				and acknowledge the
				<a class="font-medium text-accent underline underline-offset-2" href="/privacy"
					>Privacy Policy</a
				>.
			</p>
			<!-- Sign in link -->
			<div class="mt-6 text-center">
				<p class="text-sm text-muted-foreground">
					Already have an account?
					<a
						href={`/auth/login${redirectQuery}`}
						class="font-medium text-accent hover:opacity-80 transition-opacity focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded"
					>
						Sign in here
					</a>
				</p>
			</div>
		{/if}
	</div>
</AuthShell>
