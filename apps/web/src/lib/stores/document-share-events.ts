// apps/web/src/lib/stores/document-share-events.ts
//
// "A document's sharing changed" (the Share window saved something), so lists that mark
// shared documents (the project's document list) can refresh their marks.
import { writable } from 'svelte/store';

export const documentShareEvents = writable<{ documentId: string; at: number } | null>(null);

export function announceDocumentShareChange(documentId: string): void {
	documentShareEvents.set({ documentId, at: Date.now() });
}
