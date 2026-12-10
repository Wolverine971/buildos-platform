// apps/web/src/routes/api/onto/projects/[id]/home/+server.ts
//
// GET the light half of the project view, for the /projects card: name, state, next step,
// the viewer's access, the parent/sub-project family and the header emoji. The records
// themselves come from /full, which the card starts at the same time. Same RPCs as the
// /projects/[id] page load (one skeleton+access round trip, family beside it), and the
// same "member opened this project" mark for the Team section.
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { tryGetProjectFamily } from '$lib/services/ontology/project-hierarchy.service';
import { readProjectEmoji } from '$lib/components/project/emoji/project-emoji';
import { sanitizeLogData } from '$lib/utils/logging-helpers';
import type { ProjectHome } from '$lib/components/project/workspace/workspace-data';

type AccessPayload = {
	can_edit?: boolean;
	can_admin?: boolean;
	can_invite?: boolean;
	can_view_logs?: boolean;
	is_owner?: boolean;
	is_authenticated?: boolean;
	current_actor_id?: string | null;
};

type SkeletonBundle = {
	id: string;
	name: string;
	kind?: string | null;
	description: string | null;
	icon_svg: string | null;
	icon_concept: string | null;
	icon_generated_at: string | null;
	icon_generation_source: 'auto' | 'manual' | null;
	icon_generation_prompt: string | null;
	icon_emoji?: unknown;
	state_key: string;
	type_key?: string;
	next_step_short: string | null;
	next_step_long: string | null;
	next_step_source: 'ai' | 'user' | null;
	next_step_updated_at: string | null;
	access?: AccessPayload;
	route_access_state?: 'allowed' | 'forbidden' | 'not_found' | 'unauthenticated';
};

export const GET: RequestHandler = async ({ params, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');

	const projectId = params.id;
	if (!projectId || !isValidUUID(projectId)) return ApiResponse.badRequest('Invalid project ID');

	const supabase = locals.supabase;
	// The person's own project view: nested projects they're not in show as locked rows.
	const familyPromise = tryGetProjectFamily(supabase, projectId, { withLocked: true });
	// "When did each member last open this project" for the Team section. Members only (the
	// RPC checks); never blocks or fails the read.
	void (async () => {
		try {
			const result = await (supabase as any).rpc('record_project_open', {
				p_project_id: projectId
			});
			if (result?.error)
				console.warn(
					'[Project home] record_project_open failed:',
					sanitizeLogData(result.error)
				);
		} catch {
			// Visit times are a nicety.
		}
	})();

	const { data, error } = await (supabase as any).rpc('get_project_skeleton_with_access_v2', {
		p_project_id: projectId
	});
	if (error) return ApiResponse.internalError(error, 'Could not open this project.');

	const bundle = data as SkeletonBundle | null;
	if (!bundle || bundle.route_access_state === 'not_found')
		return ApiResponse.notFound('Project');
	if (bundle.route_access_state === 'forbidden')
		return ApiResponse.forbidden('You do not have access to this project.');
	if (bundle.route_access_state === 'unauthenticated')
		return ApiResponse.unauthorized('Authentication required');
	// The Workspace has its own card (loose items), never the project view.
	if (bundle.kind === 'workspace')
		return ApiResponse.badRequest('The Workspace is not a project');

	const access = bundle.access ?? {};
	const home: ProjectHome = {
		projectId,
		project: {
			id: bundle.id,
			name: bundle.name,
			description: bundle.description,
			icon_svg: bundle.icon_svg ?? null,
			icon_concept: bundle.icon_concept ?? null,
			icon_generated_at: bundle.icon_generated_at ?? null,
			icon_generation_source: bundle.icon_generation_source ?? null,
			icon_generation_prompt: bundle.icon_generation_prompt ?? null,
			state_key: bundle.state_key,
			type_key: bundle.type_key,
			next_step_short: bundle.next_step_short,
			next_step_long: bundle.next_step_long,
			next_step_source: bundle.next_step_source,
			next_step_updated_at: bundle.next_step_updated_at
		},
		family: await familyPromise,
		projectEmoji: readProjectEmoji(bundle.icon_emoji),
		access: {
			canEdit: Boolean(access.can_edit),
			canAdmin: Boolean(access.can_admin),
			canInvite: Boolean(access.can_invite),
			canViewLogs: Boolean(access.can_view_logs),
			isOwner: Boolean(access.is_owner),
			isAuthenticated: Boolean(access.is_authenticated ?? true),
			currentActorId:
				typeof access.current_actor_id === 'string' ? access.current_actor_id : null
		}
	};
	return ApiResponse.success(home);
};
