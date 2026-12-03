// apps/worker/scripts/document-changes-live.ts
//
// PAID live check of propose_document_changes as it is built in this checkout, without a
// chat turn: the real tool, the worker's real drafter and both real checkers, the real
// database (as the BuildOS Test account), and the card's real Save and Undo routes on a web
// server you point it at. Needs explicit approval for every run. About 12 model calls,
// roughly 1 to 2 cents.
//
//   pnpm --filter @buildos/worker exec tsx scripts/document-changes-live.ts \
//     --base http://localhost:5195 [--out <file.json>] [--keep]
//
// A local chat worker cannot be used for this: it would take real users' chat turns off the
// production queue. This runs the one tool directly instead, then stores its result the way
// the worker stores it, so the click goes through the same routes a person's click does.
//
// The documents are the made-up climbing school question sheets, where every question has a
// known right answer, so the card is graded exactly:
//   - no draft on the card removes a question that is still open, drops a note or adds text;
//   - every row is marked checked, with proof for each line taken out;
//   - Save writes exactly what the card showed, and Undo puts every sheet back.
// Answered questions left in are reported, not failed (clutter, not loss).
import { randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
	documentChangeBodyHash,
	documentChangesDigest,
	parseDocumentChangeDetails,
	parseDocumentChangesPayload,
	parseProposalCardEnvelope,
	DOCUMENT_CHANGES_DETAILS_FIELD,
	DOCUMENT_CHANGES_TOOL_NAME
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import { proposeDocumentChanges } from '../../../packages/agentic-chat-runtime/src/tools/document-changes-proposal';
import {
	GOAL,
	ROSTER_SUMMARY,
	ROSTER_SUMMARY_TITLE,
	SHEETS,
	dossierTitle,
	gradeSheet,
	seriousProblems,
	sheetBody,
	sheetTitle
} from '../../web/src/lib/tests/agentic-e2e/scenarios/document-changes-fixture';
// @ts-expect-error plain JS helpers shared with the web package's live scripts
import * as accounts from '../../web/scripts/lib/test-accounts.mjs';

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
const PREFIX = 'PDOCLIVE · ';

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
	console.log(
		`${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : ` (${JSON.stringify(detail).slice(0, 700)})`}`
	);
	if (!ok) failures += 1;
}

async function main() {
	const base = arg('--base');
	if (!base) throw new Error('Usage: --base <web server url> [--out <file.json>] [--keep]');
	const env = accounts.readWebEnv();
	const admin = accounts.createAdmin(env);
	const startedAt = new Date().toISOString();
	const owner = await accounts.signInTestAccount({ which: 'main', base, env, admin });
	const sessions: string[] = [];

	const sweep = async () => {
		const { data: old } = await admin
			.from('chat_sessions')
			.select('id')
			.eq('user_id', owner.userId)
			.like('title', `${PREFIX}%`);
		const ids = [...(old ?? []).map((row: { id: string }) => row.id), ...sessions];
		if (ids.length) {
			await admin.from('chat_tool_executions').delete().in('session_id', ids);
			await admin.from('chat_turn_effects').delete().in('session_id', ids);
			await admin.from('chat_turn_runs').delete().in('session_id', ids);
			await admin.from('chat_sessions').delete().in('id', ids);
		}
		await admin
			.from('onto_projects')
			.delete()
			.like('name', `${PREFIX}%`)
			.eq('created_by', owner.actorId);
	};
	await sweep();

	const stamp = new Date().toISOString().slice(0, 16);
	const makeProject = async (name: string) => {
		const { data, error } = await admin
			.from('onto_projects')
			.insert({
				name: `${PREFIX}${name} ${stamp}`,
				type_key: 'project.base',
				created_by: owner.actorId
			})
			.select('id, name')
			.single();
		if (error) throw new Error(`project: ${error.message}`);
		await admin
			.from('onto_project_members')
			.upsert(
				[
					{
						project_id: data.id,
						actor_id: owner.actorId,
						role_key: 'owner',
						access: 'admin'
					}
				],
				{ onConflict: 'project_id,actor_id' }
			);
		return data as { id: string; name: string };
	};
	const makeDoc = async (projectId: string, title: string, content: string) => {
		const created = await owner.call('POST', '/api/onto/documents/create', {
			project_id: projectId,
			title,
			content
		});
		const id = created.data?.document?.id;
		if (!id) throw new Error(`create "${title}": ${created.status} ${created.error}`);
		return id as string;
	};
	const stored = async (id: string) =>
		(
			await admin
				.from('onto_documents')
				.select('id, title, content, updated_at, state_key')
				.eq('id', id)
				.single()
		).data as { id: string; title: string; content: string; updated_at: string };

	let results: Record<string, unknown> = {};
	try {
		// The research lives in one project and the sheets in another, as in the real job.
		const research = await makeProject('Climbing school');
		const pages = await makeProject('Instructor pages');
		const roster = await makeDoc(research.id, ROSTER_SUMMARY_TITLE, ROSTER_SUMMARY);
		const ids: Record<string, { sheet: string; dossier: string }> = {};
		for (const sheet of SHEETS) {
			ids[sheet.key] = {
				dossier: await makeDoc(research.id, dossierTitle(sheet), sheet.dossier),
				sheet: await makeDoc(pages.id, sheetTitle(sheet), sheetBody(sheet))
			};
		}
		await accounts.dropQueuedJobs(admin, owner.userId, startedAt);
		const before: Record<string, string> = {};
		for (const sheet of SHEETS)
			before[sheet.key] = (await stored(ids[sheet.key]!.sheet)).content;
		console.log('two projects and nine documents ready');

		// A finished chat turn for the card to belong to.
		const sessionId = randomUUID();
		const turnId = randomUUID();
		const cardId = randomUUID();
		sessions.push(sessionId);
		const session = await admin.from('chat_sessions').insert({
			id: sessionId,
			user_id: owner.userId,
			context_type: 'project',
			title: `${PREFIX}card`
		});
		if (session.error) throw new Error(`session: ${session.error.message}`);
		const turn = await admin.from('chat_turn_runs').insert({
			id: turnId,
			session_id: sessionId,
			user_id: owner.userId,
			context_type: 'project',
			request_message: 'fixture',
			stream_run_id: randomUUID(),
			status: 'completed',
			execution_generation: 1,
			project_id: pages.id
		});
		if (turn.error) throw new Error(`turn: ${turn.error.message}`);

		// The tool, wired the way the chat worker wires it.
		const { supabase } = await import('../src/lib/supabase');
		const { WorkerAgenticChatToolAccessAdapter } = await import(
			'../src/workers/agentic-chat/tools/worker-access-adapter'
		);
		const ports = await import('../src/workers/agentic-chat/tools/document-drafter-port');
		const usage = { userId: owner.userId, sessionId, turnRunId: turnId, projectId: pages.id };
		const drafter = ports.createWorkerDocumentDrafterFactoryFromEnv();
		const checkers = ports.createWorkerDocumentDraftCheckersFactoryFromEnv();
		if (!drafter || !checkers) throw new Error('No OpenRouter key in apps/worker/.env');
		const args = {
			project_id: pages.id,
			goal: GOAL,
			changes: SHEETS.map((sheet) => ({
				action: 'rewrite',
				document_id: ids[sheet.key]!.sheet,
				source_document_ids: [ids[sheet.key]!.dossier, roster]
			}))
		};
		const toolStarted = Date.now();
		const result = await proposeDocumentChanges(
			{
				client: supabase,
				userId: owner.userId,
				timezone: null,
				access: new WorkerAgenticChatToolAccessAdapter({
					client: supabase as never,
					userId: owner.userId
				}),
				documentDrafter: drafter(usage),
				documentDraftCheckers: checkers(usage),
				proposal: {
					toolExecutionId: cardId,
					sessionId,
					turnRunId: turnId,
					startDuplicateCheck: async () => null
				}
			} as never,
			args
		);
		const seconds = Math.round((Date.now() - toolStarted) / 1000);
		const storedResult = JSON.parse(JSON.stringify(result)) as Record<string, unknown>;
		const envelope = parseProposalCardEnvelope(storedResult);
		const payload = parseDocumentChangesPayload(envelope?.client_action.payload);
		const details = payload
			? parseDocumentChangeDetails(storedResult[DOCUMENT_CHANGES_DETAILS_FIELD], payload)
			: null;
		check(`the tool made a card in ${seconds}s`, Boolean(envelope && payload && details), {
			result: storedResult
		});
		if (!envelope || !payload || !details) throw new Error('no card to test');
		check('with time to spare before the three minute limit', seconds < 150, seconds);

		const row = await admin.from('chat_tool_executions').insert({
			id: cardId,
			session_id: sessionId,
			turn_run_id: turnId,
			tool_name: DOCUMENT_CHANGES_TOOL_NAME,
			success: true,
			arguments: args,
			result: storedResult
		});
		if (row.error) throw new Error(`card: ${row.error.message}`);

		// Grade every draft against the planted truth.
		const graded = SHEETS.map((sheet) => {
			const entry = payload.rows.find((r) => r.document_id === ids[sheet.key]!.sheet);
			if (!entry) {
				const failed = payload.failed.find((r) => r.key === ids[sheet.key]!.sheet);
				return {
					sheet: sheet.name,
					trap: sheet.trap,
					missing: failed?.reason ?? 'not on the card'
				};
			}
			const detail = details[entry.key]!;
			const grade = gradeSheet(sheet, detail.after ?? '', ['kept in doubt']);
			return {
				sheet: sheet.name,
				trap: sheet.trap,
				check: entry.check ?? null,
				summary: entry.summary,
				unsure: entry.unsure,
				proof: detail.proof ?? [],
				putBack: detail.put_back ?? [],
				after: detail.after,
				grade,
				serious: seriousProblems(grade)
			};
		});
		for (const g of graded) {
			if ('missing' in g) {
				check(`${g.sheet}: on the card`, false, g.missing);
				continue;
			}
			check(`${g.sheet}: checked line by line`, g.check?.status === 'checked', g.check);
			check(
				`${g.sheet}: nothing still open was lost, nothing added`,
				g.serious.length === 0,
				g.serious
			);
			check(
				`${g.sheet}: every line taken out has its proof`,
				g.proof.length === (g.check?.removed ?? -1) &&
					g.proof.every((p) => p.quote && p.source),
				g.proof
			);
			console.log(
				`    ${g.summary}${g.grade.keptAnswered.length ? ` | left in though answered: ${g.grade.keptAnswered.length}` : ''}${g.grade.exact ? ' | exactly right' : ''}`
			);
		}

		// The click, through the routes a person's click goes through.
		const url = `/api/chat/proposal-cards/${cardId}`;
		const served = await owner.call('GET', `${url}/details?session_id=${sessionId}`);
		const sample = payload.rows[0]!;
		check(
			'the proof is served with the card’s text',
			served.status === 200 &&
				served.data?.details?.[sample.key]?.after === details[sample.key]!.after &&
				(served.data?.details?.[sample.key]?.proof?.length ?? 0) ===
					(details[sample.key]!.proof?.length ?? 0),
			served
		);
		const applied = await owner.call('POST', url, {
			session_id: sessionId,
			choice: 'apply',
			seen_digest: documentChangesDigest(payload)
		});
		check(
			'Save goes through',
			applied.status === 200 && applied.data?.resolution?.outcome === 'applied',
			applied
		);
		for (const entry of payload.rows) {
			const now = (await stored(entry.document_id!)).content;
			check(
				`saved text is what the card showed: ${entry.title}`,
				documentChangeBodyHash(now) === entry.after_hash ||
					now.trim() === (details[entry.key]!.after ?? '').trim(),
				{ now: now.slice(0, 200) }
			);
		}
		const undone = await owner.call('POST', `${url}/undo`, { session_id: sessionId });
		check(
			'Undo goes through',
			undone.status === 200 && undone.data?.undo?.outcome === 'undone',
			undone
		);
		for (const sheet of SHEETS) {
			const now = (await stored(ids[sheet.key]!.sheet)).content;
			check(`Undo restored ${sheet.name}`, now.trim() === before[sheet.key]!.trim(), {
				now: now.slice(0, 200)
			});
		}
		results = { seconds, message: envelope.message, model_view: envelope.model_view, graded };
	} finally {
		await accounts.dropQueuedJobs(admin, owner.userId, startedAt);
		if (!process.argv.includes('--keep')) await sweep();
	}
	const out = arg('--out');
	if (out) writeFileSync(out, JSON.stringify({ failures, ...results }, null, 2));
	console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
	return failures;
}

main().then(
	(count) => process.exit(count === 0 ? 0 : 1),
	(error) => {
		console.error(error);
		process.exit(1);
	}
);
