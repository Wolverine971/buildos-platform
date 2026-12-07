// apps/web/src/lib/server/document-share.service.ts
//
// Sharing one document (supabase/migrations/20261207180000_document_shares.sql).
//
//   * The Share window (owner): turn "Anyone with the link" on or off, invite a person by
//     email (view only), remove them.
//   * The reader page /d/<token>: decides who may read, then returns the live document.
//   * "Shared with me": the documents open to the signed-in person's address.
//
// The two tables have no client access. Every function here first proves who is asking with
// the caller's own session (project owner for changes, RLS for reading the document), and
// only then touches the tables with the service role.
//
// The database stores sha256(token). The token is derived from the share row's id with a
// server secret (the same scheme as project invite links), so the owner can copy the link
// again at any time and a database read alone can never rebuild a working link.

import { createHash, createHmac, randomUUID } from 'node:crypto';
import { env } from '$env/dynamic/private';
import { isTableTypeKey } from '@buildos/shared-agent-ops/tables';
import { ApiResponse, HttpStatus } from '$lib/utils/api-response';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { EmailService } from '$lib/services/email-service';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { appBaseUrl } from '$lib/server/people/invite-links';
import { button, fallbackLink, heading, paragraph, render } from '$lib/server/people/people-emails';
import type {
	DocumentShareEmailSkip,
	DocumentShareInviteResult,
	DocumentShareLinkAccess,
	DocumentSharePerson,
	DocumentShareState,
	SharedDocumentVia,
	SharedDocumentView,
	SharedWithMeDocument
} from '$lib/types/document-share';

type Locals = App.Locals;
type AnyClient = { from: (table: string) => any; rpc: (fn: string, args?: any) => any };
export type DocumentShareMailer = Pick<EmailService, 'sendEmail'>;
export type VerifiedEmail = { email: string | null; confirmed: boolean };
export type DocumentShareDeps = {
	admin?: AnyClient;
	mailer?: DocumentShareMailer;
	baseUrl?: string;
	now?: () => number;
	/** The address the auth system holds for a person, and whether they proved it is theirs. */
	verifiedEmail?: (userId: string) => Promise<VerifiedEmail>;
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
// Structural check of an address (one @, a dot in the domain, no spaces), not a parser.
const EMAIL_SHAPE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

export function deriveDocumentShareToken(
	shareId: string,
	secret: string | undefined = env.PRIVATE_SUPABASE_SERVICE_KEY
): string {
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

export type ShareAccessInput = {
	linkAccess: DocumentShareLinkAccess;
	signedIn: boolean;
	/** The signed-in person can already open the document's project. */
	isProjectMember: boolean;
	/** Their confirmed email is on the document's invite list. */
	isInvited: boolean;
};

/**
 * Who may read a shared document. People in the project always can; an invited address can
 * once signed in; "Anyone with the link" needs nothing. Everyone else is asked to sign in,
 * or told this address was not invited.
 */
export function decideShareAccess(
	input: ShareAccessInput
): SharedDocumentVia | 'sign_in' | 'no_access' {
	if (input.signedIn && input.isProjectMember) return 'member';
	if (input.signedIn && input.isInvited) return 'invited';
	if (input.linkAccess === 'view') return 'link';
	return input.signedIn ? 'no_access' : 'sign_in';
}

export function buildDocumentShareEmail(input: {
	inviterName: string;
	documentTitle: string;
	inviteeEmail: string;
	url: string;
}): { subject: string; html: string; text: string } {
	const inviter = input.inviterName.trim() || 'Someone';
	const title = input.documentTitle.trim() || 'a document';
	const subject = `${inviter} shared "${title}" with you on BuildOS`;
	const opensFor = `It opens for ${input.inviteeEmail} only. You can read it; you can't change it.`;
	const newHere =
		'No BuildOS account yet? Sign in with Google or make a free account with this address, and the document opens right after.';
	const ignore = `You got this because ${inviter} entered your email address in BuildOS. If you weren't expecting it, you can ignore this email.`;
	const html = render(subject, [
		heading(`${inviter} shared a document with you`),
		paragraph(title, { size: 17 }),
		paragraph(opensFor),
		button('Open the document', input.url),
		paragraph(newHere, { muted: true, size: 13 }),
		fallbackLink(input.url),
		paragraph(ignore, { muted: true, size: 12 })
	]);
	const text = [
		`${inviter} shared "${title}" with you on BuildOS.`,
		opensFor,
		`Open the document: ${input.url}`,
		newHere,
		ignore
	].join('\n\n');
	return { subject, html, text };
}

// ---------------------------------------------------------------------------
// Shared reads
// ---------------------------------------------------------------------------

type ShareRow = { id: string; document_id: string; link_access: DocumentShareLinkAccess };
type PersonRow = {
	id: string;
	share_id: string;
	email: string;
	access: 'view';
	user_id: string | null;
	last_emailed_at: string | null;
	first_opened_at: string | null;
	last_opened_at: string | null;
	removed_at: string | null;
	created_at: string;
	updated_at: string;
};
const SHARE_COLUMNS = 'id, document_id, link_access';
const PERSON_COLUMNS =
	'id, share_id, email, access, user_id, last_emailed_at, first_opened_at, last_opened_at, removed_at, created_at, updated_at';

function adminClient(deps: DocumentShareDeps): AnyClient {
	return deps.admin ?? (createAdminSupabaseClient() as unknown as AnyClient);
}

function shareUrl(share: ShareRow, deps: DocumentShareDeps): string {
	const base = deps.baseUrl ?? appBaseUrl();
	return new URL(documentSharePath(deriveDocumentShareToken(share.id)), base).href;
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
	userId: string
): Promise<ShareRow> {
	const existing = await findShare(admin, documentId);
	if (existing) return existing;
	const id = randomUUID();
	const { data, error } = await admin
		.from('onto_document_shares')
		.insert({
			id,
			document_id: documentId,
			token_hash: hashDocumentShareToken(deriveDocumentShareToken(id)),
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

// ---------------------------------------------------------------------------
// The Share window
// ---------------------------------------------------------------------------

type OwnerContext = {
	user: { id: string; name: string | null; email: string | null };
	document: { id: string; title: string; project_id: string };
	project: { id: string; name: string; kind: string | null };
	canManage: boolean;
};

const SHARE_UNAVAILABLE = 'This kind of document can’t be shared by link yet.';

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
	if (document.state_key === 'archived' || document.archived_at) {
		return {
			error: ApiResponse.error(
				'Restore this document before sharing it.',
				422,
				'DOCUMENT_ARCHIVED'
			)
		};
	}

	const [{ data: project, error: projectError }, { data: isOwner, error: accessError }] =
		await Promise.all([
			supabase
				.from('onto_projects')
				.select('id, name, kind')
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
		document: { id: document.id, title: document.title, project_id: document.project_id },
		project: { id: project.id, name: project.name, kind: project.kind ?? null },
		canManage: isOwner === true
	};
}

async function memberCount(locals: Locals, projectId: string): Promise<number | null> {
	const { count, error } = await (locals.supabase as unknown as AnyClient)
		.from('onto_project_members')
		.select('id', { count: 'exact', head: true })
		.eq('project_id', projectId)
		.is('removed_at', null);
	return error ? null : (count ?? null);
}

async function buildState(
	locals: Locals,
	context: OwnerContext,
	deps: DocumentShareDeps
): Promise<DocumentShareState> {
	const admin = adminClient(deps);
	const [share, members] = await Promise.all([
		findShare(admin, context.document.id),
		memberCount(locals, context.project.id)
	]);
	const people = share ? await livePeople(admin, share.id) : [];
	const linkAccess: DocumentShareLinkAccess = share?.link_access ?? 'off';
	const showUrl = Boolean(share) && (context.canManage || linkAccess === 'view');
	return {
		can_manage: context.canManage,
		link_access: linkAccess,
		url: share && showUrl ? shareUrl(share, deps) : null,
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
		project: {
			id: context.project.id,
			name: context.project.name,
			member_count: members,
			is_workspace: context.project.kind === 'workspace'
		}
	};
}

const OWNER_ONLY = 'Only the project owner can change who this document is shared with.';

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

export async function setDocumentShareLink(
	locals: Locals,
	documentId: string | undefined,
	body: unknown,
	deps: DocumentShareDeps = {}
): Promise<Response> {
	try {
		const linkAccess = (body as { link_access?: unknown } | null)?.link_access;
		if (linkAccess !== 'off' && linkAccess !== 'view') {
			return ApiResponse.badRequest('link_access must be "off" or "view"');
		}
		const context = await ownerContext(locals, documentId);
		if ('error' in context) return context.error;
		if (!context.canManage) return ApiResponse.forbidden(OWNER_ONLY);

		const admin = adminClient(deps);
		// Turning the link off for a document that was never shared needs no row.
		const share =
			linkAccess === 'off'
				? await findShare(admin, context.document.id)
				: await ensureShare(admin, context.document.id, context.user.id);
		if (share && share.link_access !== linkAccess) {
			const { error } = await admin
				.from('onto_document_shares')
				.update({ link_access: linkAccess })
				.eq('id', share.id);
			if (error) return ApiResponse.databaseError(error);
		}
		return ApiResponse.success(await buildState(locals, context, deps));
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not change the link.');
	}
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

export async function inviteToDocument(
	locals: Locals,
	documentId: string | undefined,
	body: unknown,
	deps: DocumentShareDeps = {}
): Promise<Response> {
	try {
		const email = normalizeShareEmail((body as { email?: unknown } | null)?.email);
		if (!email) return ApiResponse.badRequest('Enter an email address, like sam@example.com.');
		const context = await ownerContext(locals, documentId);
		if ('error' in context) return context.error;
		if (!context.canManage) return ApiResponse.forbidden(OWNER_ONLY);
		if (context.user.email && context.user.email.trim().toLowerCase() === email) {
			return ApiResponse.badRequest('That’s you. You can already open this document.');
		}

		const admin = adminClient(deps);
		const now = (deps.now ?? Date.now)();

		// Invites go out from a BuildOS address with a user-chosen title, so they are limited
		// per person per day (the same reason project invites are).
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

		const share = await ensureShare(admin, context.document.id, context.user.id);
		const { data: existing, error: existingError } = await admin
			.from('onto_document_share_people')
			.select(PERSON_COLUMNS)
			.eq('share_id', share.id)
			.eq('email', email)
			.maybeSingle();
		if (existingError) return ApiResponse.databaseError(existingError);
		const previous = existing as PersonRow | null;
		if (previous && !previous.removed_at) {
			return ApiResponse.conflict('That address can already open this document.');
		}

		let personId: string;
		if (previous) {
			const { error } = await admin
				.from('onto_document_share_people')
				.update({ removed_at: null, invited_by: context.user.id })
				.eq('id', previous.id);
			if (error) return ApiResponse.databaseError(error);
			personId = previous.id;
		} else {
			const { data, error } = await admin
				.from('onto_document_share_people')
				.insert({ share_id: share.id, email, invited_by: context.user.id })
				.select('id')
				.single();
			if (error?.code === '23505') {
				return ApiResponse.conflict('That address can already open this document.');
			}
			if (error) return ApiResponse.databaseError(error);
			personId = data.id as string;
		}

		// The person is in. The email is best effort: the owner can always copy the link.
		let skipped: DocumentShareEmailSkip | null = null;
		const lastSent = previous?.last_emailed_at ? Date.parse(previous.last_emailed_at) : NaN;
		if (Number.isFinite(lastSent) && now - lastSent < DOCUMENT_SHARE_RESEND_COOLDOWN_MS) {
			skipped = 'recently_sent';
		} else if (await undeliverable(admin, email)) {
			skipped = 'undeliverable';
		} else {
			const parts = buildDocumentShareEmail({
				inviterName: context.user.name || context.user.email || 'Someone',
				documentTitle: context.document.title,
				inviteeEmail: email,
				url: shareUrl(share, deps)
			});
			const mailer = deps.mailer ?? new EmailService(locals.supabase);
			const result = await mailer.sendEmail({
				to: email,
				subject: parts.subject,
				body: parts.text,
				html: parts.html,
				userId: context.user.id,
				createdBy: context.user.id,
				metadata: {
					type: 'document_share_invite',
					document_id: context.document.id,
					share_person_id: personId
				}
			});
			if (result?.success) {
				const { error } = await admin
					.from('onto_document_share_people')
					.update({ last_emailed_at: new Date(now).toISOString() })
					.eq('id', personId);
				if (error) console.error('[Document Share] could not record the send time');
			} else {
				console.error('[Document Share] invite email send failed');
				skipped = 'send_failed';
			}
		}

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

export async function removeFromDocument(
	locals: Locals,
	documentId: string | undefined,
	personId: string | undefined,
	deps: DocumentShareDeps = {}
): Promise<Response> {
	try {
		if (!personId || !isValidUUID(personId)) return ApiResponse.notFound('Person');
		const context = await ownerContext(locals, documentId);
		if ('error' in context) return context.error;
		if (!context.canManage) return ApiResponse.forbidden(OWNER_ONLY);

		const admin = adminClient(deps);
		const share = await findShare(admin, context.document.id);
		if (share) {
			// Scoped to this document's share, so an id from another document does nothing.
			const { error } = await admin
				.from('onto_document_share_people')
				.update({ removed_at: new Date((deps.now ?? Date.now)()).toISOString() })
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

// ---------------------------------------------------------------------------
// The reader page
// ---------------------------------------------------------------------------

/**
 * The address the auth system holds for this person and whether they confirmed it. An invite
 * is only as private as the proof that the visitor owns the invited address, so this reads
 * the auth record itself: not the editable profile field, and not the session token, which
 * carries the address but not whether it was ever confirmed.
 */
/** The address in the signed session token: whose account this is, not yet proof it's confirmed. */
function sessionEmail(session: unknown): string | null {
	return normalizeShareEmail((session as { user?: { email?: unknown } } | null)?.user?.email);
}

async function ownsEmail(
	admin: AnyClient,
	userId: string,
	email: string,
	deps: DocumentShareDeps
): Promise<boolean> {
	const verified = await verifiedEmail(admin, userId, deps);
	return verified.confirmed && verified.email === email;
}

async function verifiedEmail(
	admin: AnyClient,
	userId: string,
	deps: DocumentShareDeps
): Promise<VerifiedEmail> {
	if (deps.verifiedEmail) return deps.verifiedEmail(userId);
	const auth = (
		admin as unknown as { auth: { admin: { getUserById: (id: string) => Promise<any> } } }
	).auth;
	const { data, error } = await auth.admin.getUserById(userId);
	if (error || !data?.user) return { email: null, confirmed: false };
	const email = typeof data.user.email === 'string' ? data.user.email.trim().toLowerCase() : '';
	return { email: email || null, confirmed: Boolean(data.user.email_confirmed_at) };
}

/** The name on "Shared by …", and whether the owner's account is being deleted. */
async function projectOwner(
	admin: AnyClient,
	ownerActorId: string | null
): Promise<{ name: string | null; leaving: boolean }> {
	if (!ownerActorId) return { name: null, leaving: false };
	const { data: actor, error: actorError } = await admin
		.from('onto_actors')
		.select('name, user_id')
		.eq('id', ownerActorId)
		.maybeSingle();
	if (actorError) throw actorError;
	if (!actor?.user_id) return { name: actor?.name ?? null, leaving: false };
	const { data: owner, error: ownerError } = await admin
		.from('users')
		.select('name, deletion_status, access_restricted')
		.eq('id', actor.user_id)
		.maybeSingle();
	if (ownerError) throw ownerError;
	return {
		name: owner?.name?.trim() || actor.name || null,
		// Nothing a person shares stays up once they ask for their account to be deleted.
		leaving: !owner || Boolean(owner.deletion_status)
	};
}

export async function loadSharedDocument(
	locals: Locals,
	token: string | undefined,
	deps: DocumentShareDeps = {}
): Promise<SharedDocumentView> {
	if (!token || !DOCUMENT_SHARE_TOKEN_SHAPE.test(token)) return { status: 'not_found' };
	const admin = adminClient(deps);

	const { data: shareData, error: shareError } = await admin
		.from('onto_document_shares')
		.select(SHARE_COLUMNS)
		.eq('token_hash', hashDocumentShareToken(token))
		.maybeSingle();
	if (shareError) throw shareError;
	const share = shareData as ShareRow | null;
	if (!share) return { status: 'not_found' };

	const { data: document, error: documentError } = await admin
		.from('onto_documents')
		.select(
			'id, title, content, props, type_key, state_key, archived_at, updated_at, project_id'
		)
		.eq('id', share.document_id)
		.is('deleted_at', null)
		.maybeSingle();
	if (documentError) throw documentError;
	if (
		!document ||
		document.state_key === 'archived' ||
		document.archived_at ||
		isTableTypeKey(document.type_key)
	) {
		return { status: 'not_found' };
	}

	const { data: project, error: projectError } = await admin
		.from('onto_projects')
		.select('id, created_by')
		.eq('id', document.project_id)
		.is('deleted_at', null)
		.maybeSingle();
	if (projectError) throw projectError;
	if (!project) return { status: 'not_found' };
	const owner = await projectOwner(admin, project.created_by ?? null);
	if (owner.leaving) return { status: 'not_found' };

	const { session, user: viewer } = await locals.safeGetSession();
	const viewerEmail = sessionEmail(session);
	let isProjectMember = false;
	let invited: PersonRow | null = null;
	if (viewer) {
		const { data: hasAccess } = await (locals.supabase as unknown as AnyClient).rpc(
			'current_actor_has_project_member_access',
			{ p_project_id: project.id, p_required_access: 'read' }
		);
		isProjectMember = hasAccess === true;
		if (!isProjectMember && viewerEmail) {
			const { data, error } = await admin
				.from('onto_document_share_people')
				.select(PERSON_COLUMNS)
				.eq('share_id', share.id)
				.eq('email', viewerEmail)
				.is('removed_at', null)
				.maybeSingle();
			if (error) throw error;
			// The invite only counts once the auth system says this address is proven theirs.
			if (data && (await ownsEmail(admin, viewer.id, viewerEmail, deps))) {
				invited = data as PersonRow;
			}
		}
	}

	const decision = decideShareAccess({
		linkAccess: share.link_access,
		signedIn: Boolean(viewer),
		isProjectMember,
		isInvited: Boolean(invited)
	});
	if (decision === 'sign_in') return { status: 'sign_in' };
	if (decision === 'no_access') {
		return { status: 'no_access', viewer_email: viewerEmail };
	}

	if (decision === 'invited' && invited && viewer) {
		const openedAt = new Date((deps.now ?? Date.now)()).toISOString();
		const { error } = await admin
			.from('onto_document_share_people')
			.update({
				last_opened_at: openedAt,
				first_opened_at: invited.first_opened_at ?? openedAt,
				user_id: viewer.id
			})
			.eq('id', invited.id);
		if (error) console.error('[Document Share] could not record the open');
	}

	const props = (document.props ?? null) as Record<string, unknown> | null;
	const content =
		typeof document.content === 'string'
			? document.content
			: typeof props?.body_markdown === 'string'
				? props.body_markdown
				: '';
	return {
		status: 'ok',
		via: decision,
		title: document.title || 'Untitled document',
		content,
		updated_at: document.updated_at,
		shared_by: owner.name,
		link_access: share.link_access,
		app_href: decision === 'member' ? `/projects/${project.id}/documents/${document.id}` : null,
		viewer_signed_in: Boolean(viewer)
	};
}

// ---------------------------------------------------------------------------
// Shared with me
// ---------------------------------------------------------------------------

const SHARED_WITH_ME_LIMIT = 50;

export async function listSharedWithMe(
	locals: Locals,
	deps: DocumentShareDeps = {}
): Promise<SharedWithMeDocument[]> {
	const { session, user } = await locals.safeGetSession();
	const email = sessionEmail(session);
	if (!user || !email) return [];
	const admin = adminClient(deps);

	const { data: rows, error } = await admin
		.from('onto_document_share_people')
		.select('id, share_id, created_at')
		.eq('email', email)
		.is('removed_at', null)
		.order('created_at', { ascending: false })
		.limit(SHARED_WITH_ME_LIMIT);
	if (error) throw error;
	const people = (rows ?? []) as Array<{ id: string; share_id: string; created_at: string }>;
	// Nearly everyone has nothing shared with them: only then is the auth record read.
	if (people.length === 0 || !(await ownsEmail(admin, user.id, email, deps))) return [];

	const { data: shareRows, error: sharesError } = await admin
		.from('onto_document_shares')
		.select(SHARE_COLUMNS)
		.in(
			'id',
			people.map((person) => person.share_id)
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
	type DocumentRow = {
		id: string;
		title: string;
		type_key: string;
		state_key: string;
		archived_at: string | null;
		project_id: string;
	};
	const documents = new Map(
		((documentRows ?? []) as DocumentRow[])
			.filter(
				(document) =>
					document.state_key !== 'archived' &&
					!document.archived_at &&
					!isTableTypeKey(document.type_key)
			)
			.map((document) => [document.id, document])
	);

	const projectIds = [...new Set([...documents.values()].map((document) => document.project_id))];
	const owners = new Map<string, { name: string | null; leaving: boolean }>();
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
					owners.set(project.id, await projectOwner(admin, project.created_by));
				}
			)
		);
	}

	const result: SharedWithMeDocument[] = [];
	for (const person of people) {
		const share = shares.get(person.share_id);
		const document = share ? documents.get(share.document_id) : undefined;
		const owner = document ? owners.get(document.project_id) : undefined;
		if (!share || !document || !owner || owner.leaving) continue;
		result.push({
			id: person.id,
			title: document.title || 'Untitled document',
			href: documentSharePath(deriveDocumentShareToken(share.id)),
			shared_by: owner.name,
			shared_at: person.created_at
		});
	}
	return result;
}
