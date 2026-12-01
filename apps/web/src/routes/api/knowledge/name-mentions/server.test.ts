import { beforeEach, expect, it, vi } from 'vitest';
import { GET, POST } from './+server';

const store = vi.hoisted(() => ({ loadEntities: vi.fn(), describeForReview: vi.fn() }));
vi.mock('$lib/server/knowledge/knowledge.server', async (original) => ({
	...(await original<typeof import('$lib/server/knowledge/knowledge.server')>()),
	knowledgeStoreFor: () => store
}));

const user = '11111111-1111-4111-8111-111111111111';
const mention = '22222222-2222-4222-8222-222222222222';
const person = '33333333-3333-4333-8333-333333333333';
const other = '44444444-4444-4444-8444-444444444444';
const row = {
	id: mention,
	name: 'Alex',
	kind: 'person',
	record_id: 'doc',
	record_kind: 'document',
	quote: 'Alex sent a draft.',
	candidate_ids: [person, other]
};
const url = new URL('https://build-os.com/api/knowledge/name-mentions');

function context(member: boolean, body?: unknown) {
	const from = vi.fn((table: string) => {
		const data =
			table === 'knowledge_name_mentions'
				? [row]
				: [{ id: 'doc', project_id: 'project', title: 'Review' }];
		const query = Object.assign(Promise.resolve({ data, error: null }), {
			select: vi.fn().mockReturnThis(),
			eq: vi.fn().mockReturnThis(),
			order: vi.fn().mockReturnThis(),
			limit: vi.fn().mockReturnThis(),
			in: vi.fn().mockReturnThis(),
			is: vi.fn().mockReturnThis(),
			maybeSingle: vi.fn().mockResolvedValue({ data: data[0], error: null })
		});
		return query;
	});
	const rpc = vi.fn(async (fn: string) => ({
		data: fn === 'current_actor_has_project_member_access' ? member : null,
		error: null
	}));
	const locals = {
		safeGetSession: async () => ({ user: { id: user } }),
		supabase: { from, rpc }
	};
	const request =
		body === undefined
			? new Request(url)
			: new Request(url, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(body)
				});
	return { event: { url, request, locals } as never, from, rpc };
}

beforeEach(() => {
	vi.clearAllMocks();
	const entry = {
		id: person,
		name: 'Alex',
		kind: 'person',
		summary: null,
		status: 'active',
		owner_user_id: user,
		is_self: false
	};
	store.loadEntities.mockResolvedValue(
		new Map([
			[person, entry],
			[other, { ...entry, id: other, owner_user_id: 'another-user' }]
		])
	);
	store.describeForReview.mockResolvedValue({ [person]: { details: ['Design team'] } });
});

it('omits both the quote and candidate data after project access is lost', async () => {
	const { event, rpc } = context(false);
	const response = await GET(event);
	expect(response.status).toBe(200);
	expect((await response.json()).data).toEqual({ mentions: [], next: null });
	expect(rpc).toHaveBeenCalledWith('current_actor_has_project_member_access', {
		p_project_id: 'project',
		p_required_access: 'read'
	});
	expect(store.loadEntities).toHaveBeenCalledWith([]);
	const post = context(false, { id: mention, entity_id: null });
	expect((await POST(post.event)).status).toBe(404);
	expect(post.rpc).not.toHaveBeenCalledWith('knowledge_answer_name_mention', expect.anything());
});

it('shows only accessible candidates and refuses to assign an inaccessible entry', async () => {
	const { event } = context(true);
	const response = await GET(event);
	expect((await response.json()).data.mentions).toEqual([
		expect.objectContaining({
			quote: row.quote,
			record_title: 'Review',
			record_href: '/projects/project/documents/doc',
			candidates: [{ id: person, name: 'Alex', summary: null, details: ['Design team'] }]
		})
	]);
	const post = context(true, { id: mention, entity_id: other });
	expect((await POST(post.event)).status).toBe(409);
	expect(post.rpc).not.toHaveBeenCalledWith('knowledge_answer_name_mention', expect.anything());
});

it.each([person, null])(
	'passes an authorized selection or explicit dismissal to the answer RPC',
	async (entity) => {
		const { event, rpc } = context(true, { id: mention, entity_id: entity });
		expect((await POST(event)).status).toBe(200);
		expect(rpc).toHaveBeenCalledWith('knowledge_answer_name_mention', {
			p_id: mention,
			p_entity: entity
		});
	}
);
