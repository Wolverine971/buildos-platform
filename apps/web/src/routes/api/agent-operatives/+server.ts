// apps/web/src/routes/api/agent-operatives/+server.ts
import { isValidUUID } from '@buildos/shared-types';
import type { RequestHandler } from './$types';
import { ApiResponse, HttpStatus } from '$lib/utils/api-response';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import {
	assertAgentOperativeProjectAccess,
	normalizeOperativePayload,
	countEnabledScheduledJobs,
	MAX_ENABLED_SCHEDULED_JOBS
} from '$lib/server/agent-operatives';

export const GET: RequestHandler = async ({ url, locals: { safeGetSession, supabase } }) => {
	const { user } = await safeGetSession();
	if (!user) return ApiResponse.unauthorized();

	const limit = Math.min(Number(url.searchParams.get('limit') || 100), 200);
	const scheduled = url.searchParams.get('scheduled');
	const projectId = url.searchParams.get('project_id');
	if (projectId && !isValidUUID(projectId)) return ApiResponse.badRequest('Invalid project_id');
	// Only jobs with a schedule (on a timer, or a one-time job that ran): the Jobs lists.
	const scheduledOnly = url.searchParams.get('scheduled_only') === 'true';
	// The Jobs lists (project page, Workspace) also want each job's project name and
	// how its last run went.
	const withLastRun = url.searchParams.get('include') === 'last_run';

	let query = (supabase as any)
		.from('agent_operatives')
		.select(withLastRun ? '*, project:onto_projects(name)' : '*')
		.eq('user_id', user.id)
		.order('updated_at', { ascending: false })
		.limit(limit);

	if (scheduled === 'true') query = query.eq('schedule_enabled', true);
	else if (scheduled === 'false') query = query.eq('schedule_enabled', false);
	if (projectId) query = query.eq('project_id', projectId);
	if (scheduledOnly) query = query.not('schedule_frequency', 'is', null);

	const { data, error } = await query;
	if (error) {
		return ApiResponse.error(
			'Failed to fetch operatives',
			HttpStatus.INTERNAL_SERVER_ERROR,
			'DATABASE_ERROR',
			error.message
		);
	}

	if (!withLastRun) return ApiResponse.success({ operatives: data ?? [] });

	const rows = (data ?? []) as Array<Record<string, any>>;
	const runIds = rows.map((row) => row.last_run_id).filter((id): id is string => Boolean(id));
	const runs = new Map<string, { status: string; completed_at: string | null }>();
	if (runIds.length) {
		const { data: runRows } = await (supabase as any)
			.from('agent_runs')
			.select('id, status, completed_at')
			.eq('user_id', user.id)
			.in('id', runIds);
		for (const run of (runRows ?? []) as Array<Record<string, any>>) {
			runs.set(run.id, { status: run.status, completed_at: run.completed_at ?? null });
		}
	}
	return ApiResponse.success({
		operatives: rows.map(({ project, ...row }) => ({
			...row,
			project_name: project?.name ?? null,
			last_run: row.last_run_id ? (runs.get(row.last_run_id) ?? null) : null
		}))
	});
};

export const POST: RequestHandler = async ({ request, locals: { safeGetSession } }) => {
	const { user } = await safeGetSession();
	if (!user) return ApiResponse.unauthorized();

	const payload = await request.json().catch(() => null);
	const normalized = normalizeOperativePayload(payload);
	if (normalized.error || !normalized.value) return ApiResponse.badRequest(normalized.error);

	const admin = createAdminSupabaseClient();
	if (
		normalized.value.schedule_enabled &&
		(await countEnabledScheduledJobs(admin, user.id)) >= MAX_ENABLED_SCHEDULED_JOBS
	) {
		return ApiResponse.badRequest(
			`You already have ${MAX_ENABLED_SCHEDULED_JOBS} scheduled jobs switched on. Turn one off first.`
		);
	}
	const access = await assertAgentOperativeProjectAccess({
		admin,
		userId: user.id,
		projectId: normalized.value.project_id
	});
	if (!access.ok) {
		return ApiResponse.error(access.message, access.status, 'ACCESS_ERROR', access.detail);
	}

	const { data: operative, error } = await (admin as any)
		.from('agent_operatives')
		.insert({
			user_id: user.id,
			...normalized.value
		})
		.select('*')
		.single();

	if (error || !operative) {
		return ApiResponse.error(
			'Failed to create operative',
			HttpStatus.INTERNAL_SERVER_ERROR,
			'DATABASE_ERROR',
			error?.message
		);
	}

	return ApiResponse.created({ operative });
};
