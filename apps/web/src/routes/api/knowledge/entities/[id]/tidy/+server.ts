// apps/web/src/routes/api/knowledge/entities/[id]/tidy/+server.ts
//
// "Tidy up around this organization" (tasker 174).
//   GET   free: how many runs are left today and what one costs, for the screen before the press,
//         and whether this organization looks like a person you have ("Holland" and Steve
//         Holland): name fields and shared records only, no model. Null when it does not.
//   POST  PAID: two or three small model reads; answers with a proposal. Changes nothing.
//         With ?stream=1 the answer is a server-sent event stream: one {type:'progress', ...} per
//         step as it happens, then {type:'done', data} or {type:'error', status, message}.
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { knowledgeDb, UUID_PATTERN } from '$lib/server/knowledge/knowledge.server';
import {
	TIDY_DAILY_RUNS,
	TIDY_ESTIMATE_USD,
	TidyLimitError,
	runTidy,
	tidyRunsToday
} from '$lib/server/knowledge/tidy.server';
import { readWrongKind } from '$lib/server/knowledge/wrong-kind.server';

const FAILED_READ = 'The read did not finish, so there is nothing to review. Nothing was changed.';

// The sort read takes about 20 seconds on a large family.
export const config = { maxDuration: 120 };

export const GET: RequestHandler = async ({ params, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	if (!UUID_PATTERN.test(params.id)) return ApiResponse.badRequest('Invalid id');
	try {
		const [used, wrongKind] = await Promise.all([
			tidyRunsToday(knowledgeDb(createAdminSupabaseClient()), user.id),
			// A nicety: if it cannot be read, the screen just says what kind the entry is.
			readWrongKind(knowledgeDb(locals.supabase), user.id, params.id).catch(() => [])
		]);
		return ApiResponse.success({
			runs_left: Math.max(0, TIDY_DAILY_RUNS - used),
			daily_runs: TIDY_DAILY_RUNS,
			estimate_usd: TIDY_ESTIMATE_USD,
			wrong_kind: wrongKind[0] ?? null
		});
	} catch (error) {
		return ApiResponse.internalError(error, "Could not check today's tidy-ups");
	}
};

export const POST: RequestHandler = async ({ params, locals, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	if (!UUID_PATTERN.test(params.id)) return ApiResponse.badRequest('Invalid id');
	const db = knowledgeDb(locals.supabase);
	try {
		const { data: entry, error } = await db
			.from('knowledge_entities')
			.select('id, kind, status')
			.eq('id', params.id)
			.eq('owner_user_id', user.id)
			.maybeSingle();
		if (error) return ApiResponse.databaseError(error);
		if (!entry) return ApiResponse.notFound('Entry');
		if (entry.kind !== 'org' || entry.status !== 'active')
			return ApiResponse.badRequest('Tidy up works on your own organizations.');
		const admin = knowledgeDb(createAdminSupabaseClient());
		if (url.searchParams.get('stream') === '1') {
			// The screen shows each step as it happens. The run is the same one; a reader that
			// goes away does not stop it (the reads are already paid for).
			const encoder = new TextEncoder();
			const userId = user.id;
			const stream = new ReadableStream<Uint8Array>({
				async start(controller) {
					let open = true;
					const send = (event: Record<string, unknown>) => {
						if (!open) return;
						try {
							controller.enqueue(
								encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
							);
						} catch {
							open = false;
						}
					};
					try {
						const run = await runTidy({
							db,
							admin,
							userId,
							entityId: params.id,
							onProgress: (progress) => send({ type: 'progress', ...progress })
						});
						send({ type: 'done', data: run });
					} catch (error) {
						if (!(error instanceof TidyLimitError))
							console.error('[knowledge] tidy read failed', error);
						send({
							type: 'error',
							status: error instanceof TidyLimitError ? 429 : 500,
							message: error instanceof TidyLimitError ? error.message : FAILED_READ
						});
					}
					if (open) controller.close();
				},
				cancel() {
					// Nothing to stop: the run finishes and its answer is dropped.
				}
			});
			return new Response(stream, {
				headers: {
					// Server-sent events framing: proxies pass it through without buffering.
					'content-type': 'text/event-stream; charset=utf-8',
					'cache-control': 'no-store, no-transform',
					'x-accel-buffering': 'no'
				}
			});
		}
		const run = await runTidy({ db, admin, userId: user.id, entityId: params.id });
		return ApiResponse.success(run);
	} catch (error) {
		if (error instanceof TidyLimitError) return ApiResponse.error(error.message, 429);
		return ApiResponse.internalError(error, FAILED_READ);
	}
};
