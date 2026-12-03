// apps/worker/scripts/audit-decision-e2e.ts
//
// End-to-end check of audit decision cards against a running web server and the database it
// points at. FREE: no model call. The audit's questions are written here instead of by the
// model; everything after that is the real code: the worker builds and checks the answers and
// saves the cards, the Inbox API lists them, and picking an answer goes through the same
// endpoint the Inbox buttons call.
//
//   NODE_OPTIONS=--conditions=development pnpm --filter @buildos/worker exec \
//     tsx scripts/audit-decision-e2e.ts [--base http://localhost:5190] [--keep] \
//     [--screenshot /abs/path/prefix]
//
// Signs in as the test account only (docs/testing/TEST_ACCOUNTS.md). Builds two throwaway
// projects named "AUDDEC · ...", checks, then deletes them unless --keep.
//
// What it proves:
//   - a card's own Approve (and so "Apply all" and auto-apply) cannot apply it
//   - an unknown answer is refused
//   - picking "Set a date" sets the due date and the owner; picking it twice applies once
//   - picking "Rename" renames the goal
//   - picking "Move" moves the task to the other project
//   - "Keep as is" changes nothing, and the next audit does not ask about that record again
//   - an answer rewritten after the Inbox showed it is refused, not applied unseen
//   - a task finished by hand after the audit asked is not reopened by a stale answer
import {
	createAdmin,
	dropQueuedJobs,
	readWebEnv,
	signInTestAccount
} from '../../web/scripts/lib/test-accounts.mjs';
import { loadLoopContext } from '../src/workers/project-loop/reviewContext';
import { loadAuditDecisionFacts } from '../src/workers/project-loop/auditDecisionContext';
import {
	buildAuditChildSuggestionDrafts,
	settleAuditChangeDrafts,
	verifyAuditDecisionDraft
} from '../src/workers/project-loop/projectLoopWorker';
import { loadDeclinedChangeKeys } from '../src/workers/project-loop/reviewDecisions';
import { syncInboxItemForProjectCleanup } from '@buildos/shared-agent-ops/inbox-index';
import type { ProjectAuditDecision } from '@buildos/shared-types';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const args = process.argv.slice(2);
const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const base = option('--base') ?? 'http://localhost:5190';
const keep = args.includes('--keep');
const shotPrefix = option('--screenshot');
const PREFIX = 'AUDDEC · ';

const env = readWebEnv();
const admin = createAdmin(env);

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
	console.log(
		`${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : ` (${JSON.stringify(detail).slice(0, 500)})`}`
	);
	if (!ok) failures++;
}
function must<T>(value: T | null | undefined, what: string): T {
	if (value === null || value === undefined) throw new Error(`fixture: ${what}`);
	return value;
}
const isoDay = (offsetDays: number) =>
	new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

// The worker builds as CommonJS, so no top-level await.
async function main() {
	const startedAt = new Date().toISOString();
	const owner = await signInTestAccount({ which: 'main', base, env, admin });
	console.log('signed in as the test account');

	// Sweep fixtures an earlier crashed run left behind.
	await admin
		.from('onto_projects')
		.delete()
		.like('name', `${PREFIX}%`)
		.eq('created_by', owner.actorId);

	const projectIds: string[] = [];
	async function makeProject(name: string) {
		const { data, error } = await admin
			.from('onto_projects')
			.insert({
				name: `${PREFIX}${name}`,
				type_key: 'project.base',
				created_by: owner.actorId
			})
			.select('id')
			.single();
		if (error) throw new Error(`project: ${error.message}`);
		projectIds.push(data.id);
		const { error: memberError } = await admin.from('onto_project_members').upsert(
			{
				project_id: data.id,
				actor_id: owner.actorId,
				role_key: 'owner',
				access: 'admin'
			},
			{ onConflict: 'project_id,actor_id' }
		);
		if (memberError) throw new Error(`member: ${memberError.message}`);
		return data.id as string;
	}

	async function task(projectId: string, title: string, extra: Record<string, unknown> = {}) {
		const { data, error } = await admin
			.from('onto_tasks')
			.insert({
				project_id: projectId,
				title,
				type_key: 'task.execute',
				state_key: 'todo',
				created_by: owner.actorId,
				...extra
			})
			.select('id')
			.single();
		if (error) throw new Error(`task: ${error.message}`);
		return data.id as string;
	}

	async function readTask(id: string) {
		const { data } = await admin
			.from('onto_tasks')
			.select('id, project_id, title, state_key, due_at, deleted_at, archived_at')
			.eq('id', id)
			.maybeSingle();
		const { data: assignees } = await admin
			.from('onto_task_assignees')
			.select('assignee_actor_id')
			.eq('task_id', id);
		return {
			...(data ?? {}),
			assignees: (assignees ?? []).map((row) => row.assignee_actor_id)
		};
	}

	async function suggestion(id: string) {
		const { data } = await admin
			.from('project_suggestions')
			.select('id, status, operations, undo_operations, user_feedback, result')
			.eq('id', id)
			.single();
		return data as Record<string, unknown>;
	}

	/** Save cards exactly as the audit does: build, check every answer, insert. */
	async function saveCards(projectId: string, decisions: ProjectAuditDecision[]) {
		const ctx = must(await loadLoopContext(projectId), 'loop context');
		const facts = await loadAuditDecisionFacts({ ctx, userId: owner.userId });
		const plan = buildAuditChildSuggestionDrafts({
			auditId: 'e2e',
			runId: 'e2e',
			projectId,
			packet: { decisions, recommendations: [], evidenceRefs: [] } as never,
			ctx,
			facts
		});
		const dropped: Record<string, number> = { ...plan.dropped };
		const drop = (reason: string) => (dropped[reason] = (dropped[reason] ?? 0) + 1);
		// Cards hang off a review run. This one is already finished, so no worker picks it up.
		const { data: run, error: runError } = await admin
			.from('project_loop_runs')
			.insert({
				project_id: projectId,
				user_id: owner.userId,
				trigger_reason: 'manual',
				status: 'completed',
				started_at: new Date().toISOString(),
				finished_at: new Date().toISOString(),
				summary: 'audit-decision-e2e fixture'
			})
			.select('id')
			.single();
		if (runError) throw new Error(`run: ${runError.message}`);
		const rows = [];
		for (const draft of plan.drafts) {
			if (!(await verifyAuditDecisionDraft(draft, projectId, drop))) continue;
			rows.push({ ...draft.row, run_id: run.id });
		}
		const { data, error } = rows.length
			? await admin.from('project_suggestions').insert(rows).select('id, title, preview')
			: { data: [], error: null };
		if (error) throw new Error(`insert cards: ${error.message}`);
		// The audit refreshes the project's Inbox entry after saving its cards.
		await syncInboxItemForProjectCleanup({ supabase: admin as never, projectId });
		return { cards: (data ?? []) as Array<Record<string, any>>, dropped, facts, plan };
	}

	const view = async (projectId: string) => {
		const response = await owner.call('GET', `/api/onto/projects/${projectId}/cleanup`);
		return response.data?.view as Record<string, any> | undefined;
	};
	const decide = async (projectId: string, decision: Record<string, unknown>) =>
		owner.call('POST', `/api/onto/projects/${projectId}/cleanup`, { decisions: [decision] });
	/** Pick an answer the way the Inbox does: with the stamp of the answer it showed. */
	const pick = async (
		projectId: string,
		cardId: string,
		choiceId: string,
		stampOverride?: string
	) => {
		const items = ((await view(projectId))?.items ?? []) as Array<Record<string, any>>;
		const shown = items
			.find((item) => item.id === cardId)
			?.decision?.choices?.find((choice: any) => choice.id === choiceId);
		const stamp = stampOverride ?? shown?.stamp;
		return decide(projectId, {
			suggestion_id: cardId,
			action: 'choose',
			choice_id: choiceId,
			...(stamp ? { expected_fingerprint: stamp } : {})
		});
	};
	const outcome = (response: { data?: any }) => response.data?.outcomes?.[0]?.status;

	try {
		const home = await makeProject('Spring launch');
		const other = await makeProject('Client onboarding');
		const dueTask = await task(home, 'Send the pricing sheet to Dana', {
			// Due soon, not overdue: the Inbox's daily check-in owns overdue tasks.
			due_at: `${isoDay(3)}T12:00:00.000Z`
		});
		const moveTask = await task(home, 'Draft onboarding checklist for new clients');
		const keepTask = await task(home, 'Look into a second print vendor');
		const staleTask = await task(home, 'Rewrite the website copy');
		const finishedTask = await task(home, 'Book the venue');
		const { data: goal, error: goalError } = await admin
			.from('onto_goals')
			.insert({
				project_id: home,
				name: 'grow newsletter',
				type_key: 'goal.outcome',
				state_key: 'draft',
				created_by: owner.actorId
			})
			.select('id')
			.single();
		if (goalError) throw new Error(`goal: ${goalError.message}`);
		await dropQueuedJobs(admin, owner.userId, startedAt);
		console.log('fixture ready');

		const newDue = isoDay(10);
		const first = await saveCards(home, [
			{
				question: 'The pricing sheet is due in 3 days and nobody owns it. What now?',
				context: 'It has sat untouched since it was added.',
				subject_type: 'task',
				subject_id: dueTask,
				choices: [
					{
						label: 'Set a new date',
						description: null,
						changes: [
							{
								change: 'set_task_due',
								target_id: dueTask,
								due_date: newDue,
								owner_id: owner.actorId
							}
						]
					},
					{
						label: 'Mark it blocked',
						description: null,
						changes: [{ change: 'block_task', target_id: dueTask }]
					},
					{
						label: 'Drop it',
						description: null,
						changes: [{ change: 'archive_task', target_id: dueTask }]
					}
				],
				recommended_choice: 0
			},
			{
				question: 'This checklist is about client onboarding. Move it there?',
				context: null,
				subject_type: 'task',
				subject_id: moveTask,
				choices: [
					{
						label: 'Move it',
						description: null,
						changes: [
							{
								change: 'move_task_to_project',
								target_id: moveTask,
								to_project_id: other
							}
						]
					}
				],
				recommended_choice: 0
			},
			{
				question: 'The newsletter goal has no tasks. Keep it?',
				context: null,
				subject_type: 'goal',
				subject_id: goal.id,
				choices: [
					{
						label: 'Rename it',
						description: null,
						changes: [
							{
								change: 'rename_goal',
								target_id: goal.id,
								name: 'Grow the newsletter to 1,000 readers'
							}
						]
					},
					{
						label: 'Drop it',
						description: null,
						changes: [{ change: 'drop_goal', target_id: goal.id }]
					}
				],
				recommended_choice: 0
			}
		]);
		check('three cards saved, every answer verified', first.cards.length === 3, first.dropped);
		check(
			'the people and projects the answers point at were found',
			first.facts.members.some((m) => m.actor_id === owner.actorId && m.is_you) &&
				first.facts.otherProjects.some((p) => p.id === other),
			{ members: first.facts.members, other: first.facts.otherProjects.slice(0, 3) }
		);
		const card = (subject: string) =>
			must(
				first.cards.find(
					(row) => row.preview?.audit_recommendation?.target_entity_id === subject
				),
				`card for ${subject}`
			);
		const dueCard = card(dueTask);
		const moveCard = card(moveTask);
		const goalCard = card(goal.id);
		console.log(
			'  answers:',
			JSON.stringify(
				dueCard.preview.decision.choices.map((c: any) => `${c.label}: ${c.does}`),
				null,
				1
			)
		);

		// The Inbox lists them as questions with answers, never raw changes.
		const listed = await view(home);
		const items = (listed?.items ?? []) as Array<Record<string, any>>;
		const dueItem = items.find((item) => item.id === dueCard.id);
		check(
			'the Inbox lists all three cards',
			items.length >= 3,
			items.map((i) => i.title)
		);
		check(
			'each card is a pick-a-path question with Keep as is last',
			Boolean(
				dueItem?.decision &&
					dueItem.ask_kind === 'path' &&
					dueItem.decision.choices.at(-1)?.id === 'keep' &&
					dueItem.decision.recommended_choice_id === 'c1'
			),
			dueItem
		);
		check(
			'the Inbox gets no raw operations for an answer',
			!JSON.stringify(dueItem?.decision ?? {}).includes('"operations"'),
			dueItem?.decision
		);

		if (shotPrefix) {
			// Playwright is a web dependency; the script runs from apps/worker.
			const webRequire = createRequire(join(process.cwd(), '..', 'web', 'package.json'));
			const { chromium } = webRequire(
				'@playwright/test'
			) as typeof import('@playwright/test');
			const browser = await chromium.launch({
				args: ['--js-flags=--max-old-space-size=4096']
			});
			try {
				for (const [name, width, height] of [
					['desktop', 1280, 900],
					['phone', 390, 844]
				] as const) {
					const context = await browser.newContext({ viewport: { width, height } });
					await context.addCookies(
						owner.cookie.split('; ').map((pair: string) => {
							const i = pair.indexOf('=');
							return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
						})
					);
					const page = await context.newPage();
					const errors: string[] = [];
					page.on('pageerror', (error) => errors.push(error.message));
					await page.goto(`${base}/projects/${home}`, {
						waitUntil: 'domcontentloaded',
						timeout: 90000
					});
					await page.waitForTimeout(4000);
					await page.evaluate(() =>
						window.dispatchEvent(
							new CustomEvent('buildos:open-ai-inbox', {
								detail: { section: 'suggestions' }
							})
						)
					);
					const question = page
						.getByText('The pricing sheet is due in 3 days', { exact: false })
						.first();
					await question.waitFor({ timeout: 45000 }).catch(() => undefined);
					const seen = await question.isVisible().catch(() => false);
					check(`${name}: the card shows in the Inbox`, seen);
					if (seen) await question.scrollIntoViewIfNeeded();
					await page.waitForTimeout(800);
					const path = `${shotPrefix}-${name}.png`;
					await page.screenshot({ path });
					console.log(`saved ${path}`);
					check(`${name}: no page errors`, errors.length === 0, errors);
					await context.close();
				}
			} finally {
				await browser.close();
			}
		}

		// 1. The card's own Approve applies nothing (so Apply all and auto-apply cannot either).
		const before = await readTask(dueTask);
		const approve = await decide(home, { suggestion_id: dueCard.id, action: 'approve' });
		const afterApprove = await readTask(dueTask);
		check(
			'plain Approve on a card applies nothing',
			approve.data?.outcomes?.[0]?.status !== 'applied' &&
				afterApprove.due_at === before.due_at,
			approve
		);

		// 2. An answer the card never offered is refused.
		const bogus = await decide(home, {
			suggestion_id: dueCard.id,
			action: 'choose',
			choice_id: 'c9'
		});
		check(
			'an unknown answer is refused',
			bogus.data?.outcomes?.[0]?.status !== 'applied' &&
				(await suggestion(dueCard.id)).status === 'pending',
			bogus
		);

		// 3. Set a new date (and owner). Double click: the second pick applies nothing more.
		const [pickA, pickB] = await Promise.all([
			pick(home, dueCard.id, 'c1'),
			pick(home, dueCard.id, 'c1')
		]);
		const afterDue = await readTask(dueTask);
		const dueRow = await suggestion(dueCard.id);
		const statuses = [pickA.data?.outcomes?.[0]?.status, pickB.data?.outcomes?.[0]?.status];
		check(
			'two picks at once: exactly one applies',
			statuses.filter((s) => s === 'applied').length === 1,
			statuses
		);
		const chosen = (dueRow.result as Record<string, unknown> | null)?.chosen_choice_id;
		if (chosen === 'c1') {
			check(
				'"Set a new date" set the date and the owner',
				String(afterDue.due_at).startsWith(newDue) &&
					afterDue.assignees.includes(owner.actorId),
				afterDue
			);
		} else {
			check('"Mark it blocked" blocked the task', afterDue.state_key === 'blocked', afterDue);
			check('the date was left alone', afterDue.due_at === before.due_at, afterDue);
		}
		check(
			'the card is applied and keeps the picked answer and its undo',
			dueRow.status === 'applied' &&
				(dueRow.operations as unknown[]).length > 0 &&
				(dueRow.undo_operations as unknown[]).length > 0,
			dueRow
		);

		// 4. Rename the goal.
		const rename = await pick(home, goalCard.id, 'c1');
		const { data: goalAfter } = await admin
			.from('onto_goals')
			.select('name, state_key')
			.eq('id', goal.id)
			.single();
		check(
			'"Rename it" renamed the goal',
			goalAfter?.name === 'Grow the newsletter to 1,000 readers' &&
				goalAfter?.state_key === 'draft',
			{ rename, goalAfter }
		);

		// 5. Move the task to the other project.
		const move = await pick(home, moveCard.id, 'c1');
		const moved = await readTask(moveTask);
		check('"Move it" moved the task to the other project', moved.project_id === other, {
			move,
			moved
		});

		// 6. Keep as is changes nothing, and the next audit does not ask again.
		const second = await saveCards(home, [
			{
				question: 'Still looking into a second print vendor?',
				context: null,
				subject_type: 'task',
				subject_id: keepTask,
				choices: [
					{
						label: 'Drop it',
						description: null,
						changes: [{ change: 'archive_task', target_id: keepTask }]
					}
				],
				recommended_choice: 0
			},
			{
				question: 'The website copy has sat for weeks. Block it?',
				context: null,
				subject_type: 'task',
				subject_id: staleTask,
				choices: [
					{
						label: 'Mark it blocked',
						description: null,
						changes: [{ change: 'block_task', target_id: staleTask }]
					}
				],
				recommended_choice: 0
			},
			{
				question: 'The venue booking has no owner. Block it?',
				context: null,
				subject_type: 'task',
				subject_id: finishedTask,
				choices: [
					{
						label: 'Mark it blocked',
						description: null,
						changes: [{ change: 'block_task', target_id: finishedTask }]
					}
				],
				recommended_choice: 0
			}
		]);
		check('three more cards saved', second.cards.length === 3, second.dropped);
		const secondCard = (subject: string) =>
			must(
				second.cards.find(
					(row) => row.preview?.audit_recommendation?.target_entity_id === subject
				),
				`card for ${subject}`
			);
		const keepCard = secondCard(keepTask);

		// 7. An answer that changed after the Inbox showed it is refused, not applied unseen.
		const staleCard = secondCard(staleTask);
		const stalePick = await pick(home, staleCard.id, 'c1', '0000000000000000');
		check(
			'an answer rewritten since it was shown is refused as changed',
			outcome(stalePick) === 'changed' &&
				(await readTask(staleTask)).state_key === 'todo' &&
				(await suggestion(staleCard.id)).status === 'pending',
			stalePick
		);

		// 8. A record that changed since the audit asked: the pick is refused.
		const finishedCard = secondCard(finishedTask);
		await admin.from('onto_tasks').update({ state_key: 'done' }).eq('id', finishedTask);
		const finishedPick = await pick(home, finishedCard.id, 'c1');
		check(
			'a task finished by hand is not reopened by a stale answer',
			outcome(finishedPick) === 'changed' &&
				(await readTask(finishedTask)).state_key === 'done',
			finishedPick
		);
		const keepPick = await pick(home, keepCard.id, 'keep');
		const kept = await readTask(keepTask);
		const keepRow = await suggestion(keepCard.id);
		check(
			'"Keep as is" changed nothing and closed the card',
			!kept.archived_at && !kept.deleted_at && keepRow.status === 'rejected',
			{ keepPick, kept, keepRow }
		);
		const declined = await loadDeclinedChangeKeys(home);
		check('the kept record is remembered', declined.has(`subject:task:${keepTask}`), [
			...declined
		]);
		const ctx = must(await loadLoopContext(home), 'loop context');
		const again = buildAuditChildSuggestionDrafts({
			auditId: 'e2e',
			runId: 'e2e',
			projectId: home,
			packet: {
				decisions: [
					{
						question: 'Second print vendor: archive it?',
						context: null,
						subject_type: 'task',
						subject_id: keepTask,
						choices: [
							{
								label: 'Mark it blocked',
								description: null,
								changes: [{ change: 'block_task', target_id: keepTask }]
							}
						],
						recommended_choice: 0
					}
				],
				recommendations: [],
				evidenceRefs: []
			} as never,
			ctx,
			facts: second.facts
		});
		const settled = settleAuditChangeDrafts({
			drafts: again.drafts,
			openRows: [],
			declinedChangeKeys: declined
		});
		check(
			'the next audit does not ask about it again, even with a different answer',
			settled.fresh.length === 0 && settled.dropped.declined_before === 1,
			settled.dropped
		);
	} finally {
		await dropQueuedJobs(admin, owner.userId, startedAt);
		if (keep) {
			console.log(`kept fixtures: ${projectIds.join(', ')}`);
		} else {
			for (const id of projectIds) {
				await admin.from('project_suggestions').delete().eq('project_id', id);
				await admin.from('project_loop_runs').delete().eq('project_id', id);
				const { error } = await admin.from('onto_projects').delete().eq('id', id);
				if (error) console.log(`could not delete fixture project ${id}: ${error.message}`);
			}
			await dropQueuedJobs(admin, owner.userId, startedAt);
			console.log('fixtures deleted');
		}
	}

	console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
	process.exit(failures ? 1 : 0);
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
