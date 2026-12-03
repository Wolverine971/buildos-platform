// apps/web/src/lib/attachments/knowledge-neighborhood.ts
import type { Attachment } from 'svelte/attachments';
import cytoscape from 'cytoscape';
import dagre from 'cytoscape-dagre';
import { getGraphLayoutOptions } from '$lib/components/ontology/graph/lib/graph.layout';
import type { KnowledgeNeighborhood } from '$lib/components/knowledge/knowledge-neighborhood';

/**
 * Draws the small map on an entry card: organizations as boxes, people as dots, and the lines
 * between them. What something is filed under sits to its left.
 * Usage: `<div {@attach neighborhoodGraph(() => ({ elements, onOpen: (id) => onOpen(id) }))}>`.
 *
 * The picture is rebuilt from scratch whenever `elements` changes (the old one is destroyed
 * first). Pass `onOpen` as a wrapper like the one above: it is looked up again on every tap, so a
 * new callback never rebuilds the picture.
 *
 * Tapping a box or a person calls `onOpen(id)`. The "+N more people" dot does nothing. Wheel
 * zooms, dragging anywhere pans. Colors come from the Inkprint CSS variables and are read again
 * when the theme flips. With reduced motion the picture appears already laid out.
 */
export interface NeighborhoodGraphOptions {
	/** From `buildNeighborhood()`. */
	elements: KnowledgeNeighborhood;
	onOpen: (id: string) => void;
}

/** Same key the ontology graph sets once it has registered its layouts (dagre is one of them). */
const CYTOSCAPE_PLUGINS_KEY = '__buildos_cytoscape_layouts_registered__';

const MIN_ZOOM = 0.3;
const MAX_ZOOM = 2;
/** Fitting a two-box picture should not blow it up to fill the pane. */
const FIT_MAX_ZOOM = 1.15;
const FIT_PADDING = 28;

const ORG_FONT_SIZE = 12;
const ORG_FONT_WEIGHT = 600;
const ORG_LINE_HEIGHT = 1.25;
const ORG_TEXT_WIDTH = 150;
const ORG_NAME_LINES = 2;
const ORG_PAD_X = 12;
const ORG_PAD_Y = 9;
const ORG_MIN_WIDTH = 72;
const PERSON_TEXT_WIDTH = 140;
const FALLBACK_FONT = 'system-ui, -apple-system, "Inter", sans-serif';

type Rgb = readonly [number, number, number];

interface Palette {
	background: Rgb;
	card: Rgb;
	border: Rgb;
	foreground: Rgb;
	mutedForeground: Rgb;
	accent: Rgb;
}

/** Used only when a variable is missing (a page without the Inkprint stylesheet). */
const LIGHT: Palette = {
	background: [251, 250, 249],
	card: [242, 240, 238],
	border: [214, 211, 205],
	foreground: [23, 23, 28],
	mutedForeground: [102, 102, 112],
	accent: [184, 82, 20]
};
const DARK: Palette = {
	background: [29, 28, 27],
	card: [40, 38, 36],
	border: [64, 62, 58],
	foreground: [237, 235, 233],
	mutedForeground: [163, 160, 153],
	accent: [239, 133, 57]
};

/** Inkprint variables hold `H S% L%` (for example `24 80% 40%`). */
const HSL_TRIPLET = /^\s*(-?\d*\.?\d+)(?:deg)?[\s,]+(\d*\.?\d+)%[\s,]+(\d*\.?\d+)%/;

function hslToRgb(hue: number, saturation: number, lightness: number): Rgb {
	const h = ((hue % 360) + 360) % 360;
	const s = Math.min(100, Math.max(0, saturation)) / 100;
	const l = Math.min(100, Math.max(0, lightness)) / 100;
	const chroma = s * Math.min(l, 1 - l);
	const channel = (n: number) => {
		const k = (n + h / 30) % 12;
		return Math.round(255 * (l - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
	};
	return [channel(0), channel(8), channel(4)];
}

function readPalette(node: HTMLElement): Palette {
	const dark = document.documentElement.classList.contains('dark');
	const fallback = dark ? DARK : LIGHT;
	const css = getComputedStyle(node);
	const read = (name: string, otherwise: Rgb): Rgb => {
		const match = HSL_TRIPLET.exec(css.getPropertyValue(name));
		return match ? hslToRgb(Number(match[1]), Number(match[2]), Number(match[3])) : otherwise;
	};
	return {
		background: read('--background', fallback.background),
		card: read('--card', fallback.card),
		border: read('--border', fallback.border),
		foreground: read('--foreground', fallback.foreground),
		mutedForeground: read('--muted-foreground', fallback.mutedForeground),
		accent: read('--accent', fallback.accent)
	};
}

// The canvas color parser wants commas, which the Inkprint triplets do not have.
const rgb = (color: Rgb) => `rgb(${color[0]}, ${color[1]}, ${color[2]})`;
const mix = (base: Rgb, tint: Rgb, amount: number) =>
	rgb([
		Math.round(base[0] + (tint[0] - base[0]) * amount),
		Math.round(base[1] + (tint[1] - base[1]) * amount),
		Math.round(base[2] + (tint[2] - base[2]) * amount)
	]);

function buildStyle(palette: Palette, fontFamily: string) {
	const accent = rgb(palette.accent);
	const foreground = rgb(palette.foreground);
	const muted = rgb(palette.mutedForeground);
	const border = rgb(palette.border);
	return [
		{
			selector: 'node',
			style: {
				label: 'data(text)',
				color: foreground,
				'font-family': fontFamily,
				'text-wrap': 'wrap',
				'overlay-opacity': 0
			}
		},
		{
			selector: 'node.org',
			style: {
				shape: 'round-rectangle',
				width: 'data(w)',
				height: 'data(h)',
				'background-color': rgb(palette.card),
				'border-width': 1,
				'border-color': border,
				'font-size': ORG_FONT_SIZE,
				'font-weight': ORG_FONT_WEIGHT,
				'line-height': ORG_LINE_HEIGHT,
				'text-valign': 'center',
				'text-halign': 'center',
				'text-justification': 'center',
				// Lines are already broken to fit the box; this only keeps the canvas from
				// breaking them a second time.
				'text-max-width': 1000
			}
		},
		{
			selector: 'node.org.center',
			style: {
				'border-width': 2,
				'border-color': accent,
				'background-color': mix(palette.card, palette.accent, 0.1)
			}
		},
		{
			selector: 'node.person',
			style: {
				shape: 'ellipse',
				width: 12,
				height: 12,
				'background-color': muted,
				'border-width': 0,
				'font-size': 10,
				'font-weight': 400,
				'text-wrap': 'ellipsis',
				'text-max-width': PERSON_TEXT_WIDTH,
				'text-halign': 'right',
				'text-valign': 'center',
				'text-margin-x': 5,
				// The name is part of the tap target, not only the 12px dot.
				'text-events': 'yes'
			}
		},
		{
			selector: 'node.person.center',
			style: {
				width: 18,
				height: 18,
				'border-width': 2,
				'border-color': accent,
				'background-color': mix(palette.card, palette.accent, 0.18),
				'font-size': 11,
				'font-weight': 600
			}
		},
		{
			selector: 'node.more',
			style: {
				width: 8,
				height: 8,
				'background-opacity': 0.45,
				color: muted,
				'text-events': 'no',
				// Not clickable: pointer events fall through to the background.
				events: 'no'
			}
		},
		{
			selector: 'node.hover',
			style: { 'border-width': 2, 'border-color': accent }
		},
		{
			selector: 'node:active',
			style: { 'overlay-color': accent, 'overlay-opacity': 0.12, 'overlay-padding': 4 }
		},
		{
			selector: 'edge',
			style: {
				'curve-style': 'straight',
				'source-arrow-shape': 'none',
				'target-arrow-shape': 'none',
				label: '',
				color: foreground,
				'font-family': fontFamily,
				'font-size': 9,
				'text-background-color': rgb(palette.background),
				'text-background-opacity': 0.92,
				'text-background-padding': 2,
				'text-background-shape': 'roundrectangle',
				'overlay-opacity': 0
			}
		},
		{
			selector: 'edge.filed',
			style: {
				'curve-style': 'taxi',
				'taxi-direction': 'horizontal',
				width: 2,
				'line-color': border
			}
		},
		{
			selector: 'edge.tie',
			style: {
				width: 1,
				'line-style': 'dashed',
				'line-dash-pattern': [4, 3],
				'line-color': muted,
				'line-opacity': 0.55
			}
		},
		{
			selector: 'edge.show-label',
			style: { 'line-color': accent, 'line-opacity': 1, 'z-index': 10 }
		},
		{
			selector: 'edge.show-label[label]',
			style: { label: 'data(label)' }
		}
	];
}

type Measure = (text: string) => number;

function createMeasure(fontFamily: string): Measure {
	const estimate: Measure = (text) => text.length * ORG_FONT_SIZE * 0.6;
	try {
		const context = document.createElement('canvas').getContext('2d');
		if (!context) return estimate;
		context.font = `${ORG_FONT_WEIGHT} ${ORG_FONT_SIZE}px ${fontFamily}`;
		return (text) => context.measureText(text).width;
	} catch {
		return estimate;
	}
}

function clip(text: string, maxWidth: number, measure: Measure): string {
	if (measure(text) <= maxWidth) return text;
	let end = text.length;
	while (end > 1 && measure(`${text.slice(0, end).trimEnd()}…`) > maxWidth) end -= 1;
	return `${text.slice(0, end).trimEnd()}…`;
}

/** Breaks a name into at most `maxLines` lines that fit `maxWidth`, cutting what is left over. */
function wrapText(text: string, maxWidth: number, maxLines: number, measure: Measure): string[] {
	const words = text.trim().split(/\s+/).filter(Boolean);
	const lines: string[] = [];
	let index = 0;
	while (index < words.length) {
		if (lines.length === maxLines - 1) {
			lines.push(clip(words.slice(index).join(' '), maxWidth, measure));
			break;
		}
		let line = words[index] ?? '';
		index += 1;
		while (index < words.length && measure(`${line} ${words[index] ?? ''}`) <= maxWidth) {
			line = `${line} ${words[index] ?? ''}`;
			index += 1;
		}
		lines.push(clip(line, maxWidth, measure));
	}
	return lines.length ? lines : [''];
}

/** The box is sized to its text here, because the canvas cannot size a box to its label. */
function orgBox(label: string, measure: Measure) {
	const [name = '', ...rest] = label.split('\n');
	const lines = [
		...wrapText(name, ORG_TEXT_WIDTH, ORG_NAME_LINES, measure),
		...rest.filter((line) => line.trim() !== '')
	];
	const widest = lines.reduce((width, line) => Math.max(width, measure(line)), 0);
	return {
		text: lines.join('\n'),
		w: Math.max(ORG_MIN_WIDTH, Math.ceil(widest) + ORG_PAD_X * 2),
		h: Math.ceil(lines.length * ORG_FONT_SIZE * ORG_LINE_HEIGHT) + ORG_PAD_Y * 2
	};
}

function toElements(
	picture: KnowledgeNeighborhood,
	measure: Measure,
	origin: { x: number; y: number }
): cytoscape.ElementDefinition[] {
	const out: cytoscape.ElementDefinition[] = [];
	const ids = new Set<string>();
	for (const item of picture.nodes) {
		if (ids.has(item.id)) continue;
		ids.add(item.id);
		const classes: string[] = [item.kind];
		if (item.center) classes.push('center');
		if (item.more) classes.push('more');
		out.push({
			group: 'nodes',
			data:
				item.kind === 'org'
					? { id: item.id, ...orgBox(item.label, measure) }
					: { id: item.id, text: item.label },
			// Everything starts in the middle and opens out from there.
			position: { ...origin },
			// Dragging on a box moves the whole picture, not the box.
			pannable: true,
			classes
		});
	}
	for (const line of picture.edges) {
		if (ids.has(line.id) || !ids.has(line.source) || !ids.has(line.target)) continue;
		ids.add(line.id);
		out.push({
			group: 'edges',
			// Drawn from the organization outward: the layout runs left to right, so what
			// something is filed under (or tied to) ends up on its left.
			data: {
				id: line.id,
				source: line.target,
				target: line.source,
				...(line.label ? { label: line.label } : {})
			},
			classes: [line.kind]
		});
	}
	return out;
}

function ensureDagre() {
	const registry = cytoscape as unknown as Record<string, unknown>;
	// The ontology graph registers dagre together with its other two layouts and then sets this
	// key. We only read the key: setting it here would stop that graph from registering the
	// other two.
	if (registry[CYTOSCAPE_PLUGINS_KEY]) return;
	if (cytoscape('layout', 'dagre')) return;
	(cytoscape as unknown as { use: (extension: unknown) => void }).use(dagre);
}

function prefersReducedMotion(): boolean {
	return (
		typeof window.matchMedia === 'function' &&
		window.matchMedia('(prefers-reduced-motion: reduce)').matches
	);
}

export function neighborhoodGraph(
	getOptions: () => NeighborhoodGraphOptions
): Attachment<HTMLElement> {
	return (node) => {
		// Read here so a new picture tears this one down and draws again.
		const picture = getOptions().elements;
		if (typeof window === 'undefined' || picture.nodes.length === 0) return;

		ensureDagre();
		const reducedMotion = prefersReducedMotion();
		const fontFamily = getComputedStyle(node).fontFamily || FALLBACK_FONT;
		let palette = readPalette(node);
		let destroyed = false;
		let layoutRunning = false;
		let resizeFrame: number | null = null;

		const cy = cytoscape({
			container: node,
			elements: toElements(picture, createMeasure(fontFamily), {
				x: node.clientWidth / 2,
				y: node.clientHeight / 2
			}),
			style: buildStyle(palette, fontFamily) as unknown as cytoscape.StylesheetJson,
			// Leave the view alone until the real layout runs (a fit here would zoom all the way in).
			layout: { name: 'preset', fit: false },
			minZoom: MIN_ZOOM,
			maxZoom: MAX_ZOOM,
			userZoomingEnabled: true,
			userPanningEnabled: true,
			boxSelectionEnabled: false,
			autoungrabify: true,
			autounselectify: true
		});

		const hideLineLabels = () => cy.edges('.show-label').removeClass('show-label');

		cy.on('tap', 'node', (event) => {
			const target = event.target as cytoscape.NodeSingular;
			if (target.hasClass('more')) return;
			getOptions().onOpen(target.id());
		});
		cy.on('mouseover', 'node', (event) => {
			const target = event.target as cytoscape.NodeSingular;
			target.addClass('hover');
			node.style.cursor = 'pointer';
			// Pointing at a person says how they are tied in.
			if (target.hasClass('person')) target.connectedEdges().addClass('show-label');
		});
		cy.on('mouseout', 'node', (event) => {
			const target = event.target as cytoscape.NodeSingular;
			target.removeClass('hover');
			node.style.cursor = '';
			target.connectedEdges().removeClass('show-label');
		});
		cy.on('mouseover', 'edge', (event) => {
			(event.target as cytoscape.EdgeSingular).addClass('show-label');
		});
		cy.on('mouseout', 'edge', (event) => {
			(event.target as cytoscape.EdgeSingular).removeClass('show-label');
		});
		// Touch: press (or tap) a line to see its words; the next touch anywhere puts them away.
		cy.on('tapstart', hideLineLabels);
		cy.on('taphold tap', 'edge', (event) => {
			(event.target as cytoscape.EdgeSingular).addClass('show-label');
		});

		const fitView = () => {
			if (destroyed || layoutRunning) return;
			cy.resize();
			if (node.clientWidth === 0 || node.clientHeight === 0) return;
			cy.maxZoom(FIT_MAX_ZOOM);
			cy.fit(undefined, FIT_PADDING);
			cy.maxZoom(MAX_ZOOM);
		};

		// A person's name sits to the right of their dot, but the layout reserves room centered
		// on the dot. Sliding each dot to the left edge of its column keeps the dots in a line
		// and every name inside the room reserved for it.
		let columnHalfWidths: Map<number, number> | null = null;
		const columnKey = (x: number) => Math.round(x * 10);
		const columnHalfWidth = (x: number): number | null => {
			if (!columnHalfWidths) {
				const widths = new Map<number, number>();
				cy.nodes().forEach((item) => {
					const placed = item.scratch('dagre') as
						| { x?: unknown; width?: unknown }
						| undefined;
					if (typeof placed?.x !== 'number' || typeof placed.width !== 'number') return;
					const key = columnKey(placed.x);
					widths.set(key, Math.max(widths.get(key) ?? 0, placed.width / 2));
				});
				columnHalfWidths = widths;
			}
			return columnHalfWidths.get(columnKey(x)) ?? null;
		};

		const layout = cy.layout({
			...getGraphLayoutOptions('dagre', reducedMotion),
			rankDir: 'LR',
			nodeSep: 12,
			edgeSep: 8,
			rankSep: 64,
			fit: true,
			padding: FIT_PADDING,
			transform: (item: cytoscape.NodeSingular, position: cytoscape.Position) => {
				if (!item.hasClass('person')) return position;
				const half = columnHalfWidth(position.x);
				if (half === null) return position;
				const shift = Math.max(0, half - item.outerWidth() / 2);
				return { x: position.x - shift, y: position.y };
			}
		} as unknown as cytoscape.LayoutOptions);

		layout.one('layoutstop', () => {
			if (destroyed) return;
			layoutRunning = false;
			cy.maxZoom(MAX_ZOOM);
			// The pane may have changed size while the picture was opening out.
			fitView();
		});
		layoutRunning = true;
		cy.maxZoom(FIT_MAX_ZOOM);
		layout.run();

		const resizeObserver =
			typeof ResizeObserver === 'undefined'
				? null
				: new ResizeObserver(() => {
						if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
						resizeFrame = requestAnimationFrame(() => {
							resizeFrame = null;
							fitView();
						});
					});
		resizeObserver?.observe(node);

		// Light and dark: read the colors again when the `dark` class on <html> flips.
		const themeObserver = new MutationObserver(() => {
			if (destroyed) return;
			const next = readPalette(node);
			if (JSON.stringify(next) === JSON.stringify(palette)) return;
			palette = next;
			cy.style(buildStyle(next, fontFamily) as unknown as cytoscape.StylesheetJson);
		});
		themeObserver.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ['class']
		});

		return () => {
			destroyed = true;
			themeObserver.disconnect();
			resizeObserver?.disconnect();
			if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
			layout.stop();
			cy.destroy();
			node.style.cursor = '';
		};
	};
}
