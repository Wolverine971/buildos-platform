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
 * What the approval screen should start with. Never narrower than "All my projects": a hinted
 * shared project is added to everything they own, and someone who owns nothing but has shared
 * projects starts with all of them.
 */
export function initialProjectSelection(
	projects: Array<{ id: string; is_shared: boolean; kind?: string | null }>,
	hintedId: string | null
): { scope: 'all_unrestricted' | 'selected'; ids: string[]; hinted: string | null } {
	const own = projects.filter((project) => !project.is_shared).map((project) => project.id);
	const shared = projects.filter((project) => project.is_shared).map((project) => project.id);
	const hinted = hintedId && shared.includes(hintedId) ? hintedId : null;
	if (hinted) return { scope: 'selected', ids: [...own, hinted], hinted };
	// With nothing of their own but the Workspace, "All my projects" would leave out everything.
	const ownProjects = projects.filter((project) => !project.is_shared && project.kind !== 'workspace');
	if (shared.length && ownProjects.length === 0)
		return { scope: 'selected', ids: [...own, ...shared], hinted };
	return { scope: 'all_unrestricted', ids: [], hinted: null };
}
