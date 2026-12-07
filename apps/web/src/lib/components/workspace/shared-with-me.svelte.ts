// apps/web/src/lib/components/workspace/shared-with-me.svelte.ts
//
// "Shared with me" on the home screen: documents other people shared with this person's
// email address (one document at a time, not a whole project). Loaded once after the page
// is up; most people have none, and then the section never appears.

import type { SharedWithMeDocument } from '$lib/types/document-share';

export function createSharedWithMe() {
	let documents = $state.raw<SharedWithMeDocument[]>([]);

	return {
		get documents() {
			return documents;
		},
		async load() {
			try {
				const response = await fetch('/api/onto/documents/shared-with-me');
				if (!response.ok) return;
				const payload = (await response.json().catch(() => null)) as {
					data?: { documents?: SharedWithMeDocument[] };
				} | null;
				const next = payload?.data?.documents;
				if (Array.isArray(next)) documents = next;
			} catch {
				// The home screen works without it; the next visit tries again.
			}
		}
	};
}

export type SharedWithMe = ReturnType<typeof createSharedWithMe>;
