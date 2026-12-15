// apps/web/src/lib/components/projects/desktop/card-arrival.ts
//
// One-time extras an old project link carries into /projects (forwarded from /projects/<id>):
// a tab (`view=work`), an editor (`entity=plan&entity_id=…`), Share (`share=1`), the invite
// welcome (`joined=1&agentSetup=`), Google calendar sign-in's return (`calendar=…`), and
// Organize or Consolidate (`tool=…&with=&ref=&history=`, `tool=consolidate&run=`), and the
// "Show me around" pointers (`tour=1`).
//
// They belong to the project the link opened, once. Left in the address they would ride into
// every card opened after it (the desktop builds each card's address from the current one), so
// /projects takes them out of the address and hands them here; the opened project's view takes
// each one as it uses it.

const ARRIVAL_KEYS = [
	'view',
	'entity',
	'entity_id',
	'id',
	'share',
	'tour',
	'joined',
	'agentSetup',
	'calendar',
	'success',
	'connection',
	'error',
	// Organize and Consolidate, which open inside the card (forwarded from their old pages).
	'tool',
	'run',
	'with',
	'ref',
	'history'
] as const;

let pending: { projectId: string; params: URLSearchParams } | null = null;

/** /projects' own `view=graph` (admin) is not an arrival. */
function isArrival(key: string, value: string): boolean {
	return key !== 'view' || value !== 'graph';
}

/**
 * Moves the arrival extras out of `url` (in place) and keeps them for `projectId`.
 * Returns true when there were any.
 */
export function stashCardArrival(projectId: string, url: URL): boolean {
	const params = new URLSearchParams();
	for (const key of ARRIVAL_KEYS) {
		const value = url.searchParams.get(key);
		if (value === null || !isArrival(key, value)) continue;
		params.set(key, value);
		url.searchParams.delete(key);
	}
	pending = params.size ? { projectId, params } : null;
	return params.size > 0;
}

/** Takes the named extras for this project (each is handed out once). */
export function takeCardArrival(projectId: string, keys: readonly string[]): URLSearchParams {
	const taken = new URLSearchParams();
	if (!pending || pending.projectId !== projectId) return taken;
	for (const key of keys) {
		const value = pending.params.get(key);
		if (value === null) continue;
		taken.set(key, value);
		pending.params.delete(key);
	}
	if (!pending.params.size) pending = null;
	return taken;
}

/** Drops whatever this project didn't use (its card closed). */
export function clearCardArrival(projectId: string) {
	if (pending?.projectId === projectId) pending = null;
}

/** A card's address keeps none of them, whatever the address it was built from. */
export function withoutArrival(url: URL): URL {
	for (const key of ARRIVAL_KEYS) {
		const value = url.searchParams.get(key);
		if (value !== null && isArrival(key, value)) url.searchParams.delete(key);
	}
	return url;
}

/**
 * Extras the desktop hands a card it opens itself: zooming out of a project inside another
 * lands on the parent's Nested projects (`view=nested`), where the project you left sits.
 */
export function handCardArrival(projectId: string, entries: Record<string, string>) {
	pending = { projectId, params: new URLSearchParams(entries) };
}
