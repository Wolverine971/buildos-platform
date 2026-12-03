// apps/web/scripts/knowledge-explore-try.ts
//
// Try the explorer's answer (tasker 174, follow-on 2) on one real thing: put it in the middle
// and print what the page would be given, through the same code the page uses (loadExplore).
//
// FREE and READ-ONLY. It only reads: plain selects, plus the two read-only organization tree
// functions. Nothing is written, no job is queued and no model is called.
//
//   cd apps/web
//   pnpm exec tsx scripts/knowledge-explore-try.ts --e <entry uuid> [--user <uuid>]
//   pnpm exec tsx scripts/knowledge-explore-try.ts --project <uuid> --user <uuid>
//   pnpm exec tsx scripts/knowledge-explore-try.ts --task <uuid> --user <uuid>
//   pnpm exec tsx scripts/knowledge-explore-try.ts --doc <uuid> --user <uuid>
//   --show <n>   how many items to print per group (default 5)
//   --json       print the whole answer as JSON instead
//
// Whose data: it reads apps/web/.env and uses the service key, which skips row security, so it
// must be told whose view to compute. For a saved entry that is the entry's owner unless
// --user says otherwise; for a project, task or document --user is required. loadExplore
// filters every saved entry and every "named in" link by that owner itself, so the entries and
// counts printed are what that person would see signed in. Tasks, documents and projects are
// the one difference: with the service key nothing hides them, so
//   - around a saved entry, only records that person's own links name are read, and
//   - a project, task or document given by id is accepted as it is, even one that person
//     could not open in the app. Use ids that belong to the owner you pass.
// It prints names from a real account to this terminal and nowhere else.

import { createClient } from '@supabase/supabase-js';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadExplore } from '../src/lib/server/knowledge/explore.server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PARAMS = ['e', 'project', 'task', 'doc'] as const;
const USAGE = [
	'Usage (from apps/web):',
	'  pnpm exec tsx scripts/knowledge-explore-try.ts --e <entry uuid> [--user <uuid>]',
	'  pnpm exec tsx scripts/knowledge-explore-try.ts --project|--task|--doc <uuid> --user <uuid>',
	'  [--show <n>] [--json]'
].join('\n');

const arg = (name: string) => {
	const index = process.argv.indexOf(name);
	return index > 0 ? process.argv[index + 1] : undefined;
};

/** apps/web/.env as a plain object, read the way scripts/lib/test-accounts.mjs reads it. */
function readWebEnv(): Record<string, string> {
	let dir = process.cwd();
	while (!existsSync(join(dir, 'pnpm-workspace.yaml')) && dirname(dir) !== dir)
		dir = dirname(dir);
	const file = join(dir, 'apps/web/.env');
	if (!existsSync(file)) throw new Error(`No env file at ${file}`);
	return Object.fromEntries(
		readFileSync(file, 'utf8')
			.split('\n')
			.filter((line) => /^[A-Z0-9_]+=/.test(line))
			.map((line) => {
				const i = line.indexOf('=');
				return [line.slice(0, i), line.slice(i + 1).replace(/^["']|["']$/g, '')];
			})
	);
}

async function main() {
	if (process.argv.includes('--help') || process.argv.includes('-h')) {
		console.log(USAGE);
		return;
	}
	const given = PARAMS.filter((param) => arg(`--${param}`) !== undefined);
	const param = given[0];
	const id = param ? (arg(`--${param}`) ?? '') : '';
	if (given.length !== 1 || !param || !UUID.test(id))
		throw new Error(`Pass exactly one of --e, --project, --task, --doc with a uuid.\n${USAGE}`);
	const show = Math.max(1, Number(arg('--show') ?? 5) || 5);

	const env = readWebEnv();
	if (!env.PUBLIC_SUPABASE_URL || !env.PRIVATE_SUPABASE_SERVICE_KEY)
		throw new Error('apps/web/.env needs PUBLIC_SUPABASE_URL and PRIVATE_SUPABASE_SERVICE_KEY');
	const client = createClient(env.PUBLIC_SUPABASE_URL, env.PRIVATE_SUPABASE_SERVICE_KEY, {
		auth: { persistSession: false }
	});

	// Count the reads, to see that a busy entry stays within a handful of round trips.
	let reads = 0;
	const db = {
		from: (relation: string) => (reads++, client.from(relation)),
		rpc: (fn: string, args?: Record<string, unknown>) => (reads++, client.rpc(fn, args))
	};

	let userId = arg('--user');
	if (!userId && param === 'e') {
		const { data, error } = await client
			.from('knowledge_entities')
			.select('owner_user_id')
			.eq('id', id)
			.maybeSingle();
		if (error) throw new Error(`Could not read the entry: ${error.message}`);
		userId = (data as { owner_user_id: string | null } | null)?.owner_user_id ?? undefined;
		if (!userId)
			throw new Error(
				data
					? 'That entry is public and has no owner: pass --user <uuid> to say whose view.'
					: 'No entry with that id.'
			);
	}
	if (!userId || !UUID.test(userId)) throw new Error(`Pass --user <uuid>.\n${USAGE}`);

	const started = performance.now();
	const answer = await loadExplore({ db, userId, target: { param, id } });
	const ms = Math.round(performance.now() - started);
	if (!answer) {
		console.log(
			`Nothing: it does not exist, or it is not that person's to see (${reads} reads, ${ms} ms).`
		);
		return;
	}
	if (process.argv.includes('--json')) {
		console.log(JSON.stringify(answer, null, 2));
		return;
	}

	const { center, groups, totals, notes } = answer;
	console.log(
		`\n${center.name}  [${center.kind_label}${center.is_self ? ', your own entry' : ''}${center.done ? ', done' : ''}]`
	);
	console.log(`${center.open_label}: ${center.href ?? '(nowhere to open)'}`);
	console.log(`${reads} reads, ${ms} ms, viewed as ${userId}\n`);
	for (const side of ['left', 'right'] as const) {
		const onSide = groups.filter((group) => group.side === side);
		console.log(`${side.toUpperCase()} (${onSide.length} groups)`);
		for (const group of onSide) {
			console.log(
				`  ${group.label}: ${group.total}${group.total > group.items.length ? ` (${group.items.length} sent)` : ''}${group.head ? '  [opens the project]' : ''}`
			);
			for (const item of group.items.slice(0, show))
				console.log(
					`    ${item.done ? '(done) ' : ''}${item.name}  <${item.kind}>${item.note ? `  ${item.note}` : ''}${item.count ? `  x${item.count}` : ''}`
				);
			if (group.items.length > show) console.log(`    ... ${group.total - show} more`);
		}
		console.log('');
	}
	console.log(
		`Totals: ${
			Object.entries(totals)
				.map(([kind, count]) => `${kind} ${count}`)
				.join(', ') || 'nothing tied to it'
		}`
	);
	console.log(
		notes.length ? `Notes:\n${notes.map((line) => `  ${line}`).join('\n')}` : 'Notes: none'
	);
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
});
