// apps/mobile/src/lib/password-fetch.ts
/** Keep refreshes, OAuth, and local HTTP development on the device's HTTPS Supabase connection. */
export function passwordAwareFetch(supabaseUrl: string, apiBaseUrl: string): typeof fetch {
	const passwordUrl = new URL('/auth/v1/token?grant_type=password', supabaseUrl).href;
	return (input, init) => {
		if (
			apiBaseUrl.startsWith('https://') &&
			init?.method === 'POST' &&
			String(input) === passwordUrl
		) {
			return fetch(`${apiBaseUrl}/api/auth/mobile-password`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				credentials: 'omit',
				redirect: 'error',
				body: init.body,
				signal: init.signal
			});
		}
		return fetch(input, init);
	};
}
