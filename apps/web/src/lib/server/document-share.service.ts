// apps/web/src/lib/server/document-share.service.ts
//
// Sharing one document (supabase/migrations/20261207180000_document_shares.sql and
// 20261207230000_document_share_levels.sql).
//
//   * The Share window (project owner): invite a person by email at a level (view, comment,
//     edit), change or remove them, "Anyone with the link" (off, view, comment), whether the
//     pages nested under the document come along, answer requests to open it, stop sharing.
//   * The reader page /d/<token>: decides who may read, comment on, or edit the document, and
//     serves its pictures. Guests comment and edit through this file, never the database.
//   * "Shared with me" and "Documents you've shared", and the marks on the document list.
//
// The three tables have no client access. Every function here first proves who is asking:
// the project owner through the caller's own session, an invited person through
// current_user_document_share_access (which counts only a confirmed auth email). Only then
// does it read or write the tables with the service role.
//
// The database stores sha256(token). The token is derived from the share row's id with a
// server secret (the same scheme as project invite links), so the owner can copy the link
// again at any time and a database read alone can never rebuild a working link. If the
// secret changes, links are re-issued on the owner's next look (the stored hash is healed);
// old links stop working, as they would for any rotated secret.

import { createHash, createHmac, randomUUID } from 'node:crypto';
import { env } from '$env/dynamic/private';
import { isTableTypeKey } from '@buildos/shared-agent-ops/tables';
import {
	findNodeById,
	parseDocStructure
} from '@buildos/shared-agent-ops/ontology/doc-structure.service';
import type { DocTreeNode } from '@buildos/shared-agent-ops/ontology/onto';
import { writeDocumentHeadAndVersion } from '$lib/services/ontology/document-write.service';
import { toDocumentSnapshot } from '$lib/services/ontology/versioning.service';
import { ApiResponse, HttpStatus } from '$lib/utils/api-response';
import { normalizeMarkdownInput } from '$lib/utils/markdown-normalization';
import { rateLimiter } from '$lib/utils/rate-limiter';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { EmailService } from '$lib/services/email-service';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { appBaseUrl } from '$lib/server/people/invite-links';
import {
	button,
	displayName,
	emailableAddress,
	fallbackLink,
	heading,
	loadPeople,
	paragraph,
	render
} from '$lib/server/people/people-emails';
import type {
	DocumentShareEmailSkip,
	DocumentShareInviteResult,
	DocumentShareLevel,
	DocumentShareLinkAccess,
	DocumentShareMark,
	DocumentSharePerson,
	DocumentShareRequest,
	DocumentShareState,
	SharedByMeDocument,
	SharedDocumentComment,
	SharedDocumentPage,
	SharedDocumentVia,
	SharedDocumentView,
	SharedWithMeDocument
} from '$lib/types/document-share';

type Locals = App.Locals;
type AnyClient = {
	from: (table: string) => any;
	rpc: (fn: string, args?: any) => any;
	auth?: any;
	storage?: any;
};
export type DocumentShareMailer = Pick<EmailService, 'sendEmail'>;
export type DocumentShareDeps = {
	admin?: AnyClient;
	mailer?: DocumentShareMailer;
	baseUrl?: string;
	now?: () => number;
	secret?: string;
};

const TOKEN_LENGTH = 32;
/** 32 base64url characters (192 bits). */
export const DOCUMENT_SHARE_TOKEN_SHAPE = /^[A-Za-z0-9_-]{32}$/;
export const DOCUMENT_SHARE_INVITES_PER_DAY = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * The same address is not emailed about the same document twice inside this window, so
 * remove + add again can't be used to mail someone over and over.
 */
export const DOCUMENT_SHARE_RESEND_COOLDOWN_MS = DAY_MS;
export const SHARED_COMMENT_MAX_CHARS = 10_000;
export const SHARED_DOCUMENT_MAX_CHARS = 500_000;
const COMMENTS_PER_WINDOW = { requests: 30, windowMs: 10 * 60 * 1000 };
// Structural check of an address (one @, a dot in the domain, no spaces), not a parser.
const EMAIL_SHAPE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// The app's own picture address inside document text (a structured URL, not prose).
const ASSET_RENDER_URL =
	/\/api\/onto\/assets\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\/render(\?[^\s)\]"'<>]*)?/g;
const LEVEL_RANK: Record<DocumentShareLevel, number> = { view: 1, comment: 2, edit: 3 };
const MAX_SHARED_PAGES = 100;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** A dedicated secret when set, else the service key (so links survive a key rotation once set). */
function shareSecret(deps: DocumentShareDeps = {}): string | undefined {
	return deps.secret ?? env.PRIVATE_DOCUMENT_SHARE_SECRET ?? env.PRIVATE_SUPABASE_SERVICE_KEY;
}

export function deriveDocumentShareToken(shareId: string, secret: string | undefined): string {
	if (!secret) throw new Error('Document share links need the server secret');
	return createHmac('sha256', secret)
		.update('document-share-link\n')
		.update(shareId)
		.digest('base64url')
		.slice(0, TOKEN_LENGTH);
}

export function hashDocumentShareToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

export function documentSharePath(token: string): string {
	return `/d/${token}`;
}

/** A trimmed, lower-case address, or null when it doesn't look like one. */
export function normalizeShareEmail(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const email = value.trim().toLowerCase();
	if (email.length < 3 || email.length > 320 || !EMAIL_SHAPE.test(email)) return null;
	return email;
}

export function readShareLevel(value: unknown): DocumentShareLevel | null {
	return value === 'view' || value === 'comment' || value === 'edit' ? value : null;
}

export function readLinkAccess(value: unknown): DocumentShareLinkAccess | null {
	return value === 'off' || value === 'view' || value === 'comment' ? value : null;
}

export type ShareAccessInput = {
	linkAccess: DocumentShareLinkAccess;
	signedIn: boolean;
	/** The signed-in person can already open the document's project. */
	isProjectMember: boolean;
	/** Their level through the invite list (confirmed email only), or 'none'. */
	inviteLevel: DocumentShareLevel | 'none';
};

export type ShareAccessDecision =
	| {
			status: 'ok';
			via: SharedDocumentVia;
			level: DocumentShareLevel;
			/** The link lets people comment, and this visitor isn't signed in yet. */
			commentNeedsSignIn: boolean;
	  }
	| { status: 'sign_in' }
	| { status: 'no_access' };

/**
 * Who may read a shared document, and what else they may do. People in the project read it
 * here and work on it in the app. An invited address gets its level once signed in.
 * "Anyone with the link" lets anyone read, and a signed-in visitor comment when it's set to
 * comment. Everyone else is asked to sign in, or told this address was not invited.
 */
export function decideShareAccess(input: ShareAccessInput): ShareAccessDecision {
	if (input.signedIn && input.isProjectMember) {
		return { status: 'ok', via: 'member', level: 'view', commentNeedsSignIn: false };
	}
	const linkLevel: DocumentShareLevel | null =
		input.linkAccess === 'comment'
			? input.signedIn
				? 'comment'
				: 'view'
			: input.linkAccess === 'view'
				? 'view'
				: null;
	const commentNeedsSignIn = input.linkAccess === 'comment' && !input.signedIn;
	if (input.signedIn && input.inviteLevel !== 'none') {
		const level =
			linkLevel && LEVEL_RANK[linkLevel] > LEVEL_RANK[input.inviteLevel]
				? linkLevel
				: input.inviteLevel;
		return { status: 'ok', via: 'invited', level, commentNeedsSignIn: false };
	}
	if (linkLevel) return { status: 'ok', via: 'link', level: linkLevel, commentNeedsSignIn };
	return input.signedIn ? { status: 'no_access' } : { status: 'sign_in' };
}

const LEVEL_WORDS: Record<DocumentShareLevel, string> = {
	view: 'You can read it.',
	comment: 'You can read it and leave comments.',
	edit: 'You can read it, comment, and make changes.'
};

export function buildDocumentShareEmail(input: {
	inviterName: string;
	documentTitle: string;
	inviteeEmail: string;
	url: string;
	access?: DocumentShareLevel;
	/** They asked for access and the owner let them in. */
	approved?: boolean;
}): { subject: string; html: string; text: string } {
	const inviter = input.inviterName.trim() || 'Someone';
	const title = input.documentTitle.trim() || 'a document';
	const subject = input.approved
		? `${inviter} let you into "${title}" on BuildOS`
		: `${inviter} shared "${title}" with you on BuildOS`;
	const opensFor = `It opens for ${input.inviteeEmail} only. ${LEVEL_WORDS[input.access ?? 'view']}`;
	const newHere = input.approved
		? 'Sign in with this address and the document opens.'
		: 'No BuildOS account yet? Sign in with Google or make a free account with this address, and the document opens right after.';
	const ignore = input.approved
		? `You got this because you asked ${inviter} for access in BuildOS.`
		: `You got this because ${inviter} entered your email address in BuildOS. If you weren't expecting it, you can ignore this email.`;
	const html = render(subject, [
		heading(
			input.approved ? `You can open ${title} now` : `${inviter} shared a document with you`
		),
		input.approved ? '' : paragraph(title, { size: 17 }),
		paragraph(opensFor),
		button('Open the document', input.url),
		paragraph(newHere, { muted: true, size: 13 }),
		fallbackLink(input.url),
		paragraph(ignore, { muted: true, size: 12 })
	]);
	const text = [
		input.approved
			? `${inviter} let you into "${title}" on BuildOS.`
			: `${inviter} shared "${title}" with you on BuildOS.`,
		opensFor,
		`Open the document: ${input.url}`,
		newHere,
		ignore
	].join('\n\n');
	return { subject, html, text };
}

/**
 * Tells the owner someone asked. Only the requester's name and address go in: a request
 * can't be used to mail the owner arbitrary words from a BuildOS address.
 */
export function buildAccessRequestEmail(input: {
	requesterName: string;
	requesterEmail: string | null;
	documentTitle: string;
	url: string;
}): { subject: string; html: string; text: string } {
	const who = input.requesterName.trim() || 'Someone';
	const title = input.documentTitle.trim() || 'a document';
	const subject = `${who} asked to open "${title}"`;
	const line = input.requesterEmail
		? `${who} (${input.requesterEmail}) opened the link to "${title}" and asked you to let them in.`
		: `${who} opened the link to "${title}" and asked you to let them in.`;
	const how = 'Open the document and choose Share to let them view or comment, or to say no.';
	const html = render(subject, [
		heading(`${who} asked to open a document`),
		paragraph(line),
		paragraph(how, { muted: true, size: 14 }),
		button('Open the document', input.url),
		fallbackLink(input.url)
	]);
	return { subject, html, text: [line, how, `Open the document: ${input.url}`].join('\n\n') };
}

/** Points the document's own picture addresses at the reader page's picture route. */
export function rewriteAssetLinks(content: string, token: string): string {
	return content.replace(ASSET_RENDER_URL, (_match, assetId: string, query?: string) => {
		const width = query ? new URLSearchParams(query.slice(1)).get('width') : null;
		const size = width && /^\d{1,4}$/.test(width) ? `?width=${width}` : '';
		return `/d/${token}/asset/${assetId.toLowerCase()}${size}`;
	});
}

// The reader page's own picture address, as rewriteAssetLinks writes it.
const SHARED_ASSET_URL =
	/\/d\/[A-Za-z0-9_-]{16,}\/asset\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(\?width=\d{1,4})?/g;

/**
 * The reverse of rewriteAssetLinks, for text a guest saves: the document keeps the app's own
 * picture addresses, and a share link never ends up written into the document.
 */
export function restoreAssetLinks(content: string): string {
	return content.replace(
		SHARED_ASSET_URL,
		(_match, assetId: string, size?: string) =>
			`/api/onto/assets/${assetId.toLowerCase()}/render${size ?? ''}`
	);
}

/** The picture ids a document's text refers to. */
export function assetIdsIn(content: string): Set<string> {
	const ids = new Set<string>();
	for (const match of content.matchAll(ASSET_RENDER_URL)) ids.add(match[1]!.toLowerCase());
	return ids;
}

/** The pages nested under a document in the project's tree, in reading order. */
export function nestedPages(
	structure: unknown,
	documentId: string
): Array<{ id: string; depth: number }> {
	const root = parseDocStructure(structure).root;
	const found = findNodeById(root, documentId);
	if (!found) return [];
	const pages: Array<{ id: string; depth: number }> = [];
	const walk = (nodes: DocTreeNode[] | undefined, depth: number) => {
		for (const node of [...(nodes ?? [])].sort((a, b) => a.order - b.order)) {
			if (pages.length >= MAX_SHARED_PAGES) return;
			pages.push({ id: node.id, depth });
			walk(node.children, depth + 1);
		}
	};
	walk(found.node.children, 1);
	return pages;
}

// ---------------------------------------------------------------------------
// Shared reads
// ---------------------------------------------------------------------------

type ShareRow = {
	id: string;
	document_id: string;
	link_access: DocumentShareLinkAccess;
	include_children: boolean;
	token_hash: string;
};
type PersonRow = {
	id: string;
	share_id: string;
	email: string;
	access: DocumentShareLevel;
	user_id: string | null;
	last_emailed_at: string | null;
	first_opened_at: string | null;
	last_opened_at: string | null;
	removed_at: string | null;
	created_at: string;
};
type DocumentRow = {
	id: string;
	title: string;
	content?: string | null;
	props?: Record<string, unknown> | null;
	type_key: string;
	state_key: string;
	archived_at: string | null;
	updated_at: string;
	project_id: string;
};
const SHARE_COLUMNS = 'id, document_id, link_access, include_children, token_hash';
const PERSON_COLUMNS =
	'id, share_id, email, access, user_id, last_emailed_at, first_opened_at, last_opened_at, removed_at, created_at';

const isLive = (document: Pick<DocumentRow, 'state_key' | 'archived_at'>) =>
	document.state_key !== 'archived' && !document.archived_at;

function adminClient(deps: DocumentShareDeps): AnyClient {
	return deps.admin ?? (createAdminSupabaseClient() as unknown as AnyClient);
}

const clock = (deps: DocumentShareDeps) => (deps.now ?? Date.now)();

/** The share's current token, re-issuing the stored hash if the server secret changed. */
async function liveToken(admin: AnyClient, share: ShareRow, deps: DocumentShareDeps) {
	const token = deriveDocumentShareToken(share.id, shareSecret(deps));
	const tokenHash = hashDocumentShareToken(token);
	if (share.token_hash !== tokenHash) {
		const { error } = await admin
			.from('onto_document_shares')
			.update({ token_hash: tokenHash })
			.eq('id', share.id);
		if (error) throw error;
		share.token_hash = tokenHash;
	}
	return token;
}

async function shareUrl(admin: AnyClient, share: ShareRow, deps: DocumentShareDeps) {
	const base = deps.baseUrl ?? appBaseUrl();
	return new URL(documentSharePath(await liveToken(admin, share, deps)), base).href;
}

async function findShare(admin: AnyClient, documentId: string): Promise<ShareRow | null> {
	const { data, error } = await admin
		.from('onto_document_shares')
		.select(SHARE_COLUMNS)
		.eq('document_id', documentId)
		.maybeSingle();
	if (error) throw error;
	return (data as ShareRow | null) ?? null;
}

/** The document's share row, made on first use. Two windows racing end on the same row. */
async function ensureShare(
	admin: AnyClient,
	documentId: string,
	userId: string,
	deps: DocumentShareDeps
): Promise<ShareRow> {
	const existing = await findShare(admin, documentId);
	if (existing) return existing;
	const id = randomUUID();
	const { data, error } = await admin
		.from('onto_document_shares')
		.insert({
			id,
			document_id: documentId,
			token_hash: hashDocumentShareToken(deriveDocumentShareToken(id, shareSecret(deps))),
			created_by: userId
		})
		.select(SHARE_COLUMNS)
		.single();
	if (error?.code === '23505') {
		const raced = await findShare(admin, documentId);
		if (raced) return raced;
	}
	if (error) throw error;
	return data as ShareRow;
}

async function livePeople(admin: AnyClient, shareId: string): Promise<PersonRow[]> {
	const { data, error } = await admin
		.from('onto_document_share_people')
		.select(PERSON_COLUMNS)
		.eq('share_id', shareId)
		.is('removed_at', null)
		.order('created_at', { ascending: true });
	if (error) throw error;
	return (data ?? []) as PersonRow[];
}

async function undeliverable(admin: AnyClient, email: string): Promise<boolean> {
	const { data, error } = await admin
		.from('email_suppressions')
		.select('reason')
		.eq('email', email)
		.maybeSingle();
	if (error) throw error;
	return Boolean(data && (data.reason === 'hard_bounce' || data.reason === 'complaint'));
}

/**
 * Sends one share email, safe against many requests at once. It first claims the send by
 * setting last_emailed_at, which only succeeds when this address wasn't emailed about this
 * document in the last day, then counts the inviter's claims in the last day. A send that
 * would pass the daily limit gives its claim back. So parallel requests can never mail one
 * address twice in a day, or send more than the limit.
 */
async function sendShareEmail(
	admin: AnyClient,
	deps: DocumentShareDeps,
	locals: Locals,
	input: {
		personId: string;
		email: string;
		senderUserId: string;
		parts: { subject: string; html: string; text: string };
		metadata: Record<string, unknown>;
	}
): Promise<DocumentShareEmailSkip | null> {
	if (await undeliverable(admin, input.email)) return 'undeliverable';
	const now = clock(deps);
	const nowIso = new Date(now).toISOString();
	const dayAgo = new Date(now - DOCUMENT_SHARE_RESEND_COOLDOWN_MS).toISOString();
	const people = () => admin.from('onto_document_share_people');

	let { count: claimed, error: claimError } = await people()
		.update({ last_emailed_at: nowIso }, { count: 'exact' })
		.eq('id', input.personId)
		.is('last_emailed_at', null);
	if (claimError) throw claimError;
	if (!claimed) {
		({ count: claimed, error: claimError } = await people()
			.update({ last_emailed_at: nowIso }, { count: 'exact' })
			.eq('id', input.personId)
			.lt('last_emailed_at', dayAgo));
		if (claimError) throw claimError;
	}
	if (!claimed) return 'recently_sent';

	const giveBack = async () => {
		const { error } = await people()
			.update({ last_emailed_at: null })
			.eq('id', input.personId)
			.eq('last_emailed_at', nowIso);
		if (error) console.error('[Document Share] could not release an email claim');
	};

	const { count: sentToday, error: countError } = await people()
		.select('id', { count: 'exact', head: true })
		.eq('invited_by', input.senderUserId)
		.gte('last_emailed_at', dayAgo);
	if (countError) throw countError;
	if ((sentToday ?? 0) > DOCUMENT_SHARE_INVITES_PER_DAY) {
		await giveBack();
		return 'daily_limit';
	}

	const mailer = deps.mailer ?? new EmailService(locals.supabase);
	const result = await mailer.sendEmail({
		to: input.email,
		subject: input.parts.subject,
		body: input.parts.text,
		html: input.parts.html,
		userId: input.senderUserId,
		createdBy: input.senderUserId,
		metadata: input.metadata
	});
	if (result?.success) return null;
	console.error('[Document Share] email send failed');
	await giveBack();
	return 'send_failed';
}

// ---------------------------------------------------------------------------
// The Share window
// ---------------------------------------------------------------------------

type OwnerContext = {
	user: { id: string; name: string | null; email: string | null };
	document: { id: string; title: string; project_id: string; archived: boolean };
	project: { id: string; name: string; kind: string | null; doc_structure: unknown };
	canManage: boolean;
};

const SHARE_UNAVAILABLE = 'This kind of document can’t be shared by link yet.';
const OWNER_ONLY = 'Only the project owner can change who this document is shared with.';
const ARCHIVED_ONLY_CLOSE =
	'Restore this document before opening it to more people. You can still stop sharing it.';

/**
 * Who is asking and what they may do. The document is read through the caller's own session,
 * so someone outside the project gets "not found", never a hint the document exists.
 */
async function ownerContext(
	locals: Locals,
	documentId: string | undefined
): Promise<OwnerContext | { error: Response }> {
	const { user } = await locals.safeGetSession();
	if (!user) return { error: ApiResponse.unauthorized() };
	if (!documentId || !isValidUUID(documentId)) return { error: ApiResponse.notFound('Document') };
	const supabase = locals.supabase as unknown as AnyClient;

	const { data: document, error: documentError } = await supabase
		.from('onto_documents')
		.select('id, title, project_id, type_key, state_key, archived_at')
		.eq('id', documentId)
		.is('deleted_at', null)
		.maybeSingle();
	if (documentError) return { error: ApiResponse.databaseError(documentError) };
	if (!document) return { error: ApiResponse.notFound('Document') };
	if (isTableTypeKey(document.type_key)) {
		return { error: ApiResponse.error(SHARE_UNAVAILABLE, 422, 'SHARE_UNAVAILABLE') };
	}

	const [{ data: project, error: projectError }, { data: isOwner, error: accessError }] =
		await Promise.all([
			supabase
				.from('onto_projects')
				.select('id, name, kind, doc_structure')
				.eq('id', document.project_id)
				.is('deleted_at', null)
				.maybeSingle(),
			// Sharing is owner-only, the same rule as inviting people to the project.
			supabase.rpc('current_actor_has_project_member_access', {
				p_project_id: document.project_id,
				p_required_access: 'admin'
			})
		]);
	if (projectError) return { error: ApiResponse.databaseError(projectError) };
	if (accessError) return { error: ApiResponse.databaseError(accessError) };
	if (!project) return { error: ApiResponse.notFound('Document') };

	return {
		user: { id: user.id, name: user.name ?? null, email: user.email ?? null },
		document: {
			id: document.id,
			title: document.title,
			project_id: document.project_id,
			archived: !isLive(document)
		},
		project: {
			id: project.id,
			name: project.name,
			kind: project.kind ?? null,
			doc_structure: project.doc_structure ?? null
		},
		canManage: isOwner === true
	};
}

/** Like ownerContext, and the caller must be the owner. */
async function managerContext(
	locals: Locals,
	documentId: string | undefined,
	{ opensFurther }: { opensFurther: boolean }
): Promise<OwnerContext | { error: Response }> {
	const context = await ownerContext(locals, documentId);
	if ('error' in context) return context;
	if (!context.canManage) return { error: ApiResponse.forbidden(OWNER_ONLY) };
	if (opensFurther && context.document.archived) {
		return { error: ApiResponse.error(ARCHIVED_ONLY_CLOSE, 422, 'DOCUMENT_ARCHIVED') };
	}
	return context;
}

async function memberCount(locals: Locals, projectId: string): Promise<number | null> {
	const { count, error } = await (locals.supabase as unknown as AnyClient)
		.from('onto_project_members')
		.select('id', { count: 'exact', head: true })
		.eq('project_id', projectId)
		.is('removed_at', null);
	return error ? null : (count ?? null);
}

/** Live pages under a document, read through the caller's session (they're in the project). */
async function liveNestedPages(
	client: AnyClient,
	structure: unknown,
	documentId: string
): Promise<SharedDocumentPage[]> {
	const nested = nestedPages(structure, documentId);
	if (nested.length === 0) return [];
	const { data, error } = await client
		.from('onto_documents')
		.select('id, title, type_key, state_key, archived_at')
		.in(
			'id',
			nested.map((page) => page.id)
		)
		.is('deleted_at', null);
	if (error) throw error;
	const live = new Map(
		((data ?? []) as DocumentRow[])
			.filter((document) => isLive(document) && !isTableTypeKey(document.type_key))
			.map((document) => [document.id, document])
	);
	return nested
		.filter((page) => live.has(page.id))
		.map((page) => ({
			id: page.id,
			title: live.get(page.id)!.title || 'Untitled document',
			depth: page.depth
		}));
}

async function pendingRequests(admin: AnyClient, shareId: string): Promise<DocumentShareRequest[]> {
	const { data, error } = await admin
		.from('onto_document_share_requests')
		.select('id, user_id, created_at')
		.eq('share_id', shareId)
		.eq('status', 'pending')
		.order('created_at', { ascending: true })
		.limit(50);
	if (error) throw error;
	const rows = (data ?? []) as Array<{ id: string; user_id: string; created_at: string }>;
	if (rows.length === 0) return [];
	const people = await loadPeople(
		admin as never,
		rows.map((row) => row.user_id)
	);
	return rows
		.filter((row) => {
			const person = people.get(row.user_id);
			return person && !person.deletion_status;
		})
		.map((row) => {
			const person = people.get(row.user_id)!;
			return {
				id: row.id,
				name: displayName(person),
				email: person.email,
				asked_at: row.created_at
			};
		});
}

async function buildState(
	locals: Locals,
	context: OwnerContext,
	deps: DocumentShareDeps
): Promise<DocumentShareState> {
	const admin = adminClient(deps);
	const [share, members, pages] = await Promise.all([
		findShare(admin, context.document.id),
		memberCount(locals, context.project.id),
		liveNestedPages(
			locals.supabase as unknown as AnyClient,
			context.project.doc_structure,
			context.document.id
		)
	]);
	const [people, requests] = share
		? await Promise.all([
				livePeople(admin, share.id),
				context.canManage ? pendingRequests(admin, share.id) : Promise.resolve([])
			])
		: [[], []];
	const linkAccess: DocumentShareLinkAccess = share?.link_access ?? 'off';
	const showUrl = Boolean(share) && (context.canManage || linkAccess !== 'off');
	return {
		can_manage: context.canManage,
		link_access: linkAccess,
		include_children: share?.include_children ?? true,
		child_count: pages.length,
		url: share && showUrl ? await shareUrl(admin, share, deps) : null,
		people: context.canManage
			? people.map(
					(person): DocumentSharePerson => ({
						id: person.id,
						email: person.email,
						access: person.access,
						invited_at: person.created_at,
						last_opened_at: person.last_opened_at
					})
				)
			: [],
		people_count: people.length,
		requests,
		archived: context.document.archived,
		project: {
			id: context.project.id,
			name: context.project.name,
			member_count: members,
			is_workspace: context.project.kind === 'workspace'
		}
	};
}

export async function getDocumentShare(
	locals: Locals,
	documentId: string | undefined,
	deps: DocumentShareDeps = {}
): Promise<Response> {
	try {
		const context = await ownerContext(locals, documentId);
		if ('error' in context) return context.error;
		return ApiResponse.success(await buildState(locals, context, deps));
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not load sharing for this document.');
	}
}

/** PATCH { link_access?, include_children? } */
export async function updateDocumentShare(
	locals: Locals,
	documentId: string | undefined,
	body: unknown,
	deps: DocumentShareDeps = {}
): Promise<Response> {
	try {
		const input = (body ?? {}) as { link_access?: unknown; include_children?: unknown };
		const linkAccess =
			input.link_access === undefined ? undefined : readLinkAccess(input.link_access);
		if (linkAccess === null) {
			return ApiResponse.badRequest('link_access must be "off", "view" or "comment"');
		}
		if (input.include_children !== undefined && typeof input.include_children !== 'boolean') {
			return ApiResponse.badRequest('include_children must be true or false');
		}
		if (linkAccess === undefined && input.include_children === undefined) {
			return ApiResponse.badRequest('Nothing to change');
		}
		const context = await managerContext(locals, documentId, {
			opensFurther: linkAccess !== undefined && linkAccess !== 'off'
		});
		if ('error' in context) return context.error;

		const admin = adminClient(deps);
		// Closing a document that was never shared needs no row.
		const share =
			linkAccess === 'off' && input.include_children === undefined
				? await findShare(admin, context.document.id)
				: await ensureShare(admin, context.document.id, context.user.id, deps);
		if (share) {
			const patch: Record<string, unknown> = {};
			if (linkAccess !== undefined && share.link_access !== linkAccess) {
				patch.link_access = linkAccess;
			}
			if (
				input.include_children !== undefined &&
				share.include_children !== input.include_children
			) {
				patch.include_children = input.include_children;
			}
			if (Object.keys(patch).length > 0) {
				const { error } = await admin
					.from('onto_document_shares')
					.update(patch)
					.eq('id', share.id);
				if (error) return ApiResponse.databaseError(error);
			}
		}
		return ApiResponse.success(await buildState(locals, context, deps));
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not change sharing.');
	}
}

export async function inviteToDocument(
	locals: Locals,
	documentId: string | undefined,
	body: unknown,
	deps: DocumentShareDeps = {}
): Promise<Response> {
	try {
		const input = (body ?? {}) as { email?: unknown; access?: unknown };
		const email = normalizeShareEmail(input.email);
		if (!email) return ApiResponse.badRequest('Enter an email address, like sam@example.com.');
		const access = input.access === undefined ? 'view' : readShareLevel(input.access);
		if (!access) return ApiResponse.badRequest('access must be "view", "comment" or "edit"');
		const context = await managerContext(locals, documentId, { opensFurther: true });
		if ('error' in context) return context.error;
		if (context.user.email && context.user.email.trim().toLowerCase() === email) {
			return ApiResponse.badRequest('That’s you. You can already open this document.');
		}

		const admin = adminClient(deps);
		const now = clock(deps);

		// Invites go out from a BuildOS address with a user-chosen title, so they are limited
		// per person per day (the same reason project invites are). This is the quick check;
		// sendShareEmail holds the limit when many requests arrive at once.
		const { count: sentToday, error: quotaError } = await admin
			.from('onto_document_share_people')
			.select('id', { count: 'exact', head: true })
			.eq('invited_by', context.user.id)
			.gte('last_emailed_at', new Date(now - DAY_MS).toISOString());
		if (quotaError) return ApiResponse.databaseError(quotaError);
		if ((sentToday ?? 0) >= DOCUMENT_SHARE_INVITES_PER_DAY) {
			return ApiResponse.error(
				`You've invited ${DOCUMENT_SHARE_INVITES_PER_DAY} people in the last day. Try again tomorrow, or turn on "Anyone with the link" and send the link yourself.`,
				HttpStatus.TOO_MANY_REQUESTS,
				'RATE_LIMITED'
			);
		}

		const share = await ensureShare(admin, context.document.id, context.user.id, deps);
		const personId = await addPerson(admin, share.id, email, access, context.user.id);
		if (!personId) return ApiResponse.conflict('That address can already open this document.');

		const skipped = await sendShareEmail(admin, deps, locals, {
			personId,
			email,
			senderUserId: context.user.id,
			parts: buildDocumentShareEmail({
				inviterName: context.user.name || context.user.email || 'Someone',
				documentTitle: context.document.title,
				inviteeEmail: email,
				url: await shareUrl(admin, share, deps),
				access
			}),
			metadata: {
				type: 'document_share_invite',
				document_id: context.document.id,
				share_person_id: personId
			}
		});

		const result: DocumentShareInviteResult = {
			share: await buildState(locals, context, deps),
			email_sent: skipped === null,
			email_skipped: skipped
		};
		return ApiResponse.success(result);
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not invite that person.');
	}
}

/**
 * Puts an address on the invite list, or back on it after a removal. Null when it is already
 * on it. The re-add only matches a removed row, so two windows adding the same person end with
 * one of them told it's already there.
 */
async function addPerson(
	admin: AnyClient,
	shareId: string,
	email: string,
	access: DocumentShareLevel,
	inviterUserId: string
): Promise<string | null> {
	const { data: existing, error: existingError } = await admin
		.from('onto_document_share_people')
		.select('id, removed_at')
		.eq('share_id', shareId)
		.eq('email', email)
		.maybeSingle();
	if (existingError) throw existingError;
	if (existing) {
		if (!existing.removed_at) return null;
		const { count, error } = await admin
			.from('onto_document_share_people')
			.update({ removed_at: null, invited_by: inviterUserId, access }, { count: 'exact' })
			.eq('id', existing.id)
			.not('removed_at', 'is', null);
		if (error) throw error;
		return count ? (existing.id as string) : null;
	}
	const { data, error } = await admin
		.from('onto_document_share_people')
		.insert({ share_id: shareId, email, access, invited_by: inviterUserId })
		.select('id')
		.single();
	if (error?.code === '23505') return null;
	if (error) throw error;
	return data.id as string;
}

/** PATCH { access } for one invited person. */
export async function setPersonAccess(
	locals: Locals,
	documentId: string | undefined,
	personId: string | undefined,
	body: unknown,
	deps: DocumentShareDeps = {}
): Promise<Response> {
	try {
		if (!personId || !isValidUUID(personId)) return ApiResponse.notFound('Person');
		const access = readShareLevel((body as { access?: unknown } | null)?.access);
		if (!access) return ApiResponse.badRequest('access must be "view", "comment" or "edit"');
		const context = await managerContext(locals, documentId, { opensFurther: false });
		if ('error' in context) return context.error;
		const admin = adminClient(deps);
		const share = await findShare(admin, context.document.id);
		if (!share) return ApiResponse.notFound('Person');
		const { count, error } = await admin
			.from('onto_document_share_people')
			.update({ access }, { count: 'exact' })
			.eq('id', personId)
			.eq('share_id', share.id)
			.is('removed_at', null);
		if (error) return ApiResponse.databaseError(error);
		if (!count) return ApiResponse.notFound('Person');
		return ApiResponse.success(await buildState(locals, context, deps));
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not change what they can do.');
	}
}

export async function removeFromDocument(
	locals: Locals,
	documentId: string | undefined,
	personId: string | undefined,
	deps: DocumentShareDeps = {}
): Promise<Response> {
	try {
		if (!personId || !isValidUUID(personId)) return ApiResponse.notFound('Person');
		const context = await managerContext(locals, documentId, { opensFurther: false });
		if ('error' in context) return context.error;

		const admin = adminClient(deps);
		const share = await findShare(admin, context.document.id);
		if (share) {
			// Scoped to this document's share, so an id from another document does nothing.
			const { error } = await admin
				.from('onto_document_share_people')
				.update({ removed_at: new Date(clock(deps)).toISOString() })
				.eq('id', personId)
				.eq('share_id', share.id)
				.is('removed_at', null);
			if (error) return ApiResponse.databaseError(error);
		}
		return ApiResponse.success(await buildState(locals, context, deps));
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not remove that person.');
	}
}

/** Link off, everyone removed, waiting requests declined. The link itself stays the same. */
export async function stopSharingDocument(
	locals: Locals,
	documentId: string | undefined,
	deps: DocumentShareDeps = {}
): Promise<Response> {
	try {
		const context = await managerContext(locals, documentId, { opensFurther: false });
		if ('error' in context) return context.error;
		const admin = adminClient(deps);
		const share = await findShare(admin, context.document.id);
		if (share) {
			const nowIso = new Date(clock(deps)).toISOString();
			const results = await Promise.all([
				admin
					.from('onto_document_shares')
					.update({ link_access: 'off' })
					.eq('id', share.id),
				admin
					.from('onto_document_share_people')
					.update({ removed_at: nowIso })
					.eq('share_id', share.id)
					.is('removed_at', null),
				admin
					.from('onto_document_share_requests')
					.update({ status: 'declined', decided_at: nowIso, decided_by: context.user.id })
					.eq('share_id', share.id)
					.eq('status', 'pending')
			]);
			const failed = results.find((result: { error: unknown }) => result.error);
			if (failed) return ApiResponse.databaseError(failed.error);
		}
		return ApiResponse.success(await buildState(locals, context, deps));
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not stop sharing.');
	}
}

/** POST { decision: 'view' | 'comment' | 'edit' | 'decline' } on a request to open it. */
export async function decideAccessRequest(
	locals: Locals,
	documentId: string | undefined,
	requestId: string | undefined,
	body: unknown,
	deps: DocumentShareDeps = {}
): Promise<Response> {
	try {
		if (!requestId || !isValidUUID(requestId)) return ApiResponse.notFound('Request');
		const decision = (body as { decision?: unknown } | null)?.decision;
		const access = decision === 'decline' ? null : readShareLevel(decision);
		if (decision !== 'decline' && !access) {
			return ApiResponse.badRequest(
				'decision must be "view", "comment", "edit" or "decline"'
			);
		}
		const context = await managerContext(locals, documentId, { opensFurther: access !== null });
		if ('error' in context) return context.error;

		const admin = adminClient(deps);
		const share = await findShare(admin, context.document.id);
		if (!share) return ApiResponse.notFound('Request');
		const { data: request, error: requestError } = await admin
			.from('onto_document_share_requests')
			.select('id, user_id, status')
			.eq('id', requestId)
			.eq('share_id', share.id)
			.maybeSingle();
		if (requestError) return ApiResponse.databaseError(requestError);
		if (!request || request.status !== 'pending') return ApiResponse.notFound('Request');

		const nowIso = new Date(clock(deps)).toISOString();
		const decide = (status: 'approved' | 'declined') =>
			admin
				.from('onto_document_share_requests')
				.update(
					{ status, decided_at: nowIso, decided_by: context.user.id },
					{ count: 'exact' }
				)
				.eq('id', request.id)
				.eq('status', 'pending');

		if (!access) {
			const { error } = await decide('declined');
			if (error) return ApiResponse.databaseError(error);
			return ApiResponse.success(await buildState(locals, context, deps));
		}

		// Let them in by the address they proved is theirs, never the editable profile field.
		const { data: account, error: accountError } = await admin.auth.admin.getUserById(
			request.user_id
		);
		const email = accountError ? null : normalizeShareEmail(account?.user?.email);
		if (!email || !account?.user?.email_confirmed_at) {
			return ApiResponse.error(
				'Their account has no confirmed email yet, so they can’t be let in. Ask them to confirm it and try again.',
				422,
				'EMAIL_UNCONFIRMED'
			);
		}
		const { count: decided, error: decideError } = await decide('approved');
		if (decideError) return ApiResponse.databaseError(decideError);
		if (!decided) return ApiResponse.notFound('Request');

		let personId = await addPerson(admin, share.id, email, access, context.user.id);
		if (!personId) {
			// Already invited: raise them to what the owner picked.
			const { data: existing, error } = await admin
				.from('onto_document_share_people')
				.update({ access })
				.eq('share_id', share.id)
				.eq('email', email)
				.is('removed_at', null)
				.select('id')
				.maybeSingle();
			if (error) return ApiResponse.databaseError(error);
			personId = existing?.id ?? null;
		}

		let skipped: DocumentShareEmailSkip | null = 'send_failed';
		if (personId) {
			skipped = await sendShareEmail(admin, deps, locals, {
				personId,
				email,
				senderUserId: context.user.id,
				parts: buildDocumentShareEmail({
					inviterName: context.user.name || context.user.email || 'Someone',
					documentTitle: context.document.title,
					inviteeEmail: email,
					url: await shareUrl(admin, share, deps),
					access,
					approved: true
				}),
				metadata: {
					type: 'document_share_request_approved',
					document_id: context.document.id,
					share_person_id: personId
				}
			});
		}
		const result: DocumentShareInviteResult = {
			share: await buildState(locals, context, deps),
			email_sent: skipped === null,
			email_skipped: skipped
		};
		return ApiResponse.success(result);
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not answer that request.');
	}
}

// ---------------------------------------------------------------------------
// The reader page
// ---------------------------------------------------------------------------

/** The name on "Shared by …", and the owner's user id. */
async function projectOwner(
	admin: AnyClient,
	ownerActorId: string | null
): Promise<{ name: string | null; userId: string | null }> {
	if (!ownerActorId) return { name: null, userId: null };
	const { data: actor, error: actorError } = await admin
		.from('onto_actors')
		.select('name, user_id')
		.eq('id', ownerActorId)
		.maybeSingle();
	if (actorError) throw actorError;
	if (!actor?.user_id) return { name: actor?.name ?? null, userId: null };
	const { data: owner, error: ownerError } = await admin
		.from('users')
		.select('name')
		.eq('id', actor.user_id)
		.maybeSingle();
	if (ownerError) throw ownerError;
	return { name: owner?.name?.trim() || actor.name || null, userId: actor.user_id };
}

/** Nothing a person shares stays up once they ask for account deletion (unless co-owned). */
async function ownerLeaving(admin: AnyClient, projectId: string): Promise<boolean> {
	const { data, error } = await admin.rpc('document_share_owner_leaving', {
		p_project_id: projectId
	});
	if (error) throw error;
	return data === true;
}

/** The address in the signed session token: whose account this is. */
function sessionEmail(session: unknown): string | null {
	return normalizeShareEmail((session as { user?: { email?: unknown } } | null)?.user?.email);
}

type SharedContext = {
	share: ShareRow;
	token: string;
	document: DocumentRow;
	project: { id: string; doc_structure: unknown };
	owner: { name: string | null; userId: string | null };
	viewer: { id: string; email: string | null } | null;
	decision: ShareAccessDecision;
};

/** Finds the share behind a link and decides what the visitor may do with it. */
async function resolveShare(
	locals: Locals,
	token: string | undefined,
	deps: DocumentShareDeps
): Promise<SharedContext | null> {
	if (!token || !DOCUMENT_SHARE_TOKEN_SHAPE.test(token)) return null;
	const admin = adminClient(deps);

	const { data: shareData, error: shareError } = await admin
		.from('onto_document_shares')
		.select(SHARE_COLUMNS)
		.eq('token_hash', hashDocumentShareToken(token))
		.maybeSingle();
	if (shareError) throw shareError;
	const share = shareData as ShareRow | null;
	if (!share) return null;

	const { data: documentData, error: documentError } = await admin
		.from('onto_documents')
		.select(
			'id, title, content, props, type_key, state_key, archived_at, updated_at, project_id'
		)
		.eq('id', share.document_id)
		.is('deleted_at', null)
		.maybeSingle();
	if (documentError) throw documentError;
	const document = documentData as DocumentRow | null;
	if (!document || !isLive(document) || isTableTypeKey(document.type_key)) return null;

	const { data: project, error: projectError } = await admin
		.from('onto_projects')
		.select('id, created_by, doc_structure')
		.eq('id', document.project_id)
		.is('deleted_at', null)
		.maybeSingle();
	if (projectError) throw projectError;
	if (!project || (await ownerLeaving(admin, project.id))) return null;
	const owner = await projectOwner(admin, project.created_by ?? null);

	const { session, user } = await locals.safeGetSession();
	let isProjectMember = false;
	let inviteLevel: DocumentShareLevel | 'none' = 'none';
	if (user) {
		const client = locals.supabase as unknown as AnyClient;
		const { data: hasAccess, error: accessError } = await client.rpc(
			'current_actor_has_project_member_access',
			{ p_project_id: project.id, p_required_access: 'read' }
		);
		if (accessError) throw accessError;
		isProjectMember = hasAccess === true;
		if (!isProjectMember) {
			// Counts only an invite for the confirmed address on the caller's auth record.
			const { data: level, error: levelError } = await client.rpc(
				'current_user_document_share_access',
				{ p_document_id: document.id }
			);
			if (levelError) throw levelError;
			inviteLevel = readShareLevel(level) ?? 'none';
		}
	}

	return {
		share,
		token,
		document,
		project: { id: project.id, doc_structure: project.doc_structure ?? null },
		owner,
		viewer: user ? { id: user.id, email: sessionEmail(session) } : null,
		decision: decideShareAccess({
			linkAccess: share.link_access,
			signedIn: Boolean(user),
			isProjectMember,
			inviteLevel
		})
	};
}

/** The pages a visitor may open under the shared document (none unless the share includes them). */
async function sharedPages(
	admin: AnyClient,
	context: SharedContext
): Promise<SharedDocumentPage[]> {
	if (!context.share.include_children) return [];
	return liveNestedPages(admin, context.project.doc_structure, context.document.id);
}

function documentText(document: Pick<DocumentRow, 'content' | 'props'>): string {
	if (typeof document.content === 'string') return document.content;
	const markdown = document.props?.body_markdown;
	return typeof markdown === 'string' ? markdown : '';
}

export async function loadSharedDocument(
	locals: Locals,
	token: string | undefined,
	options: { pageId?: string | null } = {},
	deps: DocumentShareDeps = {}
): Promise<SharedDocumentView> {
	const context = await resolveShare(locals, token, deps);
	if (!context) return { status: 'not_found' };
	const { decision } = context;
	const admin = adminClient(deps);

	if (decision.status === 'sign_in') return { status: 'sign_in' };
	if (decision.status === 'no_access') {
		const { data: asked, error } = await admin
			.from('onto_document_share_requests')
			.select('id')
			.eq('share_id', context.share.id)
			.eq('user_id', context.viewer!.id)
			.maybeSingle();
		if (error) throw error;
		return {
			status: 'no_access',
			viewer_email: context.viewer?.email ?? null,
			asked: Boolean(asked)
		};
	}

	if (decision.via === 'invited' && context.viewer?.email) {
		const openedAt = new Date(clock(deps)).toISOString();
		const rows = () =>
			admin
				.from('onto_document_share_people')
				.update({ last_opened_at: openedAt, user_id: context.viewer!.id })
				.eq('share_id', context.share.id)
				.eq('email', context.viewer!.email)
				.is('removed_at', null);
		const [{ error }, { error: firstError }] = await Promise.all([
			rows(),
			admin
				.from('onto_document_share_people')
				.update({ first_opened_at: openedAt })
				.eq('share_id', context.share.id)
				.eq('email', context.viewer.email)
				.is('first_opened_at', null)
		]);
		if (error || firstError) console.error('[Document Share] could not record the open');
	}

	const pages = await sharedPages(admin, context);
	let shown: DocumentRow = context.document;
	let pageId: string | null = null;
	if (options.pageId && options.pageId !== context.document.id) {
		if (!isValidUUID(options.pageId) || !pages.some((page) => page.id === options.pageId)) {
			return { status: 'not_found' };
		}
		const { data, error } = await admin
			.from('onto_documents')
			.select(
				'id, title, content, props, type_key, state_key, archived_at, updated_at, project_id'
			)
			.eq('id', options.pageId)
			.eq('project_id', context.project.id)
			.is('deleted_at', null)
			.maybeSingle();
		if (error) throw error;
		if (!data || !isLive(data) || isTableTypeKey(data.type_key)) return { status: 'not_found' };
		shown = data as DocumentRow;
		pageId = shown.id;
	}

	const onMain = pageId === null;
	const canEdit = onMain && decision.via === 'invited' && decision.level === 'edit';
	return {
		status: 'ok',
		via: decision.via,
		title: shown.title || 'Untitled document',
		content: rewriteAssetLinks(documentText(shown), context.token),
		updated_at: shown.updated_at,
		shared_by: context.owner.name,
		link_access: context.share.link_access,
		app_href:
			decision.via === 'member'
				? `/projects/${context.project.id}/documents/${shown.id}`
				: null,
		viewer_signed_in: Boolean(context.viewer),
		pages:
			pages.length > 0
				? [
						{
							id: context.document.id,
							title: context.document.title || 'Untitled document',
							depth: 0
						},
						...pages
					]
				: [],
		page_id: pageId,
		can_comment:
			onMain && Boolean(context.viewer) && LEVEL_RANK[decision.level] >= LEVEL_RANK.comment,
		can_edit: canEdit,
		comment_needs_sign_in: onMain && decision.commentNeedsSignIn,
		editable_content: canEdit ? documentText(shown) : null
	};
}

/** A picture inside a shared document, for whoever may read that document. */
export async function sharedDocumentAsset(
	locals: Locals,
	token: string | undefined,
	assetId: string | undefined,
	width: number | undefined,
	deps: DocumentShareDeps = {}
): Promise<Response> {
	try {
		if (!assetId || !isValidUUID(assetId)) return ApiResponse.notFound('Picture');
		const context = await resolveShare(locals, token, deps);
		if (!context || context.decision.status !== 'ok') return ApiResponse.notFound('Picture');
		const admin = adminClient(deps);

		// Only pictures the shared text actually shows: a link to one document never opens
		// the rest of the project's files.
		const wanted = assetId.toLowerCase();
		let shown = assetIdsIn(documentText(context.document)).has(wanted);
		if (!shown) {
			const pages = await sharedPages(admin, context);
			if (pages.length > 0) {
				const { data, error } = await admin
					.from('onto_documents')
					.select('content, props')
					.in(
						'id',
						pages.map((page) => page.id)
					)
					.is('deleted_at', null);
				if (error) throw error;
				shown = ((data ?? []) as DocumentRow[]).some((page) =>
					assetIdsIn(documentText(page)).has(wanted)
				);
			}
		}
		if (!shown) return ApiResponse.notFound('Picture');

		const { data: asset, error: assetError } = await admin
			.from('onto_assets')
			.select('id, project_id, storage_bucket, storage_path, deleted_at')
			.eq('id', wanted)
			.maybeSingle();
		if (assetError) throw assetError;
		if (!asset || asset.deleted_at || asset.project_id !== context.project.id) {
			return ApiResponse.notFound('Picture');
		}
		const transform =
			width && width > 0 && width <= 4000 ? { width, resize: 'contain' } : undefined;
		const { data: signed, error: signError } = await admin.storage
			.from(String(asset.storage_bucket))
			.createSignedUrl(String(asset.storage_path), 60 * 30, { transform });
		if (signError || !signed?.signedUrl) {
			return ApiResponse.internalError(signError || new Error('No picture address'));
		}
		return new Response(null, {
			status: 302,
			headers: {
				Location: signed.signedUrl,
				// Never stored by a shared cache: access can be taken away.
				'Cache-Control': 'private, max-age=900',
				'Referrer-Policy': 'no-referrer'
			}
		});
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not load that picture.');
	}
}

/** POST: a signed-in visitor without access asks the owner to let them in. */
export async function requestDocumentAccess(
	locals: Locals,
	token: string | undefined,
	deps: DocumentShareDeps = {}
): Promise<Response> {
	try {
		const { user } = await locals.safeGetSession();
		if (!user) return ApiResponse.unauthorized();
		const context = await resolveShare(locals, token, deps);
		if (!context) return ApiResponse.notFound('Document');
		if (context.decision.status === 'ok')
			return ApiResponse.success({ asked: false, open: true });
		const admin = adminClient(deps);

		const { error } = await admin
			.from('onto_document_share_requests')
			.insert({ share_id: context.share.id, user_id: user.id });
		// Asked before (any answer): nothing new is sent, so one person can't mail the owner twice.
		if (error?.code === '23505') return ApiResponse.success({ asked: true, open: false });
		if (error) return ApiResponse.databaseError(error);

		if (context.owner.userId) {
			try {
				const people = await loadPeople(admin as never, [context.owner.userId, user.id]);
				const ownerAddress = await emailableAddress(
					admin as never,
					people.get(context.owner.userId)
				);
				const requester = people.get(user.id);
				if (ownerAddress && requester) {
					const parts = buildAccessRequestEmail({
						requesterName: displayName(requester),
						requesterEmail: context.viewer?.email ?? null,
						documentTitle: context.document.title,
						url: `${deps.baseUrl ?? appBaseUrl()}/projects?open=document:${context.document.id}`
					});
					const mailer = deps.mailer ?? new EmailService(locals.supabase);
					const sent = await mailer.sendEmail({
						to: ownerAddress,
						subject: parts.subject,
						body: parts.text,
						html: parts.html,
						userId: context.owner.userId,
						createdBy: context.owner.userId,
						metadata: {
							type: 'document_share_access_request',
							document_id: context.document.id
						}
					});
					if (!sent?.success) console.error('[Document Share] request email send failed');
				}
			} catch {
				// The request stands; the owner also sees it in the Share window.
				console.error('[Document Share] could not email the owner about a request');
			}
		}
		return ApiResponse.success({ asked: true, open: false });
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not send your request.');
	}
}

// ---------------------------------------------------------------------------
// Comments and edits from the reader page
// ---------------------------------------------------------------------------

type GuestContext = SharedContext & {
	viewer: { id: string; email: string | null };
	actorId: string;
};

async function guestContext(
	locals: Locals,
	token: string | undefined,
	need: 'comment' | 'edit',
	deps: DocumentShareDeps
): Promise<GuestContext | { error: Response }> {
	const { user } = await locals.safeGetSession();
	if (!user) return { error: ApiResponse.unauthorized('Sign in first') };
	const context = await resolveShare(locals, token, deps);
	if (!context) return { error: ApiResponse.notFound('Document') };
	const { decision } = context;
	if (decision.status !== 'ok') return { error: ApiResponse.notFound('Document') };
	const allowed =
		need === 'comment'
			? LEVEL_RANK[decision.level] >= LEVEL_RANK.comment
			: decision.via === 'invited' && decision.level === 'edit';
	if (!allowed) {
		return {
			error: ApiResponse.forbidden(
				need === 'comment'
					? 'You can read this document but not comment on it.'
					: 'You can’t change this document.'
			)
		};
	}
	const { data: actorId, error } = await (locals.supabase as unknown as AnyClient).rpc(
		'ensure_actor_for_user',
		{ p_user_id: user.id }
	);
	if (error || !actorId) {
		return {
			error: ApiResponse.internalError(
				error ?? new Error('No actor'),
				'Could not find your account'
			)
		};
	}
	return { ...context, viewer: { id: user.id, email: context.viewer?.email ?? null }, actorId };
}

export async function listSharedComments(
	locals: Locals,
	token: string | undefined,
	deps: DocumentShareDeps = {}
): Promise<Response> {
	try {
		const context = await guestContext(locals, token, 'comment', deps);
		if ('error' in context) return context.error;
		const admin = adminClient(deps);
		const { data, error } = await admin
			.from('onto_comments')
			.select('id, parent_id, root_id, body, created_by, created_at')
			.eq('project_id', context.project.id)
			.eq('entity_type', 'document')
			.eq('entity_id', context.document.id)
			.is('deleted_at', null)
			.order('created_at', { ascending: true })
			.limit(200);
		if (error) return ApiResponse.databaseError(error);
		const rows = (data ?? []) as Array<{
			id: string;
			parent_id: string | null;
			root_id: string;
			body: string;
			created_by: string;
			created_at: string;
		}>;
		const actorIds = [...new Set(rows.map((row) => row.created_by))];
		const names = new Map<string, string>();
		if (actorIds.length > 0) {
			const { data: actors, error: actorError } = await admin
				.from('onto_actors')
				.select('id, name')
				.in('id', actorIds);
			if (actorError) return ApiResponse.databaseError(actorError);
			for (const actor of (actors ?? []) as Array<{ id: string; name: string | null }>) {
				names.set(actor.id, actor.name?.trim() || 'Someone');
			}
		}
		const comments: SharedDocumentComment[] = rows.map((row) => ({
			id: row.id,
			parent_id: row.parent_id,
			root_id: row.root_id,
			body: row.body,
			created_at: row.created_at,
			author_name: names.get(row.created_by) ?? 'Someone',
			mine: row.created_by === context.actorId
		}));
		return ApiResponse.success({ comments });
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not load comments.');
	}
}

export async function addSharedComment(
	locals: Locals,
	token: string | undefined,
	body: unknown,
	deps: DocumentShareDeps = {}
): Promise<Response> {
	try {
		const input = (body ?? {}) as { body?: unknown; parent_id?: unknown };
		const text = typeof input.body === 'string' ? input.body.trim() : '';
		if (!text) return ApiResponse.badRequest('Write a comment first.');
		if (text.length > SHARED_COMMENT_MAX_CHARS) {
			return ApiResponse.badRequest('That comment is too long.');
		}
		const parentId =
			input.parent_id === undefined || input.parent_id === null ? null : input.parent_id;
		if (parentId !== null && (typeof parentId !== 'string' || !isValidUUID(parentId))) {
			return ApiResponse.badRequest('Invalid reply');
		}
		const context = await guestContext(locals, token, 'comment', deps);
		if ('error' in context) return context.error;
		const limit = rateLimiter.check(
			`document-share-comment:${context.viewer.id}`,
			COMMENTS_PER_WINDOW
		);
		if (!limit.allowed) {
			return ApiResponse.error(
				'You’ve left a lot of comments in a few minutes. Try again shortly.',
				HttpStatus.TOO_MANY_REQUESTS,
				'RATE_LIMITED'
			);
		}
		const admin = adminClient(deps);

		const id = randomUUID();
		let rootId = id;
		if (parentId) {
			const { data: parent, error } = await admin
				.from('onto_comments')
				.select('id, root_id')
				.eq('id', parentId)
				.eq('project_id', context.project.id)
				.eq('entity_type', 'document')
				.eq('entity_id', context.document.id)
				.is('deleted_at', null)
				.maybeSingle();
			if (error) return ApiResponse.databaseError(error);
			if (!parent) return ApiResponse.badRequest('That comment is gone.');
			rootId = parent.root_id ?? parent.id;
		}
		const { error } = await admin.from('onto_comments').insert({
			id,
			project_id: context.project.id,
			entity_type: 'document',
			entity_id: context.document.id,
			parent_id: parentId,
			root_id: rootId,
			body: text,
			created_by: context.actorId
		});
		if (error) return ApiResponse.databaseError(error);
		return listSharedComments(locals, token, deps);
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not save your comment.');
	}
}

/** A guest takes back one of their own comments. */
export async function deleteSharedComment(
	locals: Locals,
	token: string | undefined,
	commentId: string | undefined,
	deps: DocumentShareDeps = {}
): Promise<Response> {
	try {
		if (!commentId || !isValidUUID(commentId)) return ApiResponse.notFound('Comment');
		const context = await guestContext(locals, token, 'comment', deps);
		if ('error' in context) return context.error;
		const { count, error } = await adminClient(deps)
			.from('onto_comments')
			.update({ deleted_at: new Date(clock(deps)).toISOString() }, { count: 'exact' })
			.eq('id', commentId)
			.eq('entity_type', 'document')
			.eq('entity_id', context.document.id)
			.eq('created_by', context.actorId)
			.is('deleted_at', null);
		if (error) return ApiResponse.databaseError(error);
		if (!count) return ApiResponse.notFound('Comment');
		return listSharedComments(locals, token, deps);
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not delete that comment.');
	}
}

const EDIT_CONFLICT =
	'Someone else changed this document while you were editing. Copy your text, reload, and add it again.';

/** PATCH { content, expected_updated_at }: an invited editor saves the document's text. */
export async function saveSharedDocument(
	locals: Locals,
	token: string | undefined,
	body: unknown,
	deps: DocumentShareDeps = {}
): Promise<Response> {
	try {
		const input = (body ?? {}) as { content?: unknown; expected_updated_at?: unknown };
		if (typeof input.content !== 'string') return ApiResponse.badRequest('content is required');
		if (input.content.length > SHARED_DOCUMENT_MAX_CHARS) {
			return ApiResponse.badRequest('That document is too long to save here.');
		}
		if (typeof input.expected_updated_at !== 'string' || !input.expected_updated_at) {
			return ApiResponse.badRequest('expected_updated_at is required');
		}
		const context = await guestContext(locals, token, 'edit', deps);
		if ('error' in context) return context.error;

		const content = normalizeMarkdownInput(restoreAssetLinks(input.content));
		const result = await writeDocumentHeadAndVersion({
			supabase: adminClient(deps) as never,
			documentId: context.document.id,
			projectId: context.project.id,
			update: {
				content,
				props: { ...(context.document.props ?? {}), body_markdown: content ?? '' }
			} as never,
			expectedUpdatedAt: input.expected_updated_at,
			actorId: context.actorId,
			previousSnapshot: toDocumentSnapshot(context.document as never),
			changeSource: 'shared_link'
		});
		if (result.status === 'conflict') return ApiResponse.conflict(EDIT_CONFLICT);
		if (result.status === 'error') return ApiResponse.databaseError(result.error);
		const saved = documentText(result.document as never);
		return ApiResponse.success({
			updated_at: result.document.updated_at,
			content: rewriteAssetLinks(saved, context.token),
			editable_content: saved,
			warning: result.versionWarning
		});
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not save your changes.');
	}
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

export async function listSharedWithMe(
	locals: Locals,
	deps: DocumentShareDeps = {}
): Promise<SharedWithMeDocument[]> {
	const { user } = await locals.safeGetSession();
	if (!user) return [];
	// Only invitations for the caller's confirmed auth address (the database checks).
	const { data: rows, error } = await (locals.supabase as unknown as AnyClient).rpc(
		'current_user_document_shares'
	);
	if (error) throw error;
	const invites = (rows ?? []) as Array<{
		person_id: string;
		share_id: string;
		access: string;
		invited_at: string;
	}>;
	if (invites.length === 0) return [];
	const admin = adminClient(deps);

	const { data: shareRows, error: sharesError } = await admin
		.from('onto_document_shares')
		.select(SHARE_COLUMNS)
		.in(
			'id',
			invites.map((invite) => invite.share_id)
		);
	if (sharesError) throw sharesError;
	const shares = new Map(((shareRows ?? []) as ShareRow[]).map((share) => [share.id, share]));

	const documentIds = [...shares.values()].map((share) => share.document_id);
	if (documentIds.length === 0) return [];
	const { data: documentRows, error: documentsError } = await admin
		.from('onto_documents')
		.select('id, title, type_key, state_key, archived_at, project_id')
		.in('id', documentIds)
		.is('deleted_at', null);
	if (documentsError) throw documentsError;
	const documents = new Map(
		((documentRows ?? []) as DocumentRow[])
			.filter((document) => isLive(document) && !isTableTypeKey(document.type_key))
			.map((document) => [document.id, document])
	);

	const projectIds = [...new Set([...documents.values()].map((document) => document.project_id))];
	const owners = new Map<string, { name: string | null } | null>();
	if (projectIds.length > 0) {
		const { data: projectRows, error: projectsError } = await admin
			.from('onto_projects')
			.select('id, created_by')
			.in('id', projectIds)
			.is('deleted_at', null);
		if (projectsError) throw projectsError;
		await Promise.all(
			((projectRows ?? []) as Array<{ id: string; created_by: string | null }>).map(
				async (project) => {
					owners.set(
						project.id,
						(await ownerLeaving(admin, project.id))
							? null
							: await projectOwner(admin, project.created_by)
					);
				}
			)
		);
	}

	const result: SharedWithMeDocument[] = [];
	for (const invite of invites) {
		const share = shares.get(invite.share_id);
		const document = share ? documents.get(share.document_id) : undefined;
		const owner = document ? owners.get(document.project_id) : undefined;
		const access = readShareLevel(invite.access);
		if (!share || !document || !owner || !access) continue;
		result.push({
			id: invite.person_id,
			title: document.title || 'Untitled document',
			href: documentSharePath(await liveToken(admin, share, deps)),
			access,
			shared_by: owner.name,
			shared_at: invite.invited_at
		});
	}
	return result;
}

/** Documents the caller shared that are open to someone right now (People tab). */
export async function listSharedByMe(
	locals: Locals,
	deps: DocumentShareDeps = {}
): Promise<SharedByMeDocument[]> {
	const { user } = await locals.safeGetSession();
	if (!user) return [];
	const admin = adminClient(deps);
	const { data: shareRows, error } = await admin
		.from('onto_document_shares')
		.select(SHARE_COLUMNS)
		.eq('created_by', user.id)
		.limit(500);
	if (error) throw error;
	const shares = (shareRows ?? []) as ShareRow[];
	if (shares.length === 0) return [];
	const marks = await documentShareMarks(
		admin,
		shares.map((share) => share.document_id)
	);
	const open = shares.filter((share) => marks[share.document_id]);
	if (open.length === 0) return [];

	// Read through the caller's own session: only documents they can still see.
	const client = locals.supabase as unknown as AnyClient;
	const { data: documentRows, error: documentsError } = await client
		.from('onto_documents')
		.select('id, title, project_id, state_key, archived_at, type_key')
		.in(
			'id',
			open.map((share) => share.document_id)
		)
		.is('deleted_at', null);
	if (documentsError) throw documentsError;
	const documents = (documentRows ?? []) as DocumentRow[];
	const projectIds = [...new Set(documents.map((document) => document.project_id))];
	const { data: projectRows, error: projectsError } =
		projectIds.length > 0
			? await client.from('onto_projects').select('id, name').in('id', projectIds)
			: { data: [], error: null };
	if (projectsError) throw projectsError;
	const projectNames = new Map(
		((projectRows ?? []) as Array<{ id: string; name: string }>).map((project) => [
			project.id,
			project.name
		])
	);

	return documents
		.filter((document) => projectNames.has(document.project_id))
		.map((document) => {
			const mark = marks[document.id]!;
			return {
				document_id: document.id,
				title: document.title || 'Untitled document',
				project_id: document.project_id,
				project_name: projectNames.get(document.project_id)!,
				link_access: mark.link_access,
				people_count: mark.people_count,
				request_count: mark.request_count,
				app_href: `/projects?open=document:${document.id}`
			};
		})
		.sort((a, b) => a.title.localeCompare(b.title));
}

type MarkShare = { id: string; document_id: string; link_access: DocumentShareLinkAccess };

/**
 * For the document list: which of these documents are open to anyone outside the project.
 * Documents that aren't shared are left out. Callers check the viewer may see the documents.
 */
export async function documentShareMarks(
	admin: AnyClient,
	documentIds: string[]
): Promise<Record<string, DocumentShareMark>> {
	const marks: Record<string, DocumentShareMark> = {};
	const ids = [...new Set(documentIds)].filter((id) => isValidUUID(id));
	for (let start = 0; start < ids.length; start += 100) {
		const { data, error } = await admin
			.from('onto_document_shares')
			.select('id, document_id, link_access')
			.in('document_id', ids.slice(start, start + 100));
		if (error) throw error;
		Object.assign(marks, await marksFor(admin, (data ?? []) as MarkShare[]));
	}
	return marks;
}

/** The marks for every shared document in one project (the project's document list). */
export async function projectShareMarks(
	admin: AnyClient,
	projectId: string
): Promise<Record<string, DocumentShareMark>> {
	const { data, error } = await admin
		.from('onto_document_shares')
		.select('id, document_id, link_access, document:onto_documents!inner(project_id)')
		.eq('document.project_id', projectId)
		.limit(1000);
	if (error) throw error;
	return marksFor(admin, (data ?? []) as MarkShare[]);
}

async function marksFor(
	admin: AnyClient,
	shares: MarkShare[]
): Promise<Record<string, DocumentShareMark>> {
	const marks: Record<string, DocumentShareMark> = {};
	for (let start = 0; start < shares.length; start += 100) {
		const chunk = shares.slice(start, start + 100);
		const shareIds = chunk.map((share) => share.id);
		const [{ data: people, error: peopleError }, { data: requests, error: requestsError }] =
			await Promise.all([
				admin
					.from('onto_document_share_people')
					.select('share_id')
					.in('share_id', shareIds)
					.is('removed_at', null),
				admin
					.from('onto_document_share_requests')
					.select('share_id')
					.in('share_id', shareIds)
					.eq('status', 'pending')
			]);
		if (peopleError) throw peopleError;
		if (requestsError) throw requestsError;
		const count = (rows: Array<{ share_id: string }> | null, shareId: string) =>
			(rows ?? []).filter((row) => row.share_id === shareId).length;
		for (const share of chunk) {
			const mark = {
				link_access: share.link_access,
				people_count: count(people, share.id),
				request_count: count(requests, share.id)
			};
			if (mark.link_access !== 'off' || mark.people_count > 0 || mark.request_count > 0) {
				marks[share.document_id] = mark;
			}
		}
	}
	return marks;
}
