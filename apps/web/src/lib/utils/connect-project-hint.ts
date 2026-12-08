// apps/web/src/lib/utils/connect-project-hint.ts
// A short-lived note from setup's "Have my AI catch me up" door to the AI approval screen:
// "this person is connecting an AI to read the project they just joined." The approval screen
// pre-ticks that project, because its default ("All my projects") leaves shared projects out.
// It grants nothing: the person still sees and approves the choice.

const KEY = 'buildos:connect-project-hint';
const TTL_MS = 30 * 60 * 1000;

export function writeConnectProjectHint(projectId: string): void {
	try {
		localStorage.setItem(KEY, JSON.stringify({ projectId, at: Date.now() }));
	} catch {
		// Storage off: the approval screen still explains how to pick the project.
	}
}

export function readConnectProjectHint(now = Date.now()): string | null {
	try {
		const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null');
		if (typeof saved?.projectId !== 'string' || typeof saved?.at !== 'number') return null;
		if (now - saved.at > TTL_MS || saved.at > now) return null;
		return saved.projectId;
	} catch {
		return null;
	}
}

/**
 * Carry standard owned projects into a hinted selection. Restricted projects
 * require a deliberate checkbox selection, even when the hint names one.
 */
export function initialProjectSelection(
	projects: Array<{
		id: string;
		is_shared: boolean;
		is_restricted: boolean;
		kind?: string | null;
	}>,
	hintedId: string | null
): { scope: 'all_unrestricted' | 'selected'; ids: string[]; hinted: string | null } {
	const standard = projects.filter((project) => !project.is_restricted);
	const own = standard.filter((project) => !project.is_shared).map((project) => project.id);
	const shared = standard.filter((project) => project.is_shared).map((project) => project.id);
	const hintedProject = projects.find((project) => project.is_shared && project.id === hintedId);
	if (hintedProject) {
		if (hintedProject.is_restricted) return { scope: 'selected', ids: own, hinted: null };
		return { scope: 'selected', ids: [...own, hintedProject.id], hinted: hintedProject.id };
	}
	// With nothing of their own but the Workspace, "All my projects" would leave out everything.
	const ownProjects = standard.filter(
		(project) => !project.is_shared && project.kind !== 'workspace'
	);
	if (shared.length && ownProjects.length === 0)
		return { scope: 'selected', ids: [...own, ...shared], hinted: null };
	return { scope: 'all_unrestricted', ids: [], hinted: null };
}
