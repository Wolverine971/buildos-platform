// apps/web/scripts/connect-screens/status.mjs
//
// Which walkthrough screenshots are old or missing.
//   node apps/web/scripts/connect-screens/status.mjs [--days 35]
// Lists every screenshot key used in connect-guides.ts with the day it was last checked.
// Exits 1 when any is older than --days (default 35) or missing, so a reminder can run it.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(
	dirname(fileURLToPath(import.meta.url)),
	'../../src/lib/components/agent-setup/connect'
);
const args = process.argv.slice(2);
const maxDays = Number(args.includes('--days') ? args[args.indexOf('--days') + 1] : 35);
const manifest = JSON.parse(readFileSync(join(dir, 'connect-screens.json'), 'utf8'));
// The keys are quoted literals in a fixed `shot: '…'` field, so a pattern match is exact here.
const keys = [
	...new Set(
		[
			...readFileSync(join(dir, 'connect-guides.ts'), 'utf8').matchAll(
				/shot: '([a-z0-9-]+)'/g
			)
		].map((m) => m[1])
	)
].sort();

const today = new Date();
today.setHours(0, 0, 0, 0);
let needsWork = 0;
for (const key of keys) {
	const shot = manifest[key];
	if (!shot) {
		needsWork++;
		console.log(`${key.padEnd(24)} missing (shows the drawing)`);
		continue;
	}
	const [y, m, d] = shot.capturedAt.split('-').map(Number);
	const age = Math.round((today - new Date(y, m - 1, d)) / 86_400_000);
	const stale = age > maxDays;
	if (stale) needsWork++;
	console.log(
		`${key.padEnd(24)} checked ${shot.capturedAt} (${age} days)${stale ? '  STALE' : ''}  ${shot.page}`
	);
}
for (const key of Object.keys(manifest).filter((k) => !keys.includes(k)))
	console.log(`${key.padEnd(24)} unused: remove with add-shot.mjs --remove ${key}`);
console.log(
	needsWork ? `\n${needsWork} to refresh. See README.md beside this script.` : '\nAll current.'
);
process.exit(needsWork ? 1 : 0);
