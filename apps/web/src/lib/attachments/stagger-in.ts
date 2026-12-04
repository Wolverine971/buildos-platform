// apps/web/src/lib/attachments/stagger-in.ts
import type { Attachment } from 'svelte/attachments';

/**
 * Items that arrive after a load unfold into place one by one instead of popping in together.
 * Usage: `{#each items as item (item.id)}<li {@attach staggerIn()}>…</li>{/each}`.
 *
 * Everything that mounts in the same update is one run, in page order, wherever it sits, so
 * two lists filling at once read top to bottom. Steps are 55ms apart and a run never takes more
 * than ~1.1s however long the list. Items already on screen keep their element through a keyed
 * `{#each}`, so a refresh or a second batch animates only what is new.
 *
 * For content that arrives after the page is up (a fetch, a lazy panel). Anything rendered while
 * the page first boots, server-rendered rows included, shows as is: replaying what the person can
 * already see would read as a flicker. The Today calendar animates its server-rendered chips
 * with CSS for that reason (TodayTwoWeeks.svelte).
 */

export const STAGGER_STEP_MS = 55;
export const STAGGER_SPREAD_MS = 1100;
const DURATION_MS = 420;
const EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
// Opacity and translate end on the element's own values (a faded past row stays faded) and
// `translate` composes with any transform the element already positions itself with.
const KEYFRAMES: Keyframe[] = [
	{ offset: 0, opacity: 0, translate: '0 -4px', clipPath: 'inset(0 0 100% 0)' },
	// Ends a little outside the box so shadows and focus rings aren't clipped as it settles.
	{ offset: 1, clipPath: 'inset(-12px -12px -12px -12px)' }
];

let queue: HTMLElement[] = [];
let flushScheduled = false;
// True until the first frame after this module loads: whatever mounts then was already on the
// page (hydration), not a slow load. The root layout imports this module so that window is the
// app's first paint, not the moment a lazy panel first pulls it in.
let booting = typeof window !== 'undefined';
if (booting) requestAnimationFrame(() => (booting = false));

function prefersReducedMotion(): boolean {
	return (
		typeof window !== 'undefined' &&
		typeof window.matchMedia === 'function' &&
		window.matchMedia('(prefers-reduced-motion: reduce)').matches
	);
}

function flush() {
	flushScheduled = false;
	const batch = queue.filter((node) => node.isConnected);
	queue = [];
	if (batch.length === 0 || prefersReducedMotion()) return;
	const step = Math.min(STAGGER_STEP_MS, STAGGER_SPREAD_MS / batch.length);
	batch.forEach((node, index) => {
		if (typeof node.animate !== 'function') return;
		// fill: backwards holds the hidden first frame through the delay.
		node.animate(KEYFRAMES, {
			duration: DURATION_MS,
			delay: Math.round(index * step),
			easing: EASING,
			fill: 'backwards'
		});
	});
}

/**
 * A screen arriving through a zoom (the projects page and the chat set `data-zooming` on html
 * while one runs) is captured as one picture on its first frame; rows still hidden for their
 * turn would be missing from it and pop in after. They show as they are instead.
 */
function zooming(): boolean {
	return typeof document !== 'undefined' && document.documentElement.hasAttribute('data-zooming');
}

export function staggerIn(): Attachment<HTMLElement> {
	return (node) => {
		if (booting || zooming()) return;
		queue.push(node);
		if (!flushScheduled) {
			flushScheduled = true;
			// Runs after this update has mounted every item and before the browser paints.
			queueMicrotask(flush);
		}
	};
}

/** Test hook: end the boot window without waiting for a frame. */
export function _endStaggerBootForTests() {
	booting = false;
}
