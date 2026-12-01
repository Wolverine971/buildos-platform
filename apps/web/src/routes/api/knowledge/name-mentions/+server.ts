import type { RequestHandler } from './$types';
import type { KnowledgeDataClient } from '@buildos/shared-agent-ops/knowledge';
import type { KnowledgeNameMention } from '$lib/components/knowledge/knowledge-client';
import {
	knowledgeDb,
	knowledgeStoreFor,
	UUID_PATTERN
} from '$lib/server/knowledge/knowledge.server';
import { ApiResponse } from '$lib/utils/api-response';

type Mention = Pick<KnowledgeNameMention, 'id' | 'name' | 'kind' | 'quote' | 'record_kind'> & {
	record_id: string;
	candidate_ids: string[];
};

const PAGE = 20;
const columns = 'id,record_kind,record_id,name,kind,quote,candidate_ids';

/** A saved private quote is visible only while this user can still read the original record. */
async function accessibleRecords(db: KnowledgeDataClient, mentions: Mention[]) {
	const records = await Promise.all(
		(['task', 'document'] as const).map(async (kind) => {
			const ids = mentions.filter((m) => m.record_kind === kind).map((m) => m.record_id);
			if (!ids.length) return [];
			const { data, error } = await db
				.from(kind === 'task' ? 'onto_tasks' : 'onto_documents')
				.select('id,title,project_id,project:onto_projects!inner(id)')
				.in('id', [...new Set(ids)])
				.is('deleted_at', null)
				.is('archived_at', null)
				.is('project.deleted_at', null);
			if (error) throw error;
			return (
				(data ?? []) as Array<{ id: string; title: string | null; project_id: string }>
			).map((record) => ({ ...record, kind }));
		})
	);
	const rows = records.flat();
	const projects = [...new Set(rows.map((r) => r.project_id))];
	const allowed = new Set(
		await Promise.all(
			projects.map(async (id) => {
				const { data, error } = await db.rpc('current_actor_has_project_member_access', {
					p_project_id: id,
					p_required_access: 'read'
				});
				if (error) throw error;
				return data === true ? id : null;
			})
		)
	);
	return new Map(
		rows.filter((r) => allowed.has(r.project_id)).map((r) => [`${r.kind}:${r.id}`, r])
	);
}

export const GET: RequestHandler = async ({ url, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized();
	const after = url.searchParams.get('after');
	if (after !== null && !UUID_PATTERN.test(after))
		return ApiResponse.badRequest('Invalid cursor');
	const db = knowledgeDb(locals.supabase);
	try {
		let query = db
			.from('knowledge_name_mentions')
			.select(columns)
			.eq('owner_user_id', user.id)
			.eq('status', 'pending')
			.order('id')
			.limit(PAGE + 1);
		if (after) query = query.gt('id', after);
		const { data, error } = await query;
		if (error) throw error;
		const rows = (data ?? []) as Mention[];
		const batch = rows.slice(0, PAGE);
		const records = await accessibleRecords(db, batch);
		const visible = batch.filter((m) => records.has(`${m.record_kind}:${m.record_id}`));
		const ids = [...new Set(visible.flatMap((m) => m.candidate_ids))];
		const store = knowledgeStoreFor(locals.supabase, user.id);
		const entities = await store.loadEntities(ids);
		const active = new Map(
			[...entities].filter(
				([id, e]) =>
					e.id === id &&
					e.status === 'active' &&
					!e.is_self &&
					e.owner_user_id === user.id
			)
		);
		const about = await store.describeForReview([...active.keys()]);
		const mentions: KnowledgeNameMention[] = visible.map((m) => {
			const record = records.get(`${m.record_kind}:${m.record_id}`)!;
			return {
				id: m.id,
				kind: m.kind,
				name: m.name,
				quote: m.quote,
				record_kind: m.record_kind,
				record_title: record.title?.trim() || 'Untitled',
				record_href: `/projects/${record.project_id}/${m.record_kind === 'task' ? 'tasks' : 'documents'}/${record.id}`,
				candidates: [...new Set(m.candidate_ids)].flatMap((id) => {
					const e = active.get(id);
					return e?.kind === m.kind
						? [
								{
									id,
									name: e.name,
									summary: e.summary,
									details: about[id]?.details ?? []
								}
							]
						: [];
				})
			};
		});
		return ApiResponse.success({
			mentions,
			next: rows.length > PAGE ? batch[batch.length - 1]!.id : null
		});
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not load names to review');
	}
};

export const POST: RequestHandler = async ({ request, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized();
	const body = await request.json().catch(() => null);
	if (
		typeof body?.id !== 'string' ||
		!UUID_PATTERN.test(body.id) ||
		(body.entity_id !== null &&
			(typeof body.entity_id !== 'string' || !UUID_PATTERN.test(body.entity_id)))
	)
		return ApiResponse.badRequest('Choose a mention and an entry, or dismiss the mention');
	const db = knowledgeDb(locals.supabase);
	try {
		const { data, error } = await db
			.from('knowledge_name_mentions')
			.select(columns)
			.eq('id', body.id)
			.eq('owner_user_id', user.id)
			.eq('status', 'pending')
			.maybeSingle();
		if (error) throw error;
		const mention = data as Mention | null;
		if (!mention || !(await accessibleRecords(db, [mention])).size)
			return ApiResponse.notFound('Mention');
		if (body.entity_id !== null) {
			if (!mention.candidate_ids.includes(body.entity_id))
				return ApiResponse.badRequest('Choose a listed entry');
			const entities = await knowledgeStoreFor(locals.supabase, user.id).loadEntities([
				body.entity_id
			]);
			const e = entities.get(body.entity_id);
			if (
				e?.id !== body.entity_id ||
				e?.kind !== mention.kind ||
				e?.status !== 'active' ||
				e?.is_self ||
				e?.owner_user_id !== user.id
			)
				return ApiResponse.conflict('This entry has changed. Review the name again.');
		}
		const result = await db.rpc('knowledge_answer_name_mention', {
			p_id: mention.id,
			p_entity: body.entity_id
		});
		if (result.error) {
			if (result.error.code === '42501' || result.error.code === 'P0002')
				return ApiResponse.notFound('Mention');
			if (result.error.code === '22023' || result.error.code === 'P0001')
				return ApiResponse.conflict('The mention changed. Review the name again.');
			throw result.error;
		}
		return ApiResponse.success({ ok: true });
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not save this answer');
	}
};
