// apps/worker/scripts/artifact-writer-live.ts
//
// The production page writer on a real project. PAID: two real model calls (a new page and
// one small change), about a third of a cent in all. Needs explicit approval for every run,
// like every paid test. Saves nothing: no artifact, no card, no chat.
//
// It proves the two links the free checks cannot: (1) the worker's own model service writes a
// usable page with hidden reasoning off, and (2) a page built on real BuildOS project data
// (not the lab's made-up data) comes out right.
//
//   pnpm --filter @buildos/worker exec tsx scripts/artifact-writer-live.ts \
//     --project <project id> --user <test user id> --out <dir>             (free: prints the plan)
//   ... --paid-ok                                                          (makes the two calls)
//
// Use a project of the BuildOS Test account. The page, its data and the timings are written
// to <dir>: open <dir>/page.html in a browser to see it in its locked frame.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import {
	ARTIFACT_EDITOR_RULES,
	applyArtifactEdits,
	artifactEditorUserMessage,
	assembleArtifactFrame,
	assembleArtifactPage,
	lintArtifactBody
} from '../../../packages/shared-agent-ops/src/artifacts';
import {
	parseArtifactCardDetails,
	parseProposalCardEnvelope,
	parseProposalCardNonCardResult,
	type ArtifactProposalPayloadV1
} from '../../../packages/shared-agent-ops/src/chat-cards/proposal-card';
import { draftArtifact } from '../../../packages/agentic-chat-runtime/src/tools/artifact-draft';
import type { AgenticChatSharedReadContextV1 } from '../../../packages/agentic-chat-runtime/src/tools/ontology-reads';
import {
	AGENTIC_CHAT_ARTIFACT_WRITER_MODELS,
	workerArtifactWriterFor
} from '../src/workers/agentic-chat/tools/artifact-writer-port';
import { SmartLLMService } from '../src/lib/services/smart-llm-service';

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
const projectId = arg('--project');
const userId = arg('--user');
const out = arg('--out');
const paid = process.argv.includes('--paid-ok');
if (!projectId || !userId || !out) {
	console.error(
		'Usage: artifact-writer-live.ts --project <id> --user <test user id> --out <dir> [--paid-ok]'
	);
	process.exit(2);
}

console.log(`Writer models, in order: ${AGENTIC_CHAT_ARTIFACT_WRITER_MODELS.join(', ')}`);
console.log(
	'Calls: 2 (one new page, one small change). Measured 2026-12-16: about $0.0014 a page.'
);
if (!paid) {
	console.log(
		'\nNothing was sent. Add --paid-ok to make the two calls (needs approval every run).'
	);
	process.exit(0);
}

// The worker's scripts run as CommonJS, which has no top-level await.
async function main(projectId: string, userId: string, out: string) {
	const client = createClient(
		process.env.PUBLIC_SUPABASE_URL!,
		process.env.PRIVATE_SUPABASE_SERVICE_KEY!,
		{
			auth: { persistSession: false }
		}
	);
	const llm = new SmartLLMService({
		httpReferer: (process.env.PUBLIC_APP_URL || 'https://build-os.com').trim(),
		appName: 'BuildOS Chat Artifacts'
	});
	const costs: Array<{ dollars: number; model: string }> = [];
	const writer = workerArtifactWriterFor(llm, { userId, projectId }, (dollars, model) =>
		costs.push({ dollars, model })
	);

	// The script is run by hand on a test project, so the access check is a pass. Everything
	// else is the tool exactly as the chat worker runs it.
	const context = {
		client,
		userId,
		timezone: 'America/New_York',
		focusProjectId: projectId,
		chatSessionId: null,
		access: {
			getActorId: async () => userId,
			resolveProjectSummaries: async () => [],
			assertProjectAccess: async () => undefined,
			assertEntityAccess: async () => undefined
		},
		proposal: {
			toolExecutionId: randomUUID(),
			sessionId: randomUUID(),
			turnRunId: randomUUID(),
			startDuplicateCheck: async () => null
		},
		artifactWriter: writer
	} as unknown as AgenticChatSharedReadContextV1;

	mkdirSync(out, { recursive: true });
	const started = Date.now();
	const result = await draftArtifact(context, {
		title: 'Project status',
		brief: 'The user asked: "Make me a status page for this project that I can scan in ten seconds." Reader: the project owner. Show: the headline numbers; a chart of tasks by status; the overdue tasks with owner and due date under the heading "Overdue"; every task that is not done in a table (title, owner, due date, status); milestones with their dates if there are any.'
	});
	const firstMs = Date.now() - started;
	const card = parseProposalCardEnvelope(result);
	if (!card) {
		console.log(
			'NO PAGE:',
			JSON.stringify(parseProposalCardNonCardResult(result) ?? result).slice(0, 600)
		);
		console.log('spent:', costs);
		process.exit(1);
	}
	const payload = card.client_action.payload as ArtifactProposalPayloadV1;
	const details = parseArtifactCardDetails(
		(result as Record<string, unknown>).card_details,
		payload
	)!;
	const data = JSON.parse(details.data_json);
	writeFileSync(join(out, 'body.html'), details.body);
	writeFileSync(join(out, 'data.json'), JSON.stringify(data, null, '\t'));
	console.log(
		`\nNEW PAGE  ${firstMs} ms  model ${costs.at(-1)?.model}  ${details.body.length} chars  ${payload.sections.length} sections  notes ${JSON.stringify(payload.notes)}`
	);
	console.log(
		`  sections: ${payload.sections.map((section) => `${section.id}(${section.kind})`).join(', ')}`
	);
	console.log(`  data: ${data.tasks.length} tasks, summary ${JSON.stringify(data.summary)}`);

	// A small change, asked of the editor the way the tool asks it.
	const editStarted = Date.now();
	const callsBefore = costs.length;
	const reply = await writer({
		systemPrompt: ARTIFACT_EDITOR_RULES,
		userPrompt: artifactEditorUserMessage({
			request:
				'Rename the "Overdue" heading to "Needs attention" and move that whole section so it comes right after the header section.',
			body: details.body,
			data
		})
	});
	const edit = applyArtifactEdits(details.body, reply.text);
	const editLint = edit.ok ? lintArtifactBody(edit.body) : null;
	console.log(
		`CHANGE    ${Date.now() - editStarted} ms  model ${costs.at(-1)?.model}  applied ${edit.ok}  blocks ${edit.blocks} (exact ${edit.exact}, loose ${edit.loose})  ${edit.ok ? `page checks ${editLint!.blocking.length === 0 ? 'pass' : JSON.stringify(editLint!.blocking)}` : JSON.stringify(edit.problems)}`
	);
	if (costs.length === callsBefore) console.log('  (no cost was reported for the change call)');

	const shown = edit.ok && editLint!.blocking.length === 0 ? edit.body : details.body;
	writeFileSync(join(out, 'body-changed.html'), edit.ok ? edit.body : '');
	// Self-contained pages to open in a browser: the guard frame with the page inside.
	const chart = join(REPO, 'apps/web/static/vendor/chartjs-4.4.1/chart.umd.min.js');
	const chartLibrarySource = readFileSync(chart, 'utf8');
	for (const [name, body] of [
		['page.html', details.body],
		['page-changed.html', shown]
	] as const) {
		const frame = assembleArtifactFrame(
			assembleArtifactPage({
				title: details.title,
				body,
				dataJson: details.data_json,
				chartLibrarySource
			})
		);
		writeFileSync(
			join(out, name),
			`<!DOCTYPE html><meta charset="utf-8"><title>${name}</title><body style="margin:0"><iframe sandbox="allow-scripts" style="border:0;width:100%;height:100vh" srcdoc="${frame.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe>`
		);
	}
	const total = costs.reduce((sum, call) => sum + call.dollars, 0);
	writeFileSync(
		join(out, 'run.json'),
		JSON.stringify(
			{
				projectId,
				firstMs,
				costs,
				total,
				sections: payload.sections,
				notes: payload.notes,
				edit: {
					ok: edit.ok,
					blocks: edit.blocks,
					exact: edit.exact,
					loose: edit.loose,
					problems: edit.problems
				}
			},
			null,
			'\t'
		)
	);
	console.log(`\nSpent $${total.toFixed(4)} over ${costs.length} calls. Files in ${out}`);
}

main(projectId, userId, out).catch((error) => {
	console.error(error);
	process.exit(1);
});
