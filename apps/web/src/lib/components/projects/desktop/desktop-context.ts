// apps/web/src/lib/components/projects/desktop/desktop-context.ts
//
// ProjectDesktop computes every tile's look once (pulse color, bar lengths, task
// mix); tiles anywhere under it (desktop, dock, card, Move list) read it here
// instead of having it threaded through each component.
import { getContext, setContext } from 'svelte';
import type { LiveWorkProject } from '$lib/types/live-work';
import type { TileLook } from './desktop-signals';

const KEY = Symbol('projects-desktop-looks');
type LookUp = (projectId: string) => TileLook | undefined;

export function setDesktopLooks(lookUp: LookUp): void {
	setContext(KEY, lookUp);
}

export function getDesktopLook(): LookUp {
	return getContext<LookUp | undefined>(KEY) ?? (() => undefined);
}

// What is live on each project right now (agents working, people here), read the
// same way by every tile. Reactive: the lookup reads the live store when called.
const LIVE_KEY = Symbol('projects-desktop-live');
type LiveLookUp = (projectId: string) => LiveWorkProject | undefined;

export function setDesktopLive(lookUp: LiveLookUp): void {
	setContext(LIVE_KEY, lookUp);
}

export function getDesktopLive(): LiveLookUp {
	return getContext<LiveLookUp | undefined>(LIVE_KEY) ?? (() => undefined);
}
