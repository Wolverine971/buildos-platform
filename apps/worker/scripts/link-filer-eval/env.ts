// apps/worker/scripts/link-filer-eval/env.ts
// Shared setup for the link filer eval: env file reading, read-only database client, output dir.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const REPO = resolve(__dirname, '../../../..');
export const OUT_DIR = resolve(REPO, 'docs/research/jev-link-filer-2026-12/out');

function readEnvFile(path: string): Record<string, string> {
	if (!existsSync(path)) return {};
	const out: Record<string, string> = {};
	for (const line of readFileSync(path, 'utf8').split('\n')) {
		const match = /^(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line.trim());
		if (match) out[match[1]!] = match[2]!.replace(/^["']|["']$/g, '');
	}
	return out;
}

export function env(name: string): string {
	const files = ['apps/worker/.env', 'apps/web/.env', '.env.local', '.env'].map((file) =>
		readEnvFile(resolve(REPO, file))
	);
	const value = process.env[name] ?? files.map((file) => file[name]).find(Boolean);
	if (!value) throw new Error(`Missing ${name} in env or apps/{worker,web}/.env`);
	return value;
}

/** Service client used for SELECTs only. The eval never writes to the database. */
export function readOnlyDb(): SupabaseClient {
	const url = process.env.PUBLIC_SUPABASE_URL ?? env('PUBLIC_SUPABASE_URL');
	const key = process.env.PRIVATE_SUPABASE_SERVICE_KEY ?? env('PRIVATE_SUPABASE_SERVICE_KEY');
	return createClient(url, key, { auth: { persistSession: false } });
}

export function ensureOutDir(): string {
	mkdirSync(OUT_DIR, { recursive: true });
	return OUT_DIR;
}

export function arg(name: string, fallback: string): string {
	const index = process.argv.indexOf(`--${name}`);
	return index > 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

export const flag = (name: string) => process.argv.includes(`--${name}`);
