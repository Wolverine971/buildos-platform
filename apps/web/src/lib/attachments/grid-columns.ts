// apps/web/src/lib/attachments/grid-columns.ts
import type { Attachment } from 'svelte/attachments';

/**
 * Reports how many columns an `auto-fill` grid has room for, now and whenever its width changes.
 * Usage: `<div class="grid" {@attach gridColumns((count) => (columns = count))}>`, where the CSS is
 * `--cell-min: 100px; grid-template-columns: repeat(auto-fill, minmax(var(--cell-min), 1fr))`.
 *
 * The count is worked out from the grid's width, `--cell-min` and its column gap, not read off
 * the laid-out tracks: an item that spans more columns than fit adds columns of its own, and a
 * count read from those would never come back down. Silent while the grid is hidden, and where
 * ResizeObserver is missing (tests, old browsers).
 */
export function gridColumns(onChange: (columns: number) => void): Attachment<HTMLElement> {
	return (node) => {
		if (typeof ResizeObserver === 'undefined') return;
		const observer = new ResizeObserver(([entry]) => {
			const width = entry?.contentRect.width ?? 0;
			const style = getComputedStyle(node);
			const min = parseFloat(style.getPropertyValue('--cell-min'));
			const gap = parseFloat(style.columnGap) || 0;
			if (!(width > 0) || !(min > 0)) return;
			onChange(Math.max(1, Math.floor((width + gap) / (min + gap))));
		});
		observer.observe(node);
		return () => observer.disconnect();
	};
}
