// apps/web/src/lib/stores/artifactEvents.ts
//
// "A project's artifacts changed": sent when a chat card saves or undoes an artifact, and when
// the artifact window brings back a version or removes one. A project's Artifacts shelf listens
// and reloads, so a page saved in the chat beside the project shows up at once.
import { writable } from 'svelte/store';

export type ArtifactChange = { projectId: string; nonce: number };

const store = writable<ArtifactChange | null>(null);
let nonce = 0;

export const artifactChanges = { subscribe: store.subscribe };

export function notifyArtifactChanged(projectId: string): void {
	if (!projectId) return;
	store.set({ projectId, nonce: ++nonce });
}
