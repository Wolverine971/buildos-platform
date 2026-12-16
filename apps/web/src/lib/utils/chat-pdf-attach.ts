// apps/web/src/lib/utils/chat-pdf-attach.ts
//
// Attaching a PDF in chat. Unlike a spreadsheet, a PDF is kept: it is saved as a project
// file (in the chat's project, or the person's Workspace when the chat has none), the
// worker reads every page, and the agent can come back to it later with its file tools.
//
// So the message does not have to carry the whole document. It gets a label naming the
// saved file, plus the text of as many whole pages as fit, which for most PDFs (a brief,
// a contract, a resume) is all of it and saves the agent a round of tool calls. Charts,
// pictures and scanned pages are never in that text: the label says how many there are,
// and the agent reads them from the saved file.

import {
	CHAT_ATTACHED_FILE_LABEL_PREFIX,
	CHAT_DOCUMENT_MAX_CHARS,
	formatChatPdfPageMark
} from './chat-document-text';
import { uploadFileToSignedStorageUrl } from './signed-storage-upload';

export const CHAT_PDF_MAX_BYTES = 25 * 1024 * 1024;
/** How long the composer waits for the worker to read a PDF before giving up on its text. */
const READ_TIMEOUT_MS = 120_000;
const READ_POLL_MS = 1_500;

export type ChatPdfPage = { page_number: number; picture_kind: string; text?: string };

export type AttachedChatPdf = {
	assetId: string;
	name: string;
	/** Kept in a project, or in the person's Workspace because the chat has no project. */
	keptIn: 'project' | 'workspace';
	pageCount: number;
	picturePages: number;
	pages: ChatPdfPage[];
	/** False when the worker had not finished reading within the wait. */
	read: boolean;
};

export type ChatPdfStep = 'uploading' | 'reading';

type Json = Record<string, any> | null;

async function api(
	doFetch: typeof fetch,
	url: string,
	init: RequestInit | undefined,
	failure: string
): Promise<Record<string, any>> {
	const response = await doFetch(url, init);
	const payload = (await response.json().catch(() => null)) as Json;
	if (!response.ok) throw new Error(payload?.error ?? failure);
	return (payload?.data ?? {}) as Record<string, any>;
}

/**
 * Saves the PDF as a project file and waits for the worker to read it. Throws with a
 * message a person can act on when the file is too big, the upload fails, or the PDF
 * cannot be read (password protected, damaged).
 */
export async function attachPdfToChat(
	file: File,
	options: {
		/** The chat's project; null keeps the file in the person's Workspace. */
		projectId: string | null;
		onStep?: (step: ChatPdfStep) => void;
		fetch?: typeof fetch;
		upload?: typeof uploadFileToSignedStorageUrl;
		wait?: (ms: number) => Promise<void>;
		timeoutMs?: number;
	}
): Promise<AttachedChatPdf> {
	const doFetch = options.fetch ?? fetch;
	const upload = options.upload ?? uploadFileToSignedStorageUrl;
	const wait = options.wait ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
	const name = file.name || 'document.pdf';
	if (file.size > CHAT_PDF_MAX_BYTES) {
		throw new Error(`${name} is over 25 MB. Attach a smaller PDF.`);
	}
	if (file.size === 0) throw new Error(`${name} is empty.`);

	options.onStep?.('uploading');
	const created = await api(
		doFetch,
		'/api/onto/assets',
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				...(options.projectId ? { project_id: options.projectId } : { workspace: true }),
				file_name: name,
				content_type: 'application/pdf',
				file_size_bytes: file.size
			})
		},
		`${name} could not be saved.`
	);
	const assetId = created.asset?.id as string | undefined;
	if (!assetId || !created.upload) throw new Error(`${name} could not be saved.`);
	await upload({
		bucket: created.asset.storage_bucket ?? 'onto-assets',
		upload: created.upload,
		file,
		contentType: 'application/pdf'
	});
	await api(
		doFetch,
		`/api/onto/assets/${assetId}/complete`,
		{ method: 'POST' },
		`${name} was uploaded but could not be read.`
	);

	options.onStep?.('reading');
	const deadline = Date.now() + (options.timeoutMs ?? READ_TIMEOUT_MS);
	const base = {
		assetId,
		name,
		keptIn: options.projectId ? ('project' as const) : ('workspace' as const)
	};
	for (;;) {
		const data = await api(
			doFetch,
			`/api/onto/assets/${assetId}/pages?text=1`,
			undefined,
			`${name} was saved but its pages could not be loaded.`
		);
		const status = String(data.file?.status ?? 'pending');
		if (status === 'failed') {
			throw new Error(`${name}: ${data.file?.error || 'this PDF could not be read.'}`);
		}
		const pages = (Array.isArray(data.pages) ? data.pages : []) as ChatPdfPage[];
		if (status === 'complete') {
			return {
				...base,
				pageCount: Number(data.file?.page_count ?? pages.length),
				picturePages: pages.filter((page) => page.picture_kind !== 'none').length,
				pages,
				read: true
			};
		}
		if (Date.now() >= deadline) {
			// Saved and still being read. The agent's file tools wait for it too.
			return { ...base, pageCount: 0, picturePages: 0, pages: [], read: false };
		}
		await wait(READ_POLL_MS);
	}
}

/**
 * The block that goes into the message box: a label naming the saved file and its id (the
 * agent's file tools take that id), then the text of whole pages up to the same budget
 * every other attached document gets.
 */
export function formatChatPdfBlock(pdf: AttachedChatPdf, maxChars = CHAT_DOCUMENT_MAX_CHARS) {
	const where = pdf.keptIn === 'project' ? "this project's files" : 'your Workspace files';
	if (!pdf.read) {
		return `${CHAT_ATTACHED_FILE_LABEL_PREFIX}${pdf.name} (PDF, saved to ${where}, file id ${pdf.assetId}). It is still being read; read it from the saved file.`;
	}

	let body = '';
	let included = 0;
	for (const page of pdf.pages) {
		const text = (page.text ?? '').trim();
		const block = `${body ? '\n\n' : ''}${formatChatPdfPageMark(page.page_number)}\n${text || '(no text on this page)'}`;
		if (body.length + block.length > maxChars) break;
		body += block;
		included++;
	}

	const pages = `${pdf.pageCount.toLocaleString('en-US')} ${pdf.pageCount === 1 ? 'page' : 'pages'}`;
	const facts = [`PDF, ${pages}`, `saved to ${where}`, `file id ${pdf.assetId}`];
	const notes: string[] = [];
	if (included < pdf.pages.length) {
		notes.push(
			included === 0
				? 'Its text is too long to include here; read it from the saved file.'
				: `The first ${included} ${included === 1 ? 'page is' : 'pages are'} below; the rest is in the saved file.`
		);
	}
	if (pdf.picturePages > 0) {
		notes.push(
			`${pdf.picturePages} ${pdf.picturePages === 1 ? 'page has' : 'pages have'} a chart, picture or scan that is not in this text; read ${pdf.picturePages === 1 ? 'that page' : 'those pages'} from the saved file.`
		);
	}
	const label = `${CHAT_ATTACHED_FILE_LABEL_PREFIX}${pdf.name} (${facts.join(', ')}).${notes.length ? ` ${notes.join(' ')}` : ''}`;
	if (included === 0) return label;
	const fence = body.includes('```') ? '~~~~' : '```';
	return `${label}\n${fence}text\n${body}\n${fence}`;
}
