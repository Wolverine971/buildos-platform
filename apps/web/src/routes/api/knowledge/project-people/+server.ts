// apps/web/src/routes/api/knowledge/project-people/+server.ts
/**
 * GET /api/knowledge/project-people?project_id=<uuid> → the People tab on a project (tasker 168):
 * everyone this project's tasks and docs name, and who knows them.
 * { mine:       your own entries named in this project's tasks/docs (person/org/place, active),
 *               ProjectPeopleEntry[]: counts, open tasks, last activity, and each mention's sentence,
 *   records:    { [id]: { kind, title, state, updated_at } } for the tasks and docs mentions point to,
 *   lookalikes: pairs of entries here that may be one entry (same folded name, or waiting in the
 *               duplicates review), minus pairs you marked different,
 *   others:     in a project other people are in, what their People hold about names here
 *               (the lens across up to 100 recent tasks and 100 recent docs), LensEntry[],
 *   shared:     whether anyone else is in the project }
 * Reads go through the caller's client (RLS + the lens function's membership check). Free: no model.
 */
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { UUID_PATTERN } from '$lib/server/knowledge/knowledge.server';
import {
	loadProjectLens,
	projectHasOtherMembers,
	sharingErrorResponse,
	type LensEntry
} from '$lib/server/knowledge/sharing.server';
import {
	buildProjectPeople,
	findLookAlikes,
	PEOPLE_KINDS,
	type CandidateRow,
	type LinkRow,
	type ProjectPeopleRecord
} from '$lib/server/knowledge/project-people.server';

/** Ids per `in.(…)` filter, so the request URL stays short. */
const ID_CHUNK = 100;
/** Links read per chunk of 100 tasks and docs (about 20 names each before anything is cut). */
const LINKS_PER_CHUNK = 2000;

export const GET: RequestHandler = async ({ url, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	const projectId = url.searchParams.get('project_id') ?? '';
	if (!UUID_PATTERN.test(projectId)) return ApiResponse.badRequest('Invalid project');
	const db = locals.supabase as any;

	try {
		const [tasks, docs, shared] = await Promise.all([
			db
				.from('onto_tasks')
				.select('id, title, state_key, updated_at')
				.eq('project_id', projectId)
				.is('deleted_at', null)
				.order('updated_at', { ascending: false })
				.limit(100),
			db
				.from('onto_documents')
				.select('id, title, updated_at')
				.eq('project_id', projectId)
				.is('deleted_at', null)
				.order('updated_at', { ascending: false })
				.limit(100),
			projectHasOtherMembers(locals.supabase, projectId, user.id)
		]);
		if (tasks.error || docs.error) throw new Error('Could not read the project');
		type TaskRow = { id: string; title: string | null; state_key: string; updated_at: string };
		type DocRow = { id: string; title: string | null; updated_at: string };
		const records = new Map<string, ProjectPeopleRecord>();
		for (const t of (tasks.data ?? []) as TaskRow[])
			records.set(t.id, {
				kind: 'task',
				title: t.title?.trim() || 'Untitled task',
				state: t.state_key,
				updated_at: t.updated_at
			});
		for (const d of (docs.data ?? []) as DocRow[])
			records.set(d.id, {
				kind: 'document',
				title: d.title?.trim() || 'Untitled document',
				state: null,
				updated_at: d.updated_at
			});
		const taskIds = [...records].filter(([, r]) => r.kind === 'task').map(([id]) => id);
		const docIds = [...records].filter(([, r]) => r.kind === 'document').map(([id]) => id);
		const recordIds = [...records.keys()];
		if (!recordIds.length)
			return ApiResponse.success({
				mine: [],
				records: {},
				lookalikes: [],
				others: [],
				shared
			});

		// Your links from these tasks and docs to people, orgs and places (other kinds are left in
		// the database, so they can't crowd the page size), in chunks so the URL stays short.
		const readLinks = async (ids: string[]): Promise<LinkRow[]> => {
			const { data, error } = await db
				.from('knowledge_record_links')
				.select(
					'record_id, quote, entity:knowledge_entities!inner(id, kind, name, summary, status, image_url, normalized_name, normalized_org_name)'
				)
				.eq('owner_user_id', user.id)
				.in('record_kind', ['task', 'document'])
				.in('record_id', ids)
				.in('entity.kind', [...PEOPLE_KINDS])
				.eq('entity.status', 'active')
				.order('id')
				.limit(LINKS_PER_CHUNK);
			if (error) throw new Error(error.message);
			return (data ?? []) as LinkRow[];
		};
		// What other members' People hold: extra, so a failed read only leaves it out.
		const readLens = (recordKind: 'task' | 'document', recordIds: string[]) =>
			shared && recordIds.length
				? loadProjectLens(locals.supabase, { projectId, recordKind, recordIds }).catch(
						() => [] as LensEntry[]
					)
				: Promise.resolve([] as LensEntry[]);
		const chunks: string[][] = [];
		for (let i = 0; i < recordIds.length; i += ID_CHUNK)
			chunks.push(recordIds.slice(i, i + ID_CHUNK));
		const [linkChunks, taskLens, docLens] = await Promise.all([
			Promise.all(chunks.map(readLinks)),
			readLens('task', taskIds),
			readLens('document', docIds)
		]);
		const linkRows = linkChunks.flat();
		const mine = buildProjectPeople(linkRows, records);

		// Duplicates-review pairs among these entries (pending ones to suggest, rejected ones to
		// never suggest again). Optional: a failed read only drops the suggestions.
		const entityIds = mine.map((m) => m.id);
		const candidates: CandidateRow[] = [];
		for (let i = 0; i < entityIds.length; i += ID_CHUNK) {
			const { data, error } = await db
				.from('knowledge_merge_candidates')
				.select('entity_a, entity_b, status')
				.eq('owner_user_id', user.id)
				.in('status', ['pending', 'rejected'])
				.in('entity_a', entityIds.slice(i, i + ID_CHUNK))
				.limit(2000);
			if (error) {
				candidates.length = 0;
				break;
			}
			candidates.push(...((data ?? []) as CandidateRow[]));
		}
		const lookalikes = findLookAlikes(linkRows, candidates);

		// One lens entry per owner entry: tasks and docs merged.
		const others = new Map<string, LensEntry>();
		for (const entry of [...taskLens, ...docLens]) {
			const seen = others.get(entry.entity.id);
			if (!seen) others.set(entry.entity.id, entry);
			else
				others.set(entry.entity.id, {
					...seen,
					record_ids: [...new Set([...seen.record_ids, ...entry.record_ids])]
				});
		}
		// Only records someone's mention points to travel to the browser.
		const used = new Set([
			...mine.flatMap((m) => m.mentions.map((x) => x.record_id)),
			...[...others.values()].flatMap((e) => e.record_ids)
		]);
		return ApiResponse.success({
			mine,
			records: Object.fromEntries([...records].filter(([id]) => used.has(id))),
			lookalikes,
			others: [...others.values()],
			shared
		});
	} catch (error) {
		return sharingErrorResponse(
			error,
			ApiResponse,
			'Could not load the people in this project'
		);
	}
};
