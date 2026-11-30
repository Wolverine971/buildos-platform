// apps/worker/src/workers/assets/pdfReader.test.ts
import { describe, expect, it } from 'vitest';
import { PDF_PAGE_IMAGE_MAX_EDGE, PdfUnreadableError, readPdf, renderPdfPages } from './pdfReader';

type FixturePage = {
	lines?: string[];
	/** Separate stroked line segments, as a chart or diagram draws them. */
	paths?: number;
	/** An embedded grey image of this many pixels a side. */
	image?: number;
};

/**
 * A small real PDF, written out by hand: US Letter pages, one Helvetica font, optional
 * drawn lines and an embedded image per page, a title, and bookmarks.
 */
function makePdf(
	pages: FixturePage[],
	options: { title?: string; bookmarks?: Array<{ title: string; page: number }> } = {}
): Uint8Array {
	const objects: Array<string | { dict: string; stream: Uint8Array }> = [];
	const add = (body: string | { dict: string; stream: Uint8Array }) => objects.push(body);
	const text = (value: string) =>
		value.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

	// 1 catalog, 2 page tree, 3 font, 4 info, 5 outline root: filled in below.
	const pageIds: number[] = [];
	objects.length = 5;
	for (const page of pages) {
		let content = '';
		if (page.lines?.length) {
			content += 'BT /F1 12 Tf 14 TL 72 720 Td\n';
			for (const line of page.lines) content += `(${text(line)}) Tj T*\n`;
			content += 'ET\n';
		}
		for (let i = 0; i < (page.paths ?? 0); i++) {
			content += `${100 + i * 3} 200 m ${100 + i * 3} ${260 + (i % 7) * 10} l S\n`;
		}
		let imageRef = '';
		if (page.image) {
			add({
				dict: `/Type /XObject /Subtype /Image /Width ${page.image} /Height ${page.image} /ColorSpace /DeviceGray /BitsPerComponent 8`,
				stream: new Uint8Array(page.image * page.image).fill(0x90)
			});
			imageRef = `/XObject << /Im1 ${objects.length} 0 R >>`;
			content += 'q 300 0 0 300 150 300 cm /Im1 Do Q\n';
		}
		add({ dict: '', stream: new TextEncoder().encode(content) });
		const contentId = objects.length;
		add(
			`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentId} 0 R /Resources << /Font << /F1 3 0 R >> ${imageRef} >> >>`
		);
		pageIds.push(objects.length);
	}

	const bookmarks = options.bookmarks ?? [];
	const firstBookmarkId = objects.length + 1;
	bookmarks.forEach((bookmark, index) => {
		const self = firstBookmarkId + index;
		add(
			`<< /Title (${text(bookmark.title)}) /Parent 5 0 R /Dest [${pageIds[bookmark.page - 1]} 0 R /Fit]` +
				`${index > 0 ? ` /Prev ${self - 1} 0 R` : ''}${index < bookmarks.length - 1 ? ` /Next ${self + 1} 0 R` : ''} >>`
		);
	});

	objects[0] = `<< /Type /Catalog /Pages 2 0 R${bookmarks.length ? ' /Outlines 5 0 R' : ''} >>`;
	objects[1] = `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`;
	objects[2] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
	objects[3] = `<< /Title (${text(options.title ?? '')}) >>`;
	objects[4] = bookmarks.length
		? `<< /Type /Outlines /First ${firstBookmarkId} 0 R /Last ${firstBookmarkId + bookmarks.length - 1} 0 R /Count ${bookmarks.length} >>`
		: '<< /Type /Outlines /Count 0 >>';

	const encoder = new TextEncoder();
	const chunks: Uint8Array[] = [];
	const offsets: number[] = [];
	let length = 0;
	const push = (chunk: Uint8Array | string) => {
		const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
		chunks.push(bytes);
		length += bytes.length;
	};
	push('%PDF-1.4\n');
	objects.forEach((object, index) => {
		offsets.push(length);
		push(`${index + 1} 0 obj\n`);
		if (typeof object === 'string') {
			push(`${object}\n`);
		} else {
			push(`<< ${object.dict} /Length ${object.stream.length} >>\nstream\n`);
			push(object.stream);
			push('\nendstream\n');
		}
		push('endobj\n');
	});
	const xrefAt = length;
	push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
	for (const offset of offsets) push(`${String(offset).padStart(10, '0')} 00000 n \n`);
	push(
		`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`
	);

	const out = new Uint8Array(length);
	let at = 0;
	for (const chunk of chunks) {
		out.set(chunk, at);
		at += chunk.length;
	}
	return out;
}

const PROSE = ['Launch plan for the spring release.', 'Owner: Sam. Budget: 12,000 dollars.'];

describe('readPdf', () => {
	it('reads each page in order, with the title and the bookmarks', async () => {
		const read = await readPdf(
			makePdf(
				[
					{ lines: PROSE },
					{ lines: ['Budget', 'Printing 4,000', 'Venue 8,000'] },
					{ lines: ['Risks: venue may fall through.'] }
				],
				{
					title: 'Spring launch',
					bookmarks: [
						{ title: 'Plan', page: 1 },
						{ title: 'Budget', page: 2 }
					]
				}
			)
		);
		expect(read.pageCount).toBe(3);
		expect(read.title).toBe('Spring launch');
		expect(read.pages.map((page) => page.pageNumber)).toEqual([1, 2, 3]);
		expect(read.pages[0]!.text).toBe(PROSE.join('\n'));
		expect(read.pages[1]!.text).toBe('Budget\nPrinting 4,000\nVenue 8,000');
		expect(read.pages[2]!.text).toBe('Risks: venue may fall through.');
		expect(read.outline).toEqual([
			{ title: 'Plan', pageNumber: 1, depth: 0 },
			{ title: 'Budget', pageNumber: 2, depth: 0 }
		]);
	});

	it('tells plain text pages from pages a text reader cannot fully see', async () => {
		const read = await readPdf(
			makePdf([
				// Prose with a few rules: nothing a text reader misses.
				{ lines: PROSE, paths: 5 },
				// A chart: many drawn segments beside the text.
				{ lines: ['Figure 2. Sales by month'], paths: 60 },
				// A photo or screenshot placed in the page.
				{ lines: PROSE, image: 200 },
				// A scan: one big image, no text layer.
				{ image: 400 },
				// A letterhead logo is not content.
				{ lines: PROSE, image: 48 },
				// A simple diagram with no words is still the whole page.
				{ paths: 12 },
				// A nearly blank page with one rule is not.
				{ lines: ['Notes'], paths: 1 }
			])
		);
		expect(read.pages.map((page) => page.pictureKind)).toEqual([
			'none',
			'drawing',
			'image',
			'scan',
			'none',
			'drawing',
			'none'
		]);
		expect(read.pages[3]!.text).toBe('');
	});

	it('says a file that is not a PDF could not be opened', async () => {
		const error = await readPdf(new TextEncoder().encode('not a pdf at all')).catch((e) => e);
		expect(error).toBeInstanceOf(PdfUnreadableError);
		expect((error as PdfUnreadableError).reason).toBe('damaged');
	});

	it('leaves the bytes it was given usable', async () => {
		const bytes = makePdf([{ lines: PROSE }]);
		const size = bytes.length;
		await readPdf(bytes);
		expect(bytes.length).toBe(size);
		expect((await readPdf(bytes)).pageCount).toBe(1);
	});
});

describe('renderPdfPages', () => {
	it('hands back a JPEG of every page, in order, at the picture size', async () => {
		const seen: Array<{ pageNumber: number; width: number; height: number; magic: string }> =
			[];
		await renderPdfPages(makePdf([{ lines: PROSE }, { image: 400 }]), async (image) => {
			seen.push({
				pageNumber: image.pageNumber,
				width: image.width,
				height: image.height,
				magic: image.jpeg.subarray(0, 3).toString('hex')
			});
		});
		// US Letter is 612 by 792 points, so the long edge becomes the height.
		const width = Math.ceil((612 * PDF_PAGE_IMAGE_MAX_EDGE) / 792);
		expect(seen).toEqual([
			{ pageNumber: 1, width, height: PDF_PAGE_IMAGE_MAX_EDGE, magic: 'ffd8ff' },
			{ pageNumber: 2, width, height: PDF_PAGE_IMAGE_MAX_EDGE, magic: 'ffd8ff' }
		]);
	});

	it('renders only the pages asked for and refuses a page that does not exist', async () => {
		const pdf = makePdf([{ lines: PROSE }, { lines: PROSE }, { lines: PROSE }]);
		const seen: number[] = [];
		await renderPdfPages(pdf, async (image) => void seen.push(image.pageNumber), {
			pageNumbers: [3, 1]
		});
		expect(seen).toEqual([3, 1]);
		await expect(
			renderPdfPages(pdf, async () => undefined, { pageNumbers: [4] })
		).rejects.toThrow('Page 4 is outside 1 to 3.');
	});
});
