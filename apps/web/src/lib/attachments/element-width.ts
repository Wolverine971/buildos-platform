// apps/web/src/lib/attachments/element-width.ts
import type { Attachment } from 'svelte/attachments';

/**
 * Reports how wide an element's content box is, now and whenever that changes.
 * Usage: `<div {@attach elementWidth((width) => (available = width))}>`.
 *
 * For drawings with a fixed natural size that have to scale to the room they are given (the
 * knowledge explorer's map). Silent while the element is hidden (width 0), and where
 * ResizeObserver is missing (tests, old browsers), so the caller keeps its unmeasured default.
 * Whole pixels only: a sub-pixel wobble should not redraw anything.
 */
export function elementWidth(onChange: (width: number) => void): Attachment<HTMLElement> {
	return (node) => {
		if (typeof ResizeObserver === 'undefined') return;
		let last = -1;
		const observer = new ResizeObserver(([entry]) => {
			const width = Math.floor(entry?.contentRect.width ?? 0);
			if (!(width > 0) || width === last) return;
			last = width;
			onChange(width);
		});
		observer.observe(node);
		return () => observer.disconnect();
	};
}
