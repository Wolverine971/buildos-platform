// apps/web/src/lib/attachments/on-first-seen.ts
import type { Attachment } from 'svelte/attachments';

/**
 * Calls `onSeen` once, the first time most of the element is on screen.
 * Usage: `<li {@attach onFirstSeen(() => markRead(item))}>`. Pass `null` to skip.
 * Where IntersectionObserver is missing (tests, old browsers) it never fires:
 * not seeing is safer than claiming something was seen.
 */
export function onFirstSeen(onSeen: (() => void) | null, threshold = 0.6): Attachment {
	return (node) => {
		if (!onSeen || typeof IntersectionObserver === 'undefined') return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries.some((entry) => entry.isIntersecting)) return;
				observer.disconnect();
				onSeen();
			},
			{ threshold }
		);
		observer.observe(node);
		return () => observer.disconnect();
	};
}
