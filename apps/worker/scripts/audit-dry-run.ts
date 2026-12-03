// apps/worker/scripts/audit-dry-run.ts
//
// Dry run of the Complete Project Audit on one real project: what the audit would propose,
// and which of those proposals BuildOS could actually build and check. READ-ONLY: the
// Supabase client given to the audit throws on every insert, update, upsert, delete or rpc,
// no audit, run or Inbox row is created, and nothing is applied.
//
//   PAID (about $0.002 a project, one model call). Needs PROJECT_LOOP_REPLAY_PAID=yes.
//     NODE_OPTIONS=--conditions=development PROJECT_LOOP_REPLAY_PAID=yes \
//       pnpm --filter @buildos/worker exec tsx scripts/audit-dry-run.ts \
//       --project <id> --user <owner user id> --out <dir>
//
// Not covered here (they run when the audit saves its rows): skipping a change the owner
// declined in the last 60 days, and skipping one an open suggestion already proposes.
//
// Output holds private project content; keep --out outside the repo (for example a scratchpad).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { SmartLLMService } from '@buildos/smart-llm';
import { loadLoopContext } from '../src/workers/project-loop/reviewContext';
import { loadAuditMemory, loadAuditRecentActivity } from '../src/workers/project-loop/auditMemory';
import { buildCompleteAuditPacket } from '../src/workers/project-loop/completeAuditPacket';
import { synthesizeCompleteAuditPacket } from '../src/workers/project-loop/completeAuditSynthesis';
import { buildAuditChange } from '../src/workers/project-loop/auditChanges';

dotenv.config();

const args = process.argv.slice(2);
const option = (name: string) => {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : undefined;
};
const projectId = option('--project');
const userId = option('--user');
const outDir = option('--out');
if (!projectId || !userId || !outDir) {
	console.error('Usage: audit-dry-run.ts --project <id> --user <owner user id> --out <dir>');
	process.exit(2);
}
if (process.env.PROJECT_LOOP_REPLAY_PAID !== 'yes') {
	console.error('This calls a paid model (about $0.002); set PROJECT_LOOP_REPLAY_PAID=yes.');
	process.exit(2);
}
const url = process.env.PUBLIC_SUPABASE_URL?.trim();
const key = process.env.PRIVATE_SUPABASE_SERVICE_KEY?.trim();
const openRouterKey = process.env.PRIVATE_OPENROUTER_API_KEY?.trim();
if (!url || !key || !openRouterKey) {
	console.error(
		'PUBLIC_SUPABASE_URL, PRIVATE_SUPABASE_SERVICE_KEY and PRIVATE_OPENROUTER_API_KEY are required.'
	);
	process.exit(2);
}

/** Every write path throws; reads pass through. */
function readOnly<T extends object>(target: T): T {
	const blocked = new Set(['insert', 'update', 'upsert', 'delete', 'rpc']);
	const wrap = (value: unknown): unknown => {
		if (!value || (typeof value !== 'object' && typeof value !== 'function')) return value;
		return new Proxy(value as object, {
			get(obj, prop, receiver) {
				if (typeof prop === 'string' && blocked.has(prop))
					return () => {
						throw new Error(`audit-dry-run is read-only (${prop})`);
					};
				const next = Reflect.get(obj, prop, receiver);
				if (typeof next !== 'function') return next;
				return (...callArgs: unknown[]) => {
					const result = (next as (...a: unknown[]) => unknown).apply(obj, callArgs);
					return result && typeof (result as PromiseLike<unknown>).then === 'function'
						? result
						: wrap(result);
				};
			}
		});
	};
	return wrap(target) as T;
}

async function main() {
	const db = readOnly(createClient(url!, key!, { auth: { persistSession: false } }));
	// loadLoopContext uses the worker's own client; it only reads.
	const ctx = await loadLoopContext(projectId!);
	if (!ctx) {
		console.error('Project is inactive, archived or missing.');
		process.exit(1);
	}
	const [recentActivity, auditMemory] = await Promise.all([
		loadAuditRecentActivity(db as never, projectId!),
		loadAuditMemory(db as never, projectId!)
	]);
	const scaffold = buildCompleteAuditPacket({
		ctx,
		recentActivity,
		triggerReason: 'manual',
		auditMemory
	} as never);

	const usage: Array<{ model?: string; totalCost?: number }> = [];
	const llm = new SmartLLMService({
		apiKey: openRouterKey!,
		httpReferer: 'https://build-os.com',
		appName: 'BuildOS audit dry run',
		supabase: db as never
	});
	const started = Date.now();
	const result = await synthesizeCompleteAuditPacket({
		llm: llm as never,
		ctx,
		recentActivity,
		packet: scaffold,
		userId: userId!,
		chatSessionId: null,
		runId: 'dry-run',
		auditId: 'dry-run',
		onUsage: async (event) => {
			usage.push(event as { model?: string; totalCost?: number });
		}
	});
	const seconds = ((Date.now() - started) / 1000).toFixed(1);

	const documents = [...ctx.documents, ...(ctx.moreDocuments ?? [])];
	const titleOf = (id: string | null | undefined) =>
		documents.find((doc) => doc.id === id)?.title ??
		ctx.tasks.find((task) => task.id === id)?.title ??
		null;

	const packet = result.packet;
	const proposals = (packet.recommendations ?? []).map((recommendation) => {
		const built = buildAuditChange(recommendation, ctx);
		return {
			title: recommendation.title,
			summary: recommendation.summary,
			role: recommendation.role ?? null,
			priority: recommendation.priority ?? null,
			change: recommendation.change ?? null,
			owner_must_decide: recommendation.owner_must_decide ?? null,
			target_type: recommendation.target_entity_type ?? null,
			target: titleOf(recommendation.target_entity_id),
			move_to: titleOf(recommendation.move_to_document_id),
			outcome:
				built.kind === 'built'
					? built.change.ownerMustDecide
						? 'waits for the owner'
						: 'goes to the safety rating'
					: built.kind === 'rejected'
						? `dropped: ${built.reason}`
						: 'no change, not an Inbox item',
			operations: built.kind === 'built' ? built.change.operations : []
		};
	});

	const report = {
		project: ctx.projectName,
		seconds,
		cost_usd: result.costUsd,
		models: [...new Set(usage.map((event) => event.model).filter(Boolean))],
		documents: documents.length,
		tasks: ctx.tasks.length,
		summary: packet.summary ?? null,
		proposals,
		report_only: {
			top_findings: (packet.top_findings ?? []).map((finding) => finding.title),
			risks: (packet.risks ?? []).map((risk) => risk.title),
			open_questions: (packet.open_questions ?? []).map((question) => question.question)
		}
	};

	const dir = resolve(outDir!);
	mkdirSync(dir, { recursive: true });
	const file = join(dir, `audit-dry-run-${projectId}.json`);
	writeFileSync(file, JSON.stringify(report, null, 2));

	console.log(`\n${ctx.projectName}: ${documents.length} documents, ${ctx.tasks.length} tasks`);
	console.log(
		`one call, ${seconds}s, $${result.costUsd.toFixed(4)}, ${report.models.join(', ') || 'model not reported'}`
	);
	console.log(`${proposals.length} proposal(s):`);
	for (const proposal of proposals) {
		console.log(
			`  [${proposal.change ?? 'none'}${proposal.owner_must_decide === false ? '' : ', your call'}] ${proposal.title}`
		);
		console.log(
			`      on: ${proposal.target ?? '(record not found)'}  ->  ${proposal.outcome}`
		);
	}
	console.log(
		`report only: ${report.report_only.top_findings.length} findings, ${report.report_only.risks.length} risks, ${report.report_only.open_questions.length} open questions`
	);
	console.log(`saved ${file}`);
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
