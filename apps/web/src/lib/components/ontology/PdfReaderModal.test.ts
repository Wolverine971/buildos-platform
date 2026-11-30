// apps/web/src/lib/components/ontology/PdfReaderModal.test.ts
// @vitest-environment jsdom
//
// The page reader is the only place the interface asks for the paid picture read, so these
// tests count the POSTs to `/read` against a fake server.
//
// The fake keeps answering "unread" for a page however often it is asked, the way a stale
// list would. A reader that decided "unread, so read it" each time a page is opened would
// POST again here; the reader has to remember what it already asked for.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import PdfReaderModal from './PdfReaderModal.svelte';

const CHART_READING = 'Bar chart: 72 percent say they are doing okay financially.';
const PHOTO_READING = 'A photo of a storefront with a hand-lettered sign.';

/** Page 1 text only, page 2 an unread chart, page 3 a failed picture, page 4 an unread scan. */
const PAGES = [
	{ page_number: 1, picture_kind: 'none', picture_status: 'none' },
	{ page_number: 2, picture_kind: 'drawing', picture_status: 'unread' },
	{ page_number: 3, picture_kind: 'image', picture_status: 'failed' },
	{ page_number: 4, picture_kind: 'scan', picture_status: 'unread' }
].map((page) => ({
	...page,
	picture_text: null,
	picture_error: page.picture_status === 'failed' ? 'model error' : null,
	image_width: 850,
	image_height: 1100
}));

const READINGS: Record<number, string> = { 2: CHART_READING, 3: PHOTO_READING };

function okJson(payload: unknown) {
	return { ok: true, status: 200, json: async () => payload } as Response;
}

function stubAnimations() {
	window.scrollTo = vi.fn();
	if (!Element.prototype.animate) {
		Element.prototype.animate = vi.fn(() => {
			const animation: Partial<Animation> = {
				cancel: vi.fn(),
				play: vi.fn(),
				pause: vi.fn()
			};
			Object.defineProperty(animation, 'finished', {
				value: Promise.resolve(animation as Animation)
			});
			return animation as Animation;
		});
	}
}

describe('PdfReaderModal paid picture reads', () => {
	let calls: Array<{ method: string; url: string }>;
	/** When set, a POST to `/read` waits here until the test lets it answer. */
	let holdReads: boolean;
	let releaseReads: Array<() => void>;

	const readPosts = () =>
		calls
			.filter((call) => call.method === 'POST' && call.url.endsWith('/read'))
			.map((call) => call.url);

	function mockServer(assetId: string) {
		const base = `/api/onto/assets/${assetId}/pages`;
		global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? 'GET';
			calls.push({ method, url });

			if (method === 'GET' && url === base) {
				return okJson({
					data: {
						file: {
							id: assetId,
							project_id: 'project-1',
							name: 'Household report.pdf',
							status: 'complete',
							error: null,
							page_count: PAGES.length,
							pages_read: PAGES.length,
							picture_pages: 3,
							title: null,
							outline: []
						},
						pages: PAGES
					}
				});
			}

			const pageMatch = new RegExp(`^${base}/(\\d+)$`).exec(url);
			if (method === 'GET' && pageMatch) {
				const page = PAGES.find((entry) => entry.page_number === Number(pageMatch[1]));
				return okJson({
					data: { page: { ...page, text: `Text of page ${pageMatch[1]}` } }
				});
			}

			const readMatch = new RegExp(`^${base}/(\\d+)/read$`).exec(url);
			if (method === 'POST' && readMatch) {
				const pageNumber = Number(readMatch[1]);
				if (holdReads) {
					await new Promise<void>((resolve) => releaseReads.push(resolve));
				}
				return okJson({
					data: {
						picture: {
							pageNumber,
							status: 'read',
							text: READINGS[pageNumber] ?? 'A reading',
							fresh: true
						}
					}
				});
			}

			return {
				ok: false,
				status: 404,
				json: async () => ({ error: 'Not found' })
			} as Response;
		}) as typeof fetch;
	}

	function openReader(assetId: string, initialPage: number) {
		mockServer(assetId);
		return render(PdfReaderModal, {
			props: { assetId, isOpen: true, canEdit: false, initialPage }
		});
	}

	beforeEach(() => {
		vi.clearAllMocks();
		stubAnimations();
		calls = [];
		holdReads = false;
		releaseReads = [];
	});

	afterEach(() => cleanup());

	it('reads an unread chart page once when it is opened and shows the reading', async () => {
		openReader('pdf-opened-chart', 2);

		expect(await screen.findByText(CHART_READING)).toBeInTheDocument();
		expect(screen.getByRole('heading', { name: 'Chart on this page' })).toBeInTheDocument();
		expect(screen.getByText('Page 2 of 4')).toBeInTheDocument();
		expect(screen.getByAltText('Page 2 of Household report.pdf')).toBeInTheDocument();
		// One read, for the open page. Page 4 is unread too and was never opened.
		expect(readPosts()).toEqual(['/api/onto/assets/pdf-opened-chart/pages/2/read']);
	});

	it('does not read a page again after flipping away and back', async () => {
		holdReads = true;
		openReader('pdf-flip-back', 2);
		const expected = ['/api/onto/assets/pdf-flip-back/pages/2/read'];

		await waitFor(() => expect(readPosts()).toEqual(expected));
		expect(screen.getByText('Reading the chart…')).toBeInTheDocument();

		// Away and back while the read is still out.
		await fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
		expect(await screen.findByText('Text of page 1')).toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
		expect(await screen.findByText('Text of page 2')).toBeInTheDocument();
		expect(screen.getByText('Reading the chart…')).toBeInTheDocument();
		expect(readPosts()).toEqual(expected);

		releaseReads.forEach((release) => release());
		expect(await screen.findByText(CHART_READING)).toBeInTheDocument();

		// Away and back again after it finished, this time with the keyboard.
		await fireEvent.keyDown(window, { key: 'ArrowLeft' });
		expect(await screen.findByText('Text of page 1')).toBeInTheDocument();
		expect(screen.queryByText(CHART_READING)).toBeNull();
		await fireEvent.keyDown(window, { key: 'ArrowRight' });
		expect(await screen.findByText(CHART_READING)).toBeInTheDocument();
		expect(readPosts()).toEqual(expected);
	});

	it('does not ask for a read on a page with no picture', async () => {
		openReader('pdf-text-only', 1);

		expect(await screen.findByText('Text of page 1')).toBeInTheDocument();
		expect(screen.getByText('Page 1 of 4')).toBeInTheDocument();
		expect(screen.queryByRole('heading', { name: /on this page|Scanned page/ })).toBeNull();
		expect(readPosts()).toEqual([]);
	});

	it('waits for "Try again" on a page whose read failed', async () => {
		openReader('pdf-failed-page', 3);

		expect(await screen.findByText('This picture could not be read.')).toBeInTheDocument();
		// The page itself has loaded, so the reader has had its chance to ask by itself.
		expect(await screen.findByText('Text of page 3')).toBeInTheDocument();
		expect(screen.getByRole('heading', { name: 'Picture on this page' })).toBeInTheDocument();
		expect(readPosts()).toEqual([]);

		await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

		expect(await screen.findByText(PHOTO_READING)).toBeInTheDocument();
		expect(readPosts()).toEqual(['/api/onto/assets/pdf-failed-page/pages/3/read']);
	});
});
