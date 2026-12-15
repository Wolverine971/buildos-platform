// apps/web/src/lib/components/project/workspace/project-tour.svelte.ts
//
// The signed-in person's "Show me around" state, for any open project to read. It starts
// from what the page already loaded about them (`users.preferences`, no extra request) and
// keeps whatever this browser recorded since, so a second project opened in the same visit
// agrees with the first. The rule is in $lib/utils/project-tour-state.

import { page } from '$app/state';
import {
	applyProjectTourEvent,
	readProjectTour,
	type ProjectTourEvent,
	type ProjectTourState
} from '$lib/utils/project-tour-state';

let recorded = $state.raw<ProjectTourState | null>(null);

export const projectTour = {
	get state(): ProjectTourState {
		return (
			recorded ??
			readProjectTour(
				(page.data?.user as { preferences?: unknown } | null | undefined)?.preferences
			)
		);
	},
	/** Records it here at once and on the account in the background (a miss costs nothing). */
	mark(event: ProjectTourEvent) {
		recorded = applyProjectTourEvent(this.state, event, new Date());
		void fetch('/api/users/project-tour', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ event })
		}).catch(() => undefined);
	}
};
