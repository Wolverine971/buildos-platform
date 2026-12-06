// apps/web/src/lib/services/agentic-chat-v2/reach-tools.live.test.ts
//
// Free live check of the two reach tools (open_item, list_items) against the real database,
// as the "BuildOS Test" account. No model call. It adds a sample parent project, a
// sub-project, a goal, a plan, four tasks, the links between them and one assignment, runs
// the tools through the same access adapter the web uses, then deletes the samples.
// Skipped unless asked for:
//   REACH_LIVE=1 pnpm --filter @buildos/web exec vitest run \
//     src/lib/services/agentic-chat-v2/reach-tools.live.test.ts
//
// This writes to the production database. Seeding and cleanup use the all-access client,
// scoped to the test account; the tools read with the test account's own signed-in client.
import { describe, expect, it } from 'vitest';
import { createClient, type PostgrestSingleResponse, type SupabaseClient } from '@supabase/supabase-js';
import { listItems, openItem } from '@buildos/agentic-chat-runtime/tools';
import { createWebAgenticChatToolAccessAdapter } from '$lib/services/agentic-chat/tools/core/executors/web-access-adapter';
import type { Database } from '@buildos/shared-types';

const RUN = process.env.REACH_LIVE === '1';
const PREFIX = 'Reach sample:';
const TEST_EMAIL_DOMAIN = '@example.com';

type Db = SupabaseClient<Database>;
type TestAccountsModule = {
	createAdmin: (env: Record<string, string>) => Db;
	readWebEnv: () => Record<string, string>;
	dropQueuedJobs: (admin: Db, userId: string, since: string) => Promise<void>;
	TEST_ACCOUNTS: { main: { emailKey: string; passwordKey: string } };
};

function must<T>(
	what: string,
	result: PostgrestSingleResponse<T>
): NonNullable<T> {
	if (result.error) throw new Error(`${what} failed: ${result.error.message}`);
	if (result.data == null) throw new Error(`${what} failed: no row came back`);
	return result.data;
}

describe.runIf(RUN)('reach tools, live', () => {
	it('opens any id and lists under any place', { timeout: 120_000 }, async () => {
		const { createAdmin, readWebEnv, dropQueuedJobs, TEST_ACCOUNTS } = (await import(
			'../../../../scripts/lib/test-accounts.mjs' as string
		)) as TestAccountsModule;
		const env = readWebEnv();
		const email = (env[TEST_ACCOUNTS.main.emailKey] ?? '').trim().toLowerCase();
		const password = env[TEST_ACCOUNTS.main.passwordKey];
		if (!email.endsWith(TEST_EMAIL_DOMAIN))
			throw new Error(`${TEST_ACCOUNTS.main.emailKey} must end in ${TEST_EMAIL_DOMAIN}`);
		if (!password) throw new Error(`${TEST_ACCOUNTS.main.passwordKey} is not set`);

		const admin = createAdmin(env);
		const asUser: Db = createClient<Database>(
			env.PUBLIC_SUPABASE_URL!,
			env.PUBLIC_SUPABASE_ANON_KEY!,
			{ auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }
		);
		const signedIn = await asUser.auth.signInWithPassword({ email, password });
		if (signedIn.error || !signedIn.data.user) throw new Error('sign in failed');
		const USER = signedIn.data.user.id;
		const ACTOR = must(
			'find the test actor',
			await admin.from('onto_actors').select('id').eq('user_id', USER).limit(1).maybeSingle()
		).id;

		// Leftovers from a run that died before cleanup (children first: a parent cannot go
		// while a sub-project still points at it).
		const sweep = async () => {
			const old = await admin
				.from('onto_projects')
				.select('id, parent_project_id')
				.eq('created_by', ACTOR)
				.like('name', `${PREFIX}%`);
			const ids = (old.data ?? []).map((row) => row.id);
			if (!ids.length) return ids;
			await admin.from('onto_edges').delete().in('project_id', ids);
			await admin.from('onto_task_assignees').delete().in('project_id', ids);
			await admin
				.from('onto_projects')
				.delete()
				.in('id', ids)
				.not('parent_project_id', 'is', null);
			await admin.from('onto_projects').delete().in('id', ids);
			return ids;
		};
		await sweep();

		const startedAt = new Date().toISOString();
		const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
		let failure: unknown = null;
		try {
			const parent = must(
				'create the parent project',
				await admin
					.from('onto_projects')
					.insert({
						name: `${PREFIX} Harbor`,
						type_key: 'project.base',
						created_by: ACTOR
					})
					.select('id, name')
					.single()
			);
			const child = must(
				'create the sub-project',
				await admin
					.from('onto_projects')
					.insert({
						name: `${PREFIX} Harbor Holiday`,
						type_key: 'project.base',
						created_by: ACTOR
					})
					.select('id, name')
					.single()
			);
			must(
				'add the test account as owner of both',
				await admin
					.from('onto_project_members')
					.upsert(
						[parent.id, child.id].map((project_id) => ({
							project_id,
							actor_id: ACTOR,
							role_key: 'owner',
							access: 'admin'
						})),
						{ onConflict: 'project_id,actor_id' }
					)
					.select('project_id')
			);
			// Nesting goes through the app's own call: the parent column is protected.
			const nested = await asUser.rpc('onto_project_set_parent_atomic', {
				p_project_id: child.id,
				p_parent_project_id: parent.id
			});
			if (nested.error)
				throw new Error(`nest the sub-project failed: ${nested.error.message}`);
			const goal = must(
				'create the goal',
				await admin
					.from('onto_goals')
					.insert({ project_id: parent.id, name: 'Reach 40k a month', created_by: ACTOR })
					.select('id')
					.single()
			);
			const plan = must(
				'create the plan',
				await admin
					.from('onto_plans')
					.insert({
						project_id: parent.id,
						name: 'Operations cadence',
						type_key: 'plan.default',
						created_by: ACTOR
					})
					.select('id')
					.single()
			);
			const tasks = must(
				'create the tasks',
				await admin
					.from('onto_tasks')
					.insert([
						{
							project_id: parent.id,
							created_by: ACTOR,
							title: 'Sign the grinder lease',
							due_at: day(5)
						},
						{
							project_id: parent.id,
							created_by: ACTOR,
							title: 'Renew business insurance',
							due_at: day(-2)
						},
						{ project_id: parent.id, created_by: ACTOR, title: 'Unfiled parent task' },
						{
							project_id: child.id,
							created_by: ACTOR,
							title: 'Book gift box photographer',
							due_at: day(-1)
						}
					])
					.select('id, title')
			);
			const byTitle = (title: string) => {
				const row = tasks.find((task) => task.title === title);
				if (!row) throw new Error(`task "${title}" did not come back`);
				return row;
			};
			const lease = byTitle('Sign the grinder lease');
			const insurance = byTitle('Renew business insurance');
			const photographer = byTitle('Book gift box photographer');
			must(
				'link goal, plan and tasks',
				await admin
					.from('onto_edges')
					.insert([
						{
							project_id: parent.id,
							src_kind: 'goal',
							src_id: goal.id,
							rel: 'has_plan',
							dst_kind: 'plan',
							dst_id: plan.id
						},
						{
							project_id: parent.id,
							src_kind: 'plan',
							src_id: plan.id,
							rel: 'has_task',
							dst_kind: 'task',
							dst_id: lease.id
						}
					])
					.select('id')
			);
			must(
				'assign one task to the test account',
				await admin
					.from('onto_task_assignees')
					.insert({
						project_id: parent.id,
						task_id: lease.id,
						assignee_actor_id: ACTOR,
						assigned_by_actor_id: ACTOR
					})
					.select('id')
			);
			await dropQueuedJobs(admin, USER, startedAt).catch(() => undefined);

			const context = {
				client: asUser,
				access: createWebAgenticChatToolAccessAdapter({
					supabase: asUser,
					getActorId: async () => ACTOR
				}),
				userId: USER,
				timezone: 'America/New_York'
			};

			// open_item: an id with no kind given.
			const opened = await openItem(context as never, { id: lease.id } as never);
			expect(opened.kind, 'open_item names the kind').toBe('task');
			expect(
				String(opened.where_it_sits?.line),
				'open_item says where the task sits'
			).toContain('Reach 40k a month');
			expect(String(opened.where_it_sits?.line)).toContain('Operations cadence');

			const openedGoal = await openItem(context as never, { id: goal.id } as never);
			expect(openedGoal.kind).toBe('goal');
			expect(
				JSON.stringify(openedGoal.inside ?? {}),
				'a goal shows what is inside it'
			).toContain('Operations cadence');

			const openedChild = await openItem(context as never, { id: child.id } as never);
			expect(openedChild.kind).toBe('project');
			expect(
				String(openedChild.where_it_sits?.line),
				'a sub-project names its parent'
			).toContain(`${PREFIX} Harbor`);

			// list_items: overdue under the parent includes the sub-project.
			const overdue = await listItems(
				context as never,
				{ under: parent.id, kind: 'task', state: 'overdue' } as never
			);
			const overdueTitles = (overdue.items ?? overdue.rows ?? []).map(
				(row: { title: string }) => row.title
			);
			expect(overdueTitles, 'overdue under the parent').toContain('Renew business insurance');
			expect(overdueTitles, 'sub-project rows are included').toContain(
				'Book gift box photographer'
			);
			expect(overdueTitles).not.toContain('Sign the grinder lease');

			// list_items: assigned to me (the join that had only run against a fake client).
			const mine = await listItems(
				context as never,
				{ under: parent.id, kind: 'task', assigned_to_me: true } as never
			);
			const mineRows = mine.items ?? mine.rows ?? [];
			expect(
				mineRows.map((row: { title: string }) => row.title),
				'assigned to me'
			).toEqual(['Sign the grinder lease']);
			expect(
				JSON.stringify(mineRows[0]),
				'the row names its assignee and where it sits'
			).toContain('Operations cadence');

			// list_items: under a goal reaches tasks under its plan.
			const underGoal = await listItems(
				context as never,
				{ under: goal.id, kind: 'task', state: 'any' } as never
			);
			expect(
				(underGoal.items ?? underGoal.rows ?? []).map((row: { title: string }) => row.title)
			).toEqual(['Sign the grinder lease']);

			console.log(
				'open_item(task):',
				JSON.stringify({ kind: opened.kind, where: opened.where_it_sits?.line })
			);
			console.log('list_items(overdue under parent):', JSON.stringify(overdue).slice(0, 900));
			console.log('ids used:', insurance.id, photographer.id);
		} catch (error) {
			failure = error;
		}
		await dropQueuedJobs(admin, USER, startedAt).catch(() => undefined);
		await sweep();
		const left = await admin
			.from('onto_projects')
			.select('id')
			.eq('created_by', ACTOR)
			.like('name', `${PREFIX}%`);
		if ((left.data ?? []).length > 0)
			throw new Error(
				`Cleanup did not finish: sample projects left in the test account: ${(left.data ?? []).map((row) => row.id).join(', ')}`
			);
		if (failure) throw failure;
	});
});
