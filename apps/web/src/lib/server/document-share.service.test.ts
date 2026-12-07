// apps/web/src/lib/server/document-share.service.test.ts
//
// Sharing one document: who can change sharing, who can read a shared link, and what the
// invite email does. Runs on an in-memory stand-in for the database; no email is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', () => ({ env: { PRIVATE_SUPABASE_SERVICE_KEY: 'test-secret' } }));
vi.mock('$env/static/public', () => ({ PUBLIC_APP_URL: 'https://build-os.com' }));
vi.mock('$app/environment', () => ({ dev: false, browser: false }));
vi.mock('$lib/supabase/admin', () => ({
	createAdminSupabaseClient: () => {
		throw new Error('tests pass their own admin client');
	}
}));
// Web tests can reach the real mail account: nothing here may build the real sender.
vi.mock('$lib/services/email-service', () => ({
	EmailService: class {
		constructor() {
			throw new Error('tests pass their own mailer');
		}
	}
}));

import {
	DOCUMENT_SHARE_INVITES_PER_DAY,
	DOCUMENT_SHARE_TOKEN_SHAPE,
	decideShareAccess,
	deriveDocumentShareToken,
	getDocumentShare,
	hashDocumentShareToken,
	inviteToDocument,
	listSharedWithMe,
	loadSharedDocument,
	normalizeShareEmail,
	removeFromDocument,
	setDocumentShareLink,
	type DocumentShareDeps
} from './document-share.service';
import type { DocumentShareInviteResult, DocumentShareState } from '$lib/types/document-share';

// ---------------------------------------------------------------------------
// A small in-memory database with the query shapes the service uses
// ---------------------------------------------------------------------------
type Row = Record<string, any>;
type Tables = Record<string, Row[]>;

class Query {
	private filters: Array<(row: Row) => boolean> = [];
	private action: 'select' | 'insert' | 'update' = 'select';
	private payload: Row | null = null;
	private head = false;
	private wantCount = false;
	private max: number | null = null;
	private sort: { column: string; ascending: boolean } | null = null;

	constructor(
		private tables: Tables,
		private table: string,
		private visible: (table: string, row: Row) => boolean
	) {}

	select(_columns?: string, options?: { count?: string; head?: boolean }) {
		if (options?.count) this.wantCount = true;
		if (options?.head) this.head = true;
		return this;
	}
	insert(row: Row) {
		this.action = 'insert';
		this.payload = row;
		return this;
	}
	update(patch: Row) {
		this.action = 'update';
		this.payload = patch;
		return this;
	}
	eq(column: string, value: unknown) {
		this.filters.push((row) => row[column] === value);
		return this;
	}
	is(column: string, value: null) {
		this.filters.push((row) => (row[column] ?? null) === value);
		return this;
	}
	in(column: string, values: unknown[]) {
		this.filters.push((row) => values.includes(row[column]));
		return this;
	}
	gte(column: string, value: string) {
		this.filters.push((row) => typeof row[column] === 'string' && row[column] >= value);
		return this;
	}
	order(column: string, options?: { ascending?: boolean }) {
		this.sort = { column, ascending: options?.ascending !== false };
		return this;
	}
	limit(count: number) {
		this.max = count;
		return this;
	}
	maybeSingle() {
		return this.run().then((result) => ({ ...result, data: result.data?.[0] ?? null }));
	}
	single() {
		return this.maybeSingle();
	}
	then<T>(resolve: (value: { data: any; error: any; count?: number }) => T) {
		return this.run().then(resolve);
	}

	private async run(): Promise<{ data: any; error: any; count?: number }> {
		const rows = (this.tables[this.table] ??= []);
		if (this.action === 'insert') {
			const row: Row = {
				id: `${this.table}-${rows.length + 1}`.padEnd(8, '0'),
				created_at: new Date(clock.now).toISOString(),
				updated_at: new Date(clock.now).toISOString(),
				...this.payload
			};
			const clash =
				(this.table === 'onto_document_shares' &&
					rows.some((other) => other.document_id === row.document_id)) ||
				(this.table === 'onto_document_share_people' &&
					rows.some(
						(other) => other.share_id === row.share_id && other.email === row.email
					));
			if (clash) return { data: null, error: { code: '23505', message: 'duplicate' } };
			if (this.table === 'onto_document_shares') row.link_access ??= 'off';
			if (this.table === 'onto_document_share_people') {
				row.access ??= 'view';
				row.removed_at ??= null;
				row.last_emailed_at ??= null;
				row.first_opened_at ??= null;
				row.last_opened_at ??= null;
				row.user_id ??= null;
			}
			rows.push(row);
			return { data: [row], error: null };
		}
		let matched = rows.filter(
			(row) => this.visible(this.table, row) && this.filters.every((test) => test(row))
		);
		if (this.action === 'update') {
			for (const row of matched) Object.assign(row, this.payload);
			return { data: matched, error: null };
		}
		if (this.sort) {
			const { column, ascending } = this.sort;
			matched = [...matched].sort(
				(a, b) => String(a[column]).localeCompare(String(b[column])) * (ascending ? 1 : -1)
			);
		}
		const count = matched.length;
		if (this.max !== null) matched = matched.slice(0, this.max);
		return {
			data: this.head ? null : matched,
			error: null,
			...(this.wantCount ? { count } : {})
		};
	}
}

const clock = { now: Date.parse('2026-12-07T12:00:00Z') };

const OWNER = { id: 'user-owner', name: 'Alex Chen', email: 'alex@example.com' };
const TEAMMATE = { id: 'user-teammate', name: 'Tess', email: 'tess@example.com' };
const GUEST = { id: 'user-guest', name: 'Maya', email: 'maya@example.com' };
const STRANGER = { id: 'user-stranger', name: 'Sam', email: 'sam@example.com' };
const DOC = '11111111-1111-4111-8111-111111111111';
const PROJECT = '22222222-2222-4222-8222-222222222222';
const PERSON_ID_SHAPE = '33333333-3333-4333-8333-333333333333';

let tables: Tables;
let sent: Array<{ to: string; subject: string; body: string }>;
let confirmed: Set<string>;

function seed(): Tables {
	return {
		onto_documents: [
			{
				id: DOC,
				title: 'Onboarding playbook',
				content: '# Week one\n\nKickoff call.',
				props: {},
				type_key: 'document.default',
				state_key: 'draft',
				archived_at: null,
				deleted_at: null,
				updated_at: '2026-12-05T10:00:00Z',
				project_id: PROJECT
			}
		],
		onto_projects: [
			{
				id: PROJECT,
				name: 'Client launch',
				kind: 'project',
				created_by: 'actor-owner',
				deleted_at: null
			}
		],
		onto_project_members: [
			{ id: 'm1', project_id: PROJECT, actor_id: 'actor-owner', removed_at: null },
			{ id: 'm2', project_id: PROJECT, actor_id: 'actor-teammate', removed_at: null }
		],
		onto_actors: [{ id: 'actor-owner', name: 'Alex Chen', user_id: OWNER.id }],
		users: [
			{ id: OWNER.id, name: 'Alex Chen', deletion_status: null, access_restricted: false }
		],
		email_suppressions: [],
		onto_document_shares: [],
		onto_document_share_people: []
	};
}

const everything = () => true;
const admin = () => ({
	from: (table: string) => new Query(tables, table, everything),
	rpc: async () => ({ data: null, error: null })
});

type Person = { id: string; name: string; email: string } | null;
/** The request as one person makes it: their session, and only the rows they may see. */
function localsFor(person: Person): App.Locals {
	const role =
		person?.id === OWNER.id ? 'owner' : person?.id === TEAMMATE.id ? 'member' : 'outsider';
	const projectTables = new Set(['onto_documents', 'onto_projects', 'onto_project_members']);
	return {
		safeGetSession: async () =>
			person
				? { session: { user: { id: person.id, email: person.email } }, user: person }
				: { session: null, user: null },
		supabase: {
			from: (table: string) =>
				new Query(tables, table, (name) => !projectTables.has(name) || role !== 'outsider'),
			rpc: async (_fn: string, args: { p_required_access: string }) => ({
				data: role === 'owner' || (role === 'member' && args.p_required_access === 'read'),
				error: null
			})
		}
	} as unknown as App.Locals;
}

function deps(): DocumentShareDeps {
	return {
		admin: admin(),
		baseUrl: 'https://build-os.com',
		now: () => clock.now,
		mailer: {
			sendEmail: async (data: any) => {
				sent.push({ to: data.to, subject: data.subject, body: data.body });
				return { success: true };
			}
		},
		verifiedEmail: async (userId: string) => {
			const person = [OWNER, TEAMMATE, GUEST, STRANGER].find((p) => p.id === userId);
			return { email: person?.email ?? null, confirmed: confirmed.has(userId) };
		}
	};
}

async function body<T>(response: Response): Promise<{ status: number; data: T; error?: string }> {
	const payload = await response.json();
	return { status: response.status, data: payload.data as T, error: payload.error };
}

const tokenFor = () => deriveDocumentShareToken(tables.onto_document_shares[0]!.id);

beforeEach(() => {
	tables = seed();
	sent = [];
	confirmed = new Set([OWNER.id, TEAMMATE.id, GUEST.id, STRANGER.id]);
	clock.now = Date.parse('2026-12-07T12:00:00Z');
});

// ---------------------------------------------------------------------------

describe('share rules', () => {
	it('lets project people and invited people in, and asks everyone else to sign in', () => {
		const base = { linkAccess: 'off' as const, isProjectMember: false, isInvited: false };
		expect(decideShareAccess({ ...base, signedIn: false })).toBe('sign_in');
		expect(decideShareAccess({ ...base, signedIn: true })).toBe('no_access');
		expect(decideShareAccess({ ...base, signedIn: true, isInvited: true })).toBe('invited');
		expect(decideShareAccess({ ...base, signedIn: true, isProjectMember: true })).toBe(
			'member'
		);
		expect(decideShareAccess({ ...base, linkAccess: 'view', signedIn: false })).toBe('link');
		// An invite never counts for someone who is not signed in.
		expect(decideShareAccess({ ...base, signedIn: false, isInvited: true })).toBe('sign_in');
	});

	it('cleans up an email address and refuses things that are not one', () => {
		expect(normalizeShareEmail('  Maya@Example.com ')).toBe('maya@example.com');
		for (const bad of ['', 'maya', 'maya@', '@example.com', 'maya @example.com', 42, null]) {
			expect(normalizeShareEmail(bad)).toBeNull();
		}
	});

	it('makes a link token that matches the hash the database stores', () => {
		const token = deriveDocumentShareToken('share-1', 'secret-a');
		expect(token).toMatch(DOCUMENT_SHARE_TOKEN_SHAPE);
		expect(deriveDocumentShareToken('share-1', 'secret-b')).not.toBe(token);
		expect(hashDocumentShareToken(token)).toMatch(/^[0-9a-f]{64}$/);
		expect(() => deriveDocumentShareToken('share-1', '')).toThrow();
	});
});

describe('the Share window', () => {
	it('only the project owner changes sharing', async () => {
		const asTeammate = await setDocumentShareLink(
			localsFor(TEAMMATE),
			DOC,
			{ link_access: 'view' },
			deps()
		);
		expect(asTeammate.status).toBe(403);
		const invite = await inviteToDocument(
			localsFor(TEAMMATE),
			DOC,
			{ email: GUEST.email },
			deps()
		);
		expect(invite.status).toBe(403);
		expect(tables.onto_document_shares).toHaveLength(0);
		expect(sent).toHaveLength(0);
	});

	it('hides the document from someone outside the project', async () => {
		for (const response of [
			await getDocumentShare(localsFor(STRANGER), DOC, deps()),
			await setDocumentShareLink(localsFor(STRANGER), DOC, { link_access: 'view' }, deps()),
			await inviteToDocument(localsFor(STRANGER), DOC, { email: 'x@example.com' }, deps())
		]) {
			expect(response.status).toBe(404);
		}
		expect((await getDocumentShare(localsFor(null), DOC, deps())).status).toBe(401);
	});

	it('starts with nothing shared and no link', async () => {
		const { data } = await body<DocumentShareState>(
			await getDocumentShare(localsFor(OWNER), DOC, deps())
		);
		expect(data).toMatchObject({
			can_manage: true,
			link_access: 'off',
			url: null,
			people: [],
			project: { name: 'Client launch', member_count: 2, is_workspace: false }
		});
	});

	it('turns the link on and off, keeping the same address', async () => {
		const on = await body<DocumentShareState>(
			await setDocumentShareLink(localsFor(OWNER), DOC, { link_access: 'view' }, deps())
		);
		expect(on.data.link_access).toBe('view');
		expect(on.data.url).toBe(`https://build-os.com/d/${tokenFor()}`);
		const off = await body<DocumentShareState>(
			await setDocumentShareLink(localsFor(OWNER), DOC, { link_access: 'off' }, deps())
		);
		expect(off.data.link_access).toBe('off');
		expect(off.data.url).toBe(on.data.url);
		expect(
			(await setDocumentShareLink(localsFor(OWNER), DOC, { link_access: 'edit' }, deps()))
				.status
		).toBe(400);
	});

	it('invites a person: adds them and emails the link to that address', async () => {
		const { data } = await body<DocumentShareInviteResult>(
			await inviteToDocument(localsFor(OWNER), DOC, { email: ' Maya@Example.com ' }, deps())
		);
		expect(data.email_sent).toBe(true);
		expect(data.share.people).toHaveLength(1);
		expect(data.share.people[0]).toMatchObject({ email: 'maya@example.com', access: 'view' });
		expect(sent).toHaveLength(1);
		expect(sent[0]!.to).toBe('maya@example.com');
		expect(sent[0]!.subject).toBe('Alex Chen shared "Onboarding playbook" with you on BuildOS');
		expect(sent[0]!.body).toContain(`https://build-os.com/d/${tokenFor()}`);
	});

	it('refuses a second invite for the same address, yourself, and a bad address', async () => {
		await inviteToDocument(localsFor(OWNER), DOC, { email: GUEST.email }, deps());
		expect(
			(await inviteToDocument(localsFor(OWNER), DOC, { email: GUEST.email }, deps())).status
		).toBe(409);
		expect(
			(await inviteToDocument(localsFor(OWNER), DOC, { email: OWNER.email }, deps())).status
		).toBe(400);
		expect(
			(await inviteToDocument(localsFor(OWNER), DOC, { email: 'not-an-email' }, deps()))
				.status
		).toBe(400);
		expect(sent).toHaveLength(1);
	});

	it('removing then adding the same person within a day does not email them again', async () => {
		const first = await body<DocumentShareInviteResult>(
			await inviteToDocument(localsFor(OWNER), DOC, { email: GUEST.email }, deps())
		);
		const personId = first.data.share.people[0]!.id;
		tables.onto_document_share_people[0]!.id = PERSON_ID_SHAPE;
		const removed = await body<DocumentShareState>(
			await removeFromDocument(localsFor(OWNER), DOC, PERSON_ID_SHAPE, deps())
		);
		expect(personId).toBeTruthy();
		expect(removed.data.people).toHaveLength(0);

		clock.now += 60 * 60 * 1000;
		const again = await body<DocumentShareInviteResult>(
			await inviteToDocument(localsFor(OWNER), DOC, { email: GUEST.email }, deps())
		);
		expect(again.data.share.people).toHaveLength(1);
		expect(again.data.email_sent).toBe(false);
		expect(again.data.email_skipped).toBe('recently_sent');
		expect(sent).toHaveLength(1);
	});

	it('adds the person but skips the email when their address bounces', async () => {
		tables.email_suppressions!.push({ email: GUEST.email, reason: 'hard_bounce' });
		const { data } = await body<DocumentShareInviteResult>(
			await inviteToDocument(localsFor(OWNER), DOC, { email: GUEST.email }, deps())
		);
		expect(data.share.people).toHaveLength(1);
		expect(data.email_skipped).toBe('undeliverable');
		expect(sent).toHaveLength(0);
	});

	it('stops at the daily invite limit', async () => {
		for (let i = 0; i < DOCUMENT_SHARE_INVITES_PER_DAY; i++) {
			const response = await inviteToDocument(
				localsFor(OWNER),
				DOC,
				{ email: `person${i}@example.com` },
				deps()
			);
			expect(response.status).toBe(200);
		}
		const over = await inviteToDocument(
			localsFor(OWNER),
			DOC,
			{ email: 'one.more@example.com' },
			deps()
		);
		expect(over.status).toBe(429);
		expect(sent).toHaveLength(DOCUMENT_SHARE_INVITES_PER_DAY);
	});

	it('shows a teammate the link state but never the invited emails', async () => {
		await inviteToDocument(localsFor(OWNER), DOC, { email: GUEST.email }, deps());
		const linkOff = await body<DocumentShareState>(
			await getDocumentShare(localsFor(TEAMMATE), DOC, deps())
		);
		expect(linkOff.data).toMatchObject({
			can_manage: false,
			people: [],
			people_count: 1,
			url: null
		});
		await setDocumentShareLink(localsFor(OWNER), DOC, { link_access: 'view' }, deps());
		const linkOn = await body<DocumentShareState>(
			await getDocumentShare(localsFor(TEAMMATE), DOC, deps())
		);
		expect(linkOn.data.url).toContain('/d/');
		expect(JSON.stringify(linkOn.data)).not.toContain(GUEST.email);
	});
});

describe('opening a shared link', () => {
	beforeEach(async () => {
		await inviteToDocument(localsFor(OWNER), DOC, { email: GUEST.email }, deps());
	});

	it('is not found for a wrong or malformed link', async () => {
		expect(await loadSharedDocument(localsFor(null), 'nope', deps())).toEqual({
			status: 'not_found'
		});
		expect(await loadSharedDocument(localsFor(null), 'A'.repeat(32), deps())).toEqual({
			status: 'not_found'
		});
	});

	it('asks a signed-out visitor to sign in and shows nothing about the document', async () => {
		const view = await loadSharedDocument(localsFor(null), tokenFor(), deps());
		expect(view).toEqual({ status: 'sign_in' });
	});

	it('opens for the invited address and records that they opened it', async () => {
		const view = await loadSharedDocument(localsFor(GUEST), tokenFor(), deps());
		expect(view).toMatchObject({
			status: 'ok',
			via: 'invited',
			title: 'Onboarding playbook',
			content: '# Week one\n\nKickoff call.',
			shared_by: 'Alex Chen',
			app_href: null
		});
		const row = tables.onto_document_share_people[0]!;
		expect(row.user_id).toBe(GUEST.id);
		expect(row.last_opened_at).toBeTruthy();
	});

	it('stays closed for another address, and for the invited address until it is confirmed', async () => {
		expect(await loadSharedDocument(localsFor(STRANGER), tokenFor(), deps())).toEqual({
			status: 'no_access',
			viewer_email: STRANGER.email
		});
		confirmed.delete(GUEST.id);
		expect(await loadSharedDocument(localsFor(GUEST), tokenFor(), deps())).toMatchObject({
			status: 'no_access'
		});
	});

	it('closes again once the person is removed', async () => {
		tables.onto_document_share_people[0]!.id = PERSON_ID_SHAPE;
		await removeFromDocument(localsFor(OWNER), DOC, PERSON_ID_SHAPE, deps());
		expect(await loadSharedDocument(localsFor(GUEST), tokenFor(), deps())).toMatchObject({
			status: 'no_access'
		});
	});

	it('opens for anyone once the link is on, and closes when it is turned off', async () => {
		await setDocumentShareLink(localsFor(OWNER), DOC, { link_access: 'view' }, deps());
		expect(await loadSharedDocument(localsFor(null), tokenFor(), deps())).toMatchObject({
			status: 'ok',
			via: 'link',
			viewer_signed_in: false
		});
		expect(await loadSharedDocument(localsFor(STRANGER), tokenFor(), deps())).toMatchObject({
			status: 'ok',
			via: 'link'
		});
		await setDocumentShareLink(localsFor(OWNER), DOC, { link_access: 'off' }, deps());
		expect(await loadSharedDocument(localsFor(null), tokenFor(), deps())).toEqual({
			status: 'sign_in'
		});
	});

	it('gives people in the project a way back into the app', async () => {
		const view = await loadSharedDocument(localsFor(TEAMMATE), tokenFor(), deps());
		expect(view).toMatchObject({
			status: 'ok',
			via: 'member',
			app_href: `/projects/${PROJECT}/documents/${DOC}`
		});
	});

	it('is gone when the document is archived or deleted, or its owner is deleting their account', async () => {
		await setDocumentShareLink(localsFor(OWNER), DOC, { link_access: 'view' }, deps());
		const token = tokenFor();
		tables.onto_documents[0]!.state_key = 'archived';
		expect(await loadSharedDocument(localsFor(null), token, deps())).toEqual({
			status: 'not_found'
		});
		tables.onto_documents[0]!.state_key = 'draft';
		tables.onto_documents[0]!.deleted_at = '2026-12-07T00:00:00Z';
		expect(await loadSharedDocument(localsFor(null), token, deps())).toEqual({
			status: 'not_found'
		});
		tables.onto_documents[0]!.deleted_at = null;
		tables.users[0]!.deletion_status = 'pending';
		expect(await loadSharedDocument(localsFor(GUEST), token, deps())).toEqual({
			status: 'not_found'
		});
	});
});

describe('Shared with me', () => {
	it('lists documents shared with my confirmed address, and nothing for anyone else', async () => {
		await inviteToDocument(localsFor(OWNER), DOC, { email: GUEST.email }, deps());
		expect(await listSharedWithMe(localsFor(GUEST), deps())).toEqual([
			expect.objectContaining({
				title: 'Onboarding playbook',
				href: `/d/${tokenFor()}`,
				shared_by: 'Alex Chen'
			})
		]);
		expect(await listSharedWithMe(localsFor(STRANGER), deps())).toEqual([]);
		expect(await listSharedWithMe(localsFor(null), deps())).toEqual([]);
		confirmed.delete(GUEST.id);
		expect(await listSharedWithMe(localsFor(GUEST), deps())).toEqual([]);
	});

	it('drops a document once I am removed or it is archived', async () => {
		await inviteToDocument(localsFor(OWNER), DOC, { email: GUEST.email }, deps());
		tables.onto_documents[0]!.state_key = 'archived';
		expect(await listSharedWithMe(localsFor(GUEST), deps())).toEqual([]);
		tables.onto_documents[0]!.state_key = 'draft';
		tables.onto_document_share_people[0]!.removed_at = '2026-12-07T00:00:00Z';
		expect(await listSharedWithMe(localsFor(GUEST), deps())).toEqual([]);
	});
});
