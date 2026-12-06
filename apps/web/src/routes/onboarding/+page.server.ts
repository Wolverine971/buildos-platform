// apps/web/src/routes/onboarding/+page.server.ts
import { APP_HOME_PATH } from '$lib/config/app-home';
import { redirectToLogin } from '$lib/server/auth-redirects';
import type { PageServerLoad } from './$types';
import { redirect } from '@sveltejs/kit';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { projectArrivalHref } from '$lib/components/people/project-arrival';
import { resumeOnboardingStep } from '$lib/utils/onboarding-state';
import { workspaceHasLiveItems } from '$lib/server/workspace-guard';
import {
	ensureActorId,
	fetchProjectSummaries
} from '$lib/services/ontology/ontology-projects.service';

/** A project someone else owns that this person joined (an invite or invite link). */
export type JoinedProjectPreview = {
	id: string;
	name: string;
	role: 'owner' | 'editor' | 'viewer' | null;
	ownerName: string | null;
	agentAccess: 'on' | 'off';
};

type OnboardingProjectPreview = {
	id: string;
	name: string;
	description: string | null;
	status: string;
	created_at: string | null;
	task_count: number;
};

function toLegacyStatus(stateKey: string | null | undefined): string {
	switch ((stateKey || '').toLowerCase()) {
		case 'planning':
		case 'active':
		case 'project.state.active':
			return 'active';
		case 'paused':
		case 'project.state.paused':
			return 'paused';
		case 'completed':
		case 'project.state.completed':
			return 'completed';
		case 'cancelled':
		case 'project.state.archived':
			return 'archived';
		default:
			return 'active';
	}
}

export const load: PageServerLoad = async ({
	locals: { safeGetSession, supabase },
	depends,
	url
}) => {
	depends('app:onboarding');
	const { user } = await safeGetSession();

	if (!user) {
		redirectToLogin(url);
	}

	// After accepting an invite: /onboarding?joined=<project id>.
	const wanted = url.searchParams.get('joined');
	const joinedParam = wanted && isValidUUID(wanted) ? wanted : null;

	// safeGetSession returns the freshly loaded public profile, including saved milestones.
	if (user.onboarding_completed_at) {
		// Finished setup already: an invite they just accepted opens the project itself.
		throw redirect(
			303,
			joinedParam ? projectArrivalHref(joinedParam) : `${APP_HOME_PATH}${url.search}`
		);
	}

	// Load any existing projects so the capture step can preview them.
	// New users start with none; users who created a project mid-onboarding
	// (and reloaded or returned via OAuth) will see what they already have.
	let existingProjects: OnboardingProjectPreview[] = [];
	let joinedProject: JoinedProjectPreview | null = null;
	let hasWorkspaceItems = false;
	try {
		const actorId = await ensureActorId(supabase, user.id);
		const summaries = await fetchProjectSummaries(supabase, actorId);
		const active = summaries.filter((p) => {
			// The Workspace (loose items) is not a project to review here.
			if (p.kind === 'workspace') return false;
			return toLegacyStatus(p.state_key) === 'active';
		});
		// Projects other people own that this person joined. They get the "You're in X" start,
		// and a joined project is never treated as their own first project.
		const joined = active.filter((p) => p.owner_actor_id && p.owner_actor_id !== actorId);
		const pick = joined.find((p) => p.id === joinedParam) ?? joined[0];
		if (pick) {
			const [{ data: owner }, { data: membership }] = await Promise.all([
				supabase
					.from('onto_actors')
					.select('name')
					.eq('id', pick.owner_actor_id!)
					.maybeSingle(),
				supabase
					.from('onto_project_members')
					.select('agent_access')
					.eq('project_id', pick.id)
					.eq('actor_id', actorId)
					.is('removed_at', null)
					.maybeSingle()
			]);
			joinedProject = {
				id: pick.id,
				name: pick.name,
				role: pick.access_role,
				ownerName: owner?.name?.trim() || null,
				// 'off' means the owner keeps AI agents out of this project for this member.
				agentAccess: membership?.agent_access === 'off' ? 'off' : 'on'
			};
		}
		existingProjects = active
			.filter((p) => !joined.includes(p))
			.slice(0, 6)
			.map((p) => ({
				id: p.id,
				name: p.name,
				description: p.description,
				status: toLegacyStatus(p.state_key),
				created_at: p.created_at,
				task_count: p.task_count ?? 0
			}));
		// A note saved to the Workspace in place of a first project also counts as a start.
		if (
			!user.onboarding_project_id &&
			(existingProjects.length !== 1 || (user.onboarding_step ?? 0) >= 2)
		)
			hasWorkspaceItems = await workspaceHasLiveItems(supabase, actorId);
	} catch (error) {
		console.error('Error fetching existing projects for onboarding:', error);
	}

	// An interrupted first-project save can leave only the actual project. Resume
	// with that ID when unambiguous, or let Capture confirm the choice among several.
	const savedProjectId =
		user.onboarding_project_id ??
		(user.onboarding_intent !== 'explore' && !hasWorkspaceItems && existingProjects.length === 1
			? existingProjects[0]!.id
			: null);
	const savedStep = resumeOnboardingStep({
		step: user.onboarding_step,
		intent: user.onboarding_intent,
		stakes: user.onboarding_stakes,
		hasStart: Boolean(savedProjectId) || hasWorkspaceItems
	});
	// Someone who already started their own setup and then accepts an invite goes to that
	// project (with its join welcome), not back into the middle of setup.
	if (joinedProject && joinedParam === joinedProject.id && (savedStep > 0 || savedProjectId))
		throw redirect(303, projectArrivalHref(joinedProject.id));

	return {
		user,
		existingProjects,
		calendarReturn: url.searchParams.get('calendar') === '1',
		savedStep,
		savedProjectId,
		joinedProject,
		savedIntent: user.onboarding_intent,
		savedStakes: user.onboarding_stakes
	};
};
