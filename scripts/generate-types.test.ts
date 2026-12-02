// scripts/generate-types.test.ts
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import test from 'node:test';

test('type refresh requires both schemas and preserves the previous file on failure', (t) => {
	const cwd = mkdtempSync(join(tmpdir(), 'buildos-gen-types-'));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const dir = join(cwd, 'packages/shared-types/src');
	mkdirSync(dir, { recursive: true });
	const types = join(dir, 'database.types.ts');
	writeFileSync(types, 'previous types');
	const generate = (args: string[], token = '') =>
		spawnSync(
			process.execPath,
			['--import', require.resolve('tsx'), resolve('scripts/generate-types.ts'), ...args],
			{
				cwd,
				env: {
					PATH: cwd + delimiter + process.env.PATH,
					PUBLIC_SUPABASE_PROJECT_ID: 'fixture',
					SUPABASE_ACCESS_TOKEN: token
				},
				encoding: 'utf8'
			}
		);

	assert.equal(generate([]).status, 1);
	const offline = generate(['--allow-stale']);
	assert.equal(offline.status, 0);
	assert.match(offline.stderr, /keeping existing database.types.ts/);

	writeFileSync(
		join(cwd, 'supabase'),
		`#!${process.execPath}
const fs = require('node:fs');
if (process.argv[2] === '--version') process.exit(0);
if (process.argv.slice(2).join(' ') !== 'gen types --lang typescript --project-id fixture --schema public,libri') process.exit(2);
process.stdout.write(fs.readFileSync('cli-output'));
`,
		{ mode: 0o755 }
	);
	const output = join(cwd, 'cli-output');
	writeFileSync(output, 'export type Database = {\n  public: { Tables: {} }\n}');
	assert.equal(generate([], 'fixture').status, 1);
	assert.equal(readFileSync(types, 'utf8'), 'previous types');

	// The real generated file is already close to execFileSync's default 1 MiB limit.
	const fresh = `export type Database = {\n  public: { Tables: {} }\n  libri: { Tables: {} }\n}\n//${'x'.repeat(1024 * 1024)}\n`;
	writeFileSync(output, fresh);
	const refreshed = generate([], 'fixture');
	assert.equal(refreshed.status, 0, refreshed.stderr);
	assert.equal(readFileSync(types, 'utf8'), fresh);
});
