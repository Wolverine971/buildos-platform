// packages/shared-agent-ops/src/knowledge/tidy-store.ts
//
// The database side of "Tidy up around one entry" (tasker 174): read the owner's organizations
// for the free net, apply a batch the owner approved, and undo that batch.
//
// A batch is applied in this order: merges (each through the undoable merge, so it can be put
// back), the merged card's name, filings, renames, hides. Undo runs it backwards. Each step
// goes through the same store methods the cards use, so every rule those enforce (loops
// refused, "marked different" refused, only your own entries) holds here too.
//
// The batch table and the two undo functions come from
// supabase/migrations/20261203090000_knowledge_merge_undo.sql. Until that is in the database
// the batch still applies, through the plain merge, and reports `undoable: false`.

import type { KnowledgeDataClient, KnowledgeFactStatus } from './types';
import type { TidyApplyInput, TidyGraphRows, TidyOrg, TidyRecordInfo } from './tidy';

const PAGE = 1000;
const MAX_PAGES = 40;
const ID_CHUNK = 150;
const LIVE_FACTS: KnowledgeFactStatus[] = ['active', 'suggested', 'disputed'];

/** The store methods a batch needs. KnowledgeStore satisfies it. */
export interface TidyStoreLike {
	record(
		batch: {
			entities: never[];
			facts: Array<{ subject: string; predicate: string; object: string }>;
		},
		options: { via: 'manual' }
	): Promise<{ problems: Array<{ message: string }> }>;
	merge(keepId: string, mergeId: string): Promise<Record<string, unknown>>;
	/** Renaming keeps the old name as "also known as"; the id comes back when one was created. */
	updateEntity(
		id: string,
		patch: { name?: string },
		options?: { byOwner?: boolean; keepOldName?: boolean }
	): Promise<{ alias_fact_id: string | null } | void>;
	removeEntries(ids: string[]): Promise<string[]>;
	restoreEntries(ids: string[]): Promise<string[]>;
	deleteFact(factId: string): Promise<void>;
	setFactStatus(factId: string, status: KnowledgeFactStatus): Promise<void>;
}

export interface TidyDeps {
	db: KnowledgeDataClient;
	store: TidyStoreLike;
	userId: string;
}

/** What one batch did, kept so it can be undone. Stored in knowledge_tidy_batches.actions. */
export interface TidyBatchActions {
	merges: Array<{ keep_id: string; merged_id: string; undo_id: string | null }>;
	/** `alias_fact_id`: the "also known as" the rename created for the old name, if it did. */
	renames: Array<{ id: string; from: string; to: string; alias_fact_id: string | null }>;
	filings: Array<{
		id: string;
		parent_id: string;
		fact_id: string;
		/** The link's status before the batch; null when the batch created it. */
		prior_status: KnowledgeFactStatus | null;
	}>;
	hidden: string[];
}

export interface TidyApplyResult {
	batch_id: string | null;
	/** False when the undo pieces are not in this database: the batch applied and stays. */
	undoable: boolean;
	merged: number;
	filed: number;
	renamed: number;
	hidden: number;
	/** The cards that took other cards in, for the caller's follow-up (tag widening). */
	kept_ids: string[];
	/** The cards that were merged away, so a screen showing one of them can close it. */
	merged_ids: string[];
	/** What could not be done, in plain words. The rest of the batch still applied. */
	problems: string[];
}

export interface TidyUndoResult {
	undone: boolean;
	unmerged: number;
	unfiled: number;
	renamed_back: number;
	restored: number;
	problems: string[];
}

export class TidyStoreError extends Error {
	constructor(
		message: string,
		readonly code: 'NOT_FOUND' | 'INVALID' | 'UNAVAILABLE' | 'DB'
	) {
		super(message);
	}
}

const codeOf = (error: unknown): string | undefined =>
	error && typeof error === 'object'
		? ((error as { code?: string }).code ?? undefined)
		: undefined;
function messageOf(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (error && typeof error === 'object') {
		const message = (error as { message?: unknown }).message;
		if (typeof message === 'string' && message) return message;
		try {
			return JSON.stringify(error);
		} catch {
			return 'unknown error';
		}
	}
	return String(error);
}
/** The function or table is not in this database yet (the migration has not been applied). */
const isMissing = (error: unknown): boolean =>
	['PGRST202', '42883', 'PGRST205', '42P01'].includes(codeOf(error) ?? '');

async function readAll<T>(
	what: string,
	page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>
): Promise<T[]> {
	const out: T[] = [];
	for (let i = 0; i < MAX_PAGES; i++) {
		const { data, error } = await page(i * PAGE, i * PAGE + PAGE - 1);
		if (error) throw new TidyStoreError(`${what}: ${messageOf(error)}`, 'DB');
		const rows = (data ?? []) as T[];
		out.push(...rows);
		if (rows.length < PAGE) break;
	}
	return out;
}

/** The owner's active organizations with the links and record mentions the free net reads. */
export async function readTidyGraphRows(
	db: KnowledgeDataClient,
	userId: string
): Promise<TidyGraphRows> {
	const orgs = await readAll<TidyOrg>('Read organizations', (from, to) =>
		db
			.from('knowledge_entities')
			.select('id, name')
			.eq('owner_user_id', userId)
			.eq('status', 'active')
			.eq('kind', 'org')
			.order('id')
			.range(from, to)
	);
	const facts = await readAll<TidyGraphRows['facts'][number]>('Read links', (from, to) =>
		db
			.from('knowledge_facts')
			.select('entity_id, object_entity_id, predicate, value_text')
			.eq('owner_user_id', userId)
			.in('status', ['active', 'suggested'])
			.in('predicate', ['works_at', 'member_of', 'educated_at', 'part_of', 'alias'])
			.order('id')
			.range(from, to)
	);
	const links = await readAll<TidyGraphRows['links'][number]>(
		'Read record mentions',
		(from, to) =>
			db
				.from('knowledge_record_links')
				.select('entity_id, record_kind, record_id, quote')
				.eq('owner_user_id', userId)
				.order('id')
				.range(from, to)
	);
	return { orgs, facts, links };
}

/**
 * Titles and projects of the records an entry was saved from, keyed "kind:id", for entries whose
 * saved lines only repeat their name. Reads with the signed-in person's client, so a record they
 * cannot open stays undescribed. Tasks, documents, goals and projects; deleted ones are skipped.
 */
export async function readTidyRecordInfo(
	db: KnowledgeDataClient,
	keys: readonly string[]
): Promise<Map<string, TidyRecordInfo>> {
	const ids: Record<string, string[]> = { task: [], document: [], goal: [], project: [] };
	for (const key of keys) {
		const at = key.indexOf(':');
		const list = ids[key.slice(0, at)];
		if (list && at > 0) list.push(key.slice(at + 1));
	}
	const tables = {
		task: { table: 'onto_tasks', title: 'title' },
		document: { table: 'onto_documents', title: 'title' },
		goal: { table: 'onto_goals', title: 'name' }
	} as const;
	const rows: Array<{ kind: string; id: string; title: string; project_id: string | null }> = [];
	for (const [kind, spec] of Object.entries(tables)) {
		const list = ids[kind]!;
		for (let i = 0; i < list.length; i += ID_CHUNK) {
			const { data, error } = await db
				.from(spec.table)
				.select(`id, ${spec.title}, project_id`)
				.in('id', list.slice(i, i + ID_CHUNK))
				.is('deleted_at', null);
			if (error) throw new TidyStoreError(`Read ${kind} titles: ${messageOf(error)}`, 'DB');
			for (const row of (data ?? []) as Array<Record<string, string | null>>)
				rows.push({
					kind,
					id: row.id!,
					title: row[spec.title] ?? '',
					project_id: row.project_id ?? null
				});
		}
	}
	const projectIds = [
		...new Set([...ids.project!, ...rows.map((row) => row.project_id).filter(Boolean)])
	] as string[];
	const projects = new Map<string, string>();
	for (let i = 0; i < projectIds.length; i += ID_CHUNK) {
		const { data, error } = await db
			.from('onto_projects')
			.select('id, name')
			.in('id', projectIds.slice(i, i + ID_CHUNK))
			.is('deleted_at', null);
		if (error) throw new TidyStoreError(`Read project names: ${messageOf(error)}`, 'DB');
		for (const row of (data ?? []) as Array<{ id: string; name: string | null }>)
			if (row.name) projects.set(row.id, row.name);
	}
	const out = new Map<string, TidyRecordInfo>();
	for (const row of rows)
		if (row.title.trim())
			out.set(`${row.kind}:${row.id}`, {
				kind: row.kind,
				title: row.title,
				project: row.project_id ? (projects.get(row.project_id) ?? null) : null
			});
	for (const id of ids.project!) {
		const name = projects.get(id);
		if (name) out.set(`project:${id}`, { kind: 'project', title: name, project: null });
	}
	return out;
}

interface EntryRow {
	id: string;
	name: string;
	kind: string;
	status: string;
}

async function readOwnEntries(deps: TidyDeps, ids: string[]): Promise<Map<string, EntryRow>> {
	const out = new Map<string, EntryRow>();
	for (let i = 0; i < ids.length; i += ID_CHUNK) {
		const { data, error } = await deps.db
			.from('knowledge_entities')
			.select('id, name, kind, status')
			.eq('owner_user_id', deps.userId)
			.in('id', ids.slice(i, i + ID_CHUNK));
		if (error) throw new TidyStoreError(`Read entries: ${messageOf(error)}`, 'DB');
		for (const row of (data ?? []) as EntryRow[]) out.set(row.id, row);
	}
	return out;
}

type PartOfRow = {
	id: string;
	entity_id: string;
	object_entity_id: string;
	status: KnowledgeFactStatus;
};

async function readPartOf(deps: TidyDeps, childIds: string[]): Promise<PartOfRow[]> {
	const out: PartOfRow[] = [];
	for (let i = 0; i < childIds.length; i += ID_CHUNK) {
		const { data, error } = await deps.db
			.from('knowledge_facts')
			.select('id, entity_id, object_entity_id, status')
			.eq('owner_user_id', deps.userId)
			.eq('predicate', 'part_of')
			.in('entity_id', childIds.slice(i, i + ID_CHUNK));
		if (error) throw new TidyStoreError(`Read filings: ${messageOf(error)}`, 'DB');
		out.push(...((data ?? []) as PartOfRow[]));
	}
	return out;
}

/**
 * Apply a batch the owner approved. Every entry must be one of their own active organizations.
 * One step failing is reported in `problems` and does not stop the rest: the owner sees what
 * was done and what was not, and Undo covers exactly what was done.
 */
export async function applyTidy(deps: TidyDeps, input: TidyApplyInput): Promise<TidyApplyResult> {
	const { db, store, userId } = deps;
	const allIds = [
		...new Set([
			input.entity_id,
			...input.merges.flatMap((group) => [group.keep_id, ...group.ids]),
			...input.file.flatMap((row) => [row.id, row.parent_id]),
			...input.rename.map((row) => row.id),
			...input.hide
		])
	];
	const entries = await readOwnEntries(deps, allIds);
	const stray = allIds.filter((id) => {
		const row = entries.get(id);
		return !row || row.kind !== 'org' || row.status !== 'active';
	});
	if (stray.length)
		throw new TidyStoreError(
			stray.length === 1
				? 'One of these entries is no longer one of your active organizations. Run Tidy up again.'
				: `${stray.length} of these entries are no longer among your active organizations. Run Tidy up again.`,
			'INVALID'
		);
	const nameOf = (id: string) => entries.get(id)?.name ?? 'an entry';

	const actions: TidyBatchActions = { merges: [], renames: [], filings: [], hidden: [] };
	const problems: string[] = [];
	let undoable = true;

	// The batch row comes first so every merge can point at it. Before the migration is in the
	// database there is no table: a signed-in client then gets an error with no code at all on
	// insert (seen 2026-12-03), so the table is probed with a read first. No table, no receipt:
	// the batch still applies, through the plain merge, and says Undo is not available.
	let batchId: string | null = null;
	{
		const probe = await db.from('knowledge_tidy_batches').select('id').limit(1);
		if (probe.error) undoable = false;
		else {
			const { data, error } = await db
				.from('knowledge_tidy_batches')
				.insert({ owner_user_id: userId, entity_id: input.entity_id, actions })
				.select('id')
				.single();
			if (error) throw new TidyStoreError(`Start the batch: ${messageOf(error)}`, 'DB');
			batchId = (data as { id: string }).id;
		}
	}

	// 1. Merges, then the merged card's name.
	const survivor = new Map<string, string>();
	const keptIds: string[] = [];
	for (const group of input.merges) {
		let took = 0;
		for (const id of group.ids) {
			try {
				let undoId: string | null = null;
				let plain = !batchId;
				if (!plain) {
					const { data, error } = await db.rpc('knowledge_merge_entities_undoable', {
						p_keep: group.keep_id,
						p_merge: id,
						p_viewer: userId,
						p_batch: batchId
					});
					if (error && isMissing(error)) plain = true;
					else if (error) {
						// The plain merge words its refusals for people; ask it why.
						if (['KDIFF', 'KLOOP'].includes(codeOf(error) ?? '')) throw error;
						throw new Error(messageOf(error));
					} else undoId = ((data ?? {}) as { undo_id?: string }).undo_id ?? null;
				}
				if (plain) {
					undoable = false;
					await store.merge(group.keep_id, id);
				}
				actions.merges.push({ keep_id: group.keep_id, merged_id: id, undo_id: undoId });
				survivor.set(id, group.keep_id);
				took += 1;
			} catch (error) {
				problems.push(
					codeOf(error) === 'KLOOP'
						? `"${nameOf(id)}" and "${nameOf(group.keep_id)}" can't be merged: one sits under the other.`
						: codeOf(error) === 'KDIFF'
							? `"${nameOf(id)}" and "${nameOf(group.keep_id)}" were marked as different, so they were not merged.`
							: `"${nameOf(id)}" was not merged: ${messageOf(error)}`
				);
			}
		}
		if (took) keptIds.push(group.keep_id);
		if (took && group.name && group.name !== nameOf(group.keep_id)) {
			try {
				const renamed = await store.updateEntity(
					group.keep_id,
					{ name: group.name },
					{ byOwner: true }
				);
				actions.renames.push({
					id: group.keep_id,
					from: nameOf(group.keep_id),
					to: group.name,
					alias_fact_id: renamed?.alias_fact_id ?? null
				});
			} catch (error) {
				problems.push(
					`The merged entry kept the name "${nameOf(group.keep_id)}": ${messageOf(error)}`
				);
			}
		}
	}
	const live = (id: string) => survivor.get(id) ?? id;

	// 2. Filings. A row whose entry was merged away, or that now points at itself, drops out.
	const wanted = input.file
		.map((row) => ({ id: row.id, parent_id: live(row.parent_id) }))
		.filter((row) => !survivor.has(row.id) && row.id !== row.parent_id);
	if (wanted.length) {
		const key = (child: string, parent: string) => `${child}>${parent}`;
		const childIds = [...new Set(wanted.map((row) => row.id))];
		const before = new Map(
			(await readPartOf(deps, childIds)).map((row) => [
				key(row.entity_id, row.object_entity_id),
				// A copy: what the link was before this batch touched it.
				{ id: row.id, status: row.status }
			])
		);
		// One at a time: a refused filing (a loop) names its own entry and sinks nothing else.
		for (const row of wanted) {
			const prior = before.get(key(row.id, row.parent_id));
			if (prior && LIVE_FACTS.includes(prior.status)) continue;
			try {
				const receipt = await store.record(
					{
						entities: [],
						facts: [{ subject: row.id, predicate: 'part_of', object: row.parent_id }]
					},
					{ via: 'manual' }
				);
				const after = (await readPartOf(deps, [row.id])).find(
					(fact) =>
						fact.object_entity_id === row.parent_id && LIVE_FACTS.includes(fact.status)
				);
				if (!after) {
					problems.push(
						`"${nameOf(row.id)}" was not filed under "${nameOf(row.parent_id)}"` +
							(receipt.problems[0] ? `: ${receipt.problems[0].message}` : '.')
					);
					continue;
				}
				actions.filings.push({
					id: row.id,
					parent_id: row.parent_id,
					fact_id: after.id,
					prior_status: prior && prior.id === after.id ? prior.status : null
				});
			} catch (error) {
				problems.push(`"${nameOf(row.id)}" was not filed: ${messageOf(error)}`);
			}
		}
	}

	// 3. Renames of entries that stay.
	for (const row of input.rename) {
		if (survivor.has(row.id) || row.name === nameOf(row.id)) continue;
		// A merged card that was just given its name keeps that one.
		if (actions.renames.some((done) => done.id === row.id)) continue;
		try {
			const renamed = await store.updateEntity(row.id, { name: row.name }, { byOwner: true });
			actions.renames.push({
				id: row.id,
				from: nameOf(row.id),
				to: row.name,
				alias_fact_id: renamed?.alias_fact_id ?? null
			});
		} catch (error) {
			problems.push(`"${nameOf(row.id)}" was not renamed: ${messageOf(error)}`);
		}
	}

	// 4. Hides.
	const toHide = input.hide.filter((id) => !survivor.has(id));
	if (toHide.length) {
		try {
			actions.hidden = await store.removeEntries(toHide);
		} catch (error) {
			problems.push(`Nothing was hidden: ${messageOf(error)}`);
		}
	}

	if (batchId) {
		const { error } = await db
			.from('knowledge_tidy_batches')
			.update({ actions })
			.eq('id', batchId)
			.eq('owner_user_id', userId);
		if (error) {
			// The work is done but its receipt is not saved: say so rather than promise an Undo.
			undoable = false;
			problems.push('The changes were made, but Undo is not available for them.');
		}
	}
	const merged = actions.merges.length;
	return {
		batch_id: undoable ? batchId : null,
		undoable: undoable && Boolean(batchId),
		merged,
		filed: actions.filings.length,
		renamed: actions.renames.length,
		hidden: actions.hidden.length,
		kept_ids: keptIds,
		merged_ids: actions.merges.map((merge) => merge.merged_id),
		problems
	};
}

/** Put one batch back: hides, renames, filings, then merges, newest first. */
export async function undoTidy(deps: TidyDeps, batchId: string): Promise<TidyUndoResult> {
	const { db, store, userId } = deps;
	const { data, error } = await db
		.from('knowledge_tidy_batches')
		.select('id, actions, created_at, undone_at')
		.eq('id', batchId)
		.eq('owner_user_id', userId)
		.maybeSingle();
	if (error) {
		// No table yet (see applyTidy): some clients report that with no code at all.
		if (isMissing(error) || !codeOf(error))
			throw new TidyStoreError('Undo is not available yet.', 'UNAVAILABLE');
		throw new TidyStoreError(`Read the batch: ${messageOf(error)}`, 'DB');
	}
	const batch = data as {
		id: string;
		actions: Partial<TidyBatchActions>;
		created_at: string;
		undone_at: string | null;
	} | null;
	if (!batch) throw new TidyStoreError('That tidy-up was not found.', 'NOT_FOUND');
	if (batch.undone_at) throw new TidyStoreError('That tidy-up was already undone.', 'INVALID');
	const actions: TidyBatchActions = {
		merges: batch.actions.merges ?? [],
		renames: batch.actions.renames ?? [],
		filings: batch.actions.filings ?? [],
		hidden: batch.actions.hidden ?? []
	};
	const result: TidyUndoResult = {
		undone: false,
		unmerged: 0,
		unfiled: 0,
		renamed_back: 0,
		restored: 0,
		problems: []
	};

	if (actions.hidden.length) {
		try {
			result.restored = (await store.restoreEntries(actions.hidden)).length;
		} catch (error) {
			result.problems.push(`Hidden entries were not brought back: ${messageOf(error)}`);
		}
	}

	for (const rename of [...actions.renames].reverse()) {
		try {
			// The "also known as" the rename made for the old name goes first, and putting the
			// name back must not leave the undone name behind as one.
			if (rename.alias_fact_id)
				await store.deleteFact(rename.alias_fact_id).catch(() => undefined);
			await store.updateEntity(
				rename.id,
				{ name: rename.from },
				{ byOwner: true, keepOldName: false }
			);
			result.renamed_back += 1;
		} catch (error) {
			result.problems.push(
				`A name was not put back to "${rename.from}": ${messageOf(error)}`
			);
		}
	}

	for (const filing of [...actions.filings].reverse()) {
		try {
			if (filing.prior_status) await store.setFactStatus(filing.fact_id, filing.prior_status);
			else await store.deleteFact(filing.fact_id);
			result.unfiled += 1;
		} catch (error) {
			result.problems.push(`A filing was not removed: ${messageOf(error)}`);
		}
	}

	let mergesLeft = 0;
	for (const merge of [...actions.merges].reverse()) {
		if (!merge.undo_id) {
			mergesLeft += 1;
			continue;
		}
		const { error: undoError } = await db.rpc('knowledge_undo_merge', {
			p_undo: merge.undo_id,
			p_viewer: userId
		});
		if (undoError) {
			mergesLeft += 1;
			result.problems.push(
				codeOf(undoError) === 'KUNDO' || codeOf(undoError) === 'KLOOP'
					? messageOf(undoError)
					: `A merge was not put back: ${messageOf(undoError)}`
			);
		} else result.unmerged += 1;
	}
	if (mergesLeft && !result.problems.length)
		result.problems.push(
			mergesLeft === 1
				? 'One merge was made before Undo existed and stays merged.'
				: `${mergesLeft} merges were made before Undo existed and stay merged.`
		);

	// Marked undone even with leftovers: a second Undo would only repeat the same refusals.
	const { error: markError } = await db
		.from('knowledge_tidy_batches')
		.update({ undone_at: new Date().toISOString() })
		.eq('id', batchId)
		.eq('owner_user_id', userId);
	if (markError)
		result.problems.push('The tidy-up was undone but could not be marked as undone.');
	result.undone = true;
	return result;
}
