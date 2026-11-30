// apps/worker/src/workers/assets/pdfReader.ts
//
// Reads a PDF the way a person leafs through it: the text of each page, which pages carry
// pictures or drawings a text reader cannot see, the document's own outline, and a picture
// of any single page for a vision model to look at. No model calls here; this is free.
//
// Measured on an 82-page report (2.3 MB): all text in about 0.25 s, finding the picture
// pages in about 0.4 s, one page rendered to a 1400 px JPEG in 25 to 130 ms at ~150 KB.
//
// Charts in real documents are almost always drawn shapes, not embedded images (26 of that
// report's 82 pages had charts; 2 had an embedded image). So a page counts as a "picture
// page" when it has a sizeable embedded image, or many drawn shapes, or next to no text.

/** An embedded image smaller than this on both sides is a logo or an icon, not content. */
const PICTURE_MIN_EDGE = 120;
/** Pages of plain prose have a handful of rules and boxes; charts and diagrams have many. */
const DRAWING_MIN_PATHS = 40;
/** A page with fewer characters than this and a sizeable image is a scan or a full-page picture. */
const NEAR_EMPTY_TEXT_CHARS = 40;
/** With next to no text, even a small drawing is the page's whole content. */
const SPARSE_DRAWING_MIN_PATHS = 5;

export const PDF_MAX_PAGES = 500;
export const PDF_PAGE_IMAGE_MAX_EDGE = 1400;

export type PdfPictureKind = 'none' | 'image' | 'drawing' | 'scan';

export type PdfPageRead = {
	pageNumber: number;
	text: string;
	/** Why a text reader misses part of this page; 'none' when the text is the whole page. */
	pictureKind: PdfPictureKind;
	imageCount: number;
	drawingCount: number;
};

export type PdfOutlineEntry = { title: string; pageNumber: number | null; depth: number };

export type PdfRead = {
	pageCount: number;
	/** Pages actually read; fewer than pageCount only for a document over PDF_MAX_PAGES. */
	pages: PdfPageRead[];
	title: string | null;
	outline: PdfOutlineEntry[];
};

export class PdfUnreadableError extends Error {
	constructor(
		readonly reason: 'password' | 'damaged',
		message: string
	) {
		super(message);
		this.name = 'PdfUnreadableError';
	}
}

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
type PdfDocument = Awaited<ReturnType<PdfJs['getDocument']>['promise']>;

let pdfjsPromise: Promise<PdfJs> | null = null;
/** pdf.js ships as an ES module and this worker compiles to CommonJS, so it is loaded lazily. */
function loadPdfJs(): Promise<PdfJs> {
	pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs');
	return pdfjsPromise;
}

async function openDocument(pdfjs: PdfJs, bytes: Uint8Array): Promise<PdfDocument> {
	try {
		// pdf.js takes ownership of the buffer it is given, so it gets its own copy.
		return await pdfjs.getDocument({
			data: bytes.slice(),
			verbosity: 0,
			// A document must not make this server fetch anything. (pdf.js 6 no longer
			// evaluates code from a document, so there is no eval switch left to turn off.)
			disableAutoFetch: true,
			disableStream: true
		}).promise;
	} catch (error) {
		const name = error instanceof Error ? error.name : '';
		if (name === 'PasswordException') {
			throw new PdfUnreadableError('password', 'This PDF is password protected.');
		}
		throw new PdfUnreadableError(
			'damaged',
			`This file could not be opened as a PDF${error instanceof Error ? `: ${error.message}` : '.'}`
		);
	}
}

/** Text items in reading order, one line per line pdf.js reports, runs of blank lines collapsed. */
function pageText(items: ReadonlyArray<unknown>): string {
	let out = '';
	for (const item of items) {
		if (!item || typeof item !== 'object' || !('str' in item)) continue;
		const { str, hasEOL } = item as { str: string; hasEOL?: boolean };
		out += str;
		if (hasEOL) out += '\n';
	}
	return out
		.split('\n')
		.map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trimEnd())
		.join('\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

async function readOutline(doc: PdfDocument): Promise<PdfOutlineEntry[]> {
	const entries: PdfOutlineEntry[] = [];
	type Node = { title?: string; dest?: unknown; items?: Node[] };
	const visit = async (nodes: Node[] | null | undefined, depth: number): Promise<void> => {
		for (const node of nodes ?? []) {
			if (entries.length >= 200) return;
			const title = (node.title ?? '').replace(/\s+/g, ' ').trim();
			let pageNumber: number | null = null;
			try {
				const dest =
					typeof node.dest === 'string' ? await doc.getDestination(node.dest) : node.dest;
				const ref = Array.isArray(dest) ? dest[0] : null;
				if (ref && typeof ref === 'object') {
					pageNumber = (await doc.getPageIndex(ref as never)) + 1;
				} else if (typeof ref === 'number') {
					pageNumber = ref + 1;
				}
			} catch {
				// A bookmark that points nowhere still names a section.
			}
			if (title) entries.push({ title: title.slice(0, 200), pageNumber, depth });
			if (depth < 3) await visit(node.items, depth + 1);
		}
	};
	try {
		await visit((await doc.getOutline()) as Node[] | null, 0);
	} catch {
		return [];
	}
	return entries;
}

export async function readPdf(bytes: Uint8Array): Promise<PdfRead> {
	const pdfjs = await loadPdfJs();
	const doc = await openDocument(pdfjs, bytes);
	try {
		const { OPS } = pdfjs;
		const pages: PdfPageRead[] = [];
		const readCount = Math.min(doc.numPages, PDF_MAX_PAGES);
		for (let pageNumber = 1; pageNumber <= readCount; pageNumber++) {
			const page = await doc.getPage(pageNumber);
			try {
				const text = pageText((await page.getTextContent()).items);
				const ops = await page.getOperatorList();
				let imageCount = 0;
				let drawingCount = 0;
				for (let i = 0; i < ops.fnArray.length; i++) {
					const fn = ops.fnArray[i];
					if (
						fn === OPS.paintImageXObject ||
						fn === OPS.paintInlineImageXObject ||
						fn === OPS.paintImageXObjectRepeat
					) {
						// Arguments are [id, width, height] for stored images and an object
						// with width and height for inline ones.
						const args = ops.argsArray[i] as unknown[] | null;
						const inline = args?.[0] as { width?: number; height?: number } | null;
						const width = Number(
							typeof args?.[1] === 'number' ? args[1] : (inline?.width ?? 0)
						);
						const height = Number(
							typeof args?.[2] === 'number' ? args[2] : (inline?.height ?? 0)
						);
						if (width >= PICTURE_MIN_EDGE && height >= PICTURE_MIN_EDGE) imageCount++;
					} else if (fn === OPS.constructPath) {
						drawingCount++;
					}
				}
				const nearEmpty = text.length < NEAR_EMPTY_TEXT_CHARS;
				const pictureKind: PdfPictureKind =
					imageCount > 0
						? nearEmpty
							? 'scan'
							: 'image'
						: drawingCount >= (nearEmpty ? SPARSE_DRAWING_MIN_PATHS : DRAWING_MIN_PATHS)
							? 'drawing'
							: 'none';
				pages.push({ pageNumber, text, pictureKind, imageCount, drawingCount });
			} finally {
				page.cleanup();
			}
		}

		let title: string | null = null;
		try {
			const info = (await doc.getMetadata()).info as { Title?: unknown } | undefined;
			const raw =
				typeof info?.Title === 'string' ? info.Title.replace(/\s+/g, ' ').trim() : '';
			title = raw ? raw.slice(0, 300) : null;
		} catch {
			title = null;
		}

		return { pageCount: doc.numPages, pages, title, outline: await readOutline(doc) };
	} finally {
		await doc.loadingTask.destroy();
	}
}

export type PdfPageImage = { pageNumber: number; jpeg: Buffer; width: number; height: number };

/**
 * Each page as a JPEG, longest edge PDF_PAGE_IMAGE_MAX_EDGE, handed to `onPage` one at a
 * time so a long document never holds more than one page picture in memory.
 */
export async function renderPdfPages(
	bytes: Uint8Array,
	onPage: (image: PdfPageImage) => Promise<void>,
	options: { pageNumbers?: number[]; maxEdge?: number; quality?: number } = {}
): Promise<void> {
	const pdfjs = await loadPdfJs();
	const { createCanvas } = await import('@napi-rs/canvas');
	const doc = await openDocument(pdfjs, bytes);
	try {
		const wanted =
			options.pageNumbers ??
			Array.from({ length: Math.min(doc.numPages, PDF_MAX_PAGES) }, (_, i) => i + 1);
		for (const pageNumber of wanted) {
			if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > doc.numPages) {
				throw new RangeError(`Page ${pageNumber} is outside 1 to ${doc.numPages}.`);
			}
			const page = await doc.getPage(pageNumber);
			try {
				const base = page.getViewport({ scale: 1 });
				const maxEdge = options.maxEdge ?? PDF_PAGE_IMAGE_MAX_EDGE;
				const viewport = page.getViewport({
					scale: maxEdge / Math.max(base.width, base.height)
				});
				const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
				const context = canvas.getContext('2d');
				// A transparent page would encode as black in JPEG.
				context.fillStyle = '#ffffff';
				context.fillRect(0, 0, canvas.width, canvas.height);
				await page.render({
					canvas: canvas as never,
					canvasContext: context as never,
					viewport
				}).promise;
				await onPage({
					pageNumber,
					jpeg: canvas.toBuffer('image/jpeg', options.quality ?? 80),
					width: canvas.width,
					height: canvas.height
				});
			} finally {
				page.cleanup();
			}
		}
	} finally {
		await doc.loadingTask.destroy();
	}
}
