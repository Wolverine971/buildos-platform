// apps/web/src/routes/projects/[id]/+page.server.ts
/**
 * Project Detail - Skeleton-First Loading
 *
 * This page uses a skeleton-first loading strategy for instant perceived performance:
 *
 * 1. WARM NAVIGATION (from /projects or homepage):
 *    - Server returns a lightweight skeleton/access bundle
 *    - Server starts the full-data request and streams its promise to the client
 *
 * 2. COLD LOAD (direct URL, refresh, external link):
 *    - No navigation store data available
 *    - Server calls the count-free v2 skeleton/access RPC (single round-trip
 *      that ensures the actor row and resolves access flags)
 *    - Server starts the full-data request while the skeleton renders
 *
 * Performance Targets:
 * - Time to first paint: <100ms (skeleton visible immediately)
 * - Time to interactive: <500ms (full data hydrated)
 * - Layout shift (CLS): 0 (skeleton matches final dimensions)
 *
 * Documentation:
 * - Performance Spec: /docs/archive/apps/web/docs/technical/performance/PROJECT_PAGE_INSTANT_LOAD.md
 * - Ontology System: /apps/web/docs/features/ontology/README.md
 * - Data Models: /apps/web/docs/features/ontology/DATA_MODELS.md
 */

import type { PageServerLoad } from './$types';
import { error, redirect } from '@sveltejs/kit';
import { tryGetProjectFamily } from '$lib/services/ontology/project-hierarchy.service';
import {
	readMergedProjectDestination,
	redirectIfMerged
} from '$lib/server/projects/merged-project-redirect';
import { readProjectEmoji, type ProjectEmoji } from '$lib/components/project/emoji/project-emoji';
import { ensureActorId } from '$lib/services/ontology/ontology-projects.service';
import type { Database, ProjectFamilyV1 } from '@buildos/shared-types';
import {
	decorateMilestonesWithGoals,
	type GoalMilestoneEdge
} from '$lib/server/milestone-decorators';
import { sanitizeProjectForClient } from '$lib/utils/project-props-sanitizer';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { attachAssigneesToTasks, type TaskAssignee } from '$lib/server/task-assignment.service';
import { attachLastChangedByActorToTasks } from '$lib/server/task-relevance.service';
import { pickStartHereDocument } from '$lib/services/ontology/start-here-selector';
import { requireApiData } from '$lib/utils/api-client-helpers';
import { getRequestIdFromHeaders } from '$lib/server/error-tracking';
import { sanitizeLogData } from '$lib/utils/logging-helpers';
import type {
	DeferredProjectFullData,
	ProjectFullData
} from '$lib/components/project/project-page-data-controller';

type GoalRow = Database['public']['Tables']['onto_goals']['Row'];
type MilestoneRow = Database['public']['Tables']['onto_milestones']['Row'];

type ProjectLoadLogContext = {
	routeId: string | null;
	projectId: string;
	requestId: string | null;
};

const CONTEXT_DOCUMENT_COLUMNS = [
	'archived_at',
	'children',
	'content',
	'created_at',
	'created_by',
	'deleted_at',
	'description',
	'id',
	'project_id',
	'props',
	'state_key',
	'title',
	'type_key',
	'updated_at'
].join(',');

interface ProjectAccessPayload {
	can_edit?: boolean;
	can_admin?: boolean;
	can_invite?: boolean;
	can_view_logs?: boolean;
	is_owner?: boolean;
	is_authenticated?: boolean;
	current_actor_id?: string | null;
}

interface ProjectSkeletonWithAccessResponse {
	id: string;
	name: string;
	/** onto_projects.kind: 'workspace' is the viewer's loose items, not a project page. */
	kind?: string | null;
	description: string | null;
	icon_svg: string | null;
	icon_concept: string | null;
	icon_generated_at: string | null;
	icon_generation_source: 'auto' | 'manual' | null;
	icon_generation_prompt: string | null;
	/** onto_projects.icon_emoji, raw; read with readProjectEmoji. */
	icon_emoji?: unknown;
	state_key: string;
	type_key?: string;
	next_step_short: string | null;
	next_step_long: string | null;
	next_step_source: 'ai' | 'user' | null;
	next_step_updated_at: string | null;
	task_count?: number;
	document_count?: number;
	goal_count?: number;
	plan_count?: number;
	milestone_count?: number;
	risk_count?: number;
	image_count?: number;
	access?: ProjectAccessPayload;
	route_access_state?: 'allowed' | 'forbidden' | 'not_found' | 'unauthenticated';
}

/**
 * Skeleton data structure - minimal data for instant rendering
 */
export interface ProjectSkeletonData {
	skeleton: true;
	projectId: string;
	/** Parent, shared-docs shelf, and sub-projects; null when unavailable. */
	family: ProjectFamilyV1 | null;
	/** The header's emoji and the picker's suggestions; null when the project has no pick. */
	projectEmoji: ProjectEmoji | null;
	deferredFullData: Promise<DeferredProjectFullData>;
	access: {
		canEdit: boolean;
		canAdmin: boolean;
		canInvite: boolean;
		canViewLogs: boolean;
		isOwner: boolean;
		isAuthenticated: boolean;
		currentActorId: string | null;
	};
	project: {
		id: string;
		name: string;
		description: string | null;
		icon_svg: string | null;
		icon_concept: string | null;
		icon_generated_at: string | null;
		icon_generation_source: 'auto' | 'manual' | null;
		icon_generation_prompt: string | null;
		state_key: string;
		type_key?: string;
		next_step_short: string | null;
		next_step_long: string | null;
		next_step_source: 'ai' | 'user' | null;
		next_step_updated_at: string | null;
	};
	counts: {
		task_count: number;
		document_count: number;
		goal_count: number;
		plan_count: number;
		milestone_count: number;
		risk_count: number;
		image_count: number;
	};
}

function startDeferredFullDataLoad(
	fetch: typeof globalThis.fetch,
	projectId: string
): Promise<DeferredProjectFullData> {
	const request = fetch(`/api/onto/projects/${projectId}/full?profile=v2-initial`);

	return request
		.then(async (response) => {
			const fullData = await requireApiData<ProjectFullData>(
				response,
				'Failed to load project data'
			);
			if (!fullData.project || typeof fullData.project !== 'object') {
				throw new Error('Invalid project data response');
			}
			return { ok: true, data: fullData } as const;
		})
		.catch((cause: unknown) => ({
			ok: false as const,
			error: cause instanceof Error ? cause.message : 'Failed to load project data'
		}));
}

function normalizeAccess(
	access: ProjectAccessPayload | null | undefined,
	isAuthenticated: boolean
): ProjectSkeletonData['access'] {
	return {
		canEdit: Boolean(access?.can_edit),
		canAdmin: Boolean(access?.can_admin),
		canInvite: Boolean(access?.can_invite),
		canViewLogs: Boolean(access?.can_view_logs),
		isOwner: Boolean(access?.is_owner),
		isAuthenticated: Boolean(access?.is_authenticated ?? isAuthenticated),
		currentActorId:
			typeof access?.current_actor_id === 'string' ? access.current_actor_id : null
	};
}

export const load: PageServerLoad = async ({ params, locals, url, fetch, request, route }) => {
	const { id } = params;

	if (!id) {
		throw error(400, 'Project ID required');
	}
	if (!isValidUUID(id)) {
		throw error(400, 'Invalid project ID');
	}

	// `/projects/{id}?doc={documentId}` is the document deep link that chat
	// entity cards, session receipts, collaboration notices, and the public-page
	// owner bar all emit. The workspace never consumed it (a 2026-09-04 retest
	// found every such link opening the Overview), so it routes to the document
	// page itself; any other query parameters ride along.
	const requestedDocumentId = url.searchParams.get('doc');
	if (requestedDocumentId !== null) {
		const remaining = new URLSearchParams(url.searchParams);
		remaining.delete('doc');
		const suffix = remaining.size > 0 ? `?${remaining.toString()}` : '';
		if (isValidUUID(requestedDocumentId)) {
			throw redirect(307, `/projects/${id}/documents/${requestedDocumentId}${suffix}`);
		}
		throw redirect(307, `/projects/${id}${suffix}`);
	}

	// Layout and page loads run concurrently (and data navigation can skip the layout).
	// These RPCs intentionally deny anon execution; don't start them while a layout
	// redirects a logged-out visitor. The hook already caches this session lookup.
	const { user } = await locals.safeGetSession();
	if (!user) {
		const destination = `${url.pathname}${url.search}`;
		throw redirect(303, `/auth/login?redirect=${encodeURIComponent(destination)}`);
	}

	// Embed the origin: the platform's log-row attribution alone was insufficient
	// in the October 7 incident. No query strings, cookies or user content.
	const logContext: ProjectLoadLogContext = {
		routeId: route.id,
		projectId: id,
		requestId: getRequestIdFromHeaders(request.headers) ?? null
	};
	const supabase = locals.supabase;
	const measure = <T>(name: string, fn: () => Promise<T> | T) =>
		locals.serverTiming ? locals.serverTiming.measure(name, fn) : fn();
	// Parent, shared-docs shelf and sub-projects; runs alongside the skeleton RPC so it
	// adds no round trip. Null when the viewer can't read it or the RPC is unavailable.
	const familyPromise = measure('db.project_family_v1', () => tryGetProjectFamily(supabase, id));
	// "When did each member last open this project" for the overview's Team section.
	// Members only (the RPC checks); never blocks or fails the page.
	void (async () => {
		try {
			const result = await (supabase as any).rpc('record_project_open', { p_project_id: id });
			if (result?.error) {
				console.warn(
					'[Project Page] record_project_open failed:',
					sanitizeLogData(result.error)
				);
			}
		} catch {
			// Visit times are a nicety; the page never waits on or fails for them.
		}
	})();
	// A project combined into another forwards there (tasker 122). Runs alongside the
	// skeleton RPC; null on any failure, so it never blocks the page.
	const mergedDestinationPromise = measure('db.project_route_redirect', () =>
		readMergedProjectDestination(supabase, id)
	);
	// Single round-trip: ensures actor, resolves read access, returns skeleton + access.
	const { data: bundleRaw, error: bundleError } = await measure(
		'db.project_skeleton_with_access_v2',
		() =>
			(supabase as any).rpc('get_project_skeleton_with_access_v2', {
				p_project_id: id
			})
	);
	// Before any access answer: people removed from the source still reach the destination.
	redirectIfMerged(await mergedDestinationPromise, url, id);

	if (bundleError) {
		console.error('[Project Page] Skeleton+access RPC error:', {
			...logContext,
			error: sanitizeLogData(bundleError)
		});
		// Fall back to full fetch so the page still loads if the RPC misbehaves.
		const isAuthenticated = Boolean(user);
		let fallbackActorId: string | null = null;
		if (user) {
			try {
				fallbackActorId = await measure('db.ensure_actor', () =>
					ensureActorId(supabase, user.id)
				);
			} catch (err) {
				console.error('[Project Page] Failed to get actor ID for fallback:', {
					...logContext,
					error: sanitizeLogData(err)
				});
				throw error(500, 'Failed to resolve user');
			}
		}
		const fallbackData = await measure('db.project_full_fallback', () =>
			loadFullData(id, supabase, fallbackActorId, logContext)
		);
		return {
			...fallbackData,
			family: await familyPromise,
			projectEmoji: readProjectEmoji(fallbackData?.project?.icon_emoji),
			access: normalizeAccess(
				{
					current_actor_id: fallbackActorId,
					is_authenticated: isAuthenticated
				},
				isAuthenticated
			)
		};
	}

	const bundle = bundleRaw as ProjectSkeletonWithAccessResponse | null;

	if (!bundle) {
		throw error(404, 'Project not found');
	}
	if (bundle.route_access_state === 'forbidden') {
		throw error(403, 'You do not have access to this project.');
	}
	if (bundle.route_access_state === 'unauthenticated') {
		const destination = `${url.pathname}${url.search}`;
		throw redirect(303, `/auth/login?redirect=${encodeURIComponent(destination)}`);
	}
	if (bundle.route_access_state === 'not_found') {
		throw error(404, 'Project not found');
	}
	// The Workspace (the viewer's loose items) has no project page: its home is
	// /projects, where loose items open in the reader. Links to it land there.
	if (bundle.kind === 'workspace') throw redirect(307, '/projects');

	return {
		skeleton: true,
		projectId: id,
		family: await familyPromise,
		projectEmoji: readProjectEmoji(bundle.icon_emoji),
		deferredFullData: startDeferredFullDataLoad(fetch, id),
		project: {
			id: bundle.id,
			name: bundle.name,
			description: bundle.description,
			icon_svg: bundle.icon_svg ?? null,
			icon_concept: bundle.icon_concept ?? null,
			icon_generated_at: bundle.icon_generated_at ?? null,
			icon_generation_source:
				(bundle.icon_generation_source as 'auto' | 'manual' | null | undefined) ?? null,
			icon_generation_prompt: bundle.icon_generation_prompt ?? null,
			state_key: bundle.state_key,
			type_key: bundle.type_key,
			next_step_short: bundle.next_step_short,
			next_step_long: bundle.next_step_long,
			next_step_source: bundle.next_step_source,
			next_step_updated_at: bundle.next_step_updated_at
		},
		counts: {
			task_count: bundle.task_count ?? 0,
			document_count: bundle.document_count ?? 0,
			goal_count: bundle.goal_count ?? 0,
			plan_count: bundle.plan_count ?? 0,
			milestone_count: bundle.milestone_count ?? 0,
			risk_count: bundle.risk_count ?? 0,
			image_count: bundle.image_count ?? 0
		},
		access: normalizeAccess(bundle.access, Boolean(bundle.access?.is_authenticated))
	} satisfies ProjectSkeletonData;
};

/**
 * Fallback: Load full data if the skeleton+access RPC fails.
 * This maintains backward compatibility.
 */
async function loadFullData(
	id: string,
	supabase: App.Locals['supabase'],
	actorId: string | null,
	logContext: ProjectLoadLogContext
): Promise<any> {
	const { data: rawData, error: rpcError } = await supabase.rpc('get_project_full', {
		p_project_id: id,
		p_actor_id: actorId!
	});

	if (rpcError) {
		console.error('[Project Page] Full RPC error:', {
			...logContext,
			error: sanitizeLogData(rpcError)
		});
		throw error(500, 'Failed to load project');
	}

	if (!rawData) {
		throw error(404, 'Project not found');
	}

	const data = rawData as Record<string, any>;
	if (data.project && typeof data.project === 'object') {
		data.project = sanitizeProjectForClient(data.project as Record<string, unknown>);
	}
	if (!data.context_document) {
		const { data: contextDocument, error: contextDocumentError } = await supabase
			.from('onto_documents')
			.select(CONTEXT_DOCUMENT_COLUMNS)
			.eq('project_id', id)
			.eq('type_key', 'document.context.project')
			.is('deleted_at', null)
			.order('updated_at', { ascending: false })
			.limit(20);

		if (contextDocumentError) {
			console.warn('[Project Page] Failed to load context document fallback:', {
				...logContext,
				error: sanitizeLogData(contextDocumentError)
			});
		} else {
			data.context_document =
				pickStartHereDocument(
					(contextDocument ?? []) as unknown as Array<Record<string, unknown>>
				) ?? null;
		}
	}
	const rawTasks = (data.tasks || []) as Array<{ id: string } & Record<string, unknown>>;
	const goals = (data.goals || []) as GoalRow[];
	const milestones = (data.milestones || []) as MilestoneRow[];

	// Task assignees and last-changed-by actor maps are baked into get_project_full
	// (migration 20260501000002) so the fallback no longer needs extra round-trips.
	const assigneeMap = new Map<string, TaskAssignee[]>();
	const rawAssignees = data.task_assignees as Record<string, TaskAssignee[]> | null | undefined;
	if (rawAssignees) {
		for (const [taskId, assignees] of Object.entries(rawAssignees)) {
			if (Array.isArray(assignees) && assignees.length > 0) {
				assigneeMap.set(taskId, assignees);
			}
		}
	}

	const lastChangedByActorMap = new Map<string, string>();
	const rawLastChanged = data.task_last_changed_by as Record<string, string> | null | undefined;
	if (rawLastChanged) {
		for (const [taskId, actorId] of Object.entries(rawLastChanged)) {
			if (typeof actorId === 'string' && actorId.length > 0) {
				lastChangedByActorMap.set(taskId, actorId);
			}
		}
	}

	const goalMilestoneEdges = (data.goal_milestone_edges ?? []) as GoalMilestoneEdge[];
	const milestoneDecorateResult = await decorateMilestonesWithGoals(
		supabase,
		goals,
		milestones,
		goalMilestoneEdges
	);

	let enrichedTasks: Array<{ id: string } & Record<string, unknown>> = attachAssigneesToTasks(
		rawTasks,
		assigneeMap
	);
	enrichedTasks = attachLastChangedByActorToTasks(enrichedTasks, lastChangedByActorMap);
	data.tasks = enrichedTasks;

	const { milestones: decoratedMilestones } = milestoneDecorateResult;

	// Return full data (legacy format for backward compatibility)
	return {
		skeleton: false,
		projectId: id,
		...data,
		current_actor_id: actorId,
		goals,
		milestones: decoratedMilestones
	};
}
