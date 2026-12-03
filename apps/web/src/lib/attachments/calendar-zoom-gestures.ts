// apps/web/src/lib/attachments/calendar-zoom-gestures.ts
import type { Attachment } from 'svelte/attachments';

/** -1 zooms in (toward a day), 1 zooms out (toward a year). */
export type ZoomDirection = -1 | 1;

const WHEEL_THRESHOLD = 60;
const PINCH_IN_RATIO = 1.25;
const PINCH_OUT_RATIO = 0.8;
const COOLDOWN_MS = 280;

function isTypingTarget(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	return (
		target.isContentEditable ||
		target instanceof HTMLInputElement ||
		target instanceof HTMLTextAreaElement ||
		target instanceof HTMLSelectElement
	);
}

/**
 * Zoom a calendar in and out without the toolbar: pinch on a trackpad or phone, ctrl/⌘ +
 * scroll, or the - and + keys while focus is inside the calendar. One step per gesture, with a
 * short cooldown so a long pinch doesn't fly from day to year.
 *
 * Usage: `<div tabindex="-1" {@attach calendarZoomGestures((d) => zoom(d))}>`.
 */
export function calendarZoomGestures(onZoom: (direction: ZoomDirection) => void): Attachment {
	return (node) => {
		const element = node as HTMLElement;
		let wheelTotal = 0;
		let lastZoomAt = 0;
		let pinchStart = 0;
		let gestureBase = 1;

		const fire = (direction: ZoomDirection) => {
			const now = Date.now();
			if (now - lastZoomAt < COOLDOWN_MS) return;
			lastZoomAt = now;
			onZoom(direction);
		};

		// Trackpad pinch arrives as a wheel event with ctrlKey set (Chrome, Firefox, Edge).
		const onWheel = (event: WheelEvent) => {
			if (!event.ctrlKey && !event.metaKey) return;
			event.preventDefault();
			wheelTotal += event.deltaY;
			if (Math.abs(wheelTotal) < WHEEL_THRESHOLD) return;
			fire(wheelTotal > 0 ? 1 : -1);
			wheelTotal = 0;
		};

		// Safari reports trackpad pinch as gesture events instead.
		const onGestureStart = (event: Event) => {
			event.preventDefault();
			gestureBase = 1;
		};
		const onGestureChange = (event: Event) => {
			event.preventDefault();
			const scale = (event as Event & { scale?: number }).scale ?? 1;
			const ratio = scale / gestureBase;
			if (ratio >= PINCH_IN_RATIO) {
				fire(-1);
				gestureBase = scale;
			} else if (ratio <= PINCH_OUT_RATIO) {
				fire(1);
				gestureBase = scale;
			}
		};

		const touchDistance = (touches: TouchList) => {
			const a = touches[0];
			const b = touches[1];
			if (!a || !b) return 0;
			return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
		};
		const onTouchStart = (event: TouchEvent) => {
			pinchStart = event.touches.length === 2 ? touchDistance(event.touches) : 0;
		};
		const onTouchMove = (event: TouchEvent) => {
			if (event.touches.length !== 2 || pinchStart === 0) return;
			event.preventDefault();
			const ratio = touchDistance(event.touches) / pinchStart;
			if (ratio >= PINCH_IN_RATIO) {
				fire(-1);
				pinchStart = touchDistance(event.touches);
			} else if (ratio <= PINCH_OUT_RATIO) {
				fire(1);
				pinchStart = touchDistance(event.touches);
			}
		};
		const onTouchEnd = () => {
			pinchStart = 0;
		};

		const onKeyDown = (event: KeyboardEvent) => {
			// ⌘/ctrl +/- stays the browser's page zoom.
			if (event.metaKey || event.ctrlKey || event.altKey) return;
			if (isTypingTarget(event.target)) return;
			if (event.key === '+' || event.key === '=') {
				event.preventDefault();
				onZoom(-1);
			} else if (event.key === '-' || event.key === '_') {
				event.preventDefault();
				onZoom(1);
			}
		};

		element.addEventListener('wheel', onWheel, { passive: false });
		element.addEventListener('gesturestart', onGestureStart, { passive: false });
		element.addEventListener('gesturechange', onGestureChange, { passive: false });
		element.addEventListener('touchstart', onTouchStart, { passive: true });
		element.addEventListener('touchmove', onTouchMove, { passive: false });
		element.addEventListener('touchend', onTouchEnd);
		element.addEventListener('touchcancel', onTouchEnd);
		element.addEventListener('keydown', onKeyDown);

		return () => {
			element.removeEventListener('wheel', onWheel);
			element.removeEventListener('gesturestart', onGestureStart);
			element.removeEventListener('gesturechange', onGestureChange);
			element.removeEventListener('touchstart', onTouchStart);
			element.removeEventListener('touchmove', onTouchMove);
			element.removeEventListener('touchend', onTouchEnd);
			element.removeEventListener('touchcancel', onTouchEnd);
			element.removeEventListener('keydown', onKeyDown);
		};
	};
}
