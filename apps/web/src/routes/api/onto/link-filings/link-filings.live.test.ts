// apps/web/src/routes/api/onto/link-filings/link-filings.live.test.ts
// LIVE, FREE: runs the "Where this sits" endpoint against production as the "BuildOS Test"
// account (real login, real RLS, real relationship save path). Skipped unless LINK_FILINGS_LIVE=1.
// Builds a throwaway project, checks path / Undo / accept / leave loose, then deletes it all.
//
//   cd apps/web && LINK_FILINGS_LIVE=1 pnpm exec vitest run src/routes/api/onto/link-filings
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const LIVE = process.env.LINK_FILINGS_LIVE === '1';

function envFile(): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of readFileSync(resolve(__dirname, '../../../../../.env'), 'utf8').split(
		'\n'
	)) {
		const m = /^([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line.trim());
		if (m) out[m[1]!] = m[2]!.replace(/^["']|["']$/g, '');
	}
	return out;
}
const env = LIVE ? envFile() : {};
const service = LIVE
	? createClient(env.PUBLIC_SUPABASE_URL!, env.PRIVATE_SUPABASE_SERVICE_KEY!, {
			auth: { persistSession: false }
		})
	: (null as unknown as SupabaseClient);

vi.mock('$lib/supabase/admin', () => ({ createAdminSupabaseClient: () => service }));

const { GET, POST } = await import('./+server');

describe.skipIf(!LIVE)('Where this sits endpoint (live, BuildOS Test)', () => {
	let person: SupabaseClient;
	let userId = '';
	let actorId = '';
	let P = '';
	const ids: Record<string, string> = {};

	const locals = () => ({
		supabase: person,
		safeGetSession: async () => ({ user: { id: userId } })
	});
	const get = async (kind: string, id: string) => {
		const url = new URL(`http://x/api/onto/link-filings?projectId=${P}&kind=${kind}&id=${id}`);
		const res = await GET({ url, locals: locals() } as never);
		return { status: res.status, body: await res.json() };
	};
	const post = async (body: Record<string, unknown>) => {
		const request = new Request('http://x/api/onto/link-filings', {
			method: 'POST',
			body: JSON.stringify({ projectId: P, ...body })
		});
		const res = await POST({ request, locals: locals() } as never);
		return { status: res.status, body: await res.json() };
	};
	const homeLinks = async (taskId: string) =>
		((await service.from('onto_edges').select('id, src_id').eq('dst_id', taskId)).data ??
			[]) as Array<{
			id: string;
			src_id: string;
		}>;

	beforeAll(async () => {
		person = createClient(env.PUBLIC_SUPABASE_URL!, env.PUBLIC_SUPABASE_ANON_KEY!, {
			auth: { persistSession: false }
		});
		const { data, error } = await person.auth.signInWithPassword({
			email: env.AGENTIC_TEST_USER_EMAIL!,
			password: env.AGENTIC_TEST_USER_PASSWORD!
		});
		if (error || !data.user) throw new Error(`sign-in failed: ${error?.message}`);
		userId = data.user.id;
		actorId = (
			(await service.from('onto_actors').select('id').eq('user_id', userId).single())
				.data as { id: string }
		).id;

		const one = async (table: string, row: Record<string, unknown>) => {
			const { data: inserted, error: insertError } = await service
				.from(table)
				.insert(row)
				.select('id')
				.single();
			if (insertError) throw new Error(`${table}: ${insertError.message}`);
			return (inserted as { id: string }).id;
		};
		P = await one('onto_projects', {
			name: 'Where-this-sits e2e (delete me)',
			type_key: 'project.default',
			created_by: actorId,
			state_key: 'active'
		});
		ids.goal = await one('onto_goals', {
			project_id: P,
			name: 'Launch the podcast',
			created_by: actorId
		});
		ids.plan = await one('onto_plans', {
			project_id: P,
			name: 'Season 1 launch plan',
			type_key: 'plan.default',
			created_by: actorId
		});
		ids.filed = await one('onto_tasks', {
			project_id: P,
			title: 'Record the intro',
			created_by: actorId
		});
		ids.loose = await one('onto_tasks', {
			project_id: P,
			title: 'Pick cover art',
			created_by: actorId
		});
		ids.loose2 = await one('onto_tasks', {
			project_id: P,
			title: 'Buy a microphone',
			created_by: actorId
		});
		ids.sibling = await one('onto_tasks', {
			project_id: P,
			title: 'Book the studio',
			created_by: actorId
		});
		ids.msEarly = await one('onto_milestones', {
			project_id: P,
			title: 'Trailer out',
			due_at: '2026-01-10T04:59:59Z',
			created_by: actorId
		});
		ids.msLate = await one('onto_milestones', {
			project_id: P,
			title: 'Episode one live',
			due_at: '2027-02-01T04:59:59Z',
			created_by: actorId
		});
		const link = (
			src_kind: string,
			src_id: string,
			rel: string,
			dst_kind: string,
			dst_id: string
		) => ({ project_id: P, src_kind, src_id, rel, dst_kind, dst_id });
		const { error: edgeError } = await service
			.from('onto_edges')
			.insert([
				link('goal', ids.goal!, 'has_plan', 'plan', ids.plan!),
				link('plan', ids.plan!, 'has_task', 'task', ids.sibling!),
				link('goal', ids.goal!, 'has_milestone', 'milestone', ids.msLate!),
				link('goal', ids.goal!, 'has_milestone', 'milestone', ids.msEarly!),
				link('task', ids.filed!, 'targets_milestone', 'milestone', ids.msLate!)
			]);
		if (edgeError) throw new Error(`edges: ${edgeError.message}`);
		const { data: filedEdge } = await service
			.from('onto_edges')
			.insert({
				project_id: P,
				src_kind: 'plan',
				src_id: ids.plan,
				rel: 'has_task',
				dst_kind: 'task',
				dst_id: ids.filed
			})
			.select('id, src_kind, src_id, rel, dst_kind, dst_id')
			.single();
		const base = {
			project_id: P,
			user_id: userId,
			policy_version: 'link-filer-v2',
			run_id: crypto.randomUUID(),
			item_kind: 'task',
			suggestions: [] as unknown[],
			edges_written: [] as unknown[]
		};
		const { error: decisionError } = await service.from('link_filing_decisions').insert([
			{
				...base,
				item_id: ids.filed,
				outcome: 'filed',
				target_kind: 'plan',
				target_id: ids.plan,
				edges_written: [filedEdge]
			},
			{
				...base,
				item_id: ids.loose,
				outcome: 'suggested',
				suggestions: [
					{ kind: 'plan', id: ids.plan, p: 0.6 },
					{ kind: 'goal', id: ids.goal, p: 0.3 }
				]
			},
			{
				...base,
				item_id: ids.loose2,
				outcome: 'suggested',
				suggestions: [{ kind: 'plan', id: ids.plan, p: 0.5 }]
			}
		]);
		if (decisionError) throw new Error(`decisions: ${decisionError.message}`);
	});

	afterAll(async () => {
		if (P) {
			await service.from('link_filing_decisions').delete().eq('project_id', P);
			await service.from('onto_project_logs').delete().eq('project_id', P);
			await service.from('onto_edges').delete().eq('project_id', P);
			for (const table of ['onto_tasks', 'onto_plans', 'onto_milestones', 'onto_goals'])
				await service.from(table).delete().eq('project_id', P);
			await service.from('queue_jobs').delete().like('dedup_key', `%${P}%`);
			await service.from('onto_projects').delete().eq('id', P);
		}
		await person?.auth.signOut();
	});

	it('shows the path top-down and "Filed by BuildOS" for a filed task', async () => {
		const { status, body } = await get('task', ids.filed!);
		expect(status).toBe(200);
		expect(body.data.path.map((step: any) => step.title)).toEqual([
			'Launch the podcast',
			'Season 1 launch plan'
		]);
		expect(body.data.filing).toMatchObject({ outcome: 'filed', filedUnder: { id: ids.plan } });
	});

	it("shows the goal's milestones by date with this task's one marked, and its plan-mates", async () => {
		const { body } = await get('task', ids.filed!);
		expect(body.data.timeline.goal.title).toBe('Launch the podcast');
		expect(body.data.timeline.stops.map((stop: any) => [stop.title, stop.here])).toEqual([
			['Trailer out', false],
			['Episode one live', true]
		]);
		expect(body.data.siblings).toEqual({
			total: 1,
			items: [{ kind: 'task', id: ids.sibling, title: 'Book the studio', done: false }]
		});
	});

	it("a milestone sees itself on its goal's date line", async () => {
		const { body } = await get('milestone', ids.msEarly!);
		expect(body.data.path.map((s: any) => s.title)).toEqual(['Launch the podcast']);
		expect(body.data.timeline.stops.find((stop: any) => stop.here)?.title).toBe('Trailer out');
		expect(body.data.siblings).toBeNull();
	});

	it('Undo removes exactly the filer link and never offers it again', async () => {
		const { status, body } = await post({ kind: 'task', id: ids.filed, action: 'undo' });
		expect(status).toBe(200);
		expect(body.data.path).toEqual([]);
		expect(body.data.filing).toBeNull();
		expect(await homeLinks(ids.filed!)).toHaveLength(0);
		const { data } = await service
			.from('link_filing_decisions')
			.select('outcome')
			.eq('item_id', ids.filed!)
			.single();
		expect(data).toMatchObject({ outcome: 'undone' });
	});

	it('shows suggested homes for a loose task, and accepting one files it (and Undo works after)', async () => {
		const before = await get('task', ids.loose!);
		expect(before.body.data.filing.suggestions.map((s: any) => s.title)).toEqual([
			'Season 1 launch plan',
			'Launch the podcast'
		]);

		const accepted = await post({
			kind: 'task',
			id: ids.loose,
			action: 'accept',
			target: { kind: 'plan', id: ids.plan }
		});
		expect(accepted.status).toBe(200);
		expect(accepted.body.data.path.map((s: any) => s.title)).toEqual([
			'Launch the podcast',
			'Season 1 launch plan'
		]);
		expect(accepted.body.data.filing).toMatchObject({ outcome: 'filed' });
		expect((await homeLinks(ids.loose!)).map((e) => e.src_id)).toEqual([ids.plan]);

		const undone = await post({ kind: 'task', id: ids.loose, action: 'undo' });
		expect(undone.status).toBe(200);
		expect(await homeLinks(ids.loose!)).toHaveLength(0);
	});

	it('refuses a home that was not suggested', async () => {
		const { status } = await post({
			kind: 'task',
			id: ids.loose2,
			action: 'accept',
			target: { kind: 'goal', id: ids.goal }
		});
		expect(status).toBe(400);
	});

	it('"Leave loose" clears the suggestion for good', async () => {
		const { status, body } = await post({ kind: 'task', id: ids.loose2, action: 'dismiss' });
		expect(status).toBe(200);
		expect(body.data.filing).toBeNull();
		const { data } = await service
			.from('link_filing_decisions')
			.select('outcome')
			.eq('item_id', ids.loose2!)
			.single();
		expect(data).toMatchObject({ outcome: 'undone' });
	});

	it('someone without access gets nothing', async () => {
		const stranger = createClient(env.PUBLIC_SUPABASE_URL!, env.PUBLIC_SUPABASE_ANON_KEY!, {
			auth: { persistSession: false }
		});
		const url = new URL(
			`http://x/api/onto/link-filings?projectId=${P}&kind=task&id=${ids.loose}`
		);
		const res = await GET({
			url,
			locals: {
				supabase: stranger,
				safeGetSession: async () => ({ user: { id: 'someone-else' } })
			}
		} as never);
		expect(res.status).toBe(403);
	});
});
