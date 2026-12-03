// apps/web/src/routes/api/auth/mobile-password/+server.ts
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { PUBLIC_SUPABASE_ANON_KEY, PUBLIC_SUPABASE_URL } from '$env/static/public';
import { recordInvalidPassword } from '$lib/server/password-failures';
import type { RequestHandler } from './$types';

// The native Auth SDK owns the session and its keychain storage. Only its initial
// password exchange passes through BuildOS so the server can observe the actual result.
const credentialsSchema = z.object({ email: z.string().max(320), password: z.string().min(1) });
const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };

export const POST: RequestHandler = async ({ request }) => {
	const credentials = credentialsSchema.safeParse(await request.json().catch(() => null));
	if (!credentials.success)
		return json({ message: 'Invalid credentials format' }, { status: 400, headers });
	const { email, password } = credentials.data;
	const upstream = await globalThis.fetch(
		new URL('/auth/v1/token?grant_type=password', PUBLIC_SUPABASE_URL),
		{
			method: 'POST',
			redirect: 'error',
			headers: {
				apikey: PUBLIC_SUPABASE_ANON_KEY,
				'Content-Type': 'application/json',
				'X-Supabase-Api-Version': '2024-01-01'
			},
			body: JSON.stringify({ email, password })
		}
	);
	if (upstream.status === 400 || upstream.status === 401) {
		const result = await upstream
			.clone()
			.json()
			.catch(() => null);
		await recordInvalidPassword(email, { code: result?.code ?? result?.error_code });
	}
	const responseHeaders = new Headers(headers);
	for (const key of ['x-supabase-api-version', 'retry-after']) {
		const value = upstream.headers.get(key);
		if (value) responseHeaders.set(key, value);
	}
	return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
};
