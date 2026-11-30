// packages/agentic-chat-runtime/src/tools/pdf-page-pictures.ts
//
// Reads what a text reader cannot see on a page of a PDF kept as a project file: a chart,
// a diagram, a photo, a scanned page. The worker saved a JPEG of every page at upload; a
// vision model looks at that JPEG the first time the agent or a person opens the page, and
// the reading is saved on the page row, so each page is paid for at most once.
//
// Two hosts call this with their own service client and vision function: the chat worker
// (read_onto_asset_pages) and the web page reader.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@buildos/shared-types';

/**
 * Chosen on two line-chart pages of a public 82-page report, 2026-11-30, production prompt,
 * zero-data-retention policy on:
 *   - openai/gpt-4o-mini (what image OCR uses): every series scrambled, on both pages,
 *     $0.0043 a page. It read a scanned page and a diagram correctly, but not charts.
 *   - google/gemini-3.1-flash-lite: 43 of 44 values right on the first chart; on the second
 *     page about 8 of 100 values swapped between two close series. $0.0013 to $0.0016 a
 *     page, about 2 seconds.
 *   - deepseek-v4.1-flash, claude-haiku-5.5 and gpt-5-mini returned nothing: they spend
 *     answer tokens thinking and hit the 1,500-token limit this had then. Not judged.
 * So a chart reading is good, not exact: read_onto_asset_pages says so with every chart.
 */
export const PDF_PAGE_PICTURE_MODEL = 'google/gemini-3.1-flash-lite';
/** Room for a full page of chart values, and for a model that thinks before it answers. */
const VISION_MAX_TOKENS = 4000;
/** A claim older than this was abandoned (a crashed or timed-out read) and can be retaken. */
const STALE_CLAIM_MS = 2 * 60 * 1000;
const PICTURE_TEXT_MAX_CHARS = 6000;
const PICTURE_ERROR_MAX_CHARS = 300;
const SIGNED_URL_SECONDS = 10 * 60;
const VISION_TIMEOUT_MS = 60_000;

export type PdfPagePictureKindV1 = 'none' | 'image' | 'drawing' | 'scan';

export type PdfPageVisionInputV1 = {
	imageUrl: string;
	pageNumber: number;
	/** The page's own text layer, so the model adds to it and does not repeat it. */
	pageText: string;
	pictureKind: PdfPagePictureKindV1;
	signal?: AbortSignal;
};

/** Looks at one page picture and says what it shows. Throws when it cannot. */
export type PdfPageVisionV1 = (input: PdfPageVisionInputV1) => Promise<{
	text: string;
	model: string;
}>;

export type PdfPagePictureReadV1 =
	/** Read now or earlier; `text` is what the picture shows. */
	| { pageNumber: number; status: 'read'; text: string; fresh: boolean }
	/** Nothing on this page beyond its text. */
	| { pageNumber: number; status: 'none' }
	/** Another reader is on this page right now. */
	| { pageNumber: number; status: 'busy' }
	| { pageNumber: number; status: 'failed'; error: string }
	| { pageNumber: number; status: 'missing' };

type PageRow = Pick<
	Database['public']['Tables']['onto_asset_pages']['Row'],
	| 'id'
	| 'page_number'
	| 'text'
	| 'picture_kind'
	| 'picture_status'
	| 'picture_text'
	| 'image_path'
>;

const PAGE_SELECT = 'id, page_number, text, picture_kind, picture_status, picture_text, image_path';

function errorMessage(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error ?? 'Unknown error');
	return message.slice(0, PICTURE_ERROR_MAX_CHARS);
}

function visionInstructions(input: PdfPageVisionInputV1): { system: string; user: string } {
	const system =
		'You read one page of a PDF for a colleague who has the page text but cannot see the page. ' +
		'Report only what is on the page. Never guess a value you cannot read; say it is unreadable. ' +
		'Plain text, no preamble.';
	const scan =
		'This page is a scan or a full-page picture with no text layer. Transcribe all readable text in reading order, ' +
		'keeping tables as rows. Then describe any chart, diagram, photo, stamp, signature or handwriting.';
	const picture =
		'Describe what the pictures, charts, diagrams or drawings on this page show that the text below does not say. ' +
		'For a chart: its title, what each axis measures, then each series by name with its values in axis order ' +
		'(for example "2013: 77, 2014: 77"). The numbers printed on a chart also appear in the page text below, in ' +
		'jumbled order: use those exact numbers, and work out from the picture which series and position each one ' +
		'belongs to. If you cannot tell which series a number belongs to, say so instead of guessing. ' +
		'For a table drawn as a picture: its rows. For a diagram: the parts and how they connect. ' +
		'For a form: the fields and which are filled. Do not repeat the page text.';
	const text = input.pageText.trim();
	return {
		system,
		user:
			`Page ${input.pageNumber}. ${input.pictureKind === 'scan' ? scan : picture}` +
			(text ? `\n\nPage text (already known):\n${text.slice(0, 6000)}` : '')
	};
}

/**
 * The vision call both hosts use: OpenRouter chat completions with one image. `provider`
 * is the host's OpenRouter privacy policy object (zero data retention), passed in so this
 * package stays free of host configuration.
 */
export function createOpenRouterPdfPageVisionV1(config: {
	apiKey: string;
	provider: Record<string, unknown>;
	model?: string;
	fetch?: typeof fetch;
}): PdfPageVisionV1 {
	const model = config.model ?? PDF_PAGE_PICTURE_MODEL;
	const doFetch = config.fetch ?? fetch;
	return async (input) => {
		const { system, user } = visionInstructions(input);
		const timeout = AbortSignal.timeout(VISION_TIMEOUT_MS);
		const response = await doFetch('https://openrouter.ai/api/v1/chat/completions', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${config.apiKey}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				model,
				temperature: 0.1,
				max_tokens: VISION_MAX_TOKENS,
				provider: config.provider,
				messages: [
					{ role: 'system', content: system },
					{
						role: 'user',
						content: [
							{ type: 'text', text: user },
							{ type: 'image_url', image_url: { url: input.imageUrl } }
						]
					}
				]
			}),
			signal: input.signal ? AbortSignal.any([input.signal, timeout]) : timeout
		});
		const payload = (await response.json().catch(() => ({}))) as any;
		if (!response.ok) {
			throw new Error(
				payload?.error?.message || `Page picture request failed (${response.status})`
			);
		}
		const content = payload?.choices?.[0]?.message?.content;
		if (typeof content !== 'string' || !content.trim()) {
			throw new Error('The vision model returned nothing for this page');
		}
		return { text: content.trim(), model };
	};
}

/**
 * Reads the picture on each given page of one PDF, unless it is already read. `db` must be
 * a service-role client: only the service role writes page rows and signs file URLs. The
 * caller has already checked that its user may read the file's project.
 */
export async function readPdfPagePicturesV1(
	deps: {
		db: SupabaseClient<Database>;
		vision: PdfPageVisionV1;
		now?: () => Date;
	},
	input: {
		assetId: string;
		storageBucket: string;
		pageNumbers: number[];
		signal?: AbortSignal;
	}
): Promise<PdfPagePictureReadV1[]> {
	const pageNumbers = [...new Set(input.pageNumbers)];
	if (pageNumbers.length === 0) return [];
	const now = deps.now ?? (() => new Date());
	const db = deps.db;

	const { data, error } = await db
		.from('onto_asset_pages')
		.select(PAGE_SELECT)
		.eq('asset_id', input.assetId)
		.in('page_number', pageNumbers);
	if (error) throw new Error(`Could not load pages: ${error.message}`);
	const rows = new Map(((data ?? []) as PageRow[]).map((row) => [row.page_number, row]));

	const readOne = async (pageNumber: number): Promise<PdfPagePictureReadV1> => {
		const row = rows.get(pageNumber);
		if (!row) return { pageNumber, status: 'missing' };
		if (row.picture_kind === 'none') return { pageNumber, status: 'none' };
		if (row.picture_status === 'read') {
			return { pageNumber, status: 'read', text: row.picture_text ?? '', fresh: false };
		}
		if (!row.image_path) {
			return { pageNumber, status: 'failed', error: 'No picture of this page was saved' };
		}

		// One reader per page: take the page only if nobody holds it, or its holder gave up.
		// Two plain updates instead of one with an `or` filter: PostgREST applies an `or`
		// to the rows an update returns, which by then no longer match it (found against
		// production, 2026-11-30).
		const claimedAt = now();
		const staleBefore = new Date(claimedAt.getTime() - STALE_CLAIM_MS).toISOString();
		const claim = {
			picture_status: 'reading',
			picture_claimed_at: claimedAt.toISOString(),
			picture_error: null
		};
		const free = await db
			.from('onto_asset_pages')
			.update(claim)
			.eq('id', row.id)
			.in('picture_status', ['unread', 'failed'])
			.select('id')
			.maybeSingle();
		if (free.error) {
			throw new Error(`Could not claim page ${pageNumber}: ${free.error.message}`);
		}
		let claimed = Boolean(free.data);
		if (!claimed) {
			const abandoned = await db
				.from('onto_asset_pages')
				.update(claim)
				.eq('id', row.id)
				.eq('picture_status', 'reading')
				.lt('picture_claimed_at', staleBefore)
				.select('id')
				.maybeSingle();
			if (abandoned.error) {
				throw new Error(`Could not claim page ${pageNumber}: ${abandoned.error.message}`);
			}
			claimed = Boolean(abandoned.data);
		}
		if (!claimed) {
			// Someone else finished or is reading. Report what is saved now.
			const { data: current } = await db
				.from('onto_asset_pages')
				.select('picture_status, picture_text')
				.eq('id', row.id)
				.maybeSingle();
			return current?.picture_status === 'read'
				? { pageNumber, status: 'read', text: current.picture_text ?? '', fresh: false }
				: { pageNumber, status: 'busy' };
		}

		try {
			const { data: signed, error: signError } = await db.storage
				.from(input.storageBucket)
				.createSignedUrl(row.image_path, SIGNED_URL_SECONDS);
			if (signError || !signed?.signedUrl) {
				throw new Error(signError?.message || 'Could not open the page picture');
			}
			const result = await deps.vision({
				imageUrl: signed.signedUrl,
				pageNumber,
				pageText: row.text,
				pictureKind: row.picture_kind as PdfPagePictureKindV1,
				signal: input.signal
			});
			const text = result.text.replaceAll('\u0000', '').slice(0, PICTURE_TEXT_MAX_CHARS);
			const { error: saveError } = await db
				.from('onto_asset_pages')
				.update({
					picture_status: 'read',
					picture_text: text,
					picture_model: result.model,
					picture_read_at: now().toISOString(),
					picture_error: null
				})
				.eq('id', row.id);
			if (saveError) throw new Error(`Could not save the reading: ${saveError.message}`);
			return { pageNumber, status: 'read', text, fresh: true };
		} catch (caught) {
			const message = errorMessage(caught);
			await db
				.from('onto_asset_pages')
				.update({ picture_status: 'failed', picture_error: message })
				.eq('id', row.id)
				.eq('picture_status', 'reading');
			return { pageNumber, status: 'failed', error: message };
		}
	};

	return Promise.all(pageNumbers.map(readOne));
}
