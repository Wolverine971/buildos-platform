// apps/web/src/lib/server/document-share.service.test.ts
//
// Sharing one document: who can change sharing, who can read, comment on, and edit a shared
// link, asking for access, nested pages, pictures, and the invite email limits. Runs on an
// in-memory stand-in for the database; no email is sent.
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
// The real write also records a version; here it is the compare-and-swap head write alone.
vi.mock('$lib/services/ontology/versioning.service', () => ({
	toDocumentSnapshot: (row: unknown) => row
}));
vi.mock('$lib/services/ontology/document-write.service', () => ({
	writeDocumentHeadAndVersion: async (params: any) => {
		const { data } = await params.supabase
			.from('onto_documents')
			.update({ ...params.update, updated_at: new Date(clock.now).toISOString() })
			.eq('id', params.documentId)
			.eq('updated_at', params.expectedUpdatedAt);
		if (!data?.length) return { status: 'conflict' };
		writes.push({ actorId: params.actorId, changeSource: params.changeSource });
		return { status: 'updated', document: data[0], versionWarning: null, versionError: null };
	}
}));

import {
	DOCUMENT_SHARE_INVITES_PER_DAY,
	DOCUMENT_SHARE_TOKEN_SHAPE,
	addSharedComment,
	assetIdsIn,
	decideAccessRequest,
	decideShareAccess,
	deleteSharedComment,
	deriveDocumentShareToken,
	getDocumentShare,
	hashDocumentShareToken,
	inviteToDocument,
	listSharedByMe,
	listSharedComments,
	listSharedWithMe,
	loadSharedDocument,
	nestedPages,
	normalizeShareEmail,
	removeFromDocument,
	requestDocumentAccess,
	restoreAssetLinks,
	rewriteAssetLinks,
	saveSharedDocument,
	setPersonAccess,
	sharedDocumentAsset,
	stopSharingDocument,
	updateDocumentShare,
	type DocumentShareDeps
} from './document-share.service';
import type { DocumentShareInviteResult, DocumentShareState } from '$lib/types/document-share';

// ---------------------------------------------------------------------------
// A small in-memory database with the query shapes the service uses
// ---------------------------------------------------------------------------
type Row = Record<string, any>;
type Tables = Record<string, Row[]>;

const UNIQUE: Record<string, string[][]> = {
	onto_document_shares: [['document_id'], ['token_hash']],
	onto_document_share_people: [['share_id', 'email']],
	onto_document_share_requests: [['share_id', 'user_id']]
};
const DEFAULTS: Record<string, Row> = {
	onto_document_shares: { link_access: 'off', include_children: true },
	onto_document_share_people: {
		access: 'view',
		removed_at: null,
		last_emailed_at: null,
		first_opened_at: null,
		last_opened_at: null,
		user_id: null
	},
	onto_document_share_requests: { status: 'pending', decided_at: null },
	onto_comments: { deleted_at: null, parent_id: null }
};

/** Lets other queued queries run between steps, like separate requests to a real database. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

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
	update(patch: Row, options?: { count?: string }) {
		this.action = 'update';
		this.payload = patch;
		if (options?.count) this.wantCount = true;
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
	not(column: string, _op: 'is', value: null) {
		this.filters.push((row) => (row[column] ?? null) !== value);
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
	lt(column: string, value: string) {
		this.filters.push((row) => typeof row[column] === 'string' && row[column] < value);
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
		await tick();
		const rows = (this.tables[this.table] ??= []);
		if (this.action === 'insert') {
			const row: Row = {
				id: `${this.table}-${rows.length + 1}`,
				created_at: new Date(clock.now).toISOString(),
				updated_at: new Date(clock.now).toISOString(),
				...DEFAULTS[this.table],
				...this.payload
			};
			const clash = (UNIQUE[this.table] ?? []).some((columns) =>
				rows.some((other) => columns.every((column) => other[column] === row[column]))
			);
			if (clash) return { data: null, error: { code: '23505', message: 'duplicate' } };
			rows.push(row);
			return { data: [row], error: null };
		}
		let matched = rows.filter(
			(row) => this.visible(this.table, row) && this.filters.every((test) => test(row))
		);
		if (this.action === 'update') {
			for (const row of matched) Object.assign(row, this.payload);
			return {
				data: matched,
				error: null,
				...(this.wantCount ? { count: matched.length } : {})
			};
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

type Person = { id: string; name: string; email: string; actor: string };
const OWNER: Person = {
	id: 'user-owner',
	name: 'Alex Chen',
	email: 'alex@example.com',
	actor: 'actor-owner'
};
const TEAMMATE: Person = {
	id: 'user-teammate',
	name: 'Tess',
	email: 'tess@example.com',
	actor: 'actor-teammate'
};
const GUEST: Person = {
	id: 'user-guest',
	name: 'Maya',
	email: 'maya@example.com',
	actor: 'actor-guest'
};
const STRANGER: Person = {
	id: 'user-stranger',
	name: 'Sam',
	email: 'sam@example.com',
	actor: 'actor-stranger'
};
const EVERYONE = [OWNER, TEAMMATE, GUEST, STRANGER];
const DOC = '11111111-1111-4111-8111-111111111111';
const CHILD = '44444444-4444-4444-8444-444444444444';
const GRANDCHILD = '55555555-5555-4555-8555-555555555555';
const OUTSIDE_DOC = '66666666-6666-4666-8666-666666666666';
const PROJECT = '22222222-2222-4222-8222-222222222222';
const OTHER_PROJECT = '77777777-7777-4777-8777-777777777777';
const PICTURE = 'aaaaaaaa-1111-4111-8111-111111111111';
const CHILD_PICTURE = 'bbbbbbbb-1111-4111-8111-111111111111';
const HIDDEN_PICTURE = 'cccccccc-1111-4111-8111-111111111111';
const PERSON_ID = '33333333-3333-4333-8333-333333333333';
const OWNER_COMMENT = '88888888-8888-4888-8888-888888888888';

let tables: Tables;
let sent: Array<{ to: string; subject: string; body: string }>;
let writes: Array<{ actorId: string; changeSource: string }>;
let confirmed: Set<string>;
let leaving: boolean;

function seed(): Tables {
	const doc = (id: string, title: string, content: string, project = PROJECT): Row => ({
		id,
		title,
		content,
		props: {},
		type_key: 'document.default',
		state_key: 'draft',
		archived_at: null,
		deleted_at: null,
		updated_at: '2026-12-05T10:00:00Z',
		project_id: project
	});
	return {
		onto_documents: [
			doc(
				DOC,
				'Onboarding playbook',
				`# Week one\n\n![map](/api/onto/assets/${PICTURE}/render?width=800)`
			),
			doc(CHILD, 'Kickoff call script', `![call](/api/onto/assets/${CHILD_PICTURE}/render)`),
			doc(GRANDCHILD, 'Questions to ask', 'Ask about goals.'),
			doc(OUTSIDE_DOC, 'Pricing', 'Not shared.')
		],
		onto_projects: [
			{
				id: PROJECT,
				name: 'Client launch',
				kind: 'project',
				created_by: OWNER.actor,
				deleted_at: null,
				doc_structure: {
					version: 1,
					root: [
						{
							id: DOC,
							order: 0,
							children: [
								{ id: CHILD, order: 0, children: [{ id: GRANDCHILD, order: 0 }] }
							]
						},
						{ id: OUTSIDE_DOC, order: 1 }
					]
				}
			}
		],
		onto_project_members: [
			{ id: 'm1', project_id: PROJECT, actor_id: OWNER.actor, removed_at: null },
			{ id: 'm2', project_id: PROJECT, actor_id: TEAMMATE.actor, removed_at: null }
		],
		onto_actors: EVERYONE.map((p) => ({ id: p.actor, name: p.name, user_id: p.id })),
		users: EVERYONE.map((p) => ({
			id: p.id,
			name: p.name,
			username: null,
			email: p.email,
			deletion_status: null,
			access_restricted: false
		})),
		onto_assets: [
			{
				id: PICTURE,
				project_id: PROJECT,
				storage_bucket: 'b',
				storage_path: 'p1',
				deleted_at: null
			},
			{
				id: CHILD_PICTURE,
				project_id: PROJECT,
				storage_bucket: 'b',
				storage_path: 'p2',
				deleted_at: null
			},
			{
				id: HIDDEN_PICTURE,
				project_id: PROJECT,
				storage_bucket: 'b',
				storage_path: 'p3',
				deleted_at: null
			}
		],
		email_suppressions: [],
		onto_document_shares: [],
		onto_document_share_people: [],
		onto_document_share_requests: [],
		onto_comments: []
	};
}

const everything = () => true;
const admin = () => ({
	from: (table: string) => new Query(tables, table, everything),
	rpc: async (fn: string) => {
		if (fn === 'document_share_owner_leaving') return { data: leaving, error: null };
		throw new Error(`unexpected admin rpc ${fn}`);
	},
	auth: {
		admin: {
			getUserById: async (id: string) => {
				const person = EVERYONE.find((p) => p.id === id);
				return {
					data: {
						user: person
							? {
									email: person.email,
									email_confirmed_at: confirmed.has(id)
										? '2026-01-01T00:00:00Z'
										: null
								}
							: null
					},
					error: null
				};
			}
		}
	},
	storage: {
		from: () => ({
			createSignedUrl: async (path: string) => ({
				data: { signedUrl: `https://storage.example/${path}` },
				error: null
			})
		})
	}
});

/** The level the database function returns: only for a confirmed address on the live list. */
function inviteLevelFor(person: Person, documentId: string): string {
	if (!confirmed.has(person.id)) return 'none';
	const share = tables.onto_document_shares!.find((s) => s.document_id === documentId);
	const row = share
		? tables.onto_document_share_people!.find(
				(p) => p.share_id === share.id && p.email === person.email && !p.removed_at
			)
		: null;
	return row?.access ?? 'none';
}

/** The request as one person makes it: their session, and only the rows they may see. */
function localsFor(person: Person | null): App.Locals {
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
			rpc: async (fn: string, args: Record<string, string>) => {
				if (fn === 'current_actor_has_project_member_access') {
					return {
						data:
							role === 'owner' ||
							(role === 'member' && args.p_required_access === 'read'),
						error: null
					};
				}
				if (fn === 'current_user_document_share_access') {
					return {
						data: person ? inviteLevelFor(person, args.p_document_id!) : 'none',
						error: null
					};
				}
				if (fn === 'current_user_document_shares') {
					if (!person || !confirmed.has(person.id)) return { data: [], error: null };
					return {
						data: tables
							.onto_document_share_people!.filter(
								(p) => p.email === person.email && !p.removed_at
							)
							.map((p) => ({
								person_id: p.id,
								share_id: p.share_id,
								access: p.access,
								invited_at: p.created_at
							})),
						error: null
					};
				}
				if (fn === 'ensure_actor_for_user')
					return { data: person?.actor ?? null, error: null };
				throw new Error(`unexpected rpc ${fn}`);
			}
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
		}
	};
}

async function body<T>(response: Response): Promise<{ status: number; data: T; error?: string }> {
	const payload = await response.json();
	return { status: response.status, data: payload.data as T, error: payload.error };
}

const tokenFor = () => deriveDocumentShareToken(tables.onto_document_shares![0]!.id, 'test-secret');
const invite = (email: string, access = 'view') =>
	inviteToDocument(localsFor(OWNER), DOC, { email, access }, deps());
const share = (patch: Record<string, unknown>) =>
	updateDocumentShare(localsFor(OWNER), DOC, patch, deps());
const open = (person: Person | null, pageId?: string) =>
	loadSharedDocument(localsFor(person), tokenFor(), { pageId }, deps());

beforeEach(() => {
	tables = seed();
	sent = [];
	writes = [];
	confirmed = new Set(EVERYONE.map((p) => p.id));
	leaving = false;
	clock.now = Date.parse('2026-12-07T12:00:00Z');
});

// ---------------------------------------------------------------------------

describe('share rules', () => {
	const base = {
		linkAccess: 'off' as const,
		isProjectMember: false,
		inviteLevel: 'none' as const
	};

	it('lets project people and invited people in, and asks everyone else to sign in', () => {
		expect(decideShareAccess({ ...base, signedIn: false })).toEqual({ status: 'sign_in' });
		expect(decideShareAccess({ ...base, signedIn: true })).toEqual({ status: 'no_access' });
		expect(decideShareAccess({ ...base, signedIn: true, inviteLevel: 'edit' })).toMatchObject({
			via: 'invited',
			level: 'edit'
		});
		expect(decideShareAccess({ ...base, signedIn: true, isProjectMember: true })).toMatchObject(
			{
				via: 'member'
			}
		);
		// An invite never counts for someone who is not signed in.
		expect(decideShareAccess({ ...base, signedIn: false, inviteLevel: 'edit' })).toEqual({
			status: 'sign_in'
		});
	});

	it('anyone with the link can read; commenting through the link needs a sign-in', () => {
		expect(decideShareAccess({ ...base, linkAccess: 'view', signedIn: false })).toMatchObject({
			via: 'link',
			level: 'view',
			commentNeedsSignIn: false
		});
		expect(
			decideShareAccess({ ...base, linkAccess: 'comment', signedIn: false })
		).toMatchObject({
			via: 'link',
			level: 'view',
			commentNeedsSignIn: true
		});
		expect(decideShareAccess({ ...base, linkAccess: 'comment', signedIn: true })).toMatchObject(
			{
				via: 'link',
				level: 'comment'
			}
		);
		// An invite and the link: the more open of the two.
		expect(
			decideShareAccess({
				...base,
				linkAccess: 'comment',
				signedIn: true,
				inviteLevel: 'view'
			})
		).toMatchObject({ via: 'invited', level: 'comment' });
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

	it('points pictures at the reader page and back, never writing the link into the text', () => {
		const text = `a ![x](/api/onto/assets/${PICTURE}/render?width=800&foo=1) b`;
		const shown = rewriteAssetLinks(text, 'T'.repeat(32));
		expect(shown).toBe(`a ![x](/d/${'T'.repeat(32)}/asset/${PICTURE}?width=800) b`);
		expect(restoreAssetLinks(shown)).toBe(
			`a ![x](/api/onto/assets/${PICTURE}/render?width=800) b`
		);
		expect([...assetIdsIn(text)]).toEqual([PICTURE]);
	});

	it('lists the pages nested under a document, in order', () => {
		expect(nestedPages(seed().onto_projects![0]!.doc_structure, DOC)).toEqual([
			{ id: CHILD, depth: 1 },
			{ id: GRANDCHILD, depth: 2 }
		]);
		expect(nestedPages(null, DOC)).toEqual([]);
	});
});

describe('the Share window', () => {
	it('only the project owner changes sharing', async () => {
		expect(
			(await updateDocumentShare(localsFor(TEAMMATE), DOC, { link_access: 'view' }, deps()))
				.status
		).toBe(403);
		expect(
			(await inviteToDocument(localsFor(TEAMMATE), DOC, { email: GUEST.email }, deps()))
				.status
		).toBe(403);
		expect((await stopSharingDocument(localsFor(TEAMMATE), DOC, deps())).status).toBe(403);
		expect(tables.onto_document_shares).toHaveLength(0);
		expect(sent).toHaveLength(0);
	});

	it('hides the document from someone outside the project', async () => {
		for (const response of [
			await getDocumentShare(localsFor(STRANGER), DOC, deps()),
			await updateDocumentShare(localsFor(STRANGER), DOC, { link_access: 'view' }, deps()),
			await inviteToDocument(localsFor(STRANGER), DOC, { email: 'x@example.com' }, deps())
		]) {
			expect(response.status).toBe(404);
		}
		expect((await getDocumentShare(localsFor(null), DOC, deps())).status).toBe(401);
	});

	it('starts with nothing shared, and counts the pages inside', async () => {
		const { data } = await body<DocumentShareState>(
			await getDocumentShare(localsFor(OWNER), DOC, deps())
		);
		expect(data).toMatchObject({
			can_manage: true,
			link_access: 'off',
			include_children: true,
			child_count: 2,
			url: null,
			people: [],
			requests: [],
			project: { name: 'Client launch', member_count: 2, is_workspace: false }
		});
	});

	it('sets the link to view, comment, and off, keeping the same address', async () => {
		const view = await body<DocumentShareState>(await share({ link_access: 'view' }));
		expect(view.data.url).toBe(`https://build-os.com/d/${tokenFor()}`);
		const comment = await body<DocumentShareState>(await share({ link_access: 'comment' }));
		expect(comment.data).toMatchObject({ link_access: 'comment', url: view.data.url });
		const off = await body<DocumentShareState>(await share({ link_access: 'off' }));
		expect(off.data).toMatchObject({ link_access: 'off', url: view.data.url });
		expect((await share({ link_access: 'edit' })).status).toBe(400);
		const children = await body<DocumentShareState>(await share({ include_children: false }));
		expect(children.data.include_children).toBe(false);
	});

	it('invites a person at a level and emails the link to that address', async () => {
		const { data } = await body<DocumentShareInviteResult>(
			await invite(' Maya@Example.com ', 'comment')
		);
		expect(data.email_sent).toBe(true);
		expect(data.share.people[0]).toMatchObject({
			email: 'maya@example.com',
			access: 'comment'
		});
		expect(sent).toHaveLength(1);
		expect(sent[0]!.to).toBe('maya@example.com');
		expect(sent[0]!.subject).toBe('Alex Chen shared "Onboarding playbook" with you on BuildOS');
		expect(sent[0]!.body).toContain('You can read it and leave comments.');
		expect(sent[0]!.body).toContain(`https://build-os.com/d/${tokenFor()}`);
	});

	it('refuses a second invite for the same address, yourself, a bad address, and a bad level', async () => {
		await invite(GUEST.email);
		expect((await invite(GUEST.email)).status).toBe(409);
		expect((await invite(OWNER.email)).status).toBe(400);
		expect((await invite('not-an-email')).status).toBe(400);
		expect((await invite('new@example.com', 'owner')).status).toBe(400);
		expect(sent).toHaveLength(1);
	});

	it('changes what a person can do, and removes them', async () => {
		await invite(GUEST.email);
		tables.onto_document_share_people![0]!.id = PERSON_ID;
		const raised = await body<DocumentShareState>(
			await setPersonAccess(localsFor(OWNER), DOC, PERSON_ID, { access: 'edit' }, deps())
		);
		expect(raised.data.people[0]!.access).toBe('edit');
		const removed = await body<DocumentShareState>(
			await removeFromDocument(localsFor(OWNER), DOC, PERSON_ID, deps())
		);
		expect(removed.data.people).toHaveLength(0);
	});

	it('removing then adding the same person within a day does not email them again', async () => {
		await invite(GUEST.email);
		tables.onto_document_share_people![0]!.id = PERSON_ID;
		await removeFromDocument(localsFor(OWNER), DOC, PERSON_ID, deps());
		clock.now += 60 * 60 * 1000;
		const again = await body<DocumentShareInviteResult>(await invite(GUEST.email));
		expect(again.data.share.people).toHaveLength(1);
		expect(again.data.email_skipped).toBe('recently_sent');
		expect(sent).toHaveLength(1);
	});

	it('many re-adds at the same moment still send at most one email', async () => {
		await invite(GUEST.email);
		tables.onto_document_share_people![0]!.id = PERSON_ID;
		clock.now += 2 * 24 * 60 * 60 * 1000;
		await removeFromDocument(localsFor(OWNER), DOC, PERSON_ID, deps());
		const results = await Promise.all(Array.from({ length: 8 }, () => invite(GUEST.email)));
		expect(results.filter((r) => r.status === 200)).toHaveLength(1);
		expect(sent).toHaveLength(2);
	});

	it('many invites at the same moment never pass the daily email limit', async () => {
		const results = await Promise.all(
			Array.from({ length: DOCUMENT_SHARE_INVITES_PER_DAY + 15 }, (_, i) =>
				invite(`person${i}@example.com`)
			)
		);
		expect(results.every((r) => r.status === 200 || r.status === 429)).toBe(true);
		expect(sent.length).toBeLessThanOrEqual(DOCUMENT_SHARE_INVITES_PER_DAY);
		expect(sent.length).toBeGreaterThan(0);
	});

	it('stops at the daily invite limit', async () => {
		for (let i = 0; i < DOCUMENT_SHARE_INVITES_PER_DAY; i++) {
			expect((await invite(`person${i}@example.com`)).status).toBe(200);
		}
		expect((await invite('one.more@example.com')).status).toBe(429);
		expect(sent).toHaveLength(DOCUMENT_SHARE_INVITES_PER_DAY);
	});

	it('adds the person but skips the email when their address bounces', async () => {
		tables.email_suppressions!.push({ email: GUEST.email, reason: 'hard_bounce' });
		const { data } = await body<DocumentShareInviteResult>(await invite(GUEST.email));
		expect(data.share.people).toHaveLength(1);
		expect(data.email_skipped).toBe('undeliverable');
		expect(sent).toHaveLength(0);
	});

	it('an archived document can be closed up but not opened further', async () => {
		await invite(GUEST.email);
		await share({ link_access: 'view' });
		tables.onto_documents![0]!.state_key = 'archived';
		expect((await invite('new@example.com')).status).toBe(422);
		expect((await share({ link_access: 'comment' })).status).toBe(422);
		const off = await body<DocumentShareState>(await share({ link_access: 'off' }));
		expect(off.data).toMatchObject({ link_access: 'off', archived: true });
		tables.onto_document_share_people![0]!.id = PERSON_ID;
		expect((await removeFromDocument(localsFor(OWNER), DOC, PERSON_ID, deps())).status).toBe(
			200
		);
	});

	it('shows a teammate the link state but never the invited emails or requests', async () => {
		await invite(GUEST.email);
		const linkOff = await body<DocumentShareState>(
			await getDocumentShare(localsFor(TEAMMATE), DOC, deps())
		);
		expect(linkOff.data).toMatchObject({
			can_manage: false,
			people: [],
			people_count: 1,
			url: null,
			requests: []
		});
		await share({ link_access: 'view' });
		const linkOn = await body<DocumentShareState>(
			await getDocumentShare(localsFor(TEAMMATE), DOC, deps())
		);
		expect(linkOn.data.url).toContain('/d/');
		expect(JSON.stringify(linkOn.data)).not.toContain(GUEST.email);
	});

	it('stop sharing turns the link off, takes everyone off, and declines requests', async () => {
		await invite(GUEST.email);
		await share({ link_access: 'view' });
		await requestDocumentAccess(localsFor(STRANGER), tokenFor(), deps());
		const { data } = await body<DocumentShareState>(
			await stopSharingDocument(localsFor(OWNER), DOC, deps())
		);
		expect(data).toMatchObject({ link_access: 'off', people: [], requests: [] });
		expect(await open(GUEST)).toMatchObject({ status: 'no_access' });
	});
});

describe('opening a shared link', () => {
	beforeEach(async () => {
		await invite(GUEST.email);
	});

	it('is not found for a wrong or malformed link', async () => {
		expect(await loadSharedDocument(localsFor(null), 'nope', {}, deps())).toEqual({
			status: 'not_found'
		});
		expect(await loadSharedDocument(localsFor(null), 'A'.repeat(32), {}, deps())).toEqual({
			status: 'not_found'
		});
	});

	it('asks a signed-out visitor to sign in and shows nothing about the document', async () => {
		expect(await open(null)).toEqual({ status: 'sign_in' });
	});

	it('opens for the invited address, shows pictures through the link, and records the open', async () => {
		const view = await open(GUEST);
		expect(view).toMatchObject({
			status: 'ok',
			via: 'invited',
			title: 'Onboarding playbook',
			shared_by: 'Alex Chen',
			app_href: null,
			can_comment: false,
			can_edit: false,
			editable_content: null
		});
		expect(view.status === 'ok' && view.content).toContain(
			`/d/${tokenFor()}/asset/${PICTURE}?width=800`
		);
		expect(view.status === 'ok' && view.content).not.toContain('/api/onto/assets/');
		const row = tables.onto_document_share_people![0]!;
		expect(row.user_id).toBe(GUEST.id);
		expect(row.last_opened_at).toBeTruthy();
		expect(row.first_opened_at).toBeTruthy();
	});

	it('stays closed for another address, and for the invited address until it is confirmed', async () => {
		expect(await open(STRANGER)).toEqual({
			status: 'no_access',
			viewer_email: STRANGER.email,
			asked: false
		});
		confirmed.delete(GUEST.id);
		expect(await open(GUEST)).toMatchObject({ status: 'no_access' });
	});

	it('closes again once the person is removed', async () => {
		tables.onto_document_share_people![0]!.id = PERSON_ID;
		await removeFromDocument(localsFor(OWNER), DOC, PERSON_ID, deps());
		expect(await open(GUEST)).toMatchObject({ status: 'no_access' });
	});

	it('opens for anyone once the link is on, and closes when it is turned off', async () => {
		await share({ link_access: 'view' });
		expect(await open(null)).toMatchObject({
			status: 'ok',
			via: 'link',
			viewer_signed_in: false
		});
		expect(await open(STRANGER)).toMatchObject({
			status: 'ok',
			via: 'link',
			can_comment: false
		});
		await share({ link_access: 'off' });
		expect(await open(null)).toEqual({ status: 'sign_in' });
	});

	it('"anyone with the link can comment" lets signed-in visitors comment and asks the rest to sign in', async () => {
		await share({ link_access: 'comment' });
		expect(await open(null)).toMatchObject({
			status: 'ok',
			can_comment: false,
			comment_needs_sign_in: true
		});
		expect(await open(STRANGER)).toMatchObject({ status: 'ok', can_comment: true });
	});

	it('gives people in the project a way back into the app', async () => {
		expect(await open(TEAMMATE)).toMatchObject({
			status: 'ok',
			via: 'member',
			app_href: `/projects/${PROJECT}/documents/${DOC}`
		});
	});

	it('lists the pages inside and opens them, and only them', async () => {
		const view = await open(GUEST);
		expect(view.status === 'ok' && view.pages.map((p) => [p.id, p.depth])).toEqual([
			[DOC, 0],
			[CHILD, 1],
			[GRANDCHILD, 2]
		]);
		expect(await open(GUEST, GRANDCHILD)).toMatchObject({
			status: 'ok',
			title: 'Questions to ask',
			page_id: GRANDCHILD,
			can_comment: false
		});
		expect(await open(GUEST, OUTSIDE_DOC)).toEqual({ status: 'not_found' });
		await share({ include_children: false });
		expect(await open(GUEST, CHILD)).toEqual({ status: 'not_found' });
		const alone = await open(GUEST);
		expect(alone.status === 'ok' && alone.pages).toEqual([]);
	});

	it('is gone when the document is archived or deleted, or its owner is deleting their account', async () => {
		await share({ link_access: 'view' });
		const token = tokenFor();
		tables.onto_documents![0]!.state_key = 'archived';
		expect(await loadSharedDocument(localsFor(null), token, {}, deps())).toEqual({
			status: 'not_found'
		});
		tables.onto_documents![0]!.state_key = 'draft';
		tables.onto_documents![0]!.deleted_at = '2026-12-07T00:00:00Z';
		expect(await loadSharedDocument(localsFor(null), token, {}, deps())).toEqual({
			status: 'not_found'
		});
		tables.onto_documents![0]!.deleted_at = null;
		leaving = true;
		expect(await open(GUEST)).toEqual({ status: 'not_found' });
	});
});

describe('pictures in a shared document', () => {
	const picture = (person: Person | null, id: string) =>
		sharedDocumentAsset(localsFor(person), tokenFor(), id, 400, deps());

	beforeEach(async () => {
		await invite(GUEST.email);
	});

	it('serves a picture the shared text shows, to someone who may read it', async () => {
		const response = await picture(GUEST, PICTURE);
		expect(response.status).toBe(302);
		expect(response.headers.get('location')).toBe('https://storage.example/p1');
		expect((await picture(GUEST, CHILD_PICTURE)).status).toBe(302);
	});

	it('never serves other project files, pictures on unshared pages, or pictures to outsiders', async () => {
		expect((await picture(GUEST, HIDDEN_PICTURE)).status).toBe(404);
		expect((await picture(null, PICTURE)).status).toBe(404);
		expect((await picture(STRANGER, PICTURE)).status).toBe(404);
		await share({ include_children: false });
		expect((await picture(GUEST, CHILD_PICTURE)).status).toBe(404);
		tables.onto_assets![0]!.project_id = OTHER_PROJECT;
		expect((await picture(GUEST, PICTURE)).status).toBe(404);
	});
});

describe('asking for access', () => {
	beforeEach(async () => {
		await invite(GUEST.email);
		sent = [];
	});

	it('emails the owner once, and the owner can let them in at a level', async () => {
		const first = await body<{ asked: boolean }>(
			await requestDocumentAccess(localsFor(STRANGER), tokenFor(), deps())
		);
		expect(first.data.asked).toBe(true);
		expect(sent).toHaveLength(1);
		expect(sent[0]!.to).toBe(OWNER.email);
		expect(sent[0]!.subject).toBe('Sam asked to open "Onboarding playbook"');
		await requestDocumentAccess(localsFor(STRANGER), tokenFor(), deps());
		expect(sent).toHaveLength(1);
		expect(await open(STRANGER)).toEqual({
			status: 'no_access',
			viewer_email: STRANGER.email,
			asked: true
		});

		const state = await body<DocumentShareState>(
			await getDocumentShare(localsFor(OWNER), DOC, deps())
		);
		expect(state.data.requests).toEqual([
			expect.objectContaining({ name: 'Sam', email: STRANGER.email })
		]);
		const requestId = state.data.requests[0]!.id;
		tables.onto_document_share_requests![0]!.id = PERSON_ID;
		const approved = await body<DocumentShareInviteResult>(
			await decideAccessRequest(
				localsFor(OWNER),
				DOC,
				PERSON_ID,
				{ decision: 'comment' },
				deps()
			)
		);
		expect(requestId).toBeTruthy();
		expect(approved.data.email_sent).toBe(true);
		expect(sent[1]).toMatchObject({
			to: STRANGER.email,
			subject: 'Alex Chen let you into "Onboarding playbook" on BuildOS'
		});
		expect(await open(STRANGER)).toMatchObject({
			status: 'ok',
			via: 'invited',
			can_comment: true
		});
		expect(approved.data.share.requests).toEqual([]);
	});

	it('only the owner answers, a declined request stays closed, and an unconfirmed account cannot be let in', async () => {
		await requestDocumentAccess(localsFor(STRANGER), tokenFor(), deps());
		tables.onto_document_share_requests![0]!.id = PERSON_ID;
		expect(
			(
				await decideAccessRequest(
					localsFor(TEAMMATE),
					DOC,
					PERSON_ID,
					{ decision: 'view' },
					deps()
				)
			).status
		).toBe(403);
		confirmed.delete(STRANGER.id);
		expect(
			(
				await decideAccessRequest(
					localsFor(OWNER),
					DOC,
					PERSON_ID,
					{ decision: 'view' },
					deps()
				)
			).status
		).toBe(422);
		confirmed.add(STRANGER.id);
		expect(
			(
				await decideAccessRequest(
					localsFor(OWNER),
					DOC,
					PERSON_ID,
					{ decision: 'decline' },
					deps()
				)
			).status
		).toBe(200);
		expect(await open(STRANGER)).toMatchObject({ status: 'no_access', asked: true });
		expect(
			(
				await decideAccessRequest(
					localsFor(OWNER),
					DOC,
					PERSON_ID,
					{ decision: 'view' },
					deps()
				)
			).status
		).toBe(404);
	});

	it('needs a sign-in, and someone who can already read it is just let through', async () => {
		expect((await requestDocumentAccess(localsFor(null), tokenFor(), deps())).status).toBe(401);
		const already = await body<{ open: boolean }>(
			await requestDocumentAccess(localsFor(GUEST), tokenFor(), deps())
		);
		expect(already.data.open).toBe(true);
		expect(tables.onto_document_share_requests).toHaveLength(0);
	});
});

describe('comments and edits from the reader page', () => {
	const comment = (person: Person, text: string, parentId?: string) =>
		addSharedComment(
			localsFor(person),
			tokenFor(),
			{ body: text, parent_id: parentId },
			deps()
		);

	it('view-only guests cannot see or add comments; comment guests can, and delete only their own', async () => {
		await invite(GUEST.email, 'view');
		expect((await listSharedComments(localsFor(GUEST), tokenFor(), deps())).status).toBe(403);
		expect((await comment(GUEST, 'hi')).status).toBe(403);

		tables.onto_document_share_people![0]!.access = 'comment';
		const added = await body<{ comments: any[] }>(await comment(GUEST, 'Looks good'));
		expect(added.data.comments).toEqual([
			expect.objectContaining({ body: 'Looks good', author_name: 'Maya', mine: true })
		]);
		const parent = tables.onto_comments![0]!;
		expect(parent).toMatchObject({
			project_id: PROJECT,
			entity_type: 'document',
			entity_id: DOC,
			created_by: GUEST.actor
		});

		tables.onto_comments!.push({
			id: OWNER_COMMENT,
			project_id: PROJECT,
			entity_type: 'document',
			entity_id: DOC,
			parent_id: null,
			root_id: OWNER_COMMENT,
			body: 'Thanks',
			created_by: OWNER.actor,
			created_at: '2026-12-07T13:00:00Z',
			deleted_at: null
		});
		const reply = await body<{ comments: any[] }>(await comment(GUEST, 'Reply', OWNER_COMMENT));
		expect(reply.data.comments.find((c) => c.body === 'Reply')).toMatchObject({
			root_id: OWNER_COMMENT
		});
		expect(
			(await deleteSharedComment(localsFor(GUEST), tokenFor(), OWNER_COMMENT, deps())).status
		).toBe(404);
	});

	it('refuses empty and overlong comments, and replies to comments on other documents', async () => {
		await invite(GUEST.email, 'comment');
		expect((await comment(GUEST, '   ')).status).toBe(400);
		expect((await comment(GUEST, 'x'.repeat(10_001))).status).toBe(400);
		tables.onto_comments!.push({
			id: '99999999-9999-4999-8999-999999999999',
			project_id: PROJECT,
			entity_type: 'document',
			entity_id: OUTSIDE_DOC,
			root_id: '99999999-9999-4999-8999-999999999999',
			deleted_at: null
		});
		expect(
			(await comment(GUEST, 'sneaky', '99999999-9999-4999-8999-999999999999')).status
		).toBe(400);
	});

	it('an invited editor saves text; others cannot; a stale save is refused; picture links stay the app’s', async () => {
		await invite(GUEST.email, 'comment');
		const save = (person: Person, content: string, expected: string) =>
			saveSharedDocument(
				localsFor(person),
				tokenFor(),
				{ content, expected_updated_at: expected },
				deps()
			);
		expect((await save(GUEST, 'new', '2026-12-05T10:00:00Z')).status).toBe(403);
		await share({ link_access: 'comment' });
		expect((await save(STRANGER, 'new', '2026-12-05T10:00:00Z')).status).toBe(403);

		tables.onto_document_share_people![0]!.access = 'edit';
		const view = await open(GUEST);
		expect(view).toMatchObject({ can_edit: true });
		expect(view.status === 'ok' && view.editable_content).toContain(
			`/api/onto/assets/${PICTURE}/render`
		);

		const edited = `Updated ![map](/d/${tokenFor()}/asset/${PICTURE}?width=800)`;
		const saved = await body<{ updated_at: string; content: string; editable_content: string }>(
			await save(GUEST, edited, '2026-12-05T10:00:00Z')
		);
		expect(saved.status).toBe(200);
		expect(tables.onto_documents![0]!.content).toBe(
			`Updated ![map](/api/onto/assets/${PICTURE}/render?width=800)`
		);
		expect(tables.onto_documents![0]!.content).not.toContain(tokenFor());
		expect(writes).toEqual([{ actorId: GUEST.actor, changeSource: 'shared_link' }]);
		expect((await save(GUEST, 'again', '2026-12-05T10:00:00Z')).status).toBe(409);
		expect((await save(GUEST, 'again', saved.data.updated_at)).status).toBe(200);
	});
});

describe('lists', () => {
	it('Shared with me: documents shared with my confirmed address, with my level', async () => {
		await invite(GUEST.email, 'comment');
		expect(await listSharedWithMe(localsFor(GUEST), deps())).toEqual([
			expect.objectContaining({
				title: 'Onboarding playbook',
				href: `/d/${tokenFor()}`,
				access: 'comment',
				shared_by: 'Alex Chen'
			})
		]);
		expect(await listSharedWithMe(localsFor(STRANGER), deps())).toEqual([]);
		expect(await listSharedWithMe(localsFor(null), deps())).toEqual([]);
		confirmed.delete(GUEST.id);
		expect(await listSharedWithMe(localsFor(GUEST), deps())).toEqual([]);
		confirmed.add(GUEST.id);
		leaving = true;
		expect(await listSharedWithMe(localsFor(GUEST), deps())).toEqual([]);
	});

	it('Documents you shared: what is open right now, and nothing once stopped', async () => {
		expect(await listSharedByMe(localsFor(OWNER), deps())).toEqual([]);
		await invite(GUEST.email);
		await share({ link_access: 'view' });
		expect(await listSharedByMe(localsFor(OWNER), deps())).toEqual([
			expect.objectContaining({
				document_id: DOC,
				project_name: 'Client launch',
				link_access: 'view',
				people_count: 1,
				request_count: 0,
				app_href: `/projects?open=document:${DOC}`
			})
		]);
		await stopSharingDocument(localsFor(OWNER), DOC, deps());
		expect(await listSharedByMe(localsFor(OWNER), deps())).toEqual([]);
	});
});
