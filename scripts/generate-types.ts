// scripts/generate-types.ts
import { execFileSync } from 'child_process';
import { randomUUID } from 'node:crypto';
import { config } from 'dotenv';
import { existsSync, mkdirSync } from 'fs';
import { readFile, rename, rm, writeFile } from 'fs/promises';
import { dirname } from 'path';
import {
	renderDatabaseTypesFromOpenApi,
	type SupabaseOpenApiDocument
} from './lib/supabase-openapi-types.js';

// Match local app development: .env.local wins over the shared .env file.
config({ path: '.env' });
config({ path: '.env.local', override: true });

const allowStaleTypes =
	process.argv.includes('--allow-stale') || process.env.BUILDOS_ALLOW_STALE_TYPES === '1';
const typesSource = process.env.BUILDOS_SUPABASE_TYPES_SOURCE?.trim() || 'cli';
const requestedCliVersion = process.env.BUILDOS_SUPABASE_CLI_VERSION?.trim();

if (typesSource !== 'rest' && typesSource !== 'cli') {
	console.error('❌ BUILDOS_SUPABASE_TYPES_SOURCE must be either "rest" or "cli".');
	process.exit(1);
}

if (requestedCliVersion && !/^\d+\.\d+\.\d+$/.test(requestedCliVersion)) {
	console.error(
		'❌ BUILDOS_SUPABASE_CLI_VERSION must be an exact semantic version such as 2.90.0.'
	);
	process.exit(1);
}

const projectId = process.env.PUBLIC_SUPABASE_PROJECT_ID?.trim();
const supabaseUrl = process.env.PUBLIC_SUPABASE_URL?.trim();
const serviceKey = process.env.PRIVATE_SUPABASE_SERVICE_KEY?.trim();
const sharedTypesOutputPath = './packages/shared-types/src/database.types.ts';
// PostgREST does not publish SQL return schemas for these JSON-body RPCs. Keep
// these audited overrides aligned with the Cycle service-role wrappers and
// implementations in the 20260826 Cycle migrations.
const auditedRpcReturnTypes = {
	complete_cycle_run: 'boolean',
	complete_cycle_run_impl: 'boolean',
	fail_cycle_run: 'boolean',
	fail_cycle_run_impl: 'boolean'
} as const;

function hasExistingTypes(): boolean {
	return existsSync(sharedTypesOutputPath);
}

async function writeTypesIfChanged(content: string, previous: string): Promise<void> {
	if (content === previous) return;
	const temporaryPath = `${sharedTypesOutputPath}.${randomUUID()}.tmp`;
	try {
		await writeFile(temporaryPath, content);
		await rename(temporaryPath, sharedTypesOutputPath);
	} finally {
		await rm(temporaryPath, { force: true });
	}
}

function hasLocalSupabaseCli(): boolean {
	try {
		execFileSync('supabase', ['--version'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
}

function getTimeoutMs(): number {
	const rawTimeout = Number(process.env.BUILDOS_TYPES_TIMEOUT_MS ?? 30_000);
	return Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 30_000;
}

function keepStaleOrExit(message: string): never {
	if (allowStaleTypes && hasExistingTypes()) {
		console.warn(`⚠️  ${message}; keeping existing database.types.ts (stale types allowed).`);
		process.exit(0);
	}

	console.error(`❌ ${message}.`);
	process.exit(1);
}

function commandErrorOutput(error: unknown, key: 'stderr' | 'stdout'): string {
	if (typeof error !== 'object' || error === null || !(key in error)) return '';
	const value = Reflect.get(error, key);
	if (typeof value === 'string') return value;
	return Buffer.isBuffer(value) ? value.toString() : '';
}

async function generateFromRest(): Promise<void> {
	const existingTypes = hasExistingTypes() ? await readFile(sharedTypesOutputPath, 'utf8') : '';
	if (/^\s*libri:\s*\{/m.test(existingTypes)) {
		keepStaleOrExit(
			'REST type generation only refreshes the public schema and would erase Libri types; use BUILDOS_SUPABASE_TYPES_SOURCE=cli'
		);
	}
	if (!supabaseUrl || !serviceKey) {
		keepStaleOrExit(
			'PUBLIC_SUPABASE_URL and PRIVATE_SUPABASE_SERVICE_KEY are required for type generation'
		);
	}

	let schemaUrl: URL;
	try {
		schemaUrl = new URL('/rest/v1/', supabaseUrl);
	} catch {
		keepStaleOrExit('PUBLIC_SUPABASE_URL is not a valid URL');
	}

	const response = await fetch(schemaUrl, {
		headers: {
			Accept: 'application/openapi+json',
			Authorization: `Bearer ${serviceKey}`,
			apikey: serviceKey
		},
		signal: AbortSignal.timeout(getTimeoutMs())
	});
	if (!response.ok) {
		throw new Error(`Supabase REST schema request failed with HTTP ${response.status}.`);
	}

	const document = (await response.json()) as SupabaseOpenApiDocument;
	const rendered = renderDatabaseTypesFromOpenApi(document, existingTypes, existingTypes, {
		functionReturnTypes: auditedRpcReturnTypes
	});
	await writeTypesIfChanged(rendered.content, existingTypes);

	console.log(
		`✅ Generated ${rendered.tableCount} tables and ${rendered.viewCount} views from the local Supabase URL/service key.`
	);
	if (rendered.addedFunctions.length > 0) {
		console.warn(
			`⚠️  Added ${rendered.addedFunctions.length} RPC type(s) with Json returns because PostgREST does not expose SQL return signatures: ${rendered.addedFunctions.join(', ')}`
		);
	}
}

async function generateFromCli(): Promise<void> {
	if (!projectId) {
		keepStaleOrExit('PUBLIC_SUPABASE_PROJECT_ID is required for CLI type generation');
	}
	if (!process.env.SUPABASE_ACCESS_TOKEN?.trim()) {
		keepStaleOrExit(
			'SUPABASE_ACCESS_TOKEN is missing. Create a personal access token at https://supabase.com/dashboard/account/tokens with Database read-only access to this project, then set SUPABASE_ACCESS_TOKEN in the repo-root .env.local or your shell'
		);
	}

	// A pinned version bypasses the globally installed CLI. This keeps type
	// generation reproducible and provides an escape hatch for CLI regressions.
	const hasLocalCli = !requestedCliVersion && hasLocalSupabaseCli();
	if (!requestedCliVersion && !hasLocalCli && allowStaleTypes && hasExistingTypes()) {
		keepStaleOrExit('Supabase CLI not found');
	}

	const command = hasLocalCli ? 'supabase' : 'pnpm';
	const commandArgs = hasLocalCli
		? []
		: ['dlx', requestedCliVersion ? `supabase@${requestedCliVersion}` : 'supabase'];
	commandArgs.push(
		'gen',
		'types',
		'--lang',
		'typescript',
		'--project-id',
		projectId,
		'--schema',
		'public,libri'
	);

	const output = execFileSync(command, commandArgs, {
		encoding: 'utf8',
		maxBuffer: 16 * 1024 * 1024,
		timeout: getTimeoutMs()
	});
	if (
		!/^export type Database = \{/m.test(output) ||
		!/^\s*public:\s*\{\s*Tables:/m.test(output) ||
		!/^\s*libri:\s*\{\s*Tables:/m.test(output)
	) {
		throw new Error('CLI output is missing the expected public or libri database types.');
	}
	const previous = hasExistingTypes() ? await readFile(sharedTypesOutputPath, 'utf8') : '';
	await writeTypesIfChanged(output, previous);
}

(async () => {
	try {
		// Ensure the directories exist
		const sharedTypesOutputDir = dirname(sharedTypesOutputPath);

		if (!existsSync(sharedTypesOutputDir)) {
			mkdirSync(sharedTypesOutputDir, { recursive: true });
		}

		console.log('🔄 Generating Supabase types...');
		console.log(`📁 Output: ${sharedTypesOutputPath}`);
		console.log(
			`🔐 Source: ${typesSource === 'rest' ? 'local URL + service key' : 'Supabase CLI'}`
		);

		if (typesSource === 'rest') await generateFromRest();
		else await generateFromCli();

		console.log('✅ Types generated successfully to:');
		console.log(`   - ${sharedTypesOutputPath}`);
	} catch (error: unknown) {
		const stdout = commandErrorOutput(error, 'stdout');
		const stderr = commandErrorOutput(error, 'stderr');
		const message = error instanceof Error ? error.message : 'Unknown error';
		const details = [stderr, stdout, message].filter(Boolean).join('\n');

		if (allowStaleTypes && hasExistingTypes()) {
			console.warn(
				'⚠️  Failed to regenerate Supabase types; keeping existing database.types.ts (stale types allowed).'
			);
			console.warn(details);
			process.exit(0);
		}

		console.error('❌ Failed to generate types.');
		if (
			/registry\\.npmjs\\.org|\\bENOTFOUND\\b|\\bETIMEDOUT\\b|\\bECONNRESET\\b|\\bEAI_AGAIN\\b/i.test(
				details
			)
		) {
			console.error(
				'Looks like a network/npm issue fetching or running the Supabase CLI. If you have `supabase` installed (e.g. via Homebrew), try re-running; otherwise install it or ensure npm registry access.'
			);
		} else if (/project-id|project id|not found|invalid/i.test(details)) {
			console.error(
				'Make sure your Supabase project ID is correct and you have access to it.'
			);
		}
		console.error(details);
		process.exit(1);
	}
})();
