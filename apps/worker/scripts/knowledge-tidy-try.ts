// apps/worker/scripts/knowledge-tidy-try.ts
//
// Try "Tidy up around one entry" (tasker 174) on one real organization, through the same code
// and the same model service the app uses (proposeTidy in @buildos/shared-agent-ops/knowledge,
// the `fast` profile). It answers: can BuildOS's own models work out which saved organizations
// are the same thing, part of it, junk, or unrelated?
//
// READ-ONLY on the graph: nothing is merged, filed, renamed or hidden. Prompts and answers go
// to a local folder (gitignored) and a step whose answer is saved there is never paid for twice.
//
//   cd apps/worker
//   pnpm exec tsx scripts/knowledge-tidy-try.ts --entity <uuid>          free dry run
//   pnpm exec tsx scripts/knowledge-tidy-try.ts --entity <uuid> --run    PAID: 2 or 3 calls
//   ... --replay                                                        free: saved answers only
//   --out <dir>           where prompts and answers are saved (default tmp/knowledge-tidy/<id>)
//   --truth <file.json>   score against a hand-sorted list: { "<name>": ["same" | "part" | "hide"
//                         | "unsure" | "alone", ...accepted answers] }; names not listed must be
//                         "alone", "unsure" or "hide"
//
// PAID means paid: every run with --run needs the owner's explicit OK first (AGENTS.md). It
// sends the owner's organization names, and one line from their records per candidate, to the
// model provider. Measured 2026-12-02: about $0.002 a run.
//
// History: the first version of this script carried its own copy of the prompts and ran the
// two paid tests recorded in tasker 174 (four families, no wrong merge). The prompts now live
// in tidy.ts; the sort prompt there is the measured one without the two lines that asked the
// sort for names, which the tests showed it does badly (names are their own read now).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
	buildTidyGraph,
	castTidyNet,
	proposeTidy,
	readTidyGraphRows,
	readTidyRecordInfo,
	tidyGatherPrompt,
	type TidyProposal,
	type TidyStep
} from '@buildos/shared-agent-ops/knowledge';

const REPO = (() => {
	let dir = process.cwd();
	while (!existsSync(join(dir, 'pnpm-workspace.yaml')) && dirname(dir) !== dir)
		dir = dirname(dir);
	return dir;
})();
const envFile = join(REPO, 'apps/worker/.env');
if (!process.env.PRIVATE_SUPABASE_SERVICE_KEY && existsSync(envFile)) process.loadEnvFile(envFile);

const arg = (name: string) => {
	const index = process.argv.indexOf(name);
	return index > 0 ? process.argv[index + 1] : undefined;
};

/** One reserved attempt each: a capped call never retries or falls back to another model. */
const CAPS: Record<TidyStep, number> = { gather: 0.01, sort: 0.01, names: 0.005 };
type Answer = 'same' | 'part' | 'hide' | 'unsure' | 'alone';

async function main() {
	const entityId = arg('--entity');
	if (!entityId) throw new Error('Pass --entity <uuid>');
	// --replay: build the proposal from answers already saved in --out. Free: it refuses to call
	// the model for a missing answer instead of paying for it.
	const replay = process.argv.includes('--replay');
	const run = replay || process.argv.includes('--run');
	const outDir = arg('--out') ?? join(REPO, 'tmp/knowledge-tidy', entityId.slice(0, 8));
	mkdirSync(outDir, { recursive: true });
	const file = (name: string) => join(outDir, name);

	const { supabase } = await import('../src/lib/supabase');
	const db = supabase as any;
	const { data: seed, error } = await db
		.from('knowledge_entities')
		.select('id, name, kind, owner_user_id')
		.eq('id', entityId)
		.maybeSingle();
	if (error || !seed) throw new Error('No entry with that id');
	if (seed.kind !== 'org') throw new Error('This try-out only handles organizations');
	const owner = seed.owner_user_id as string;

	const graph = buildTidyGraph(await readTidyGraphRows(db, owner));
	const free = new Map<string, string[]>();
	castTidyNet(graph, entityId, entityId, free);
	const gather = tidyGatherPrompt(graph, entityId);
	console.log(
		`\n${seed.name}: ${graph.orgs.length} organizations on file, free net ${free.size}.`
	);
	console.log(
		`Read 1 is about ${Math.ceil((gather.system.length + gather.user.length) / 3.6)} tokens in.`
	);
	// The same free read the app does: titles of the tasks and documents a bare-word entry came from.
	const describe = (keys: string[]) => readTidyRecordInfo(db, keys);
	if (!run) {
		writeFileSync(file('gather-prompt.txt'), `${gather.system}\n\n${gather.user}`);
		// The sort prompt as it would be built from the free net alone (no name read): free.
		const stop = new Error('dry run stops before the sort read');
		await proposeTidy(
			graph,
			entityId,
			async (step, prompt) => {
				if (step === 'gather') return { related: [] };
				writeFileSync(
					file('sort-prompt-free-net.txt'),
					`${prompt.system}\n\n${prompt.user}`
				);
				throw stop;
			},
			undefined,
			describe
		).catch((err) => {
			if (err !== stop) throw err;
		});
		console.log(
			`Dry run: nothing was sent. The first prompt, and the sort prompt from the free net alone, are in ${outDir}. Add --run for the paid reads (needs the owner's OK).`
		);
		return;
	}

	const { SmartLLMService } = await import('../src/lib/services/smart-llm-service');
	const llm = new SmartLLMService();
	const spend: Array<{ step: string; model: string; in: number; out: number; usd: number }> = [];
	const proposal = await proposeTidy(
		graph,
		entityId,
		async (step, prompt) => {
			writeFileSync(file(`${step}-prompt.txt`), `${prompt.system}\n\n${prompt.user}`);
			if (existsSync(file(`${step}-answer.json`)))
				return JSON.parse(readFileSync(file(`${step}-answer.json`), 'utf8'));
			if (replay) throw new Error(`No saved answer for the ${step} read: nothing was sent`);
			const started = Date.now();
			const raw = await llm.getJSONResponse<unknown>({
				systemPrompt: prompt.system,
				userPrompt: prompt.user,
				userId: owner,
				profile: 'fast',
				temperature: 0.1,
				reasoning: { enabled: false },
				maxTokens: 8000,
				timeoutMs: 120_000,
				operationType: `knowledge_tidy_${step}`,
				metadata: { entityId, tryOut: true },
				spendLimit: { maxCostUsd: CAPS[step] },
				onUsage: (usage) =>
					void spend.push({
						step,
						model: usage.model,
						in: usage.promptTokens,
						out: usage.completionTokens,
						usd: usage.totalCost
					})
			});
			writeFileSync(file(`${step}-answer.json`), JSON.stringify(raw, null, 1));
			console.log(`  ${step}: answered in ${Date.now() - started} ms`);
			return raw;
		},
		undefined,
		describe
	);
	writeFileSync(file('proposal.json'), JSON.stringify(proposal, null, 1));
	print(proposal);

	const truthFile = arg('--truth');
	if (truthFile) score(proposal, JSON.parse(readFileSync(truthFile, 'utf8')));

	let total = 0;
	for (const row of spend) {
		total += row.usd;
		console.log(
			`  ${row.step}: ${row.model}  ${row.in} in / ${row.out} out  $${row.usd.toFixed(5)}`
		);
	}
	console.log(`  spent this run: $${total.toFixed(5)}`);
}

function print(p: TidyProposal) {
	console.log(
		`\n${p.looked_at} looked at, ${p.left_alone} left alone, ${p.already_filed} already filed.`
	);
	for (const group of p.merges)
		console.log(
			`\nMERGE into ${group.keep.name} (name it "${group.suggested_name}"): ${group.entries.map((e) => e.name).join(', ')}`
		);
	if (p.file.length) console.log('\nFILE');
	for (const row of p.file)
		console.log(`  ${row.name}  →  ${row.parent_name}${row.why ? `  (${row.why})` : ''}`);
	if (p.rename.length) console.log('\nRENAME (unticked)');
	for (const row of p.rename) console.log(`  ${row.name}  →  ${row.new_name}`);
	if (p.hide.length) console.log('\nHIDE (unticked)');
	for (const row of p.hide) console.log(`  ${row.name}${row.why ? `  (${row.why})` : ''}`);
	if (p.unsure.length) console.log(`\nUNSURE: ${p.unsure.map((row) => row.name).join(', ')}`);
}

function score(p: TidyProposal, truth: Record<string, Answer[]>) {
	const got = new Map<string, Answer>();
	for (const group of p.merges) for (const entry of group.entries) got.set(entry.name, 'same');
	for (const row of p.file) got.set(row.name, 'part');
	for (const row of p.hide) got.set(row.name, 'hide');
	for (const row of p.unsure) got.set(row.name, 'unsure');
	let wrong = 0;
	for (const [name, answer] of got) {
		const accepted = truth[name] ?? ['alone', 'unsure', 'hide'];
		if (!accepted.includes(answer)) {
			wrong += 1;
			console.log(`  WRONG ${name}: said ${answer}, expected ${accepted.join(' or ')}`);
		}
	}
	for (const [name, accepted] of Object.entries(truth))
		if (!got.has(name) && !accepted.includes('alone')) {
			wrong += 1;
			console.log(
				`  MISSED ${name}: left alone or already filed, expected ${accepted.join(' or ')}`
			);
		}
	const wrongMerges = [...got].filter(
		([name, answer]) => answer === 'same' && !(truth[name] ?? []).includes('same')
	);
	console.log(`\nSCORE: ${wrong} wrong; wrong merges: ${wrongMerges.length}`);
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
});
