// apps/web/scripts/lib/test-accounts.mjs
//
// Sign-in for the standing test accounts, for scripts that drive a running web server as a
// real signed-in person. The rule and the full list live in docs/testing/TEST_ACCOUNTS.md.
//
//   main    the one test account. Everything that needs "a signed-in user" uses it:
//           AGENTIC_TEST_USER_EMAIL / AGENTIC_TEST_USER_PASSWORD in apps/web/.env.
//   second  only for checks that need two people (sharing, invites, permissions):
//           TEST_SECOND_USER_EMAIL / TEST_SECOND_USER_PASSWORD. Created on first use.
//
// Both addresses must end in @example.com, a reserved domain that can never receive mail. That
// keeps a script from ever signing in as a real person, and it is how the app tells a test
// account apart (isTestAccountEmail in failed-jobs.ts, the production battery's account check).

import { createClient } from '@supabase/supabase-js';
import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENV_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.env');
const TEST_DOMAIN = '@example.com';

export const TEST_ACCOUNTS = {
	main: {
		name: 'BuildOS Test',
		emailKey: 'AGENTIC_TEST_USER_EMAIL',
		passwordKey: 'AGENTIC_TEST_USER_PASSWORD'
	},
	second: {
		name: 'BuildOS Test 2',
		emailKey: 'TEST_SECOND_USER_EMAIL',
		passwordKey: 'TEST_SECOND_USER_PASSWORD',
		defaultEmail: 'buildos-test-2@example.com'
	}
};

/** apps/web/.env as a plain object (the scripts run outside Vite, so nothing loads it for them). */
export function readWebEnv() {
	return Object.fromEntries(
		readFileSync(ENV_PATH, 'utf8')
			.split('\n')
			.filter((line) => /^[A-Z0-9_]+=/.test(line))
			.map((line) => {
				const i = line.indexOf('=');
				return [line.slice(0, i), line.slice(i + 1).replace(/^["']|["']$/g, '')];
			})
	);
}

export function createAdmin(env) {
	return createClient(env.PUBLIC_SUPABASE_URL, env.PRIVATE_SUPABASE_SERVICE_KEY, {
		auth: { persistSession: false }
	});
}

function credentials(env, which) {
	const account = TEST_ACCOUNTS[which];
	if (!account) throw new Error(`Unknown test account "${which}" (use "main" or "second")`);
	const email = (env[account.emailKey] ?? account.defaultEmail ?? '').trim().toLowerCase();
	if (!email)
		throw new Error(
			`${account.emailKey} is not set in apps/web/.env. See docs/testing/TEST_ACCOUNTS.md.`
		);
	if (!email.endsWith(TEST_DOMAIN))
		throw new Error(
			`${account.emailKey} must end in ${TEST_DOMAIN}; scripts never sign in as a real person.`
		);
	return { account, email, password: env[account.passwordKey] };
}

/**
 * Sign in as a test account through the app's own login, and make sure the rows the app needs
 * exist (profile row, ontology actor). Returns ids, the session cookie, and a JSON `call`.
 */
export async function signInTestAccount({ which = 'main', base, env, admin }) {
	const { account, email, password: saved } = credentials(env, which);
	let password = saved;
	if (!password) {
		if (which === 'main')
			throw new Error(
				`${account.passwordKey} is not set in apps/web/.env. See docs/testing/TEST_ACCOUNTS.md.`
			);
		// First use of the second account on this machine: create it and keep its login.
		password = randomBytes(18).toString('base64url');
		const { error } = await admin.auth.admin.createUser({
			email,
			password,
			email_confirm: true
		});
		if (error)
			throw new Error(
				/already/i.test(error.message)
					? `${email} already exists but ${account.passwordKey} is not in apps/web/.env. Copy it from the machine that created the account.`
					: `create ${which} test account: ${error.message}`
			);
		appendFileSync(
			ENV_PATH,
			`\n# Second test account, two-person checks only (docs/testing/TEST_ACCOUNTS.md)\n${account.emailKey}=${email}\n${account.passwordKey}=${password}\n`
		);
	}

	const login = await fetch(`${base}/api/auth/login`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ email, password })
	});
	const body = await login.json().catch(() => null);
	const userId = body?.data?.user?.id;
	if (!login.ok || !userId)
		throw new Error(`login as the ${which} test account failed (${login.status})`);
	const cookie = login.headers
		.getSetCookie()
		.map((c) => c.split(';')[0])
		.join('; ');

	const { error: profileError } = await admin
		.from('users')
		.upsert({ id: userId, email, name: account.name }, { onConflict: 'id' });
	if (profileError) throw new Error(`${which} test account profile: ${profileError.message}`);
	let { data: actor } = await admin
		.from('onto_actors')
		.select('id')
		.eq('user_id', userId)
		.maybeSingle();
	if (!actor) {
		({ data: actor } = await admin
			.from('onto_actors')
			.insert({ user_id: userId, kind: 'human', name: account.name })
			.select('id')
			.single());
	}
	// example.com cannot receive mail. Listing the address as undeliverable makes the app skip
	// its own notification emails to it instead of sending one that bounces.
	await admin.from('email_suppressions').upsert(
		{
			email,
			scope: 'all',
			reason: 'hard_bounce',
			source: 'admin',
			metadata: { note: 'test account' }
		},
		{ onConflict: 'email', ignoreDuplicates: true }
	);

	const call = async (method, path, payload) => {
		const response = await fetch(`${base}${path}`, {
			method,
			headers: { cookie, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
			body: payload ? JSON.stringify(payload) : undefined
		});
		const json = await response.json().catch(() => null);
		return { status: response.status, data: json?.data, error: json?.error };
	};
	return { userId, actorId: actor.id, name: account.name, email, cookie, call };
}

/**
 * Inserting tasks queues background work for them (reading names out of a task is a paid model
 * call). A throwaway fixture does not need it, so drop what the seed queued for this account
 * before a worker picks it up (jobs wait about 15 s).
 *
 * Agent runs are left alone: other sessions test on this same account, and a scheduled job's
 * run waits as a pending job for up to 5 minutes. Deleting it strands that run (2026-12-04:
 * a live job test sat "queued" for 20 minutes). A fixture here never starts an agent run.
 */
export async function dropQueuedJobs(admin, userId, since) {
	const { error } = await admin
		.from('queue_jobs')
		.delete()
		.eq('user_id', userId)
		.eq('status', 'pending')
		.neq('job_type', 'agent_run')
		.gte('created_at', since);
	if (error) console.log(`could not drop the fixture's queued jobs: ${error.message}`);
}
