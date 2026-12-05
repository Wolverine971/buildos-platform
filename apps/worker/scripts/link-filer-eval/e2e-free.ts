// apps/worker/scripts/link-filer-eval/e2e-free.ts
// FREE end-to-end check of the link filer on production, on the "BuildOS Test" account only.
// Real trigger, real queue, real relationship save path (onto_apply_relationship_plan_atomic),
// real decision record, project log and chat note. The decision model is replaced by a scripted
// answer, so nothing is paid. Everything it creates is deleted at the end (pass or fail).
//
//   cd apps/worker && pnpm exec tsx scripts/link-filer-eval/e2e-free.ts
import { createClient } from '@supabase/supabase-js';
import { processLinkFilerJob } from '../../src/workers/link-filer/linkFilerWorker';
import { env } from './env';

const db = createClient(env('PUBLIC_SUPABASE_URL'), env('PRIVATE_SUPABASE_SERVICE_KEY'), {
	auth: { persistSession: false }
});

const checks: Array<[string, boolean]> = [];
const check = (label: string, ok: boolean) => {
	checks.push([label, ok]);
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
};
const must = <T>(result: { data: T; error: { message: string } | null }, what: string): T => {
	if (result.error) throw new Error(`${what}: ${result.error.message}`);
	return result.data;
};

/** Scripted model: picks the option whose description names `homeTitle`, at probability `p`. */
function scriptedDecider(homeTitle: string, p: number) {
	const calls: any[] = [];
	return {
		calls,
		decide: async (body: any) => {
			calls.push(body);
			const answers: Record<string, unknown> = {};
			for (const [name, question] of Object.entries<any>(body.questions)) {
				const keys = Object.keys(question.criteria);
				const target =
					keys.find((k) => String(question.criteria[k]).includes(homeTitle)) ?? 'none';
				const probabilities: Record<string, number> = {};
				for (const k of keys) probabilities[k] = (1 - p) / Math.max(keys.length - 1, 1);
				probabilities[target] = p;
				answers[name] = { type: 'choice', probabilities };
			}
			return { ok: true, answers, receipt: { costUsd: 0 } } as any;
		}
	};
}

const job = (userId: string, projectId: string) =>
	({
		id: 'e2e',
		userId,
		data: { userId, projectId },
		signal: new AbortController().signal,
		log: async (line: string) => console.log(`      job: ${line}`)
	}) as any;

async function main() {
	const email = env('AGENTIC_TEST_USER_EMAIL');
	const user = must(
		await db.from('users').select('id, name').eq('email', email).single(),
		'test user'
	) as { id: string; name: string };
	const actor = must(
		await db.from('onto_actors').select('id').eq('user_id', user.id).single(),
		'test actor'
	) as { id: string };
	console.log(`Test account: ${user.name}`);

	const created: {
		projectId?: string;
		sessionId?: string;
		flagExisted?: boolean;
		flagWas?: boolean;
	} = {};
	try {
		const { data: flagBefore } = await db
			.from('feature_flags')
			.select('id, enabled')
			.eq('user_id', user.id)
			.eq('feature_name', 'link_filer')
			.maybeSingle();
		created.flagExisted = Boolean(flagBefore);
		created.flagWas = (flagBefore as { enabled?: boolean } | null)?.enabled;
		must(
			await db.from('feature_flags').upsert(
				{
					user_id: user.id,
					feature_name: 'link_filer',
					enabled: true,
					enabled_at: new Date().toISOString()
				},
				{ onConflict: 'user_id,feature_name' }
			),
			'flag on'
		);

		const project = must(
			await db
				.from('onto_projects')
				.insert({
					name: 'Link filer e2e (delete me)',
					type_key: 'project.default',
					created_by: actor.id,
					state_key: 'active'
				})
				.select('id')
				.single(),
			'project'
		) as { id: string };
		created.projectId = project.id;
		const P = project.id;

		const goal = must(
			await db
				.from('onto_goals')
				.insert({ project_id: P, name: 'Launch the Lantern podcast', created_by: actor.id })
				.select('id')
				.single(),
			'goal'
		) as { id: string };
		const planLaunch = must(
			await db
				.from('onto_plans')
				.insert({
					project_id: P,
					name: 'Season 1 launch plan',
					type_key: 'plan.default',
					created_by: actor.id
				})
				.select('id')
				.single(),
			'plan'
		) as { id: string };
		const planAds = must(
			await db
				.from('onto_plans')
				.insert({
					project_id: P,
					name: 'Sponsor outreach',
					type_key: 'plan.default',
					created_by: actor.id
				})
				.select('id')
				.single(),
			'plan 2'
		) as { id: string };
		must(
			await db.from('onto_edges').insert([
				{
					project_id: P,
					src_kind: 'goal',
					src_id: goal.id,
					rel: 'has_plan',
					dst_kind: 'plan',
					dst_id: planLaunch.id
				},
				{
					project_id: P,
					src_kind: 'goal',
					src_id: goal.id,
					rel: 'has_plan',
					dst_kind: 'plan',
					dst_id: planAds.id
				}
			]),
			'plan links'
		);

		// The chat that "made" the new task.
		const session = must(
			await db
				.from('chat_sessions')
				.insert({
					user_id: user.id,
					context_type: 'project',
					entity_id: P,
					title: 'Link filer e2e'
				} as never)
				.select('id')
				.single(),
			'chat session'
		) as { id: string };
		created.sessionId = session.id;
		must(
			await db.from('chat_messages').insert({
				session_id: session.id,
				user_id: user.id,
				role: 'user',
				content: 'Add a task to record the episode one intro for the launch'
			}),
			'user message'
		);

		const loose = must(
			await db
				.from('onto_tasks')
				.insert({
					project_id: P,
					title: 'Record the episode one intro',
					created_by: actor.id,
					state_key: 'todo'
				})
				.select('id')
				.single(),
			'loose task'
		) as { id: string };
		must(
			await db.from('onto_project_logs').insert({
				project_id: P,
				entity_type: 'task',
				entity_id: loose.id,
				action: 'created',
				changed_by: user.id,
				changed_by_actor_id: actor.id,
				change_source: 'agent_call',
				chat_session_id: session.id
			}),
			'create log'
		);

		// A task the person already placed (under Sponsor outreach): must not be asked or moved.
		const placed = must(
			await db
				.from('onto_tasks')
				.insert({
					project_id: P,
					title: 'Email three sponsors',
					created_by: actor.id,
					state_key: 'todo'
				})
				.select('id')
				.single(),
			'placed task'
		) as { id: string };
		must(
			await db.from('onto_edges').insert({
				project_id: P,
				src_kind: 'plan',
				src_id: planAds.id,
				rel: 'has_task',
				dst_kind: 'task',
				dst_id: placed.id
			}),
			'placed link'
		);

		// 1. The real trigger queued exactly one delayed run for the project.
		const queued = must(
			await db
				.from('queue_jobs')
				.select('id, status, scheduled_for')
				.eq('dedup_key', `link_filer:${P}`),
			'queue read'
		) as Array<{ id: string; status: string; scheduled_for: string }>;
		check(
			'trigger queued one delayed run for the project',
			queued.length === 1 &&
				queued[0]!.status === 'pending' &&
				Date.parse(queued[0]!.scheduled_for) > Date.now() + 60_000
		);
		// The deployed worker doesn't know this job type yet: remove the pending row now.
		await db
			.from('queue_jobs')
			.delete()
			.eq('dedup_key', `link_filer:${P}`)
			.eq('status', 'pending');

		// 2. Run the job: real database, scripted model.
		const decider = scriptedDecider('Season 1 launch plan', 0.93);
		const result = await processLinkFilerJob(job(user.id, P), {
			supabase: db,
			jev: decider as any
		});
		console.log(`      result: ${JSON.stringify(result)}`);
		check('job filed one item', result.outcome === 'filed' && result.filed === 1);
		const askedTitles = decider.calls.flatMap((c) => c.state.items.map((i: any) => i.title));
		check(
			'only the unplaced task was asked (not the placed one, not the plans)',
			JSON.stringify(askedTitles) === JSON.stringify(['Record the episode one intro'])
		);
		check(
			'the chat request rode along as the clue',
			String(decider.calls[0]?.state.items[0]?.requested_by_user ?? '').includes(
				'episode one intro'
			)
		);

		const edges = must(
			await db
				.from('onto_edges')
				.select('id, src_kind, src_id, rel, dst_kind, dst_id')
				.eq('project_id', P),
			'edges'
		) as any[];
		check(
			'task now sits under the launch plan (plan has_task task)',
			edges.some(
				(e) => e.src_id === planLaunch.id && e.rel === 'has_task' && e.dst_id === loose.id
			)
		);
		check(
			'the placed task was left exactly where the person put it',
			edges.filter((e) => e.dst_id === placed.id).length === 1 &&
				edges.some((e) => e.src_id === planAds.id && e.dst_id === placed.id)
		);

		const decision = must(
			await db.from('link_filing_decisions').select('*').eq('item_id', loose.id).single(),
			'decision'
		) as any;
		check(
			'decision recorded with its home, chat and the link it wrote',
			decision.outcome === 'filed' &&
				decision.target_id === planLaunch.id &&
				decision.chat_session_id === session.id &&
				decision.edges_written.length === 1 &&
				decision.policy_version === 'link-filer-v2'
		);

		const logs = must(
			await db
				.from('onto_project_logs')
				.select('change_source, after_data')
				.eq('project_id', P)
				.eq('entity_id', loose.id)
				.eq('change_source', 'link_filer'),
			'logs'
		) as any[];
		check(
			'filing shows in project activity',
			logs.length === 1 && logs[0].after_data?.filed_under?.title === 'Season 1 launch plan'
		);

		const notes = must(
			await db
				.from('chat_messages')
				.select('content, metadata')
				.eq('session_id', session.id)
				.eq('role', 'assistant'),
			'notes'
		) as any[];
		check(
			'the chat that made it got one note naming the plan',
			notes.length === 1 &&
				notes[0].content.includes('Season 1 launch plan') &&
				notes[0].metadata?.source === 'link_filer'
		);
		console.log(`      note: ${notes[0]?.content.replace(/\n/g, ' / ')}`);

		// 3. Run again: nothing left to file, no model call, no second note.
		const again = scriptedDecider('Season 1 launch plan', 0.93);
		const second = await processLinkFilerJob(job(user.id, P), {
			supabase: db,
			jev: again as any
		});
		const notesAfter = must(
			await db
				.from('chat_messages')
				.select('id')
				.eq('session_id', session.id)
				.eq('role', 'assistant'),
			'notes 2'
		) as any[];
		check(
			'second run: nothing to file, no model call, no new note',
			second.outcome === 'nothing_to_file' &&
				again.calls.length === 0 &&
				notesAfter.length === 1
		);

		// 4. A person moves it elsewhere: the filer never moves it back.
		await db.from('onto_edges').delete().eq('src_id', planLaunch.id).eq('dst_id', loose.id);
		const third = scriptedDecider('Season 1 launch plan', 0.99);
		const thirdResult = await processLinkFilerJob(job(user.id, P), {
			supabase: db,
			jev: third as any
		});
		check(
			'after a person unlinks it, the filer leaves it alone',
			thirdResult.outcome === 'nothing_to_file' && third.calls.length === 0
		);

		// 5. Flag off: the run does nothing.
		await db
			.from('feature_flags')
			.update({ enabled: false })
			.eq('user_id', user.id)
			.eq('feature_name', 'link_filer');
		const off = await processLinkFilerJob(job(user.id, P), {
			supabase: db,
			jev: scriptedDecider('x', 0.9) as any
		});
		check('flag off: skipped', off.outcome === 'skipped');
	} finally {
		// Leave the test account empty.
		if (created.projectId) {
			const P = created.projectId;
			await db.from('queue_jobs').delete().like('dedup_key', `link_filer:${P}%`);
			await db.from('link_filing_decisions').delete().eq('project_id', P);
			await db.from('onto_project_logs').delete().eq('project_id', P);
			await db.from('onto_edges').delete().eq('project_id', P);
			for (const table of ['onto_tasks', 'onto_plans', 'onto_goals'])
				await db.from(table).delete().eq('project_id', P);
			const { error } = await db.from('onto_projects').delete().eq('id', P);
			if (error) console.log(`cleanup: project delete failed (${error.message})`);
		}
		if (created.sessionId) {
			await db.from('chat_messages').delete().eq('session_id', created.sessionId);
			await db.from('chat_sessions').delete().eq('id', created.sessionId);
		}
		// Put the account's switch back as it was (the test accounts keep the filer off).
		if (!created.flagExisted)
			await db
				.from('feature_flags')
				.delete()
				.eq('user_id', user.id)
				.eq('feature_name', 'link_filer');
		else
			await db
				.from('feature_flags')
				.update({ enabled: created.flagWas ?? false })
				.eq('user_id', user.id)
				.eq('feature_name', 'link_filer');
		const { count } = await db
			.from('onto_projects')
			.select('id', { count: 'exact', head: true })
			.eq('id', created.projectId ?? '00000000-0000-0000-0000-000000000000');
		console.log(`cleanup: test project rows left = ${count ?? 0}`);
	}
	const failed = checks.filter(([, ok]) => !ok).length;
	console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
	process.exit(failed ? 1 : 0);
}

void main().catch((error) => {
	console.error(error);
	process.exit(1);
});
