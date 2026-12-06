// apps/web/src/lib/services/agentic-chat-v2/prompt-ladder.dump.test.ts
//
// The prompt ladder: what the AI receives at each chat level (Workspace, one project, one
// task, one doc, the daily brief, calendar, one person), built from real loaded context for
// the "BuildOS Test" account. Free: no model call. It adds a sample project and contact,
// builds each level's system prompt, deletes the samples, writes the levels as JSON, and
// then checks them (so it doubles as a check that each level gets its blocks and tools).
// Skipped unless asked for:
//   PROMPT_LADDER_OUT=/abs/path/ladder.json pnpm --filter @buildos/web exec vitest run \
//     src/lib/services/agentic-chat-v2/prompt-ladder.dump.test.ts
// The brief level needs a brief on the account (the brief worker makes one daily).
//
// This writes to the production database. The samples are seeded and deleted with the
// all-access client, scoped to the test account; context is loaded with the test
// account's own signed-in client, the way a real chat loads it, so sharing rules apply.
import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { createClient, type PostgrestSingleResponse, type SupabaseClient } from '@supabase/supabase-js';
import { buildLitePromptEnvelope } from '$lib/services/agentic-chat-lite/prompt';
import { loadFastChatPromptContext } from './context-loader';
import { loadKnowledgeFocusForTurn } from './knowledge-focus.server';
import { loadAssignedOpenTasks } from '@buildos/agentic-chat-runtime/context';
import {
	getGatewayDirectToolNamesForProfile,
	resolveGatewaySurfaceProfileForContextType
} from '@buildos/agentic-chat-runtime/catalog';
import type { ChatContextType, Database, ProjectFocus } from '@buildos/shared-types';

const OUT = process.env.PROMPT_LADDER_OUT;

/** Every sample row's name starts with this, so a later run can find and remove leftovers. */
const SAMPLE_PREFIX = 'Ladder sample:';
const SAMPLE_PROJECT_NAME = `${SAMPLE_PREFIX} Spring Launch`;
const SAMPLE_PERSON_NAME = `${SAMPLE_PREFIX} Sam Lee`;
// A second project, so the project level can show "the user's other projects".
const SAMPLE_OTHER_PROJECT_NAME = `${SAMPLE_PREFIX} Side Project`;
// The focused sample task is filed under this plan, which is under this goal, so the task
// level can show where the task sits.
const SAMPLE_GOAL_NAME = '100 beta users';
const SAMPLE_PLAN_NAME = 'Beta rollout';
/** Test accounts live on a domain that cannot receive mail (scripts/lib/test-accounts.mjs). */
const TEST_EMAIL_DOMAIN = '@example.com';

type Db = SupabaseClient<Database>;

/** The parts of apps/web/scripts/lib/test-accounts.mjs used here (it has no types of its own). */
type TestAccountsModule = {
	createAdmin: (env: Record<string, string>) => Db;
	readWebEnv: () => Record<string, string>;
	dropQueuedJobs: (admin: Db, userId: string, since: string) => Promise<void>;
	TEST_ACCOUNTS: { main: { emailKey: string; passwordKey: string } };
};

type LevelKey = 'workspace' | 'project' | 'task' | 'document' | 'brief' | 'calendar' | 'person';

type Level = {
	key: LevelKey;
	label: string;
	contextType: ChatContextType;
	entityId?: string;
	projectFocus?: ProjectFocus;
	person?: string;
};

type SectionDump = { id: string; title: string; chars: number; tokens: number; content: string };

type LevelDump = Level & { profile: string; tools: string[]; sections: SectionDump[] };

/**
 * Checks for one level, by level key. Every level also gets the "has tools" check below.
 * Add a level's check here in one line, for example `calendar: (level) => ...`.
 */
const checks: Partial<Record<LevelKey, (level: LevelDump) => void>> = {
	// A project chat did not know the person's other projects existed until 2026-12-04.
	project: (level) => {
		expect(level.sections.length, 'the project level has prompt sections').toBeGreaterThan(0);
		expect(
			level.sections.find((section) => section.id === 'viewer_scope')?.content ?? '',
			"the project level names the user's other projects"
		).toContain(SAMPLE_OTHER_PROJECT_NAME);
	},
	// A chat opened on one task did not know its goal, its plan or who had it until 2026-12-05.
	task: (level) => {
		expect(
			level.sections.map((section) => section.id),
			'the task level says where the task sits'
		).toContain('you_are_here');
		const here = level.sections.find((section) => section.id === 'you_are_here')?.content ?? '';
		expect(here, "the task level names the task's goal").toContain(SAMPLE_GOAL_NAME);
		expect(here, "the task level names the task's plan").toContain(SAMPLE_PLAN_NAME);
		expect(here, 'the task level says who the task is assigned to').toContain('Assigned to: ');
		expect(here, 'the task level names the task beside it').toContain('Write the launch post');
	},
	// The brief level only exists when the account has a brief, so this runs only then.
	brief: (level) =>
		expect(
			level.sections.map((section) => section.id),
			'the brief level carries the brief itself'
		).toContain('daily_brief'),
	// A calendar chat loaded nothing about the calendar until 2026-12-04.
	calendar: (level) =>
		expect(
			level.sections.map((section) => section.id),
			'the calendar level carries the calendar'
		).toContain('calendar_view')
};

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** The rows of a database call, or a clear error naming the step that failed. */
function must<T>(
	what: string,
	result: PostgrestSingleResponse<T>
): NonNullable<T> {
	if (result.error) throw new Error(`${what} failed: ${result.error.message}`);
	if (result.data == null) throw new Error(`${what} failed: no row came back`);
	return result.data;
}

describe.runIf(Boolean(OUT))('prompt ladder dump', () => {
	it('dumps', { timeout: 120_000 }, async () => {
		const { createAdmin, readWebEnv, dropQueuedJobs, TEST_ACCOUNTS } = (await import(
			'../../../../scripts/lib/test-accounts.mjs' as string
		)) as TestAccountsModule;
		const env = readWebEnv();
		const email = (env[TEST_ACCOUNTS.main.emailKey] ?? '').trim().toLowerCase();
		const password = env[TEST_ACCOUNTS.main.passwordKey];
		// Same guard the scripts use: never sign in as, or delete rows of, a real person.
		if (!email.endsWith(TEST_EMAIL_DOMAIN))
			throw new Error(`${TEST_ACCOUNTS.main.emailKey} must end in ${TEST_EMAIL_DOMAIN}`);
		if (!password)
			throw new Error(`${TEST_ACCOUNTS.main.passwordKey} is not set in apps/web/.env`);
		const supabaseUrl = env.PUBLIC_SUPABASE_URL;
		const anonKey = env.PUBLIC_SUPABASE_ANON_KEY;
		if (!supabaseUrl || !anonKey)
			throw new Error(
				'PUBLIC_SUPABASE_URL or PUBLIC_SUPABASE_ANON_KEY is not set in apps/web/.env'
			);

		// Seeding and cleanup only.
		const admin = createAdmin(env);
		// What a real chat loads with (worker-turn-preparation.server.ts passes the person's
		// client), so the ladder shows what the signed-in person can see. Not signed out at
		// the end: that would end the test account's sessions in other running checks.
		const asUser: Db = createClient<Database>(supabaseUrl, anonKey, {
			auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
		});
		const signedIn = await asUser.auth.signInWithPassword({ email, password });
		if (signedIn.error || !signedIn.data.user)
			throw new Error(
				`sign in as the test account failed: ${signedIn.error?.message ?? 'no user came back'}`
			);
		const USER = signedIn.data.user.id;
		const actor = must(
			'find the test account actor',
			await admin.from('onto_actors').select('id').eq('user_id', USER).limit(1).maybeSingle()
		);
		const ACTOR = actor.id;

		// Leftovers from an earlier run that died before its cleanup. Both deletes are tied
		// to the test account's own actor and user id, so no other account's rows can match.
		must(
			'sweep of leftover sample projects',
			await admin
				.from('onto_projects')
				.delete()
				.eq('created_by', ACTOR)
				.like('name', `${SAMPLE_PREFIX}%`)
				.select('id')
		);
		must(
			'sweep of leftover sample people',
			await admin
				.from('knowledge_entities')
				.delete()
				.eq('owner_user_id', USER)
				.like('name', `${SAMPLE_PREFIX}%`)
				.select('id')
		);

		const startedAt = new Date().toISOString();
		const now = Date.now();
		const day = (n: number) => new Date(now + n * 86_400_000).toISOString();
		// Everything this run adds, recorded the moment it exists. Tasks, the document, the
		// goal, the plan and the membership go away with their project. So do the links and
		// the assignment, but those two are also deleted by project id and read back below.
		const created = { projectIds: [] as string[], personIds: [] as string[] };
		const out: LevelDump[] = [];
		// The sample project has one member, so no level runs the "assigned to you" read a
		// shared project makes. It is run once here on its own, against the same rows.
		let assignedToTestAccount: string[] | null = null;
		let focusTaskId: string | null = null;
		// New tasks queue background work (a paid model call per task). The samples do not
		// need it, so it is dropped before a worker picks it up. Not being able to drop it
		// is logged, not fatal: the samples still have to be deleted.
		const dropSampleJobs = () =>
			dropQueuedJobs(admin, USER, startedAt).catch((error: unknown) =>
				console.log(`could not drop the samples' queued jobs: ${messageOf(error)}`)
			);
		let failure: unknown = null;
		let failed = false;

		try {
			const project = must(
				'create the sample project',
				await admin
					.from('onto_projects')
					.insert({
						name: SAMPLE_PROJECT_NAME,
						type_key: 'project.base',
						created_by: ACTOR,
						description: 'Launch the beta to 100 users by mid January.'
					})
					.select('id, name')
					.single()
			);
			created.projectIds.push(project.id);
			const otherProject = must(
				'create the second sample project',
				await admin
					.from('onto_projects')
					.insert({
						name: SAMPLE_OTHER_PROJECT_NAME,
						type_key: 'project.base',
						created_by: ACTOR,
						description: 'A second project, to be named from inside the first.'
					})
					.select('id')
					.single()
			);
			created.projectIds.push(otherProject.id);
			must(
				'add the test account to the sample project',
				await admin
					.from('onto_project_members')
					.upsert(
						[
							{
								project_id: project.id,
								actor_id: ACTOR,
								role_key: 'owner',
								access: 'admin'
							}
						],
						{ onConflict: 'project_id,actor_id' }
					)
					.select('project_id')
			);
			const tasks = must(
				'create the sample tasks',
				await admin
					.from('onto_tasks')
					.insert([
						{
							project_id: project.id,
							created_by: ACTOR,
							title: 'Send beta invites',
							due_at: day(-1),
							priority: 1
						},
						{
							project_id: project.id,
							created_by: ACTOR,
							title: 'Write the launch post',
							due_at: day(3)
						},
						{
							project_id: project.id,
							created_by: ACTOR,
							title: 'Record the demo video'
						}
					])
					.select('id, title')
			);
			// Rows come back in no promised order: pick the focused task by its title.
			const focusTask = tasks.find((task) => task.title === 'Send beta invites');
			if (!focusTask) throw new Error('create the sample tasks failed: no task came back');
			focusTaskId = focusTask.id;
			// A second task under the same plan, so the task level has something beside it.
			const besideTask = tasks.find((task) => task.title === 'Write the launch post');
			if (!besideTask)
				throw new Error('create the sample tasks failed: the second task is missing');
			const doc = must(
				'create the sample document',
				await admin
					.from('onto_documents')
					.insert({
						project_id: project.id,
						title: 'Launch plan',
						type_key: 'document.default',
						created_by: ACTOR,
						content: '# Launch plan\n\nWeek 1: invites. Week 2: post and video.'
					})
					.select('id, title')
					.single()
			);
			const goal = must(
				'create the sample goal',
				await admin
					.from('onto_goals')
					.insert({
						project_id: project.id,
						name: SAMPLE_GOAL_NAME,
						created_by: ACTOR,
						target_date: day(40)
					})
					.select('id')
					.single()
			);
			const plan = must(
				'create the sample plan',
				await admin
					.from('onto_plans')
					.insert({
						project_id: project.id,
						name: SAMPLE_PLAN_NAME,
						type_key: 'plan.default',
						created_by: ACTOR
					})
					.select('id')
					.single()
			);
			// The same links the app writes when a plan is filed under a goal and a task under a
			// plan (resolveContainmentRel in containment-organizer.ts): parent to child.
			must(
				'file the sample plan under the goal and two sample tasks under the plan',
				await admin
					.from('onto_edges')
					.insert([
						{
							project_id: project.id,
							src_kind: 'goal',
							src_id: goal.id,
							rel: 'has_plan',
							dst_kind: 'plan',
							dst_id: plan.id
						},
						...[focusTask, besideTask].map((task) => ({
							project_id: project.id,
							src_kind: 'plan',
							src_id: plan.id,
							rel: 'has_task',
							dst_kind: 'task',
							dst_id: task.id
						}))
					])
					.select('id')
			);
			must(
				'assign the focused sample task to the test account',
				await admin
					.from('onto_task_assignees')
					.insert({
						project_id: project.id,
						task_id: focusTask.id,
						assignee_actor_id: ACTOR,
						assigned_by_actor_id: ACTOR
					})
					.select('id')
			);
			const person = must(
				'create the sample person',
				await admin
					.from('knowledge_entities')
					.insert({
						kind: 'person',
						name: SAMPLE_PERSON_NAME,
						summary: 'Founder at Acme',
						scope: 'private',
						owner_user_id: USER,
						created_via: 'manual'
					})
					.select('id')
					.single()
			);
			created.personIds.push(person.id);
			await dropSampleJobs();

			const briefLookup = await admin
				.from('ontology_daily_briefs')
				.select('id')
				.eq('user_id', USER)
				.order('brief_date', { ascending: false })
				.limit(1)
				.maybeSingle();
			if (briefLookup.error)
				throw new Error(`find the latest brief failed: ${briefLookup.error.message}`);
			const brief = briefLookup.data;

			const focus = (
				focusType: ProjectFocus['focusType'],
				id: string,
				name: string
			): ProjectFocus => ({
				focusType,
				focusEntityId: id,
				focusEntityName: name,
				projectId: project.id,
				projectName: project.name
			});
			const briefLevels: Level[] = brief
				? [
						{
							key: 'brief',
							label: 'Daily brief',
							contextType: 'daily_brief',
							entityId: brief.id
						}
					]
				: [];
			const levels: Level[] = [
				{ key: 'workspace', label: 'Workspace', contextType: 'global' },
				{
					key: 'project',
					label: 'One project',
					contextType: 'project',
					entityId: project.id,
					projectFocus: focus('project-wide', project.id, project.name)
				},
				{
					key: 'task',
					label: 'One task',
					contextType: 'project',
					entityId: project.id,
					projectFocus: focus('task', focusTask.id, focusTask.title)
				},
				{
					key: 'document',
					label: 'One document',
					contextType: 'project',
					entityId: project.id,
					projectFocus: focus('document', doc.id, doc.title)
				},
				...briefLevels,
				{ key: 'calendar', label: 'Calendar', contextType: 'calendar' },
				{
					key: 'person',
					label: 'One person (Knowledge)',
					contextType: 'global',
					person: person.id
				}
			];

			for (const level of levels) {
				const ctx = await loadFastChatPromptContext({
					supabase: asUser,
					userId: USER,
					contextType: level.contextType,
					entityId: level.entityId,
					projectFocus: level.projectFocus,
					includeWorkspace: true
				});
				const envelope = buildLitePromptEnvelope({
					...ctx,
					contextType: level.contextType,
					now: new Date(now).toISOString()
				});
				const sections: SectionDump[] = envelope.sections.map((s) => ({
					id: s.id,
					title: s.title,
					chars: s.chars,
					tokens: s.estimatedTokens,
					content: s.content
				}));
				if (level.person) {
					const k = await loadKnowledgeFocusForTurn({
						userClient: asUser,
						userId: USER,
						entityId: level.person
					});
					const sec = k?.section as Record<string, unknown> | undefined;
					if (sec)
						sections.push({
							id: String(sec.id ?? 'knowledge_focus'),
							title: `${String(sec.title ?? 'Knowledge focus')} (after the user's message)`,
							chars: Number(sec.chars ?? String(sec.content ?? '').length),
							tokens: Number(sec.estimatedTokens ?? 0),
							content: String(sec.content ?? '')
						});
				}
				const profile = resolveGatewaySurfaceProfileForContextType(level.contextType);
				out.push({
					...level,
					profile,
					tools: getGatewayDirectToolNamesForProfile(profile),
					sections
				});
			}

			let assignedReadError: unknown = null;
			const assigned = await loadAssignedOpenTasks(
				asUser,
				{
					projectId: project.id,
					actorId: ACTOR,
					openTaskStates: ['todo', 'in_progress', 'blocked']
				},
				(_stage, error) => {
					assignedReadError = error;
				}
			);
			if (!assigned)
				throw new Error(
					`the "assigned to you" read failed: ${messageOf(assignedReadError ?? 'no rows came back')}`
				);
			assignedToTestAccount = assigned.items.map((item) => item.id);
		} catch (error) {
			failure = error;
			failed = true;
		}

		// Always runs, whatever happened above. A delete that reports no error can still
		// have removed nothing, so each one is confirmed by reading the ids back. Each table
		// is handled on its own, so a failure on one does not skip the other.
		const leftovers: string[] = [];
		type Outcome = { error: { message: string } | null };
		const removeAndConfirm = async (
			table: string,
			createdIds: string[],
			run: () => Promise<{
				removed: Outcome;
				still: Outcome & { data: Array<{ id: string }> | null };
			}>
		) => {
			if (createdIds.length === 0) return;
			try {
				const { removed, still } = await run();
				// If the re-read itself failed, nothing is confirmed gone: name every id.
				const ids = still.error ? createdIds : (still.data ?? []).map((row) => row.id);
				if (ids.length === 0) return;
				leftovers.push(
					`${table} ${ids.join(', ')}${removed.error ? ` (delete error: ${removed.error.message})` : ''}${still.error ? ` (could not confirm: ${still.error.message})` : ''}`
				);
			} catch (error) {
				leftovers.push(
					`${table} ${createdIds.join(', ')} (cleanup threw: ${messageOf(error)})`
				);
			}
		};
		// Again here, for a run that stopped between adding tasks and the first drop.
		if (created.projectIds.length > 0) await dropSampleJobs();
		await removeAndConfirm('knowledge_entities', created.personIds, async () => ({
			removed: await admin.from('knowledge_entities').delete().in('id', created.personIds),
			still: await admin.from('knowledge_entities').select('id').in('id', created.personIds)
		}));
		// Links and assignments carry their project's id. They are removed here by that id and
		// read back, instead of trusting the project delete to take them along.
		await removeAndConfirm('onto_edges', created.projectIds, async () => ({
			removed: await admin.from('onto_edges').delete().in('project_id', created.projectIds),
			still: await admin.from('onto_edges').select('id').in('project_id', created.projectIds)
		}));
		await removeAndConfirm('onto_task_assignees', created.projectIds, async () => ({
			removed: await admin
				.from('onto_task_assignees')
				.delete()
				.in('project_id', created.projectIds),
			still: await admin
				.from('onto_task_assignees')
				.select('id')
				.in('project_id', created.projectIds)
		}));
		await removeAndConfirm('onto_projects', created.projectIds, async () => ({
			removed: await admin.from('onto_projects').delete().in('id', created.projectIds),
			still: await admin.from('onto_projects').select('id').in('id', created.projectIds)
		}));
		const cleanupProblem =
			leftovers.length > 0
				? `Cleanup did not finish. Sample rows may be left in the production test account: ${leftovers.join('; ')}. Delete them by id, or run this again: it starts by removing rows named "${SAMPLE_PREFIX}..." from the test account.`
				: null;
		// The first failure stays the headline; a cleanup problem is added to it, not swapped in.
		if (failed && cleanupProblem)
			throw new Error(`${messageOf(failure)}\n\n${cleanupProblem}`, { cause: failure });
		if (failed) throw failure;
		if (cleanupProblem) throw new Error(cleanupProblem);

		// Written before the checks, so a failed check still leaves the ladder to read.
		writeFileSync(OUT!, JSON.stringify(out, null, 1));

		for (const level of out) {
			expect(level.tools.length, `the ${level.key} level has tools`).toBeGreaterThan(0);
			checks[level.key]?.(level);
		}
		// The list a shared project shows its member: only the task assigned to the test account.
		expect(
			assignedToTestAccount,
			'the "assigned to you" read returns the one sample task assigned to the test account'
		).toEqual([focusTaskId]);
	});
});
