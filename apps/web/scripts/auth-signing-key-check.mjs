// apps/web/scripts/auth-signing-key-check.mjs
//
// Which key signs BuildOS login tokens, and does checking one need a network trip? Free: one
// test-account sign-in, no data written beyond the sign-in helper's usual upserts.
//
//   node apps/web/scripts/auth-signing-key-check.mjs [--base https://build-os.com]
//
// Before the Supabase signing-key rotation: alg HS256, and every check calls Supabase Auth
// (tens of ms each). After it: alg ES256, and checks after the first are local (~1 ms).
// See docs/operations/SUPABASE_SIGNING_KEY_ROTATION_TASKER_2026-12-03.md.

import { createClient } from '@supabase/supabase-js';
import { createAdmin, readWebEnv, signInTestAccount } from './lib/test-accounts.mjs';

const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'https://build-os.com';
const env = readWebEnv();
const url = env.PUBLIC_SUPABASE_URL.trim();
const anonKey = env.PUBLIC_SUPABASE_ANON_KEY.trim();

const owner = await signInTestAccount({ which: 'main', base, env, admin: createAdmin(env) });

// The session cookie holds the access token (possibly split into .0/.1 chunks, base64- prefixed).
let raw = decodeURIComponent(
	owner.cookie
		.split('; ')
		.filter((pair) => pair.includes('-auth-token'))
		.sort()
		.map((pair) => pair.slice(pair.indexOf('=') + 1))
		.join('')
);
if (raw.startsWith('base64-')) raw = Buffer.from(raw.slice(7), 'base64url').toString();
const accessToken = JSON.parse(raw).access_token;
const header = JSON.parse(Buffer.from(accessToken.split('.')[0], 'base64url').toString());

const jwks = await fetch(`${url}/auth/v1/.well-known/jwks.json`).then((r) => r.json());

const auth = createClient(url, anonKey, { auth: { persistSession: false } }).auth;
const timings = [];
for (let i = 0; i < 4; i++) {
	const t0 = performance.now();
	const { error } = await auth.getClaims(accessToken);
	if (error) throw new Error(`getClaims failed: ${error.message}`);
	timings.push(Math.round(performance.now() - t0));
}

const local = header.alg !== 'HS256' && Math.max(...timings.slice(1)) < 15;
console.log(`token signed with: ${header.alg} (key id ${header.kid})`);
console.log(
	`published public keys: ${jwks.keys.map((k) => `${k.alg} ${k.kid}`).join(', ') || 'none'}`
);
console.log(`sign-in check times (ms): ${timings.join(', ')}  [first one may fetch the keys]`);
console.log(
	local
		? 'RESULT: checks are local. The rotation is in effect.'
		: 'RESULT: checks still call Supabase Auth. Tokens use the old shared-secret key.'
);
