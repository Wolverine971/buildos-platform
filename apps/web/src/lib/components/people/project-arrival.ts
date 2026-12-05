// apps/web/src/lib/components/people/project-arrival.ts
// Every entrance opens the project first. Its authenticated page supplies the name.
export type ProjectArrivalStatus = 'joined' | 'rejoined' | 'already_member';

export function projectArrivalHref(
	projectId: string,
	status: ProjectArrivalStatus = 'joined',
	agentAccess?: string | null,
	/** Setup not finished yet: open the "You're in <project>" start instead of the project. */
	needsSetup = false
): string {
	const project = '/projects/' + encodeURIComponent(projectId);
	if (status === 'already_member') return project;
	if (needsSetup) return '/onboarding?joined=' + encodeURIComponent(projectId);
	const arrival = new URLSearchParams({ joined: '1' });
	if (agentAccess === 'read' || agentAccess === 'write') arrival.set('agentSetup', agentAccess);
	return project + '?' + arrival;
}

export function projectArrivalMessage(
	projectName: string | null | undefined,
	status: ProjectArrivalStatus = 'joined'
): string {
	const name = projectName?.trim() || 'this project';
	return status === 'already_member' ? `You’re already in ${name}` : `You joined ${name}`;
}
