// apps/web/src/lib/attachments/swipe.ts
import type { Attachment } from 'svelte/attachments';

export type SwipeDirection = 'next' | 'previous';

export interface SwipeOptions {
	/** Called once per finished swipe: left is "next", right is "previous". */
	onSwipe: (direction: SwipeDirection) => void;
	/** Whether there is anything that way. At an edge the drag rubber-bands and springs back. */
	canSwipe?: (direction: SwipeDirection) => boolean;
	/** How far (px) a slow drag must travel to count. A quick flick counts sooner. */
	threshold?: number;
}

/** Movement (px) before the gesture is read as sideways or as a scroll. */
const LOCK_PX = 8;
/** A flick faster than this (px/ms) counts even under the threshold. */
const FLICK_SPEED = 0.45;
const SPRING_BACK = 'translate 220ms cubic-bezier(0.22, 1, 0.36, 1)';

/**
 * Swipe a card sideways with a finger or pen: the element follows the drag and either moves on
 * (left = next, right = previous) or springs back. Vertical drags stay page scrolls
 * (`touch-action: pan-y`), and a mouse never drags, so desktop text selection is untouched.
 * A tap that turned into a swipe doesn't also click the button it started on.
 *
 * Usage: `<section {@attach swipe({ onSwipe, canSwipe })}>`. The options are read at gesture
 * time, so callbacks that close over state don't re-run the attachment.
 */
export function swipe(options: SwipeOptions): Attachment<HTMLElement> {
	return (node) => {
		const threshold = options.threshold ?? 60;
		node.style.touchAction = 'pan-y';

		let pointerId: number | null = null;
		let startX = 0;
		let startY = 0;
		let startTime = 0;
		let dx = 0;
		let mode: 'idle' | 'pending' | 'horizontal' = 'idle';
		let swallowClick = false;

		const allowed = (direction: SwipeDirection) => options.canSwipe?.(direction) ?? true;

		function reset(animate: boolean) {
			node.style.transition = animate ? SPRING_BACK : '';
			node.style.translate = '';
			pointerId = null;
			mode = 'idle';
			dx = 0;
		}

		function down(event: PointerEvent) {
			if (event.pointerType === 'mouse' || !event.isPrimary) return;
			pointerId = event.pointerId;
			startX = event.clientX;
			startY = event.clientY;
			startTime = event.timeStamp;
			dx = 0;
			mode = 'pending';
			swallowClick = false;
		}

		function move(event: PointerEvent) {
			if (event.pointerId !== pointerId || mode === 'idle') return;
			const moveX = event.clientX - startX;
			const moveY = event.clientY - startY;
			if (mode === 'pending') {
				if (Math.abs(moveX) < LOCK_PX && Math.abs(moveY) < LOCK_PX) return;
				if (Math.abs(moveY) >= Math.abs(moveX)) {
					reset(false);
					return;
				}
				mode = 'horizontal';
				swallowClick = true;
				node.style.transition = '';
				try {
					node.setPointerCapture(event.pointerId);
				} catch {
					// The pointer already went away; the up/cancel handlers still tidy up.
				}
			}
			dx = moveX;
			const direction: SwipeDirection = dx < 0 ? 'next' : 'previous';
			// Nothing that way: resist, so the card says "that's the end" without moving on.
			const shown = allowed(direction) ? dx : dx * 0.25;
			node.style.translate = `${shown}px 0`;
		}

		function up(event: PointerEvent) {
			if (event.pointerId !== pointerId) return;
			if (mode !== 'horizontal') {
				reset(false);
				return;
			}
			const elapsed = Math.max(1, event.timeStamp - startTime);
			const fast = Math.abs(dx) / elapsed > FLICK_SPEED && Math.abs(dx) > LOCK_PX * 2;
			const direction: SwipeDirection = dx < 0 ? 'next' : 'previous';
			const go = (Math.abs(dx) >= threshold || fast) && allowed(direction);
			if (go) {
				// The new card animates itself in; this element just snaps home under it.
				reset(false);
				options.onSwipe(direction);
			} else {
				reset(true);
			}
		}

		function cancel(event: PointerEvent) {
			if (event.pointerId === pointerId) reset(true);
		}

		function click(event: MouseEvent) {
			if (!swallowClick) return;
			swallowClick = false;
			event.preventDefault();
			event.stopPropagation();
		}

		node.addEventListener('pointerdown', down);
		node.addEventListener('pointermove', move);
		node.addEventListener('pointerup', up);
		node.addEventListener('pointercancel', cancel);
		node.addEventListener('click', click, true);
		return () => {
			node.removeEventListener('pointerdown', down);
			node.removeEventListener('pointermove', move);
			node.removeEventListener('pointerup', up);
			node.removeEventListener('pointercancel', cancel);
			node.removeEventListener('click', click, true);
			node.style.touchAction = '';
			node.style.translate = '';
			node.style.transition = '';
		};
	};
}
