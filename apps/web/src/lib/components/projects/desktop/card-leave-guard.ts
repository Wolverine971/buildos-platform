// apps/web/src/lib/components/projects/desktop/card-leave-guard.ts
//
// A card can be busy with something that leaving would throw away: Organize with planned
// moves that aren't applied yet. Shallow history steps never reach SvelteKit's beforeNavigate,
// so the desktop asks here before it closes the card or swaps it for another project.

let guard: (() => boolean) | null = null;

/** Registers the open card's check; returns the unregister. */
export function setCardLeaveGuard(check: () => boolean): () => void {
	guard = check;
	return () => {
		if (guard === check) guard = null;
	};
}

/** True when the open card asked to stay (it is showing the "discard?" question). */
export function cardLeaveBlocked(): boolean {
	return guard?.() ?? false;
}
