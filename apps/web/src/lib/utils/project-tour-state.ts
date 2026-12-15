// apps/web/src/lib/utils/project-tour-state.ts
//
// Where one person stands with "Show me around", the pointers over an open project
// (ProjectTour.svelte). Saved on their account in `users.preferences.project_tour`, so it
// follows them from laptop to phone.
//
// The rule: the tour shows on its own once (the first project an invite brings them to).
// If they leave before the last stop, a quiet "Show me around" line stays on the project's
// Overview for two days, then goes away by itself. Finishing the tour, or waving the line
// off, ends it for good. The project's ⋯ menu always has the tour.

export type ProjectTourState = {
	/** When the tour was first shown to this person (or first offered, if it could not show). */
	started_at: string | null;
	/** They reached the last stop and pressed Done. */
	finished_at: string | null;
	/** They closed the "Show me around" line. */
	dismissed_at: string | null;
};

export type ProjectTourEvent = 'started' | 'finished' | 'dismissed';

/** How long the line stays for someone who left the tour early. */
export const TOUR_OFFER_DAYS = 2;

const EMPTY: ProjectTourState = { started_at: null, finished_at: null, dismissed_at: null };

export function isProjectTourEvent(value: unknown): value is ProjectTourEvent {
	return value === 'started' || value === 'finished' || value === 'dismissed';
}

function stamp(value: unknown): string | null {
	return typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null;
}

/** Reads the state out of a `users.preferences` value, whatever shape that is in. */
export function readProjectTour(preferences: unknown): ProjectTourState {
	if (typeof preferences !== 'object' || preferences === null || Array.isArray(preferences)) {
		return EMPTY;
	}
	const raw = (preferences as Record<string, unknown>).project_tour;
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return EMPTY;
	const tour = raw as Record<string, unknown>;
	return {
		started_at: stamp(tour.started_at),
		finished_at: stamp(tour.finished_at),
		dismissed_at: stamp(tour.dismissed_at)
	};
}

/**
 * The state after one thing happened. The first `started` is the one that counts: taking the
 * tour again from the menu does not restart the two days.
 */
export function applyProjectTourEvent(
	state: ProjectTourState,
	event: ProjectTourEvent,
	now: Date
): ProjectTourState {
	const at = now.toISOString();
	const started_at = state.started_at ?? at;
	if (event === 'finished') return { ...state, started_at, finished_at: state.finished_at ?? at };
	if (event === 'dismissed') {
		return { ...state, started_at, dismissed_at: state.dismissed_at ?? at };
	}
	return { ...state, started_at };
}

/** Whether the "Show me around" line shows: left early, not waved off, inside the two days. */
export function projectTourOfferOpen(state: ProjectTourState, now: Date): boolean {
	if (!state.started_at || state.finished_at || state.dismissed_at) return false;
	const age = now.getTime() - Date.parse(state.started_at);
	return age < TOUR_OFFER_DAYS * 86_400_000;
}
