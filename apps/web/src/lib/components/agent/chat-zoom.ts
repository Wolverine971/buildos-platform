// apps/web/src/lib/components/agent/chat-zoom.ts
//
// The chat's screens read as one zoom: picking something zooms in from what you tapped, going
// up a step zooms back out toward where it sat, and a project's tile carries across (the tile
// you tap grows into the next screen's tile). Built on the browser's View Transitions: the old
// and new screens are snapshots the browser animates, so the app's own state changes stay
// plain and instant. No View Transitions, or reduced motion: the change just happens.

import './chat-zoom.css';

export type ZoomDirection = 'in' | 'out' | 'fade';

export interface ZoomOptions {
	/** The area that zooms: the sheet's body under its header. */
	stage: HTMLElement | null | undefined;
	direction: ZoomDirection;
	/** What was tapped. Zooming in grows out of it; zooming out shrinks back toward it. */
	origin?: HTMLElement | null;
	/** A project whose tile is on both screens: that tile moves and resizes into its new place. */
	tileId?: string | null;
}

const STAGE = 'chat-zoom-stage';
const SHEET = 'chat-zoom-sheet';
const TILE = 'chat-zoom-tile';

type TransitionDocument = Document & {
	startViewTransition?: (update: () => Promise<void> | void) => {
		finished: Promise<void>;
		skipTransition: () => void;
	};
};

/** The zoom on screen now, and a promise that settles once it has cleaned up after itself. */
let running: { skip: () => void; done: Promise<void> } | null = null;

function reducedMotion(): boolean {
	return (
		typeof window.matchMedia === 'function' &&
		window.matchMedia('(prefers-reduced-motion: reduce)').matches
	);
}

function shown(element: HTMLElement): boolean {
	const check = (element as HTMLElement & { checkVisibility?: () => boolean }).checkVisibility;
	if (typeof check === 'function') return check.call(element);
	const box = element.getBoundingClientRect();
	return box.width > 0 && box.height > 0;
}

/**
 * The project's tile on screen now. The big one in the body wins over the small one in the
 * header's path, which stays where it is from one screen to the next.
 */
export function shownTile(root: ParentNode, projectId: string): HTMLElement | null {
	const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(projectId) : projectId;
	const tiles = Array.from(
		root.querySelectorAll<HTMLElement>(`[data-zoom-tile="${escaped}"]`)
	).filter(shown);
	return tiles.find((tile) => tile.dataset.zoomTileRole !== 'path') ?? tiles[0] ?? null;
}

/** Run `update` (the state change) as a zoom. Resolves once the new screen is in place. */
export async function zoomTransition(
	update: () => void | Promise<void>,
	options: ZoomOptions
): Promise<void> {
	const doc = document as TransitionDocument;
	const { stage } = options;
	if (
		!stage ||
		!shown(stage) ||
		reducedMotion() ||
		typeof doc.startViewTransition !== 'function'
	) {
		await update();
		return;
	}
	// A second tap mid-zoom: land the first one now, then zoom the second.
	if (running) {
		const previous = running;
		previous.skip();
		await previous.done;
	}

	const sheet = (stage.closest('[role="dialog"]') as HTMLElement | null) ?? null;
	const root: ParentNode = sheet ?? document;
	const html = document.documentElement;
	const stageBox = stage.getBoundingClientRect();
	const originBox =
		options.origin && shown(options.origin) ? options.origin.getBoundingClientRect() : null;
	const ox = originBox
		? originBox.left + originBox.width / 2 - stageBox.left
		: stageBox.width / 2;
	const oy = originBox
		? originBox.top + originBox.height / 2 - stageBox.top
		: stageBox.height / 3;

	html.style.setProperty('--chat-zoom-ox', `${Math.round(ox)}px`);
	html.style.setProperty('--chat-zoom-oy', `${Math.round(oy)}px`);
	html.dataset.chatZoom = options.direction;
	// Lists mounting into the arriving screen show as they are (stagger-in.ts).
	html.setAttribute('data-zooming', '');
	// The sheet is its own layer, so anything on the page behind it that carries a transition
	// name of its own (a project title) stays behind it instead of flashing over it.
	if (sheet) sheet.style.viewTransitionName = SHEET;
	stage.style.viewTransitionName = STAGE;

	const from = options.tileId ? shownTile(root, options.tileId) : null;
	if (from) from.style.viewTransitionName = TILE;
	let to: HTMLElement | null = null;

	let transition: ReturnType<NonNullable<TransitionDocument['startViewTransition']>>;
	try {
		transition = doc.startViewTransition(async () => {
			await update();
			if (from) from.style.viewTransitionName = '';
			if (from && options.tileId) {
				to = shownTile(root, options.tileId);
				if (to) to.style.viewTransitionName = TILE;
			}
		});
	} catch {
		cleanUp();
		await update();
		return;
	}
	// A skipped zoom rejects these; the change itself still lands. Nothing to report.
	(transition as { ready?: Promise<void> }).ready?.catch(() => {});
	(transition as { updateCallbackDone?: Promise<void> }).updateCallbackDone?.catch(() => {});
	let settle = () => {};
	const mine = {
		skip: () => transition.skipTransition(),
		done: new Promise<void>((resolve) => (settle = resolve))
	};
	running = mine;

	function cleanUp() {
		if (from) from.style.viewTransitionName = '';
		if (to) to.style.viewTransitionName = '';
		stage!.style.viewTransitionName = '';
		if (sheet) sheet.style.viewTransitionName = '';
		delete html.dataset.chatZoom;
		html.removeAttribute('data-zooming');
		html.style.removeProperty('--chat-zoom-ox');
		html.style.removeProperty('--chat-zoom-oy');
	}

	try {
		await transition.finished;
	} catch {
		// A skipped or failed transition still ran the update; nothing to undo.
	} finally {
		cleanUp();
		if (running === mine) running = null;
		settle();
	}
}
