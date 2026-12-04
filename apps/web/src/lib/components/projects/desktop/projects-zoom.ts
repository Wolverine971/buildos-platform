// apps/web/src/lib/components/projects/desktop/projects-zoom.ts
//
// The Workspace page moves like a zoom. Opening a project grows it out of the tile you
// pressed while the grid swells past you; going back shrinks the project into its tile while
// the grid settles in around it. A project inside another zooms in from its row and back out
// to it, and a jump sideways (the dock) glides across. The project's tile flies between its
// place on screen and the project's header the whole way.
//
// Built on the browser's View Transitions, like the chat's zoom (agent/chat-zoom.ts): the old
// and new screens are pictures the browser animates, so the page's own state change stays
// plain and instant. No View Transitions, or reduced motion: the change just happens.

import './projects-zoom.css';

export type ProjectsZoomDirection = 'in' | 'out' | 'across';

export interface ProjectsZoomOptions {
	direction: ProjectsZoomDirection;
	/** The tile on screen now that flies into the next screen (read before the change). */
	tileFrom?: HTMLElement | null;
	/** Its place on the next screen (read after the change). */
	tileTo?: () => HTMLElement | null;
}

const TILE = 'projects-zoom-tile';
const NAV = 'projects-zoom-nav';
const STILL = 'projects-zoom-still';

type ViewTransitionLike = {
	finished: Promise<void>;
	ready?: Promise<void>;
	updateCallbackDone?: Promise<void>;
	skipTransition: () => void;
};
type TransitionDocument = Document & {
	startViewTransition?: (update: () => Promise<void> | void) => ViewTransitionLike;
};

let running: { skip: () => void; done: Promise<void> } | null = null;

export function reducedMotion(): boolean {
	return (
		typeof window !== 'undefined' &&
		typeof window.matchMedia === 'function' &&
		window.matchMedia('(prefers-reduced-motion: reduce)').matches
	);
}

/** True when this browser zooms (View Transitions, motion allowed). */
export function canZoom(): boolean {
	return (
		typeof document !== 'undefined' &&
		typeof (document as TransitionDocument).startViewTransition === 'function' &&
		!reducedMotion()
	);
}

export function shown(element: Element | null | undefined): element is HTMLElement {
	if (!element || !(element as HTMLElement).isConnected) return false;
	const check = (element as HTMLElement & { checkVisibility?: () => boolean }).checkVisibility;
	if (typeof check === 'function' && !check.call(element)) return false;
	const box = element.getBoundingClientRect();
	return box.width > 0 && box.height > 0;
}

function onScreen(element: HTMLElement): boolean {
	const box = element.getBoundingClientRect();
	return (
		box.bottom > 0 &&
		box.top < window.innerHeight &&
		box.right > 0 &&
		box.left < window.innerWidth
	);
}

function boxOf(element: HTMLElement | null): DOMRect | null {
	if (!element || !shown(element) || !onScreen(element)) return null;
	return element.getBoundingClientRect();
}

/**
 * A project's tile on screen. `header` is the one in the open project's header; `place` is
 * anywhere else it sits (the grid, a folder, a row of projects inside, the dock).
 */
export function findTile(
	root: ParentNode,
	projectId: string,
	role: 'header' | 'place'
): HTMLElement | null {
	const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(projectId) : projectId;
	// `data-desk-tile`, not the chat's `data-zoom-tile`: the two zooms must not find each other's.
	const all = Array.from(root.querySelectorAll<HTMLElement>(`[data-desk-tile="${escaped}"]`));
	const matches = all.filter((element) => {
		const inHeader = Boolean(element.closest('[data-desk-tile-role="header"]'));
		return role === 'header'
			? element.dataset.deskTileRole === 'header'
			: !inHeader && !element.closest('[data-zoom-skip]');
	});
	return matches.find((element) => shown(element) && onScreen(element)) ?? null;
}

/** Run `update` (the change of screen) as a zoom. Resolves once the new screen is in place. */
export async function projectsZoom(
	update: () => void | Promise<void>,
	options: ProjectsZoomOptions
): Promise<void> {
	const doc = document as TransitionDocument;
	if (!canZoom() || typeof doc.startViewTransition !== 'function') {
		await update();
		return;
	}
	// A change mid-zoom: land the running one now, then zoom this one. A loop, so two changes
	// queued behind one zoom don't both start (the first one's clean-up would strip the second).
	while (running) {
		const previous = running;
		previous.skip();
		await previous.done;
	}

	const html = document.documentElement;
	const nav = document.querySelector<HTMLElement>('nav[data-fixed-element]');
	const from = shown(options.tileFrom) ? options.tileFrom : null;
	let to: HTMLElement | null = null;

	// Where the zoom aims, as the tile's offset from the middle of the screen and its size
	// against the screen: the project grows from (or shrinks to) that box, and the wider view
	// flies toward it as if the camera were moving in on the tile.
	const VARS = ['--projects-zoom-dx', '--projects-zoom-dy', '--projects-zoom-s'];
	const setOrigin = (box: DOMRect | null) => {
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		const dx = box ? box.left + box.width / 2 - vw / 2 : 0;
		const dy = box ? box.top + box.height / 2 - vh / 2 : -vh / 6;
		const fit = box ? Math.max(box.width / vw, box.height / vh) : 0.3;
		const scale = Math.min(0.5, Math.max(0.04, fit));
		html.style.setProperty(VARS[0]!, `${Math.round(dx)}px`);
		html.style.setProperty(VARS[1]!, `${Math.round(dy)}px`);
		html.style.setProperty(VARS[2]!, scale.toFixed(3));
	};

	// Zooming in or across grows out of the tile pressed; zooming out shrinks back into the
	// tile's place on the screen arriving, which is only known once it has arrived.
	if (options.direction !== 'out') setOrigin(boxOf(from));
	html.dataset.projectsZoom = options.direction;
	html.setAttribute('data-zooming', '');
	// The top bar and the page's title row stay still above the zoom instead of growing with it.
	if (nav && shown(nav)) nav.style.viewTransitionName = NAV;
	const still = Array.from(document.querySelectorAll<HTMLElement>('[data-zoom-still]')).filter(
		(element) => shown(element)
	);
	still.forEach((element, index) => {
		element.style.viewTransitionName = `${STILL}-${index}`;
		element.style.setProperty('view-transition-class', STILL);
	});
	if (from) from.style.viewTransitionName = TILE;

	function cleanUp() {
		if (from) from.style.viewTransitionName = '';
		if (to) to.style.viewTransitionName = '';
		if (nav) nav.style.viewTransitionName = '';
		for (const element of still) {
			element.style.viewTransitionName = '';
			element.style.removeProperty('view-transition-class');
		}
		delete html.dataset.projectsZoom;
		html.removeAttribute('data-zooming');
		for (const name of VARS) html.style.removeProperty(name);
	}

	let transition: ViewTransitionLike;
	try {
		transition = doc.startViewTransition(async () => {
			await update();
			if (from) from.style.viewTransitionName = '';
			const next = options.tileTo?.() ?? null;
			to = next && shown(next) && onScreen(next) ? next : null;
			if (from && to) to.style.viewTransitionName = TILE;
			if (options.direction === 'out') setOrigin(boxOf(next));
		});
	} catch {
		cleanUp();
		await update();
		return;
	}
	// A skipped zoom rejects these; the change itself still lands.
	transition.ready?.catch((cause) => {
		if (import.meta.env.DEV) console.warn('[projects-zoom] skipped:', cause);
	});
	transition.updateCallbackDone?.catch(() => {});
	let settle = () => {};
	const mine = {
		skip: () => transition.skipTransition(),
		done: new Promise<void>((resolve) => (settle = resolve))
	};
	running = mine;

	try {
		// Callers go on once the new screen is in (focus, scroll), not after the animation.
		await (transition.updateCallbackDone ?? transition.finished);
	} catch {
		// A failed update still ran; nothing to undo.
	}
	void transition.finished
		.catch(() => {})
		.finally(() => {
			cleanUp();
			if (running === mine) running = null;
			settle();
		});
}
