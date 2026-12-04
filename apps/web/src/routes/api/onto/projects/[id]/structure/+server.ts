// apps/web/src/routes/api/onto/projects/[id]/structure/+server.ts
/**
 * The Structure tab's one read: a project's goals, milestones, plans and tasks, each item's
 * home (read through the shared link-meaning map, never by one link name), what each task or
 * plan also aims at, and what BuildOS's filer did with loose items.
 *
 * GET  -> StructurePayload (see $lib/components/project/structure/structure-model.ts)
 * POST { action: 'sort' } -> queue a filer pass over every loose open item ("Sort these for me").
 *      Runs as the project owner and only while the owner's `link_filer` flag is on; the worker
 *      skips items it already asked about and has a daily cap per project.
 *
 * Reads use the person's client (RLS). The owner's flag and the queue are read and written with
 * the service role after the access check.
 */
import type { RequestHandler } from './$types';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiResponse } from '$lib/utils/api-response';
import { requireProjectMemberAccess } from '$lib/server/ontology-project-access';
import { interpretLink, type LinkInput } from '$lib/services/ontology/link-meaning';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import type {
	StructureFiling,
	StructureItem,
	StructureKind,
	StructurePayload,
	StructureRef
} from '$lib/components/project/structure/structure-model';

const TASK_LIMIT = 2000;
const LINK_FILER_FLAG = 'link_filer';
/** A child's home preference when it has several: the most specific one wins. */
const HOME_RANK: Record<string, number> = { plan: 0, milestone: 1, goal: 2 };
const TREE_KINDS = new Set<StructureKind>(['goal', 'milestone', 'plan', 'task']);

type Row = Record<string, unknown> & { id: string };

function str(value: unknown): string | null {
	return typeof value === 'string' && value.length > 0 ? value : null;
}

async function readAll(
	supabase: SupabaseClient,
	table: string,
	columns: string,
	projectId: string,
	limit = 1000
): Promise<{ rows: Row[]; more: boolean }> {
	// Newest first: past the cap, the oldest are the ones left out.
	const { data, error } = await supabase
		.from(table)
		.select(columns)
		.eq('project_id', projectId)
		.is('deleted_at', null)
		.is('archived_at', null)
		.order('created_at', { ascending: false })
		.limit(limit + 1);
	if (error) throw new Error(`Could not read ${table}: ${error.message}`);
	const rows = (data ?? []) as unknown as Row[];
	return { rows: rows.slice(0, limit), more: rows.length > limit };
}

async function ownerFlag(
	admin: SupabaseClient,
	projectId: string
): Promise<{ userId: string | null; enabled: boolean }> {
	const { data: project } = await admin
		.from('onto_projects')
		.select('created_by, kind')
		.eq('id', projectId)
		.maybeSingle();
	if (!project || project.kind === 'workspace') return { userId: null, enabled: false };
	const { data: actor } = await admin
		.from('onto_actors')
		.select('user_id')
		.eq('id', project.created_by)
		.maybeSingle();
	const userId = (actor?.user_id as string | undefined) ?? null;
	if (!userId) return { userId: null, enabled: false };
	const { data: flag } = await admin
		.from('feature_flags')
		.select('enabled')
		.eq('user_id', userId)
		.eq('feature_name', LINK_FILER_FLAG)
		.maybeSingle();
	return { userId, enabled: Boolean(flag?.enabled) };
}

async function sorterRunning(admin: SupabaseClient, userId: string, projectId: string) {
	const { data } = await admin
		.from('queue_jobs')
		.select('id, metadata, scheduled_for')
		.eq('user_id', userId)
		.eq('job_type', 'link_filer')
		.in('status', ['pending', 'processing'])
		.limit(50);
	const now = Date.now();
	// A run waiting minutes out (the 2-minute debounce after new items) is not "sorting now".
	return ((data ?? []) as Array<{ metadata: { projectId?: string; sweep?: boolean } | null; scheduled_for: string | null }>).some(
		(job) =>
			job.metadata?.projectId === projectId &&
			(job.metadata?.sweep === true ||
				!job.scheduled_for ||
				Date.parse(job.scheduled_for) <= now + 5_000)
	);
}

export const GET: RequestHandler = async ({ params, locals }) => {
	const access = await requireProjectMemberAccess({
		locals,
		projectId: params.id,
		requiredAccess: 'read'
	});
	if (!access.ok) return access.response;
	const projectId = params.id;
	const supabase = locals.supabase as unknown as SupabaseClient;

	try {
		const [goals, milestones, plans, tasks, edgesResult, decisionsResult] = await Promise.all([
			readAll(supabase, 'onto_goals', 'id, name, state_key, target_date, created_at, updated_at', projectId),
			readAll(supabase, 'onto_milestones', 'id, title, state_key, due_at, created_at, updated_at', projectId),
			readAll(supabase, 'onto_plans', 'id, name, state_key, created_at, updated_at', projectId),
			readAll(
				supabase,
				'onto_tasks',
				'id, title, state_key, due_at, start_at, priority, created_at, updated_at',
				projectId,
				TASK_LIMIT
			),
			supabase
				.from('onto_edges')
				.select('src_kind, src_id, rel, dst_kind, dst_id')
				.eq('project_id', projectId)
				.limit(20000),
			supabase
				.from('link_filing_decisions')
				.select('item_id, outcome, target_kind, target_id, suggestions, updated_at')
				.eq('project_id', projectId)
				.order('updated_at', { ascending: true })
				.limit(5000)
		]);
		if (edgesResult.error) throw new Error(`Could not read links: ${edgesResult.error.message}`);

		const items: StructureItem[] = [
			...goals.rows.map((row) => ({
				kind: 'goal' as const,
				id: row.id,
				title: str(row.name) ?? 'Untitled goal',
				state: str(row.state_key) ?? 'active',
				due: str(row.target_date),
				createdAt: str(row.created_at),
				updatedAt: str(row.updated_at)
			})),
			...milestones.rows.map((row) => ({
				kind: 'milestone' as const,
				id: row.id,
				title: str(row.title) ?? 'Untitled milestone',
				state: str(row.state_key) ?? 'pending',
				due: str(row.due_at),
				createdAt: str(row.created_at),
				updatedAt: str(row.updated_at)
			})),
			...plans.rows.map((row) => ({
				kind: 'plan' as const,
				id: row.id,
				title: str(row.name) ?? 'Untitled plan',
				state: str(row.state_key) ?? 'active',
				due: null,
				createdAt: str(row.created_at),
				updatedAt: str(row.updated_at)
			})),
			...tasks.rows.map((row) => ({
				kind: 'task' as const,
				id: row.id,
				title: str(row.title) ?? 'Untitled task',
				state: str(row.state_key) ?? 'todo',
				due: str(row.due_at),
				start: str(row.start_at),
				priority: typeof row.priority === 'number' ? row.priority : null,
				createdAt: str(row.created_at),
				updatedAt: str(row.updated_at)
			}))
		];
		const kindOf = new Map(items.map((item) => [item.id, item.kind]));
		const here = (ref: { kind: string; id: string }) =>
			TREE_KINDS.has(ref.kind as StructureKind) && kindOf.get(ref.id) === ref.kind;

		const homes: Record<string, StructureRef> = {};
		const aims: Record<string, StructureRef[]> = {};
		// Homes that are archived or deleted: the child looks loose here, but the filer (which
		// counts any home link) won't touch it, so the row says where it used to sit.
		const goneHomes = new Map<string, { kind: StructureKind; id: string }>();
		for (const edge of (edgesResult.data ?? []) as LinkInput[]) {
			const link = interpretLink(edge);
			if (link.meaning === 'home') {
				if (
					here(link.child) &&
					!here(link.parent) &&
					TREE_KINDS.has(link.parent.kind as StructureKind)
				) {
					goneHomes.set(link.child.id, {
						kind: link.parent.kind as StructureKind,
						id: link.parent.id
					});
				}
				if (!here(link.parent) || !here(link.child)) continue;
				const current = homes[link.child.id];
				if (!current || (HOME_RANK[link.parent.kind] ?? 9) < (HOME_RANK[current.kind] ?? 9)) {
					homes[link.child.id] = { kind: link.parent.kind as StructureKind, id: link.parent.id };
				}
			} else if (link.meaning === 'aims_at_milestone' || link.meaning === 'supports_goal') {
				const target = link.meaning === 'aims_at_milestone' ? link.milestone : link.goal;
				if (!here(target) || !here(link.work)) continue;
				const list = (aims[link.work.id] ??= []);
				if (!list.some((ref) => ref.id === target.id))
					list.push({ kind: target.kind as StructureKind, id: target.id });
			}
		}

		const oldHomes: NonNullable<StructurePayload['oldHomes']> = {};
		const gone = [...goneHomes.entries()].filter(([childId]) => !homes[childId]);
		if (gone.length > 0) {
			const tables: Record<string, { table: string; title: string }> = {
				goal: { table: 'onto_goals', title: 'name' },
				plan: { table: 'onto_plans', title: 'name' },
				milestone: { table: 'onto_milestones', title: 'title' }
			};
			for (const [kind, spec] of Object.entries(tables)) {
				const ids = [...new Set(gone.filter(([, ref]) => ref.kind === kind).map(([, ref]) => ref.id))];
				if (ids.length === 0) continue;
				const { data } = await supabase
					.from(spec.table)
					.select(`id, ${spec.title}`)
					.in('id', ids.slice(0, 500));
				const titles = new Map(
					((data ?? []) as unknown as Row[]).map((row) => [row.id, str(row[spec.title]) ?? 'Untitled'])
				);
				for (const [childId, ref] of gone) {
					if (ref.kind === kind && titles.has(ref.id))
						oldHomes[childId] = { kind: ref.kind, title: titles.get(ref.id)! };
				}
			}
		}

		// Latest decision per item; only ones that still say something about a loose item matter.
		const filings: Record<string, StructureFiling> = {};
		type DecisionRow = {
			item_id: string;
			outcome: string;
			target_kind: string | null;
			target_id: string | null;
			suggestions: Array<{ kind?: string; id?: string }> | null;
		};
		for (const row of (decisionsResult.data ?? []) as DecisionRow[]) {
			if (row.outcome === 'undone') {
				delete filings[row.item_id];
				continue;
			}
			if (row.outcome !== 'filed' && row.outcome !== 'suggested' && row.outcome !== 'left')
				continue;
			const suggestions = (row.suggestions ?? [])
				.filter((s): s is { kind: string; id: string } => typeof s?.kind === 'string' && typeof s?.id === 'string')
				.filter((s) => here(s))
				.map((s) => ({ kind: s.kind as StructureKind, id: s.id }));
			const target =
				row.target_kind && row.target_id && here({ kind: row.target_kind, id: row.target_id })
					? { kind: row.target_kind as StructureKind, id: row.target_id }
					: null;
			filings[row.item_id] = { outcome: row.outcome, target, suggestions };
		}

		let sorter = { available: false, running: false };
		const { data: canWrite } = await supabase.rpc('current_actor_has_project_member_access', {
			p_project_id: projectId,
			p_required_access: 'write'
		});
		if (canWrite === true) {
			try {
				const admin = createAdminSupabaseClient() as unknown as SupabaseClient;
				const owner = await ownerFlag(admin, projectId);
				if (owner.enabled && owner.userId) {
					sorter = {
						available: true,
						running: await sorterRunning(admin, owner.userId, projectId)
					};
				}
			} catch (error) {
				console.warn('[structure] sorter state unavailable', error);
			}
		}

		const payload: StructurePayload = {
			items,
			homes,
			aims,
			filings,
			oldHomes,
			sorter,
			truncated: tasks.more
		};
		return ApiResponse.success(payload);
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not load the project structure');
	}
};

export const POST: RequestHandler = async ({ params, locals, request }) => {
	const access = await requireProjectMemberAccess({
		locals,
		projectId: params.id,
		requiredAccess: 'write'
	});
	if (!access.ok) return access.response;
	const body = (await request.json().catch(() => null)) as { action?: unknown } | null;
	if (body?.action !== 'sort') return ApiResponse.badRequest('action must be "sort"');
	const projectId = params.id;

	try {
		const admin = createAdminSupabaseClient() as unknown as SupabaseClient;
		const owner = await ownerFlag(admin, projectId);
		if (!owner.enabled || !owner.userId)
			return ApiResponse.forbidden('Sorting is not turned on for this project');
		if (await sorterRunning(admin, owner.userId, projectId))
			return ApiResponse.success({ queued: false, running: true });
		// A run already waiting (the debounce after new items): make it this sort, now, rather
		// than queue a second run that would ask the model about the same items twice.
		const { data: waiting } = await admin
			.from('queue_jobs')
			.select('id, metadata')
			.eq('user_id', owner.userId)
			.eq('job_type', 'link_filer')
			.eq('status', 'pending')
			.limit(50);
		const mine = ((waiting ?? []) as Array<{ id: string; metadata: Record<string, unknown> | null }>).find(
			(job) => job.metadata?.projectId === projectId
		);
		if (mine) {
			const { error: upgradeError } = await admin
				.from('queue_jobs')
				.update({
					metadata: { ...(mine.metadata ?? {}), sweep: true },
					scheduled_for: new Date().toISOString()
				})
				.eq('id', mine.id)
				.eq('status', 'pending');
			if (!upgradeError) return ApiResponse.success({ queued: true, running: true });
		}
		const { error } = await admin.rpc('add_queue_job', {
			p_user_id: owner.userId,
			p_job_type: 'link_filer',
			p_metadata: { userId: owner.userId, projectId, sweep: true },
			p_priority: 10,
			p_scheduled_for: new Date().toISOString(),
			p_dedup_key: `link_filer:${projectId}:sweep`
		});
		if (error) throw new Error(error.message);
		return ApiResponse.success({ queued: true, running: true });
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not start sorting');
	}
};
