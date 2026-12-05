// apps/web/src/routes/api/onboarding/+server.ts
import { ApiResponse } from '$lib/utils/api-response';
import { jsonObjectSchema, parseJsonRequest } from '$lib/utils/request-validation';
import type { RequestHandler } from './$types';
import { OnboardingServerService } from '$lib/server/onboarding.service';
import { captureServerEvent } from '$lib/server/posthog';
import { ensureActorId } from '$lib/services/ontology/ontology-projects.service';
import { saveOnboardingProgress } from '$lib/server/onboarding-progress';
import { requireProjectMemberAccess } from '$lib/server/ontology-project-access';
import { workspaceHasLiveItems } from '$lib/server/workspace-guard';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { ONBOARDING_STEPS } from '$lib/utils/onboarding-state';
import { enableFirstProjectBriefEmail } from '$lib/server/first-project-brief';
import { createAdminSupabaseClient } from '$lib/supabase/admin';

const VALID_INTENTS = new Set(['organize', 'plan', 'unstuck', 'explore']);
const VALID_STAKES = new Set(['high', 'medium', 'low']);

export const POST: RequestHandler = async ({ request, locals }) => {
	const { safeGetSession, supabase } = locals;
	const { user } = await safeGetSession();

	if (!user) {
		return ApiResponse.unauthorized('Unauthorized');
	}

	try {
		const parsed = await parseJsonRequest(request, jsonObjectSchema);
		if (!parsed.ok) return parsed.response;
		const body = parsed.data as Record<string, any>;
		const { action, voiceInput, category, updates } = body;

		if (!action) {
			return ApiResponse.badRequest('Missing action parameter');
		}

		const onboardingService = new OnboardingServerService(supabase);

		switch (action) {
			case 'save_progress': {
				const { step, projectId } = body;
				if (
					!Number.isInteger(step) ||
					step < 1 ||
					step > ONBOARDING_STEPS.length - 1 ||
					(projectId != null &&
						(typeof projectId !== 'string' || !isValidUUID(projectId)))
				) {
					return ApiResponse.badRequest('Invalid setup progress');
				}
				await saveOnboardingProgress(locals, user.id, step, projectId);
				return ApiResponse.success({ step });
			}
			case 'enable_first_brief': {
				// First project just landed: switch the morning brief email on unless the
				// person has already made a brief choice. Safe to call again.
				const brief = await enableFirstProjectBriefEmail({
					supabase,
					admin: createAdminSupabaseClient(),
					user,
					browserTimezone: body.timezone
				});
				if (brief.turnedOn)
					await captureServerEvent(user.id, 'first_brief_email_enabled', {
						timezone: brief.timezone
					});
				return ApiResponse.success({ brief });
			}
			case 'save_intent_stakes': {
				const { intent, stakes } = body;
				if (!intent || !stakes) {
					return ApiResponse.badRequest('Missing intent or stakes');
				}
				if (!VALID_INTENTS.has(intent) || !VALID_STAKES.has(stakes)) {
					return ApiResponse.badRequest('Invalid intent or stakes value');
				}
				await onboardingService.saveIntentAndStakes(intent, stakes, user.id);
				return ApiResponse.success({ intent, stakes });
			}

			case 'complete_v3': {
				const { onboardingData } = body;
				if (!onboardingData || typeof onboardingData !== 'object') {
					return ApiResponse.badRequest('Invalid onboardingData payload');
				}

				const payload = onboardingData as Record<string, unknown>;
				const intent = payload.intent;
				const stakes = payload.stakes;
				const projectsCreated = payload.projectsCreated;
				const tasksCreated = payload.tasksCreated;
				const goalsCreated = payload.goalsCreated ?? 0;
				const smsEnabled = payload.smsEnabled;
				const emailEnabled = payload.emailEnabled;
				const timeSpentSeconds = payload.timeSpentSeconds;

				if (typeof intent !== 'string' || !VALID_INTENTS.has(intent)) {
					return ApiResponse.badRequest('Invalid intent value');
				}
				if (typeof stakes !== 'string' || !VALID_STAKES.has(stakes)) {
					return ApiResponse.badRequest('Invalid stakes value');
				}
				if (
					typeof projectsCreated !== 'number' ||
					!Number.isFinite(projectsCreated) ||
					projectsCreated < 0
				) {
					return ApiResponse.badRequest('projectsCreated must be a non-negative number');
				}
				if (
					typeof tasksCreated !== 'number' ||
					!Number.isFinite(tasksCreated) ||
					tasksCreated < 0
				) {
					return ApiResponse.badRequest('tasksCreated must be a non-negative number');
				}
				if (
					typeof goalsCreated !== 'number' ||
					!Number.isFinite(goalsCreated) ||
					goalsCreated < 0
				) {
					return ApiResponse.badRequest('goalsCreated must be a non-negative number');
				}
				if (typeof smsEnabled !== 'boolean' || typeof emailEnabled !== 'boolean') {
					return ApiResponse.badRequest('smsEnabled and emailEnabled must be booleans');
				}
				if (
					timeSpentSeconds !== undefined &&
					(typeof timeSpentSeconds !== 'number' ||
						!Number.isFinite(timeSpentSeconds) ||
						timeSpentSeconds < 0)
				) {
					return ApiResponse.badRequest(
						'timeSpentSeconds must be a non-negative number when provided'
					);
				}

				// Activation gate (tasker/26 WP-3): non-explore users must actually have
				// a project in their account — the client-claimed projectsCreated count
				// is not trusted. Membership covers both created and invited-into
				// projects, matching what the UI's project list shows. The Workspace
				// (loose items) isn't a project, but loose notes or tasks in it also pass.
				const actorId = await ensureActorId(supabase, user.id);
				const { count: workspaceProjectCount, error: projectCountError } = await supabase
					.from('onto_project_members')
					.select('id, onto_projects!inner(kind)', { count: 'exact', head: true })
					.eq('actor_id', actorId)
					.eq('onto_projects.kind', 'project')
					.is('removed_at', null);
				if (projectCountError) {
					return ApiResponse.databaseError(projectCountError);
				}
				const needsProject = intent !== 'explore' && (workspaceProjectCount ?? 0) < 1;
				const workspaceHasItems =
					needsProject && (await workspaceHasLiveItems(supabase, actorId));
				if (needsProject && !workspaceHasItems) {
					return ApiResponse.badRequest(
						'Create your first project before finishing onboarding'
					);
				}

				await onboardingService.completeOnboardingV3(user.id, {
					intent,
					stakes,
					projectsCreated,
					tasksCreated,
					goalsCreated,
					smsEnabled,
					emailEnabled,
					timeSpentSeconds
				});
				await captureServerEvent(user.id, 'onboarding_completed', {
					version: 'v3',
					intent,
					stakes,
					projects_created: projectsCreated,
					tasks_created: tasksCreated,
					goals_created: goalsCreated,
					time_spent_seconds: timeSpentSeconds ?? null,
					// Server-verified workspace count; distinguishes the explicit
					// explore/empty-workspace branch from gated completions.
					projects_in_workspace: workspaceProjectCount ?? 0,
					explore_empty_workspace:
						intent === 'explore' && (workspaceProjectCount ?? 0) === 0,
					// Finished with loose items in the Workspace instead of a first project.
					completed_via_workspace_items: workspaceHasItems
				});
				return ApiResponse.success({ success: true }, 'Onboarding V3 complete');
			}

			case 'complete_joined': {
				// Someone who joined another person's project (an invite or invite link) and
				// finished the "You're in <project>" start. Their own first project is optional,
				// so the activation gate is membership in the project they joined.
				const { projectId, door, timeSpentSeconds } = body;
				if (typeof projectId !== 'string' || !isValidUUID(projectId)) {
					return ApiResponse.badRequest('Invalid project');
				}
				const access = await requireProjectMemberAccess({
					locals,
					user: { id: user.id },
					projectId
				});
				if (!access.ok) return access.response;
				// Only a project someone else made counts as "joined"; their own project or
				// Workspace goes through the normal finish.
				const actorId = await ensureActorId(supabase, user.id);
				const { data: joined, error: joinedError } = await supabase
					.from('onto_projects')
					.select('id')
					.eq('id', projectId)
					.eq('kind', 'project')
					.neq('created_by', actorId)
					.is('deleted_at', null)
					.maybeSingle();
				if (joinedError) return ApiResponse.databaseError(joinedError);
				if (!joined) return ApiResponse.badRequest('This is not a project you joined');
				// Finishing twice changes nothing and logs one completion.
				if (user.onboarding_completed_at) return ApiResponse.success({ projectId });
				await onboardingService.completeOnboardingV3(user.id, {
					intent: null,
					stakes: null,
					projectsCreated: 0,
					tasksCreated: 0,
					goalsCreated: 0,
					smsEnabled: false,
					emailEnabled: false
				});
				await captureServerEvent(user.id, 'onboarding_completed', {
					version: 'v3',
					path: 'joined_project',
					door: door === 'ai' || door === 'learn' ? door : null,
					time_spent_seconds:
						typeof timeSpentSeconds === 'number' && Number.isFinite(timeSpentSeconds)
							? Math.max(0, Math.round(timeSpentSeconds))
							: null
				});
				return ApiResponse.success({ projectId });
			}

			case 'save_inputs': {
				if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
					return ApiResponse.badRequest('Missing updates payload');
				}

				const updatedContext = await onboardingService.saveUserInputs(updates, user.id);
				return ApiResponse.success({ context: updatedContext });
			}

			case 'save_input_only': {
				// Save user input only - for auto-saves
				if (!voiceInput || !category) {
					return ApiResponse.badRequest('Missing voiceInput or category');
				}

				const updatedContext = await onboardingService.saveUserInputOnly(
					voiceInput,
					category,
					user.id
				);

				return ApiResponse.success({ context: updatedContext });
			}

			case 'summary': {
				// Get user context summary
				const summary = await onboardingService.getUserContextSummary(user.id);
				return ApiResponse.success({
					context: summary.context,
					inputs: summary.inputs,
					completionStatus: summary.completionStatus,
					overallProgress: summary.overallProgress
				});
			}

			case 'complete': {
				// Mark onboarding as complete and queue analysis
				await onboardingService.completeOnboarding(user as any);
				await captureServerEvent(user.id, 'onboarding_completed', { version: 'legacy' });
				return ApiResponse.success({ success: true }, 'Onboarding complete');
			}

			default:
				return ApiResponse.badRequest('Invalid action');
		}
	} catch (error) {
		console.error('Onboarding API error:', error);
		return ApiResponse.internalError(
			error,
			error instanceof Error ? error.message : 'Internal server error'
		);
	}
};
