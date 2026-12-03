// packages/shared-agent-ops/src/knowledge/knowledge-store.ts
//
// One user's view of the knowledge graph. Every read is filtered to public rows plus the
// user's private rows IN CODE, because chat and MCP run with the service-role client where RLS
// does not apply. Every write is private to the user. Database triggers enforce the same
// privacy rules for every writer as a second line.

import type { KnowledgeCircle, KnowledgeCircleSource, KnowledgeResearchHint } from './anchors';
import {
	domainOf,
	foldOrgName,
	isSpecificPersonName,
	KNOWLEDGE_UUID_PATTERN,
	keysForKnowledgeValue,
	normalizeKnowledgeKey,
	normalizeKnowledgeName,
	normalizePhone,
	normalizeKnowledgeValue,
	type KnowledgeKey
} from './normalize';
import {
	checkKnowledgeFactShape,
	getKnowledgePredicate,
	isKnowledgeKind,
	KNOWLEDGE_KIND_DEFINITIONS,
	type KnowledgeKind
} from './vocabulary';
import { contactObservationId, planContactIdentities } from './contact-identity';
import { knowledgeSortDefaultDir } from './types';
import { findSimilarPairs, findSimilarPeople } from './similar-people';
import { socialProfileFromUrl, socialProfileKey } from './social-profiles';
import { buildOrgIndex } from './similar-orgs';
import {
	isKnowledgeSource,
	knowledgeSourcesOf,
	scoreOrgCleanup,
	type KnowledgeSource
} from './cleanup';
import type {
	KnowledgeCleanupEntry,
	KnowledgeCleanupQueue,
	KnowledgeCreatedVia,
	KnowledgeDataClient,
	KnowledgeEntityDetail,
	KnowledgeEntityMatch,
	KnowledgeEntitySummary,
	KnowledgeFactStatus,
	KnowledgeFactView,
	KnowledgeKindChange,
	KnowledgeListOptions,
	KnowledgeListResult,
	KnowledgeMergeFailure,
	KnowledgeMergePreview,
	KnowledgeMergePreviewEntry,
	KnowledgeMergeQuestion,
	KnowledgeReviewAbout,
	KnowledgeReviewEvidence,
	KnowledgeReviewList,
	KnowledgeNameTwins,
	KnowledgeQueryPathStep,
	KnowledgeQueryResult,
	KnowledgeQueryRow,
	KnowledgeQuerySpec,
	KnowledgeScope,
	KnowledgeSimilarPerson,
	KnowledgeSimilarSweep,
	KnowledgeSourceView,
	KnowledgeWriteBatch,
	KnowledgeWriteEntity,
	KnowledgeWriteOptions,
	KnowledgeWriteReceipt
} from './types';

const UUID = KNOWLEDGE_UUID_PATTERN;
/** Stay under PostgREST's 1,000-row default and keep `in (...)` URLs short. */
const PAGE = 500;
const ID_CHUNK = 150;
/** Entries folded into one in a single merge. */
export const MERGE_MAX = 25;
const MAX_BATCH_ENTITIES = 12_000;
const MAX_BATCH_FACTS = 60_000;
const MAX_INCOMING = 200;
const MAX_QUERY_ROWS = 200;
const MAX_FRONTIER = 500;
/** Entries one Clean up batch returns, and the most one bulk remove takes. */
const CLEANUP_BATCH = 120;
const REMOVE_MAX = 500;
/**
 * Writers that read names out of the user's work or the web. A name the user removed is not
 * filed again by these; typing it in by hand, an import or a connected agent still can.
 */
const READER_VIAS = new Set<KnowledgeCreatedVia>([
	'task',
	'backfill',
	'chat',
	'enrichment',
	'system'
]);

const ENTITY_COLUMNS =
	'id, kind, name, summary, scope, is_self, image_url, status, merged_into_id, owner_user_id';
const FACT_COLUMNS =
	'id, entity_id, predicate, object_entity_id, value_text, qualifiers, scope, owner_user_id, status, confidence, valid_from, valid_to, observed_at, created_via, run_id';
const VISIBLE_FACT_STATUSES: KnowledgeFactStatus[] = ['active', 'suggested', 'disputed'];
/** Details that tell two look-alike entries apart in the duplicates review. */
const REVIEW_PREDICATES = [
	'works_at',
	'profile_url',
	'phone',
	'email',
	'address',
	'located_in'
] as const;
const REVIEW_DETAIL_MAX = 4;
/** Writers a later automated run must not silently override. */
const HUMAN_VIA = new Set<KnowledgeCreatedVia>(['manual', 'import', 'chat', 'mcp']);

export class KnowledgeStoreError extends Error {
	constructor(
		message: string,
		readonly code: 'INVALID' | 'NOT_FOUND' | 'DB' = 'DB',
		readonly cause?: unknown
	) {
		super(message);
		this.name = 'KnowledgeStoreError';
	}
}

interface EntityRow {
	id: string;
	kind: KnowledgeKind;
	name: string;
	summary: string | null;
	scope: KnowledgeScope;
	is_self: boolean;
	image_url: string | null;
	status: string;
	merged_into_id: string | null;
	owner_user_id: string | null;
	/** Present on rows loaded for name matching. */
	created_via?: KnowledgeCreatedVia;
}

interface FactRow {
	id: string;
	entity_id: string;
	predicate: string;
	object_entity_id: string | null;
	value_text: string | null;
	qualifiers: Record<string, unknown> | null;
	scope: KnowledgeScope;
	owner_user_id: string | null;
	status: KnowledgeFactStatus;
	confidence: number;
	valid_from: string | null;
	valid_to: string | null;
	observed_at: string;
	created_via: KnowledgeCreatedVia;
	run_id: string | null;
}

function chunk<T>(items: T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
	return out;
}

function unique<T>(items: Iterable<T>): T[] {
	return [...new Set(items)];
}

/** Run a chunked read a few chunks at a time and flatten the results. */
async function mapChunks<T, R>(
	items: T[],
	size: number,
	fn: (group: T[]) => Promise<R[]>,
	width = 4
): Promise<R[]> {
	const groups = chunk(items, size);
	const out: R[] = [];
	for (let i = 0; i < groups.length; i += width) {
		const results = await Promise.all(groups.slice(i, i + width).map(fn));
		for (const rows of results) out.push(...rows);
	}
	return out;
}

/** Identifiers that belong to exactly one entity: two different values mean two entities. */
const STRONG_KEY_TYPES = new Set<KnowledgeKey['type']>([
	'linkedin',
	'youtube_video',
	'youtube_channel',
	'domain'
]);

/**
 * Whether an identity key shared by two names can mean the same holder. Emails and phones are
 * often shared (a family landline, a team inbox), so for people they count only when the first
 * names agree or one side has no real name (a bare email or number).
 */
function sameHolder(kind: string, keyType: string, a: string, b: string): boolean {
	if (kind !== 'person' || (keyType !== 'email' && keyType !== 'phone')) return true;
	const first = (name: string) => normalizeKnowledgeName(name).split(' ')[0] ?? '';
	const nameless = (name: string) => name.includes('@') || !/\p{L}/u.test(name);
	return nameless(a) || nameless(b) || first(a) === first(b);
}

function summarize(row: EntityRow): KnowledgeEntitySummary {
	return {
		id: row.id,
		kind: row.kind,
		name: row.name,
		summary: row.summary,
		scope: row.scope,
		is_self: row.is_self,
		image_url: row.image_url
	};
}

/** "https://www.linkedin.com/in/maya-chen/" → "linkedin.com/in/maya-chen". */
function shortUrl(value: string): string {
	return value
		.trim()
		.replace(/^https?:\/\/(www\.)?/i, '')
		.replace(/[?#].*$/, '')
		.replace(/\/+$/, '');
}

/** "a person", "an organization". */
function aKind(kind: KnowledgeKind): string {
	const word = (KNOWLEDGE_KIND_DEFINITIONS[kind]?.label ?? kind).toLowerCase();
	return `${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word}`;
}

/** Compare the whole international number, including its country code. */
function phoneKey(value: string): string {
	return normalizePhone(value) ?? value;
}

/** Where a detail came from when no import or research run made it. */
const VIA_ORIGIN: Record<string, string> = {
	import: 'A contact import',
	chat: 'A chat',
	mcp: 'An agent',
	enrichment: 'Research',
	task: 'Your tasks',
	backfill: 'Your tasks',
	system: 'Your docs',
	manual: 'Added by you'
};
const SOURCE_ORIGIN: Record<string, string> = {
	task: 'Task',
	document: 'Doc',
	chat: 'Chat',
	web: 'Web',
	youtube: 'YouTube'
};

/** What the duplicates review reads about each entry, loaded once (loadReviewMaterial). */
interface ReviewMaterial {
	rows: Array<{ id: string; summary: string | null; created_at: string; created_via: string }>;
	facts: Map<
		string,
		Array<{
			predicate: string;
			object_entity_id: string | null;
			value_text: string | null;
			qualifiers: Record<string, unknown> | null;
		}>
	>;
	/** entity id → "task:<id>" for every task, doc or other record it is on. */
	records: Map<string, Set<string>>;
	named: Map<string, EntityRow>;
}

function dbError(context: string, error: unknown): KnowledgeStoreError {
	const message =
		error && typeof error === 'object' && 'message' in error
			? String((error as { message: unknown }).message)
			: String(error);
	return new KnowledgeStoreError(`${context}: ${message}`, 'DB', error);
}

/**
 * The database refuses a "part of" link that would make an entry part of itself (SQLSTATE from
 * the loop guard in 20261203020100_knowledge_org_tree.sql). It is the caller's to fix, never a
 * database failure.
 */
const PART_OF_LOOP_CODE = 'KLOOP';
export const PART_OF_LOOP_MESSAGE =
	'One of these already sits under the other, so this would make an entry part of itself.';
function isPartOfLoop(error: unknown): boolean {
	return Boolean(
		error &&
			typeof error === 'object' &&
			(error as { code?: unknown }).code === PART_OF_LOOP_CODE
	);
}

/** "Don't save" on an entry that is no longer (or never was) only a web search's find. */
function notPartOfTheFind(): KnowledgeStoreError {
	return new KnowledgeStoreError(
		'This entry is part of your knowledge now. Open its card to remove it.',
		'NOT_FOUND'
	);
}

/** Fact identity used for deduplication (mirrors the generated dedupe_key column). */
function factIdentity(
	entityId: string,
	predicate: string,
	objectId: string | null,
	value: string | null
): string {
	return `${entityId}|${predicate}|${objectId ?? (value ?? '').trim().toLowerCase()}`;
}

export class KnowledgeStore {
	private readonly visible: string;

	constructor(
		private readonly db: KnowledgeDataClient,
		readonly userId: string
	) {
		if (!UUID.test(userId)) throw new KnowledgeStoreError('Invalid user id', 'INVALID');
		this.visible = `scope.eq.public,owner_user_id.eq.${userId}`;
	}

	// -------------------------------------------------------------------------
	// Self

	private selfId: string | null = null;

	/** The user's own person entity, created on first use. */
	async ensureSelf(): Promise<string> {
		if (this.selfId) return this.selfId;
		const { data, error } = await this.db
			.from('knowledge_entities')
			.select('id')
			.eq('owner_user_id', this.userId)
			.eq('is_self', true)
			.maybeSingle();
		if (error) throw dbError('Load self', error);
		if (data?.id) {
			this.selfId = data.id as string;
			return this.selfId;
		}
		const { data: user } = await this.db
			.from('users')
			.select('name')
			.eq('id', this.userId)
			.maybeSingle();
		const name = (user?.name as string | null)?.trim() || 'Me';
		const { data: created, error: insertError } = await this.db
			.from('knowledge_entities')
			.insert({
				kind: 'person',
				name,
				scope: 'private',
				owner_user_id: this.userId,
				is_self: true,
				created_via: 'system'
			})
			.select('id')
			.single();
		if (insertError) {
			// Lost a race with another request: read the winner.
			const retry = await this.db
				.from('knowledge_entities')
				.select('id')
				.eq('owner_user_id', this.userId)
				.eq('is_self', true)
				.maybeSingle();
			if (retry.data?.id) {
				this.selfId = retry.data.id as string;
				return this.selfId;
			}
			throw dbError('Create self', insertError);
		}
		this.selfId = created.id as string;
		return this.selfId;
	}

	// -------------------------------------------------------------------------
	// Entity loading

	/** The user's own entity id if it exists (never creates it). */
	private async findSelfId(): Promise<string | null> {
		if (this.selfId) return this.selfId;
		const { data, error } = await this.db
			.from('knowledge_entities')
			.select('id')
			.eq('owner_user_id', this.userId)
			.eq('is_self', true)
			.maybeSingle();
		if (error) throw dbError('Load self', error);
		this.selfId = (data?.id as string | undefined) ?? null;
		return this.selfId;
	}

	/** Visible entities by id, following merges (up to three in a chain) to the survivor. */
	async loadEntities(ids: string[], depth = 0): Promise<Map<string, EntityRow>> {
		const out = new Map<string, EntityRow>();
		const rows = await mapChunks(
			unique(ids.filter((id) => UUID.test(id))),
			ID_CHUNK,
			async (group) => {
				const { data, error } = await this.db
					.from('knowledge_entities')
					.select(ENTITY_COLUMNS)
					.in('id', group)
					.or(this.visible);
				if (error) throw dbError('Load entities', error);
				return (data ?? []) as EntityRow[];
			}
		);
		const redirects = new Map<string, string>();
		for (const row of rows) {
			if (row.status === 'merged' && row.merged_into_id)
				redirects.set(row.id, row.merged_into_id);
			else if (row.status !== 'hidden' || row.owner_user_id === this.userId)
				out.set(row.id, row);
		}
		if (redirects.size && depth < 3) {
			const targets = await this.loadEntities([...redirects.values()], depth + 1);
			for (const [from, to] of redirects) {
				const target = targets.get(to);
				if (target) out.set(from, target);
			}
		}
		return out;
	}

	async getSummaries(ids: string[]): Promise<Map<string, KnowledgeEntitySummary>> {
		const rows = await this.loadEntities(ids);
		return new Map([...rows].map(([id, row]) => [id, summarize(row)]));
	}

	// -------------------------------------------------------------------------
	// Writes

	async record(
		batch: KnowledgeWriteBatch,
		options: KnowledgeWriteOptions
	): Promise<KnowledgeWriteReceipt> {
		const receipt: KnowledgeWriteReceipt = {
			entities: [],
			facts: { added: 0, existing: 0, superseded: 0, suggested: 0 },
			sources: 0,
			links: 0,
			merge_candidates: 0,
			problems: []
		};
		const entities = batch.entities ?? [];
		const facts = batch.facts ?? [];
		if (entities.length > MAX_BATCH_ENTITIES || facts.length > MAX_BATCH_FACTS) {
			throw new KnowledgeStoreError(
				`Batch too large (max ${MAX_BATCH_ENTITIES} entities, ${MAX_BATCH_FACTS} facts).`,
				'INVALID'
			);
		}

		const refs = new Set<string>();
		for (const entity of entities) {
			if (!entity.ref || refs.has(entity.ref)) {
				throw new KnowledgeStoreError(
					`Entity refs must be present and unique ("${entity.ref}").`,
					'INVALID'
				);
			}
			refs.add(entity.ref);
		}

		const resolved = await serializePerUser(this.userId, () =>
			this.resolveEntities(batch, options, receipt)
		);
		if (options.dryRun) return receipt;
		const sourceIds = await this.insertSources(batch, receipt);
		// Entities created by this batch can't have facts yet: skip loading theirs.
		const created = new Set(
			receipt.entities.filter((e) => e.matched === 'created').map((e) => e.id)
		);
		await this.writeFacts(batch, options, resolved, sourceIds, receipt, created);
		await this.writeLinks(batch, options, resolved, receipt);
		return receipt;
	}

	/** Map every batch ref to an entity id: by id, self, identity key, name, or a new row. */
	private async resolveEntities(
		batch: KnowledgeWriteBatch,
		options: KnowledgeWriteOptions,
		receipt: KnowledgeWriteReceipt
	): Promise<Map<string, EntityRow>> {
		const byRef = new Map<string, EntityRow>();
		const match = new Map<string, KnowledgeEntityMatch>();
		const entities = batch.entities ?? [];

		// 1. Explicit ids and self.
		const explicit = entities.filter((e) => e.id);
		if (explicit.length) {
			const rows = await this.loadEntities(explicit.map((e) => e.id!));
			for (const e of explicit) {
				const row = rows.get(e.id!);
				if (row) {
					byRef.set(e.ref, row);
					match.set(e.ref, 'id');
				} else {
					receipt.problems.push({ ref: e.ref, message: `Entity ${e.id} not found.` });
				}
			}
		}
		const dryRun = options.dryRun === true;
		const runStamp = options.trackRun && options.runId ? { run_id: options.runId } : {};
		// A dry run saves nothing: an entity it would create is a placeholder with no real id.
		const placeholder = (ref: string, e: KnowledgeWriteEntity): EntityRow => ({
			id: `new:${ref}`,
			kind: e.kind,
			name: e.name.trim().slice(0, 300),
			summary: e.summary?.trim().slice(0, 300) || null,
			scope: 'private',
			is_self: Boolean(e.self),
			image_url: e.image_url ?? null,
			status: 'active',
			merged_into_id: null,
			owner_user_id: this.userId
		});
		if (entities.some((e) => e.self && !e.id)) {
			const selfId = dryRun ? await this.findSelfId() : await this.ensureSelf();
			const first = entities.find((e) => e.self && !e.id)!;
			const self = selfId
				? (await this.loadEntities([selfId])).get(selfId)!
				: placeholder(first.ref, first);
			for (const e of entities.filter((x) => x.self && !x.id)) {
				byRef.set(e.ref, self);
				match.set(e.ref, 'self');
			}
		}

		// 2. Identity keys.
		const keysByRef = new Map<string, KnowledgeKey[]>();
		for (const e of entities) {
			if (byRef.has(e.ref) || (e.id && !byRef.has(e.ref))) continue;
			if (!isKnowledgeKind(e.kind)) {
				receipt.problems.push({ ref: e.ref, message: `Unknown kind "${e.kind}".` });
				continue;
			}
			const keys = (e.keys ?? [])
				.map((k) => normalizeKnowledgeKey(k))
				.filter((k): k is KnowledgeKey => Boolean(k));
			if (keys.length) keysByRef.set(e.ref, keys);
		}
		const entityByRef = new Map(entities.map((e) => [e.ref, e]));
		const candidatePairs: Array<{ ref: string; existing: string; reason?: string }> = [];
		const keyOwners = await this.lookupKeys([...keysByRef.values()].flat());
		const keyEntityIds = unique([...keyOwners.values()]);
		const keyEntities = await this.loadEntities(keyEntityIds);
		const aliasOf = new Map<string, string>();
		const imports = new Set<string>();
		if (options.via === 'import') {
			const contacts = entities.filter(
				(e) => e.kind === 'person' && !e.id && !e.self && !byRef.has(e.ref)
			);
			const matches = await this.lookupPrivateNames(contacts.map((e) => e.name));
			const byName = new Map(
				[...matches].map(([name, rows]) => [
					name,
					rows.filter((row) => row.kind === 'person' && !row.is_self).map((row) => row.id)
				])
			);
			const weakValues = unique(
				contacts.flatMap((e) =>
					(keysByRef.get(e.ref) ?? [])
						.filter((k) => k.type === 'email' || k.type === 'phone')
						.map((k) => k.value)
				)
			);
			const sharedFacts = await mapChunks(weakValues, ID_CHUNK, (group) =>
				this.readAll<{
					entity_id: string;
					predicate: 'email' | 'phone';
					value_text: string;
				}>('Look up contact evidence', () =>
					this.db
						.from('knowledge_facts')
						.select('entity_id,predicate,value_text')
						.eq('owner_user_id', this.userId)
						.eq('status', 'active')
						.in('predicate', ['email', 'phone'])
						.in('value_text', group)
						.order('id')
				)
			);
			const factEntities = await this.loadEntities(
				unique(sharedFacts.map((f) => f.entity_id))
			);
			const all = new Map(
				[...keyEntities.values(), ...factEntities.values(), ...[...matches.values()].flat()]
					.filter(
						(row) => row.kind === 'person' && row.status === 'active' && !row.is_self
					)
					.map((row) => [row.id, row])
			);
			const held = await this.loadPrivateKeyTypes([...all.keys()]);
			const people = [...all.values()].map((row) => ({
				id: row.id,
				name: row.name,
				keys: [...(held.get(row.id) ?? [])].flatMap(([type, values]) =>
					[...values].map((value) => ({ type: type as KnowledgeKey['type'], value }))
				)
			}));
			// A visible public key may identify a person before the owner has a private key.
			const peopleById = new Map(people.map((p) => [p.id, p]));
			for (const fact of sharedFacts)
				peopleById
					.get(fact.entity_id)
					?.keys.push({ type: fact.predicate, value: fact.value_text });
			for (const keys of keysByRef.values())
				for (const key of keys) {
					const owner = keyOwners.get(key.type + ':' + key.value);
					if (owner && all.get(owner)?.scope === 'public')
						peopleById.get(owner)?.keys.push(key);
				}
			for (const choice of planContactIdentities(
				contacts.map((e) => ({
					ref: e.ref,
					name: e.name,
					keys: keysByRef.get(e.ref) ?? []
				})),
				people,
				byName
			)) {
				imports.add(choice.ref);
				if (choice.target.startsWith('new:')) {
					const first = choice.target.slice(4);
					if (first !== choice.ref) aliasOf.set(choice.ref, first);
				} else {
					byRef.set(choice.ref, all.get(choice.target)!);
					match.set(choice.ref, 'key');
				}
				for (const existing of choice.questions)
					candidatePairs.push({ ref: choice.ref, existing, reason: choice.reason });
			}
		}

		for (const [ref, keys] of keysByRef) {
			if (imports.has(ref)) continue;
			const incoming = entityByRef.get(ref)!;
			for (const key of keys) {
				const id = keyOwners.get(`${key.type}:${key.value}`);
				const row = id ? keyEntities.get(id) : undefined;
				if (!row || row.kind !== incoming.kind) continue;
				// A household phone or shared inbox can belong to several people: those keys
				// identify a person only when the names agree. Otherwise ask "same person?".
				if (!sameHolder(incoming.kind, key.type, incoming.name, row.name)) {
					candidatePairs.push({ ref, existing: row.id });
					continue;
				}
				byRef.set(ref, row);
				match.set(ref, 'key');
				break;
			}
		}

		// Refs in one batch that share an identity key are one entity (the same contact twice in a
		// file). Later refs alias the first.
		const firstByKey = new Map<string, string>();
		for (const [ref, keys] of keysByRef) {
			if (byRef.has(ref)) continue;
			if (imports.has(ref)) continue;
			const incoming = entityByRef.get(ref)!;
			const seenAs = keys
				.map((key) => firstByKey.get(`${incoming.kind}|${key.type}:${key.value}`))
				.find(
					(first, i) =>
						first &&
						sameHolder(
							incoming.kind,
							keys[i]!.type,
							incoming.name,
							entityByRef.get(first)!.name
						)
				);
			if (seenAs) {
				aliasOf.set(ref, seenAs);
				continue;
			}
			for (const key of keys) {
				const id = `${incoming.kind}|${key.type}:${key.value}`;
				if (!firstByKey.has(id)) firstByKey.set(id, ref);
			}
		}

		// Readers reuse an unambiguous name or a choice for this record. An unresolved name
		// must not create a third contact or route the rest of the record's facts to either one.
		const ownNotes =
			options.via === 'task' || options.via === 'backfill' || options.via === 'system';
		const singleNamesOk = ownNotes;
		const unresolved = entities.filter(
			(e) =>
				!imports.has(e.ref) &&
				!byRef.has(e.ref) &&
				!aliasOf.has(e.ref) &&
				!e.id &&
				isKnowledgeKind(e.kind)
		);
		const nameMatches = await this.lookupPrivateNames(unresolved.map((e) => e.name));
		if (ownNotes && batch.links?.length) {
			const shortNames = unique(
				unresolved
					.filter((e) => e.kind === 'person')
					.map((e) => normalizeKnowledgeName(e.name))
					.filter((n) => n.length >= 2 && !n.includes(' '))
			);
			await inParallel(shortNames, async (name) => {
				const literal = name.replace(/[\\%_]/g, '\\$&');
				const matches = await Promise.all(
					[literal + ' %', '% ' + literal].map((pattern) =>
						this.readAll<EntityRow>('Look up short name', () =>
							this.db
								.from('knowledge_entities')
								.select(ENTITY_COLUMNS)
								.eq('owner_user_id', this.userId)
								.eq('kind', 'person')
								.eq('status', 'active')
								.eq('is_self', false)
								.like('normalized_name', pattern)
								.order('id')
						)
					)
				);
				const exact = nameMatches.get(name) ?? [];
				const candidates = new Map([...exact, ...matches.flat()].map((e) => [e.id, e]));
				if (
					[...candidates.values()].filter((e) => e.kind === 'person' && !e.is_self)
						.length > 1
				)
					nameMatches.set(name, [...candidates.values()]);
			});
		}
		const heldKeys = await this.loadPrivateKeyTypes(
			unique([...nameMatches.values()].flat().map((row) => row.id))
		);
		const blocked = new Set<string>();
		const reviewLinks = ownNotes
			? (batch.links ?? []).filter(
					(link) => link.record_kind === 'task' || link.record_kind === 'document'
				)
			: [];
		const reviews = new Map<
			string,
			{ status: string; resolved_entity_id: string | null; candidate_ids: string[] }
		>();
		const reviewKey = (link: (typeof reviewLinks)[number], kind: string, name: string) =>
			[link.record_kind, link.record_id, kind, normalizeKnowledgeName(name)].join('|');
		for (const record of new Map(
			reviewLinks.map((l) => [l.record_kind + '|' + l.record_id, l])
		).values()) {
			const { data, error } = await this.db
				.from('knowledge_name_mentions')
				.select('kind,normalized_name,status,resolved_entity_id,candidate_ids')
				.eq('owner_user_id', this.userId)
				.eq('record_kind', record.record_kind)
				.eq('record_id', record.record_id);
			if (error) throw dbError('Load mention decisions', error);
			for (const m of data ?? [])
				reviews.set(reviewKey(record, m.kind, m.normalized_name), m);
		}
		const rememberAmbiguity = async (e: KnowledgeWriteEntity, matches: EntityRow[]) => {
			if (!ownNotes || (e.kind !== 'person' && e.kind !== 'org')) return false;
			const links = reviewLinks.filter((link) => link.entity === e.ref);
			const decisions = links.map((link) => reviews.get(reviewKey(link, e.kind, e.name)));
			if (matches.length < 2 && !decisions.some(Boolean)) return false;
			// Use structured, record-grounded phone/email facts only when all supplied values
			// identify the same candidate and none is shared by another candidate.
			const evidence = (batch.facts ?? []).filter(
				(f) =>
					f.subject === e.ref &&
					(f.predicate === 'email' || f.predicate === 'phone') &&
					f.value &&
					f.status !== 'suggested'
			);
			if (evidence.length && !decisions.some(Boolean)) {
				const facts = await mapChunks(
					matches.map((row) => row.id),
					ID_CHUNK,
					(group) =>
						this.readAll<{ entity_id: string; predicate: string; value_text: string }>(
							'Check mention evidence',
							() =>
								this.db
									.from('knowledge_facts')
									.select('entity_id,predicate,value_text')
									.eq('owner_user_id', this.userId)
									.eq('status', 'active')
									.in('predicate', ['email', 'phone'])
									.in('entity_id', group)
									.order('id')
						)
				);
				const holders = evidence.map(
					(f) =>
						new Set(
							facts
								.filter(
									(row) =>
										row.predicate === f.predicate &&
										row.value_text ===
											normalizeKnowledgeValue(
												f.predicate as 'email' | 'phone',
												String(f.value)
											)
								)
								.map((row) => row.entity_id)
						)
				);
				const chosen = matches.find((row) =>
					holders.every((ids) => ids.size === 1 && ids.has(row.id))
				);
				if (chosen) {
					byRef.set(e.ref, chosen);
					match.set(e.ref, 'key');
					return true;
				}
			}

			blocked.add(e.ref);
			const picked = decisions[0]?.resolved_entity_id;
			if (
				picked &&
				decisions.every((d) => d?.status === 'resolved' && d.resolved_entity_id === picked)
			) {
				const chosen = (await this.loadEntities([picked])).get(picked);
				if (chosen?.status === 'active' && chosen.kind === e.kind) {
					byRef.set(e.ref, chosen);
					match.set(e.ref, 'id');
					return true;
				}
			}
			const candidateIds = unique([
				...matches.map((r) => r.id),
				...decisions.flatMap((d) => d?.candidate_ids ?? [])
			]);
			(receipt.unresolved_refs ??= []).push(e.ref);
			receipt.unresolved_ids = unique([...(receipt.unresolved_ids ?? []), ...candidateIds]);
			if (!dryRun)
				for (const link of links) {
					const decision = reviews.get(reviewKey(link, e.kind, e.name));
					if (decision && decision.status !== 'pending') continue;
					const key = {
						owner_user_id: this.userId,
						record_kind: link.record_kind,
						record_id: link.record_id,
						kind: e.kind,
						normalized_name: normalizeKnowledgeName(e.name)
					};
					const evidence = { quote: link.quote ?? null, candidate_ids: candidateIds };
					const saved = await this.db.from('knowledge_name_mentions').upsert(
						{ ...key, name: e.name, ...evidence },
						{
							onConflict: 'owner_user_id,record_kind,record_id,kind,normalized_name',
							ignoreDuplicates: true
						}
					);
					if (saved.error) throw dbError('Queue ambiguous name', saved.error);
					if (decision) {
						let update = this.db
							.from('knowledge_name_mentions')
							.update({ ...evidence, updated_at: new Date().toISOString() })
							.eq('status', 'pending');
						for (const [field, value] of Object.entries(key))
							update = update.eq(field, value);
						const { error } = await update;
						if (error) throw dbError('Refresh mention candidates', error);
					}
				}
			return true;
		};
		const asked = new Set<string>();
		for (const e of unresolved) {
			const ownKeys = keysByRef.get(e.ref) ?? [];
			const existing = (nameMatches.get(normalizeKnowledgeName(e.name)) ?? []).filter(
				(row) =>
					row.kind === e.kind &&
					!row.is_self &&
					!ownKeys.some((key) => {
						const held = heldKeys.get(row.id)?.get(key.type);
						return STRONG_KEY_TYPES.has(key.type) && held && !held.has(key.value);
					})
			);
			if (await rememberAmbiguity(e, existing)) continue;
			if (!existing.length) continue;
			const reusable = e.kind !== 'person' || isSpecificPersonName(e.name) || singleNamesOk;
			if (reusable && existing.length === 1) {
				// Within this batch, the first ref to claim an entry fixes its strong keys.
				const claimed = heldKeys.get(existing[0]!.id) ?? new Map<string, Set<string>>();
				const clash = ownKeys.some((key) => {
					const held = claimed.get(key.type);
					return STRONG_KEY_TYPES.has(key.type) && held && !held.has(key.value);
				});
				if (clash) continue;
				for (const key of ownKeys) {
					if (STRONG_KEY_TYPES.has(key.type) && !claimed.has(key.type))
						claimed.set(key.type, new Set([key.value]));
				}
				heldKeys.set(existing[0]!.id, claimed);
				byRef.set(e.ref, existing[0]!);
				match.set(e.ref, 'name');
			} else {
				candidatePairs.push({ ref: e.ref, existing: existing[0]!.id });
				asked.add(e.ref);
			}
		}

		// 3b. Organizations also match on their folded name: "The Cadre" is "Cadre", and
		// "Magnum-LPL" is "Magnum/LPL". The oldest entry wins. People never fold by name.
		const foldTargets = unresolved.filter(
			(e) => e.kind === 'org' && !blocked.has(e.ref) && !byRef.has(e.ref) && !asked.has(e.ref)
		);
		if (foldTargets.length) {
			const folded = await this.lookupPrivateOrgFolds(foldTargets.map((e) => e.name));
			const foldedIds = unique([...folded.values()].flat().map((row) => row.id));
			const foldedKeys = foldTargets.some((e) => keysByRef.has(e.ref))
				? await this.loadPrivateKeyTypes(foldedIds)
				: new Map<string, Map<string, Set<string>>>();
			for (const e of foldTargets) {
				const fold = foldOrgName(e.name);
				if (!fold) continue;
				const ownKeys = keysByRef.get(e.ref) ?? [];
				const compatible = (folded.get(fold) ?? []).filter(
					(candidate) =>
						!ownKeys.some((key) => {
							const held = foldedKeys.get(candidate.id)?.get(key.type);
							return STRONG_KEY_TYPES.has(key.type) && held && !held.has(key.value);
						})
				);
				if (await rememberAmbiguity(e, compatible)) continue;
				const row = compatible[0];
				if (!row) continue;
				byRef.set(e.ref, row);
				match.set(e.ref, 'name');
			}
		}

		// Two refs in one batch with the same kind + name (and no key) share one entity.
		const batchNames = new Map<string, string>();
		for (const e of entities) {
			if (
				blocked.has(e.ref) ||
				imports.has(e.ref) ||
				byRef.has(e.ref) ||
				aliasOf.has(e.ref) ||
				e.id ||
				!isKnowledgeKind(e.kind)
			)
				continue;
			const reusable = e.kind !== 'person' || isSpecificPersonName(e.name) || singleNamesOk;
			if (!reusable || keysByRef.has(e.ref)) continue;
			const key = `${e.kind}|${
				(e.kind === 'org' ? foldOrgName(e.name) : null) ?? normalizeKnowledgeName(e.name)
			}`;
			const first = batchNames.get(key);
			if (first) aliasOf.set(e.ref, first);
			else batchNames.set(key, e.ref);
		}

		// 4. Create the rest. A name the user removed stays removed: a reader that meets it
		// again (a re-read task, a chat wrap-up, a web search) does not file it a second time.
		let toCreate = entities.filter(
			(e) =>
				!blocked.has(e.ref) &&
				!byRef.has(e.ref) &&
				!e.id &&
				isKnowledgeKind(e.kind) &&
				!aliasOf.has(e.ref) &&
				e.name?.trim()
		);
		if (READER_VIAS.has(options.via) && toCreate.length) {
			const removed = await this.lookupRemovedNames(toCreate);
			if (removed.size) {
				toCreate = toCreate.filter((e) => {
					if (!removed.has(e.ref)) return true;
					receipt.problems.push({
						ref: e.ref,
						message: `"${e.name.trim()}" was removed from your knowledge, so it was not added again.`
					});
					return false;
				});
			}
		}
		// The row and its deterministic ID are inserted together. Retrying a partially written
		// import (including from another web process) retrieves the original observation.
		if (!dryRun && imports.size) {
			const observations = toCreate.flatMap((e) => {
				const id =
					imports.has(e.ref) &&
					contactObservationId(this.userId, keysByRef.get(e.ref) ?? []);
				return id ? [{ e, id }] : [];
			});
			const observedRefs = new Set(observations.map((o) => o.e.ref));
			for (const group of chunk(observations, PAGE)) {
				const inserted = await this.db
					.from('knowledge_entities')
					.upsert(
						group.map(({ e, id }) => ({
							id,
							kind: 'person',
							name: e.name.trim().slice(0, 300),
							summary: e.summary?.trim().slice(0, 300) || null,
							image_url: e.image_url ?? null,
							scope: 'private',
							owner_user_id: this.userId,
							created_via: 'import',
							...runStamp
						})),
						{ onConflict: 'id', ignoreDuplicates: true }
					)
					.select(ENTITY_COLUMNS);
				if (inserted.error) throw dbError('Save contact observations', inserted.error);
				const fresh = new Map(
					((inserted.data as EntityRow[]) ?? []).map((row) => [row.id, row])
				);
				const prior = await this.loadEntities(
					group.map((o) => o.id).filter((id) => !fresh.has(id))
				);
				for (const { e, id } of group) {
					const row = fresh.get(id) ?? prior.get(id);
					if (!row || row.status !== 'active') continue;
					byRef.set(e.ref, row);
					match.set(e.ref, fresh.has(id) ? 'created' : 'key');
				}
			}
			toCreate = toCreate.filter((e) => !observedRefs.has(e.ref));
		}
		for (const group of chunk(toCreate, PAGE)) {
			if (dryRun) {
				for (const e of group) {
					byRef.set(e.ref, placeholder(e.ref, e));
					match.set(e.ref, 'created');
				}
				continue;
			}
			const { data, error } = await this.db
				.from('knowledge_entities')
				.insert(
					group.map((e) => ({
						kind: e.kind,
						name: e.name.trim().slice(0, 300),
						summary: e.summary?.trim().slice(0, 300) || null,
						image_url: e.image_url ?? null,
						scope: 'private',
						owner_user_id: this.userId,
						created_via: options.via,
						...runStamp
					}))
				)
				.select(ENTITY_COLUMNS);
			if (error) throw dbError('Create entities', error);
			((data ?? []) as EntityRow[]).forEach((row, i) => {
				byRef.set(group[i]!.ref, row);
				match.set(group[i]!.ref, 'created');
			});
		}
		for (const [ref, first] of aliasOf) {
			const row = byRef.get(first);
			if (row) {
				byRef.set(ref, row);
				match.set(ref, match.get(first) ?? 'created');
			}
		}

		// Fill an empty summary on the user's own entities.
		const summaryUpdates = entities.filter((e) => {
			const row = byRef.get(e.ref);
			return (
				!dryRun &&
				e.summary &&
				row &&
				row.owner_user_id === this.userId &&
				!row.summary &&
				match.get(e.ref) !== 'created'
			);
		});
		await inParallel(summaryUpdates, async (e) => {
			const row = byRef.get(e.ref)!;
			const summary = e.summary!.trim().slice(0, 300);
			await this.db
				.from('knowledge_entities')
				.update({ summary })
				.eq('id', row.id)
				.eq('owner_user_id', this.userId);
			row.summary = summary;
		});

		// Keys for everything resolved (private to the user; public entities get private keys).
		const keyRows: Array<Record<string, unknown>> = [];
		for (const [ref, keys] of keysByRef) {
			const row = byRef.get(ref);
			if (!row) continue;
			for (const key of keys) {
				const owner = keyOwners.get(`${key.type}:${key.value}`);
				if (owner && owner !== row.id) continue;
				keyRows.push({
					entity_id: row.id,
					key_type: key.type,
					key_value: key.value,
					scope: 'private',
					owner_user_id: this.userId,
					...runStamp
				});
			}
		}
		if (!dryRun) await this.insertKeys(keyRows);

		// Same-name people that were not merged automatically.
		const mergeRows = candidatePairs
			.map(({ ref, existing: other, reason }) => {
				const existing = other.startsWith('new:') ? byRef.get(other.slice(4))?.id : other;
				if (!existing) return null;
				const row = byRef.get(ref);
				if (!row || row.id === existing) return null;
				// Pairs are stored in a fixed order so one unique constraint covers both ways.
				const [a, b] = existing < row.id ? [existing, row.id] : [row.id, existing];
				return {
					owner_user_id: this.userId,
					entity_a: a,
					entity_b: b,
					reason: reason ?? `Same name: "${row.name}"`,
					score: 0.6
				};
			})
			.filter(Boolean) as Array<Record<string, unknown>>;
		const pairs = [
			...new Map(mergeRows.map((r) => [`${r.entity_a}|${r.entity_b}`, r])).values()
		];
		for (const group of chunk(pairs, PAGE)) {
			if (dryRun) {
				receipt.merge_candidates += group.length;
				continue;
			}
			const { data, error } = await this.db
				.from('knowledge_merge_candidates')
				.upsert(group, {
					onConflict: 'owner_user_id,entity_a,entity_b',
					ignoreDuplicates: true
				})
				.select('id');
			if (error) throw dbError('Save merge candidates', error);
			receipt.merge_candidates += (data ?? []).length;
		}

		for (const e of entities) {
			const row = byRef.get(e.ref);
			if (row) {
				receipt.entities.push({
					ref: e.ref,
					id: row.id,
					kind: row.kind,
					name: row.name,
					matched: match.get(e.ref) ?? 'created'
				});
			}
		}
		return byRef;
	}

	/** key "type:value" → entity id; the user's private key wins over a public one. */
	private async lookupKeys(keys: KnowledgeKey[]): Promise<Map<string, string>> {
		const out = new Map<string, string>();
		type KeyRow = { entity_id: string; key_type: string; key_value: string; scope: string };
		const rows = await mapChunks(unique(keys.map((k) => k.value)), ID_CHUNK, async (group) => {
			const { data, error } = await this.db
				.from('knowledge_entity_keys')
				.select('entity_id, key_type, key_value, scope')
				.in('key_value', group)
				.or(this.visible);
			if (error) throw dbError('Look up keys', error);
			return (data ?? []) as KeyRow[];
		});
		for (const row of rows) {
			const id = `${row.key_type}:${row.key_value}`;
			if (!out.has(id) || row.scope === 'private') out.set(id, row.entity_id);
		}
		return out;
	}

	private async lookupPrivateNames(names: string[]): Promise<Map<string, EntityRow[]>> {
		const out = new Map<string, EntityRow[]>();
		const normalized = unique(names.map(normalizeKnowledgeName).filter(Boolean));
		const rows = await mapChunks(normalized, ID_CHUNK, (group) =>
			this.readAll<EntityRow & { normalized_name: string }>('Look up names', () =>
				this.db
					.from('knowledge_entities')
					.select(ENTITY_COLUMNS + ', normalized_name, created_via, created_at')
					.eq('owner_user_id', this.userId)
					.in('status', ['active', 'merged'])
					.in('normalized_name', group)
					.order('id')
			)
		);
		for (const row of rows) {
			if (row.status !== 'active') continue;
			out.set(row.normalized_name, [...(out.get(row.normalized_name) ?? []), row]);
		}
		// A name that was folded into another entry ("Phil Valeo" merged into "Phillip Velayo",
		// tasker 167) resolves to the survivor, so re-reading the old spelling never brings the
		// old entry back. An active entry with the exact name still wins.
		const merged = rows.filter(
			(row) => row.status === 'merged' && row.merged_into_id && !out.has(row.normalized_name)
		);
		if (merged.length) {
			const targets = await this.loadEntities(merged.map((row) => row.id));
			for (const row of merged) {
				const target = targets.get(row.id);
				if (!target || target.owner_user_id !== this.userId || target.status !== 'active')
					continue;
				const list = out.get(row.normalized_name) ?? [];
				if (!list.some((r) => r.id === target.id))
					out.set(row.normalized_name, [
						...list,
						{ ...target, created_via: row.created_via }
					]);
			}
		}
		return out;
	}

	/** The user's own active organizations by folded name, oldest first. */
	private async lookupPrivateOrgFolds(names: string[]): Promise<Map<string, EntityRow[]>> {
		const out = new Map<string, EntityRow[]>();
		const folds = unique(
			names.map(foldOrgName).filter((fold): fold is string => Boolean(fold))
		);
		type Row = EntityRow & { normalized_org_name: string; created_at: string };
		const rows = await mapChunks(folds, ID_CHUNK, async (group) => {
			const { data, error } = await this.db
				.from('knowledge_entities')
				.select(ENTITY_COLUMNS + ', normalized_org_name, created_at')
				.eq('owner_user_id', this.userId)
				.eq('kind', 'org')
				.eq('status', 'active')
				.in('normalized_org_name', group);
			// A database without the folded column (migration 20261121231933) matches exact
			// names only, as before.
			if (error && (error as { code?: string }).code === '42703') return [] as Row[];
			if (error) throw dbError('Look up organizations', error);
			return (data ?? []) as Row[];
		});
		rows.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
		for (const row of rows) {
			if (!row.normalized_org_name) continue;
			out.set(row.normalized_org_name, [...(out.get(row.normalized_org_name) ?? []), row]);
		}
		return out;
	}

	/**
	 * Which of these new names the user already removed (hid on purpose, or the sorter dropped
	 * as "not a name"): same kind and the same name, or for an organization the same folded
	 * name. Entries hidden only as orphans don't count: those come back when the name does.
	 * Returns the refs to skip.
	 */
	private async lookupRemovedNames(
		incoming: Array<{ ref: string; kind: string; name: string }>
	): Promise<Set<string>> {
		const names = unique(incoming.map((e) => normalizeKnowledgeName(e.name)).filter(Boolean));
		const folds = unique(
			incoming
				.filter((e) => e.kind === 'org')
				.map((e) => foldOrgName(e.name))
				.filter((fold): fold is string => Boolean(fold))
		);
		type Row = {
			kind: string;
			normalized_name: string;
			normalized_org_name?: string | null;
			hidden_reason?: string | null;
		};
		const read = (column: 'normalized_name' | 'normalized_org_name', values: string[]) =>
			mapChunks(values, ID_CHUNK, async (group) => {
				const { data, error } = await this.db
					.from('knowledge_entities')
					.select('kind, normalized_name, normalized_org_name, hidden_reason')
					.eq('owner_user_id', this.userId)
					.eq('status', 'hidden')
					.in(column, group);
				// A database without hidden_reason or the folded column: nothing is blocked.
				if (error && (error as { code?: string }).code === '42703') return [] as Row[];
				if (error) throw dbError('Look up removed names', error);
				return (data ?? []) as Row[];
			});
		const rows = [
			...(await read('normalized_name', names)),
			...(folds.length ? await read('normalized_org_name', folds) : [])
		].filter((row) => row.hidden_reason !== 'orphan');
		if (!rows.length) return new Set();
		const byName = new Set(rows.map((row) => `${row.kind}|${row.normalized_name}`));
		const byFold = new Set(
			rows
				.filter((row) => row.kind === 'org' && row.normalized_org_name)
				.map((row) => row.normalized_org_name!)
		);
		const out = new Set<string>();
		for (const e of incoming) {
			const fold = e.kind === 'org' ? foldOrgName(e.name) : null;
			if (
				byName.has(`${e.kind}|${normalizeKnowledgeName(e.name)}`) ||
				(fold && byFold.has(fold))
			)
				out.add(e.ref);
		}
		return out;
	}

	/** For the user's own entities: key type → the values each one holds. */
	private async loadPrivateKeyTypes(
		entityIds: string[]
	): Promise<Map<string, Map<string, Set<string>>>> {
		const out = new Map<string, Map<string, Set<string>>>();
		type Row = { entity_id: string; key_type: string; key_value: string };
		const rows = await mapChunks(entityIds, ID_CHUNK, (group) =>
			this.readAll<Row>('Load keys', () =>
				this.db
					.from('knowledge_entity_keys')
					.select('entity_id,key_type,key_value')
					.in('entity_id', group)
					.eq('owner_user_id', this.userId)
					.order('id')
			)
		);
		for (const row of rows) {
			const byType = out.get(row.entity_id) ?? new Map<string, Set<string>>();
			byType.set(row.key_type, (byType.get(row.key_type) ?? new Set()).add(row.key_value));
			out.set(row.entity_id, byType);
		}
		return out;
	}

	/** Save identity keys; a key someone (or a concurrent write) already holds is skipped. */
	private async insertKeys(rows: Array<Record<string, unknown>>): Promise<void> {
		const seen = new Set<string>();
		const deduped = rows.filter((row) => {
			const id = `${row.key_type}:${row.key_value}`;
			if (seen.has(id)) return false;
			seen.add(id);
			return true;
		});
		for (const group of chunk(deduped, PAGE)) {
			const { error } = await this.db.from('knowledge_entity_keys').upsert(group, {
				onConflict: 'key_type,key_value,scope,owner_user_id',
				ignoreDuplicates: true
			});
			if (error) throw dbError('Save keys', error);
		}
	}

	private async insertSources(
		batch: KnowledgeWriteBatch,
		receipt: KnowledgeWriteReceipt
	): Promise<Map<string, string>> {
		const out = new Map<string, string>();
		let sources = batch.sources ?? [];
		// A BuildOS record (a task re-read after every edit) is one source, not one per write.
		const recordIds = unique(
			sources
				.filter((s) => s.type === 'task' && s.record_id && UUID.test(s.record_id))
				.map((s) => s.record_id!)
		);
		if (recordIds.length) {
			const { data, error } = await this.db
				.from('knowledge_sources')
				.select('id, record_id')
				.eq('owner_user_id', this.userId)
				.eq('source_type', 'task')
				.in('record_id', recordIds);
			if (error) throw dbError('Load sources', error);
			const existing = new Map(
				((data ?? []) as Array<{ id: string; record_id: string }>).map((r) => [
					r.record_id,
					r.id
				])
			);
			sources = sources.filter((s) => {
				const id = s.type === 'task' && s.record_id ? existing.get(s.record_id) : undefined;
				if (id) out.set(s.ref, id);
				return !id;
			});
		}
		for (const group of chunk(sources, PAGE)) {
			const { data, error } = await this.db
				.from('knowledge_sources')
				.insert(
					group.map((s) => ({
						scope: 'private',
						owner_user_id: this.userId,
						source_type: s.type,
						url: s.url?.slice(0, 2000) ?? null,
						title: s.title?.slice(0, 500) ?? null,
						record_id: s.record_id && UUID.test(s.record_id) ? s.record_id : null,
						published_at: s.published_at ?? null,
						content_hash: s.content_hash ?? null,
						meta: s.meta ?? {}
					}))
				)
				.select('id');
			if (error) throw dbError('Save sources', error);
			((data ?? []) as Array<{ id: string }>).forEach((row, i) =>
				out.set(group[i]!.ref, row.id)
			);
			receipt.sources += group.length;
		}
		return out;
	}

	private async writeFacts(
		batch: KnowledgeWriteBatch,
		options: KnowledgeWriteOptions,
		byRef: Map<string, EntityRow>,
		sourceIds: Map<string, string>,
		receipt: KnowledgeWriteReceipt,
		created: Set<string> = new Set()
	): Promise<void> {
		const facts = batch.facts ?? [];
		// Facts may name existing entity ids directly instead of refs.
		const directIds = unique(
			facts.flatMap((f) =>
				[f.subject, f.object].filter((x): x is string =>
					Boolean(x && !byRef.has(x) && UUID.test(x))
				)
			)
		);
		const direct = directIds.length
			? await this.loadEntities(directIds)
			: new Map<string, EntityRow>();
		const entityFor = (refOrId: string | undefined) =>
			refOrId ? (byRef.get(refOrId) ?? direct.get(refOrId) ?? null) : null;

		interface Planned {
			index: number;
			row: Record<string, unknown>;
			identity: string;
			cardinalityOne: boolean;
		}
		const planned: Planned[] = [];
		const citationsByIdentity = new Map<
			string,
			Array<{ source_id: string; quote: string | null; qualifiers: Record<string, unknown> }>
		>();

		facts.forEach((fact, index) => {
			const subject = entityFor(fact.subject);
			if (!subject) {
				if (receipt.unresolved_refs?.includes(fact.subject)) return;
				receipt.problems.push({
					fact: index,
					message: `Unknown subject "${fact.subject}".`
				});
				return;
			}
			const def = getKnowledgePredicate(fact.predicate);
			const object = fact.object ? entityFor(fact.object) : null;
			if (fact.object && !object) {
				if (receipt.unresolved_refs?.includes(fact.object)) return;
				receipt.problems.push({ fact: index, message: `Unknown object "${fact.object}".` });
				return;
			}
			const hasValue =
				fact.value !== undefined && fact.value !== null && String(fact.value).trim() !== '';
			const shapeProblem = checkKnowledgeFactShape({
				predicate: fact.predicate,
				subjectKind: subject.kind,
				objectKind: object?.kind ?? null,
				hasValue
			});
			if (shapeProblem || !def) {
				receipt.problems.push({
					fact: index,
					message: shapeProblem ?? 'Unknown predicate.'
				});
				return;
			}
			if (object && object.id === subject.id) return;
			if (subject.scope === 'private' && subject.owner_user_id !== this.userId) return;
			if (object && object.scope === 'private' && object.owner_user_id !== this.userId)
				return;

			let valueText: string | null = null;
			let identityKeys: KnowledgeKey[] = [];
			if (!object) {
				valueText = normalizeKnowledgeValue(def.valueType, fact.value as string | number);
				if (!valueText) {
					receipt.problems.push({
						fact: index,
						message: `"${String(fact.value).slice(0, 80)}" is not a valid ${def.valueType} for ${def.key}.`
					});
					return;
				}
				const social = def.key === 'profile_url' ? socialProfileKey(valueText) : null;
				identityKeys = [
					...keysForKnowledgeValue(def.key, valueText),
					...(social ? [social] : [])
				];
			}
			const identity = factIdentity(subject.id, def.key, object?.id ?? null, valueText);
			const qualifiers = profilePlatform(
				def.key,
				valueText,
				sanitizeQualifiers(fact.qualifiers, def.qualifierKeys)
			);
			const citations = (fact.sources ?? []).flatMap((ref) => {
				const source_id = sourceIds.get(ref);
				return source_id
					? [{ source_id, quote: fact.quote?.trim().slice(0, 1000) || null, qualifiers }]
					: [];
			});
			const priorCitations = citationsByIdentity.get(identity);
			if (priorCitations) {
				priorCitations.push(...citations);
				return;
			}
			citationsByIdentity.set(identity, citations);

			const confidence =
				typeof fact.confidence === 'number' && fact.confidence >= 0 && fact.confidence <= 1
					? fact.confidence
					: undefined;
			planned.push({
				index,
				identity,
				cardinalityOne: def.cardinality === 'one' && !object,
				row: {
					entity_id: subject.id,
					predicate: def.key,
					object_entity_id: object?.id ?? null,
					value_text: valueText,
					identity_keys: identityKeys,
					qualifiers,
					scope: 'private',
					owner_user_id: this.userId,
					status: fact.status === 'suggested' ? 'suggested' : 'active',
					...(confidence !== undefined ? { confidence } : {}),
					valid_from: isoDateOrNull(fact.valid_from),
					valid_to: isoDateOrNull(fact.valid_to),
					created_via: options.via,
					run_id: options.runId ?? null
				}
			});
		});

		if (!planned.length) return;

		// Existing private facts for the touched subjects (not ones this batch just created).
		const subjectIds = unique(planned.map((p) => p.row.entity_id as string)).filter(
			(id) => !created.has(id)
		);
		const existing = new Map<string, FactRow>();
		const singleValued = new Map<string, FactRow[]>();
		const existingRows = await mapChunks(subjectIds, ID_CHUNK, async (group) => {
			const rows: FactRow[] = [];
			// The step and the stop test must match the page size, or rows past the first page
			// are never read.
			for (let from = 0; ; from += PAGE) {
				const { data, error } = await this.db
					.from('knowledge_facts')
					.select(FACT_COLUMNS)
					.in('entity_id', group)
					.eq('owner_user_id', this.userId)
					.order('id')
					.range(from, from + PAGE - 1);
				if (error) throw dbError('Load existing facts', error);
				rows.push(...((data ?? []) as FactRow[]));
				if ((data ?? []).length < PAGE) break;
			}
			return rows;
		});
		// People who already have an employer on record (fillOnly: a second one is a suggestion).
		const employed = new Set<string>();
		for (const row of existingRows) {
			if (row.predicate === 'works_at' && row.status === 'active')
				employed.add(row.entity_id);
			existing.set(
				factIdentity(row.entity_id, row.predicate, row.object_entity_id, row.value_text),
				row
			);
			if (!row.object_entity_id && row.status === 'active') {
				const key = `${row.entity_id}|${row.predicate}`;
				singleValued.set(key, [...(singleValued.get(key) ?? []), row]);
			}
		}

		// A single-valued predicate ("headline") can arrive several times in one batch (research
		// found three headlines). The most confident one becomes current; the rest are suggestions.
		const singleKey = (plan: Planned) => `${plan.row.entity_id}|${plan.row.predicate}`;
		const confidenceOf = (plan: Planned) => Number(plan.row.confidence ?? 0.5);
		const bestSingle = new Map<string, Planned>();
		for (const plan of planned) {
			if (!plan.cardinalityOne || plan.row.status !== 'active') continue;
			const best = bestSingle.get(singleKey(plan));
			if (!best || confidenceOf(plan) > confidenceOf(best))
				bestSingle.set(singleKey(plan), plan);
		}

		const toInsert: Planned[] = [];
		const factIdFor = new Map<number, string>();
		// Values a new one-value fact replaces, retired only once the new row is saved (a failed
		// insert must not leave the field empty).
		const supersedeFor = new Map<number, string[]>();
		// Values a reactivated old fact replaces ("A, then B, then A again" keeps one current).
		const supersedeAfterReactivation: string[] = [];
		const newSummaries: Array<{ entityId: string; value: string }> = [];
		const priorUpdates: Array<{ id: string; index: number; patch: Record<string, unknown> }> =
			[];
		// A refused "part of" loop names the two entries, in the order the caller gave them.
		const loopProblem = (index: number): string => {
			const fact = facts[index];
			const child = fact ? entityFor(fact.subject) : null;
			const parent = fact?.object ? entityFor(fact.object) : null;
			return child && parent
				? `"${parent.name}" already sits under "${child.name}", so "${child.name}" can't be filed under it.`
				: PART_OF_LOOP_MESSAGE;
		};
		const activeOthers = (entityId: string, predicate: string, exceptId?: string) =>
			(singleValued.get(`${entityId}|${predicate}`) ?? [])
				.filter((row) => row.status === 'active' && row.id !== exceptId)
				.map((row) => row.id);
		for (const plan of planned) {
			const prior = existing.get(plan.identity);
			if (prior) {
				receipt.facts.existing++;
				factIdFor.set(plan.index, prior.id);
				// fillOnly: what is already recorded (how you met, their title) wins over the file.
				const merged = options.fillOnly
					? {
							...(plan.row.qualifiers as Record<string, unknown>),
							...(prior.qualifiers ?? {})
						}
					: {
							...(prior.qualifiers ?? {}),
							...(plan.row.qualifiers as Record<string, unknown>)
						};
				const reactivate = prior.status === 'superseded' || prior.status === 'retracted';
				const nowActive = reactivate && HUMAN_VIA.has(options.via) && !options.fillOnly;
				if (
					reactivate ||
					JSON.stringify(merged) !== JSON.stringify(prior.qualifiers ?? {})
				) {
					priorUpdates.push({
						id: prior.id,
						index: plan.index,
						patch: {
							qualifiers: merged,
							observed_at: new Date().toISOString(),
							...(nowActive ? { status: 'active' } : {})
						}
					});
				}
				if (nowActive && plan.cardinalityOne) {
					supersedeAfterReactivation.push(
						...activeOthers(prior.entity_id, prior.predicate, prior.id)
					);
					if (prior.predicate === 'headline' && prior.value_text)
						newSummaries.push({ entityId: prior.entity_id, value: prior.value_text });
				}
				continue;
			}
			if (
				plan.cardinalityOne &&
				plan.row.status === 'active' &&
				bestSingle.get(singleKey(plan)) !== plan
			) {
				plan.row.status = 'suggested';
				receipt.facts.suggested++;
			}
			if (plan.cardinalityOne && plan.row.status === 'active') {
				const current = (
					singleValued.get(`${plan.row.entity_id}|${plan.row.predicate}`) ?? []
				).filter((row) => row.status === 'active');
				if (current.length) {
					const protectedByHuman = current.some((row) => HUMAN_VIA.has(row.created_via));
					if (options.fillOnly || (options.via === 'enrichment' && protectedByHuman)) {
						plan.row.status = 'suggested';
						receipt.facts.suggested++;
					} else {
						supersedeFor.set(
							plan.index,
							current.map((row) => row.id)
						);
					}
				}
			}
			if (
				options.fillOnly &&
				plan.row.predicate === 'works_at' &&
				plan.row.status === 'active' &&
				employed.has(plan.row.entity_id as string)
			) {
				plan.row.status = 'suggested';
				receipt.facts.suggested++;
			}
			toInsert.push(plan);
		}

		const supersedeIds = async (ids: string[]) => {
			const distinct = unique(ids);
			for (const group of chunk(distinct, ID_CHUNK)) {
				const { error } = await this.db
					.from('knowledge_facts')
					.update({ status: 'superseded', valid_to: null })
					.in('id', group)
					.eq('owner_user_id', this.userId);
				if (error) throw dbError('Supersede facts', error);
			}
			receipt.facts.superseded += distinct.length;
		};

		await inParallel(priorUpdates, async ({ id, index, patch }) => {
			const { error } = await this.db
				.from('knowledge_facts')
				.update(patch)
				.eq('id', id)
				.eq('owner_user_id', this.userId);
			if (!error) return;
			// Waking an old "part of" link that would now close a loop: say so, keep the rest.
			if (isPartOfLoop(error)) {
				receipt.problems.push({ fact: index, message: loopProblem(index) });
				receipt.facts.existing--;
				factIdFor.delete(index);
				return;
			}
			throw dbError('Update facts', error);
		});

		await supersedeIds(supersedeAfterReactivation);

		for (const group of chunk(toInsert, PAGE)) {
			const { data, error } = await this.db
				.from('knowledge_facts')
				.insert(group.map((p) => p.row))
				.select('id');
			if (!error) {
				((data ?? []) as Array<{ id: string }>).forEach((row, i) =>
					factIdFor.set(group[i]!.index, row.id)
				);
				receipt.facts.added += group.length;
				continue;
			}
			// One bad or duplicate row fails the whole insert: retry one by one.
			for (const plan of group) {
				const single = await this.db
					.from('knowledge_facts')
					.insert(plan.row)
					.select('id')
					.single();
				if (single.error) {
					if (single.error.code === '23505') {
						let query = this.db
							.from('knowledge_facts')
							.select('id')
							.eq('owner_user_id', this.userId)
							.eq('entity_id', plan.row.entity_id)
							.eq('predicate', plan.row.predicate);
						query = plan.row.object_entity_id
							? query.eq('object_entity_id', plan.row.object_entity_id)
							: query.eq('value_text', plan.row.value_text);
						const saved = await query.maybeSingle();
						if (saved.error || !saved.data)
							throw dbError(
								'Find concurrently saved fact',
								saved.error ?? single.error
							);
						factIdFor.set(plan.index, saved.data.id);
						receipt.facts.existing++;
					} else {
						receipt.problems.push({
							fact: plan.index,
							message: isPartOfLoop(single.error)
								? loopProblem(plan.index)
								: single.error.message
						});
					}
					continue;
				}
				factIdFor.set(plan.index, single.data.id as string);
				receipt.facts.added++;
			}
		}

		// Retire replaced values only for new values that were actually saved.
		await supersedeIds(
			toInsert.flatMap((plan) =>
				factIdFor.has(plan.index) ? (supersedeFor.get(plan.index) ?? []) : []
			)
		);

		const citations: Array<Record<string, unknown>> = [];
		for (const plan of planned) {
			const factId = factIdFor.get(plan.index);
			if (!factId) continue;
			for (const citation of citationsByIdentity.get(plan.identity) ?? [])
				citations.push({ fact_id: factId, ...citation });
		}
		for (const group of chunk(citations, PAGE)) {
			const { error } = await this.db
				.from('knowledge_fact_sources')
				.upsert(group, { onConflict: 'fact_id,source_id', ignoreDuplicates: true });
			if (error) throw dbError('Save citations', error);
		}

		// Keep a person's one-line summary in step with their headline.
		const rowsById = new Map(
			[...byRef.values(), ...direct.values()].map((row) => [row.id, row])
		);
		for (const plan of toInsert) {
			if (
				plan.row.predicate === 'headline' &&
				plan.row.status === 'active' &&
				factIdFor.has(plan.index)
			)
				newSummaries.push({
					entityId: plan.row.entity_id as string,
					value: String(plan.row.value_text)
				});
		}
		const headlineUpdates = newSummaries.filter(({ entityId, value }) => {
			const subject = rowsById.get(entityId);
			return Boolean(
				subject && subject.owner_user_id === this.userId && subject.summary !== value
			);
		});
		await inParallel(headlineUpdates, async ({ entityId, value }) => {
			const summary = value.slice(0, 300);
			await this.db
				.from('knowledge_entities')
				.update({ summary })
				.eq('id', entityId)
				.eq('owner_user_id', this.userId);
			const subject = rowsById.get(entityId);
			if (subject) subject.summary = summary;
		});
	}

	private async writeLinks(
		batch: KnowledgeWriteBatch,
		options: KnowledgeWriteOptions,
		byRef: Map<string, EntityRow>,
		receipt: KnowledgeWriteReceipt
	): Promise<void> {
		const links = batch.links ?? [];
		if (!links.length) return;
		const directIds = links.map((l) => l.entity).filter((x) => !byRef.has(x) && UUID.test(x));
		const direct = directIds.length
			? await this.loadEntities(directIds)
			: new Map<string, EntityRow>();
		const rows = links
			.map((link) => {
				const entity = byRef.get(link.entity) ?? direct.get(link.entity);
				if (!entity || !UUID.test(link.record_id)) return null;
				return {
					entity_id: entity.id,
					owner_user_id: this.userId,
					record_kind: link.record_kind,
					record_id: link.record_id,
					quote: link.quote?.slice(0, 1000) ?? null,
					created_via: options.via
				};
			})
			.filter(Boolean) as Array<Record<string, unknown>>;
		for (const group of chunk(rows, PAGE)) {
			const { error } = await this.db.from('knowledge_record_links').upsert(group, {
				onConflict: 'entity_id,owner_user_id,record_kind,record_id',
				ignoreDuplicates: true
			});
			if (error) throw dbError('Save links', error);
			receipt.links += group.length;
		}
	}

	// -------------------------------------------------------------------------
	// Edits

	/**
	 * Edit one of the user's own entries. A rename keeps the old name findable: it is saved as a
	 * private "Also known as" on the entry, the way a merge keeps the losing name. The id of that
	 * new detail comes back as `alias_fact_id` (null when nothing was added), so an Undo can
	 * delete it with deleteFact and rename the entry back with `keepOldName: false`.
	 */
	async updateEntity(
		id: string,
		patch: {
			name?: string;
			summary?: string | null;
			status?: 'active' | 'hidden';
			/** The user's own answer: inner = part of my world, public = just mentioned. */
			circle?: 'inner' | 'public';
		},
		options: {
			/** The owner typed this edit. Stamps edited_at so an import's Undo keeps the entry. */
			byOwner?: boolean;
			/**
			 * False to rename without saving the old name as "Also known as" (an Undo putting a
			 * name back). Default true.
			 */
			keepOldName?: boolean;
		} = {}
	): Promise<{ alias_fact_id: string | null }> {
		const update: Record<string, unknown> = {};
		if (patch.circle !== undefined) {
			if (patch.circle !== 'inner' && patch.circle !== 'public')
				throw new KnowledgeStoreError('Pick inner or public.', 'INVALID');
			update.circle = patch.circle;
			update.circle_source = 'user';
			update.circle_set_at = new Date().toISOString();
		}
		if (patch.name !== undefined) {
			const name = patch.name.trim();
			if (!name || name.length > 300)
				throw new KnowledgeStoreError('Name must be 1–300 characters.', 'INVALID');
			update.name = name;
		}
		if (patch.summary !== undefined)
			update.summary = patch.summary?.trim().slice(0, 300) || null;
		if (patch.status !== undefined) update.status = patch.status;
		if (!Object.keys(update).length) return { alias_fact_id: null };
		if (options.byOwner && (patch.name !== undefined || patch.summary !== undefined))
			update.edited_at = new Date().toISOString();
		// What the entry is called now, read before the rename so the old name can be kept. A
		// failed read only means no old name is kept: the rename itself still goes ahead.
		const nameBefore =
			typeof update.name === 'string' && options.keepOldName !== false
				? await this.ownEntryName(id).catch(() => null)
				: null;
		// Showing an entry again (or hiding it on purpose) clears "hidden as an orphan"
		// (tasker 167); before migration 20261118200000 the column doesn't exist.
		const write = (values: Record<string, unknown>) =>
			this.db
				.from('knowledge_entities')
				.update(values)
				.eq('id', id)
				.eq('owner_user_id', this.userId)
				.select('id');
		let { data, error } = await write(
			patch.status !== undefined ? { ...update, hidden_reason: null } : update
		);
		// A database without hidden_reason (20261118200000) or edited_at (20261123120000).
		if (error && (error as { code?: string }).code === '42703') {
			const withoutStamp = { ...update };
			delete withoutStamp.edited_at;
			({ data, error } = await write(withoutStamp));
		}
		if (error) throw dbError('Update entity', error);
		if (!data?.length)
			throw new KnowledgeStoreError('You can only edit your own entities.', 'NOT_FOUND');
		if (
			nameBefore === null ||
			typeof update.name !== 'string' ||
			normalizeKnowledgeName(nameBefore) === normalizeKnowledgeName(update.name)
		)
			return { alias_fact_id: null };
		// The rename is already saved: an old name that could not be kept must not undo it.
		const aliasFactId = await this.keepOldName(id, nameBefore).catch(() => null);
		return { alias_fact_id: aliasFactId };
	}

	/** The name of one of the user's own entries, or null when it is not theirs. */
	private async ownEntryName(id: string): Promise<string | null> {
		const { data, error } = await this.db
			.from('knowledge_entities')
			.select('name')
			.eq('id', id)
			.eq('owner_user_id', this.userId)
			.maybeSingle();
		if (error) throw dbError('Load entity', error);
		const name = (data as { name?: unknown } | null)?.name;
		return typeof name === 'string' ? name : null;
	}

	/**
	 * Save a name an entry used to have as a private "Also known as": the same row the merge
	 * function writes for a losing name (knowledge_merge_entities, 20261201040007), with the
	 * value cleaned the way record() cleans it, so a later import of that alias lands on this
	 * row instead of adding another. Returns the new fact's id, or null when the entry already
	 * has that alias in any state (the database's dedupe index refuses the second copy, compared
	 * without case, and the first is left as it is).
	 */
	private async keepOldName(entityId: string, oldName: string): Promise<string | null> {
		const value = normalizeKnowledgeValue('text', oldName);
		if (!value) return null;
		const { data, error } = await this.db
			.from('knowledge_facts')
			.insert({
				entity_id: entityId,
				predicate: 'alias',
				value_text: value,
				scope: 'private',
				owner_user_id: this.userId,
				created_via: 'manual'
			})
			.select('id')
			.single();
		if (error) {
			if ((error as { code?: string }).code === '23505') return null;
			throw dbError('Keep old name', error);
		}
		return (data as { id: string } | null)?.id ?? null;
	}

	/**
	 * Change what an entry is (an "organization" that is really a person). Own entries only, never
	 * the user's own entry. Details that only fit the old kind (a company's "founded", someone
	 * "works at" it) are retracted first, so the per-kind rules in the database keep holding. The
	 * entry counts as not researched again: what research looked for depended on its kind.
	 * Entries of the new kind with the same name are filed as possible duplicates and returned.
	 */
	async changeEntityKind(id: string, kind: KnowledgeKind): Promise<KnowledgeKindChange> {
		if (!UUID.test(id)) throw new KnowledgeStoreError('Entity not found.', 'NOT_FOUND');
		if (!isKnowledgeKind(kind)) throw new KnowledgeStoreError('Unknown kind.', 'INVALID');
		const { data: found, error: loadError } = await this.db
			.from('knowledge_entities')
			.select('id, kind, name, normalized_name, is_self, status')
			.eq('id', id)
			.eq('owner_user_id', this.userId)
			.maybeSingle();
		if (loadError) throw dbError('Load entity', loadError);
		const row = found as {
			id: string;
			kind: KnowledgeKind;
			name: string;
			normalized_name: string;
			is_self: boolean;
			status: string;
		} | null;
		if (!row || row.status === 'merged')
			throw new KnowledgeStoreError('You can only edit your own entities.', 'NOT_FOUND');
		if (row.is_self)
			throw new KnowledgeStoreError('Your own entry is always a person.', 'INVALID');
		const result: KnowledgeKindChange = {
			entity_id: id,
			kind,
			previous_kind: row.kind,
			retracted: 0,
			same_name: []
		};
		if (row.kind === kind) return result;

		// Facts that no longer fit, both ways: this entry as subject, and as someone else's object.
		const [outgoing, incoming] = await Promise.all(
			(['entity_id', 'object_entity_id'] as const).map(async (column) => {
				const { data, error } = await this.db
					.from('knowledge_facts')
					.select('id, predicate')
					.eq(column, id)
					.eq('owner_user_id', this.userId)
					.neq('status', 'retracted')
					.limit(PAGE);
				if (error) throw dbError('Load facts', error);
				return (data ?? []) as Array<{ id: string; predicate: string }>;
			})
		);
		const misfit = [
			...outgoing!.filter((fact) => {
				const kinds = getKnowledgePredicate(fact.predicate)?.subjectKinds ?? [];
				return kinds.length > 0 && !kinds.includes(kind);
			}),
			...incoming!.filter((fact) => {
				const kinds = getKnowledgePredicate(fact.predicate)?.objectKinds ?? [];
				return kinds.length > 0 && !kinds.includes(kind);
			})
		].map((fact) => fact.id);
		await mapChunks(unique(misfit), ID_CHUNK, async (group) => {
			const { error } = await this.db
				.from('knowledge_facts')
				.update({ status: 'retracted' })
				.in('id', group)
				.eq('owner_user_id', this.userId);
			if (error) throw dbError('Retract details', error);
			return [];
		});
		result.retracted = unique(misfit).length;

		const { data: updated, error } = await this.db
			.from('knowledge_entities')
			.update({ kind, enriched_at: null, edited_at: new Date().toISOString() })
			.eq('id', id)
			.eq('owner_user_id', this.userId)
			.select('id');
		if (error) throw dbError('Change kind', error);
		if (!updated?.length)
			throw new KnowledgeStoreError('You can only edit your own entities.', 'NOT_FOUND');

		// The same name already exists as the new kind: almost always the same one, saved twice.
		const { data: twins } = await this.db
			.from('knowledge_entities')
			.select('id, name')
			.eq('owner_user_id', this.userId)
			.eq('status', 'active')
			.eq('kind', kind)
			.eq('normalized_name', row.normalized_name)
			.neq('id', id)
			.limit(5);
		for (const twin of (twins ?? []) as Array<{ id: string; name: string }>) {
			result.same_name.push({ id: twin.id, name: twin.name });
			await this.addMergeCandidate(id, twin.id, {
				reason: `Same name, and both are now a ${KNOWLEDGE_KIND_DEFINITIONS[kind].label.toLowerCase()}`,
				origin: 'name',
				score: 0.9
			}).catch(() => undefined); // the question is a convenience; the change already happened
		}
		return result;
	}

	async deleteEntity(id: string): Promise<void> {
		const { data, error } = await this.db
			.from('knowledge_entities')
			.delete()
			.eq('id', id)
			.eq('owner_user_id', this.userId)
			.eq('is_self', false)
			.select('id');
		if (error) throw dbError('Delete entity', error);
		if (!data?.length) throw new KnowledgeStoreError('Entity not found.', 'NOT_FOUND');
	}

	/**
	 * "Don't save" on something a web search just found: delete the entry only while it is
	 * still what the search made it, an entry created by research that sits outside the
	 * user's world. An entry the user already had, or one they have since said they know,
	 * is refused here whatever the page showing the button believed (a reloaded chat shows
	 * old chips). Deleting takes the entry's facts with it (every fact pointing at it cascades),
	 * so an entry anything else hangs off is kept: a link to a task, document, project or chat,
	 * a tag in a record's text, an entry merged into it, or a fact research did not write (a
	 * contacts import's "works at", something typed in a chat or on a card). Research's own
	 * facts about it (the "works at" this search added to the person it was asked about) go
	 * with it, which is what "Don't save" means.
	 */
	async discardFoundEntry(id: string): Promise<void> {
		const { data: entry, error: readError } = await this.db
			.from('knowledge_entities')
			.select('id, name')
			.eq('id', id)
			.eq('owner_user_id', this.userId)
			.eq('is_self', false)
			.eq('created_via', 'enrichment')
			.eq('circle', 'public')
			.maybeSingle();
		if (readError) throw dbError('Discard found entry', readError);
		if (!entry) throw notPartOfTheFind();
		const name = String((entry as { name?: unknown }).name ?? 'This entry');

		const [links, mentions, mergedIn, pointing, own] = await Promise.all([
			this.db.from('knowledge_record_links').select('id').eq('entity_id', id).limit(1),
			this.db.from('knowledge_mentions').select('id').eq('entity_id', id).limit(1),
			this.db.from('knowledge_entities').select('id').eq('merged_into_id', id).limit(1),
			this.db
				.from('knowledge_facts')
				.select('id')
				.eq('object_entity_id', id)
				.neq('created_via', 'enrichment')
				.limit(1),
			this.db
				.from('knowledge_facts')
				.select('id')
				.eq('entity_id', id)
				.neq('created_via', 'enrichment')
				.limit(1)
		]);
		for (const check of [links, mentions, mergedIn, pointing, own])
			if (check.error) throw dbError('Discard found entry', check.error);
		if ([links, mentions, mergedIn, pointing, own].some((check) => check.data?.length))
			throw new KnowledgeStoreError(
				`${name} was kept: other things you saved use it. Open its card to remove it.`,
				'INVALID'
			);

		const { data, error } = await this.db
			.from('knowledge_entities')
			.delete()
			.eq('id', id)
			.eq('owner_user_id', this.userId)
			.eq('is_self', false)
			.eq('created_via', 'enrichment')
			.eq('circle', 'public')
			.select('id');
		if (error) throw dbError('Discard found entry', error);
		if (!data?.length) throw notPartOfTheFind();
	}

	async setFactStatus(factId: string, status: KnowledgeFactStatus): Promise<void> {
		const { data, error } = await this.db
			.from('knowledge_facts')
			.update({ status })
			.eq('id', factId)
			.eq('owner_user_id', this.userId)
			.select('id, entity_id, predicate, object_entity_id');
		if (error && isPartOfLoop(error))
			throw new KnowledgeStoreError(PART_OF_LOOP_MESSAGE, 'INVALID', error);
		if (error) throw dbError('Update fact', error);
		const fact = (data ?? [])[0] as
			| { id: string; entity_id: string; predicate: string; object_entity_id: string | null }
			| undefined;
		if (!fact) throw new KnowledgeStoreError('Fact not found.', 'NOT_FOUND');
		// Keeping a value for a one-value field (birthday, headline…) retires the one it replaces.
		if (
			status === 'active' &&
			!fact.object_entity_id &&
			getKnowledgePredicate(fact.predicate)?.cardinality === 'one'
		) {
			const { error: retireError } = await this.db
				.from('knowledge_facts')
				.update({ status: 'superseded' })
				.eq('entity_id', fact.entity_id)
				.eq('predicate', fact.predicate)
				.eq('owner_user_id', this.userId)
				.eq('status', 'active')
				.neq('id', fact.id);
			if (retireError) throw dbError('Retire replaced value', retireError);
		}
	}

	async deleteFact(factId: string): Promise<void> {
		const { data, error } = await this.db
			.from('knowledge_facts')
			.delete()
			.eq('id', factId)
			.eq('owner_user_id', this.userId)
			.select('id');
		if (error) throw dbError('Delete fact', error);
		if (!data?.length) throw new KnowledgeStoreError('Fact not found.', 'NOT_FOUND');
	}

	/**
	 * Fold `mergeId` into `keepId`. A refusal says why in the user's words (already merged,
	 * shared, different kinds, …) rather than the database's.
	 */
	async merge(keepId: string, mergeId: string): Promise<Record<string, unknown>> {
		const { data, error } = await this.db.rpc('knowledge_merge_entities', {
			p_keep: keepId,
			p_merge: mergeId,
			p_viewer: this.userId
		});
		if (error) {
			// A refusal the entries explain is the caller's to fix (400); anything else (a timeout,
			// a lost connection) stays a database failure rather than "the merge was refused".
			if (error.code === 'KDIFF')
				throw new KnowledgeStoreError(error.message, 'INVALID', error);
			// One sits under the other through an entry in between: merging would make that
			// entry part of itself. Filing one under the other is the answer, so say that.
			if (isPartOfLoop(error)) {
				const names = await this.getSummaries([keepId, mergeId]).catch(() => null);
				const keep = names?.get(keepId)?.name;
				const merge = names?.get(mergeId)?.name;
				throw new KnowledgeStoreError(
					keep && merge
						? `"${merge}" and "${keep}" can't be merged: one sits under the other. File one under the other instead, or remove that link first.`
						: `These can't be merged: one sits under the other. File one under the other instead, or remove that link first.`,
					'INVALID',
					error
				);
			}
			const reason = await this.whyMergeFailed(keepId, mergeId);
			if (reason) throw new KnowledgeStoreError(reason, 'INVALID', error);
			throw dbError('Merge entries', error);
		}
		return (data ?? {}) as Record<string, unknown>;
	}

	/**
	 * Why the database refused a merge, worked out from the two entries as they are now; null
	 * when the entries show no reason (the failure was something else).
	 */
	private async whyMergeFailed(keepId: string, mergeId: string): Promise<string | null> {
		try {
			if (keepId === mergeId)
				return 'Those are the same entry, so there is nothing to merge.';
			const { data, error: readError } = await this.db
				.from('knowledge_entities')
				.select(ENTITY_COLUMNS)
				.in('id', [keepId, mergeId])
				.or(this.visible);
			if (readError) return null;
			const rows = (data ?? []) as EntityRow[];
			const keep = rows.find((r) => r.id === keepId);
			const gone = rows.find((r) => r.id === mergeId);
			const survivorOf = async (row: EntityRow) =>
				row.merged_into_id
					? ((await this.loadEntities([row.merged_into_id])).get(row.merged_into_id)
							?.name ?? null)
					: null;
			if (!gone)
				return 'One of these no longer exists (it was deleted, or you can no longer see it).';
			if (gone.status === 'merged') {
				if (gone.merged_into_id === keepId && keep)
					return `"${gone.name}" is already part of "${keep.name}".`;
				const into = await survivorOf(gone);
				return into
					? `"${gone.name}" was already merged into "${into}".`
					: `"${gone.name}" was already merged into another entry.`;
			}
			if (gone.is_self) return `"${gone.name}" is you, so it can only be the one you keep.`;
			if (gone.scope !== 'private' || gone.owner_user_id !== this.userId)
				return `"${gone.name}" is a shared entry, so it can only be the one you keep.`;
			if (!keep)
				return 'The entry to keep no longer exists (it was deleted, or you can no longer see it).';
			if (keep.status === 'merged') {
				const into = await survivorOf(keep);
				return into
					? `"${keep.name}" was already merged into "${into}". Merge into that one instead.`
					: `"${keep.name}" was already merged into another entry.`;
			}
			if (keep.status !== 'active')
				return `"${keep.name}" is hidden. Bring it back first, or keep the other one.`;
			if (keep.kind !== gone.kind)
				return `"${gone.name}" is ${aKind(gone.kind)} and "${keep.name}" is ${aKind(keep.kind)}. Change the type on one of them so they match, then merge.`;
			return null;
		} catch {
			return null;
		}
	}

	/** Fold several entries into one, one at a time; a failure doesn't stop the rest. */
	async mergeMany(
		keepId: string,
		mergeIds: string[]
	): Promise<{ kept: string; merged: string[]; failed: KnowledgeMergeFailure[] }> {
		const different = await this.rejectedPairs([keepId, ...mergeIds]);
		if (different.length)
			throw new KnowledgeStoreError(
				'Two selected entries were marked as different.',
				'INVALID'
			);
		const merged: string[] = [];
		const failed: KnowledgeMergeFailure[] = [];
		for (const id of unique(mergeIds)) {
			if (id === keepId) continue;
			try {
				await this.merge(keepId, id);
				merged.push(id);
			} catch (error) {
				failed.push({ id, error: error instanceof Error ? error.message : String(error) });
			}
		}
		return { kept: keepId, merged, failed };
	}

	/**
	 * What merging these entries would move: each one's links, tags and details, plus which one
	 * to keep (a shared entry if there is one, since only your own can be folded away; else the
	 * one with the most attached, then the oldest).
	 */
	async mergePreview(ids: string[]): Promise<KnowledgeMergePreview> {
		const wanted = unique(ids).slice(0, MERGE_MAX + 1);
		if (!wanted.length)
			return { entries: [], suggested_keep: null, evidence: { same: [], different: [] } };
		const { data, error } = await this.db
			.from('knowledge_entities')
			.select(ENTITY_COLUMNS + ', created_at, created_via, circle')
			.in('id', wanted)
			.eq('status', 'active');
		if (error) throw dbError('Load entries to merge', error);
		const rows = (
			(data ?? []) as Array<
				EntityRow & { created_at: string; created_via: string; circle?: string | null }
			>
		).filter((r) => r.scope === 'public' || r.owner_user_id === this.userId);
		const found = rows.map((r) => r.id);
		const countBy = async (table: string, liveFactsOnly = false) => {
			const counts = new Map<string, number>();
			if (!found.length) return counts;
			const base = this.db
				.from(table)
				.select('entity_id')
				.eq('owner_user_id', this.userId)
				.in('entity_id', found);
			const res = await (
				liveFactsOnly ? base.in('status', ['active', 'suggested', 'disputed']) : base
			).limit(5000);
			if (res.error) throw dbError(`Count ${table}`, res.error);
			for (const row of (res.data ?? []) as Array<{ entity_id: string }>)
				counts.set(row.entity_id, (counts.get(row.entity_id) ?? 0) + 1);
			return counts;
		};
		const [facts, links, mentions, material, different, sourceCounts] = await Promise.all([
			countBy('knowledge_facts', true),
			countBy('knowledge_record_links'),
			countBy('knowledge_mentions'),
			this.loadReviewMaterial(found),
			this.rejectedPairs(found),
			this.mergeSourceCounts(found)
		]);
		const about = this.aboutFrom(material);
		const entries: KnowledgeMergePreviewEntry[] = rows
			.map((r) => ({
				...summarize(r),
				created_at: r.created_at,
				created_via: r.created_via,
				circle: r.circle ?? null,
				mergeable: r.scope === 'private' && r.owner_user_id === this.userId && !r.is_self,
				source_count: sourceCounts.get(r.id)?.size ?? 0,
				facts: facts.get(r.id) ?? 0,
				links: links.get(r.id) ?? 0,
				mentions: mentions.get(r.id) ?? 0,
				details: about[r.id]?.details ?? []
			}))
			.sort((a, b) => wanted.indexOf(a.id) - wanted.indexOf(b.id));
		const weight = (e: KnowledgeMergePreviewEntry) =>
			// A shared entry can only be kept; "you" never absorbs someone else.
			(e.is_self ? -1e10 : e.mergeable ? 0 : 1e9) + e.links + e.mentions + e.facts;
		const best = [...entries].sort(
			(a, b) => weight(b) - weight(a) || a.created_at.localeCompare(b.created_at)
		)[0];
		return {
			entries,
			suggested_keep: best?.id ?? null,
			different_pairs: different,
			evidence: this.evidenceFrom(material, found)
		};
	}

	private async mergeSourceCounts(ids: string[]): Promise<Map<string, Set<string>>> {
		const sources = new Map<string, Set<string>>();
		if (!ids.length) return sources;
		const rows = await Promise.all(
			['entity_id', 'object_entity_id'].map((column) =>
				this.readAll<{
					entity_id: string;
					object_entity_id: string | null;
					knowledge_fact_sources?: Array<{ source_id: string }>;
				}>('Count cited sources', () =>
					this.db
						.from('knowledge_facts')
						.select('entity_id,object_entity_id,knowledge_fact_sources(source_id)')
						.eq('owner_user_id', this.userId)
						.in(column, ids)
						.order('id')
				)
			)
		);
		const selected = new Set(ids);
		for (const fact of rows.flat())
			for (const id of [fact.entity_id, fact.object_entity_id]) {
				if (!id || !selected.has(id)) continue;
				const set = sources.get(id) ?? new Set<string>();
				for (const source of fact.knowledge_fact_sources ?? []) set.add(source.source_id);
				sources.set(id, set);
			}
		return sources;
	}

	async rejectedPairs(ids: string[]): Promise<Array<{ a: string; b: string }>> {
		const wanted = new Set(ids);
		const rows = await mapChunks([...wanted], ID_CHUNK, (group) =>
			this.readAll<{ entity_a: string; entity_b: string }>('Load different people', () =>
				this.db
					.from('knowledge_merge_candidates')
					.select('entity_a,entity_b')
					.eq('owner_user_id', this.userId)
					.eq('status', 'rejected')
					.in('entity_a', group)
					.order('id')
			)
		);
		return rows
			.filter((row) => wanted.has(row.entity_b))
			.map((row) => ({ a: row.entity_a, b: row.entity_b }));
	}

	/**
	 * What tells one entry from another when two look alike: where it works, its LinkedIn, phone
	 * and email, where it is, how it got here and how many tasks and docs it is on. Read-only;
	 * a handful of queries for the whole review list.
	 */
	async describeForReview(ids: string[]): Promise<Record<string, KnowledgeReviewAbout>> {
		return this.aboutFrom(await this.loadReviewMaterial(ids));
	}

	/** The entries, their identifying details and the records they are on: one read for many. */
	private async loadReviewMaterial(ids: string[]): Promise<ReviewMaterial> {
		const wanted = unique(ids.filter((id) => UUID.test(id)));
		const material: ReviewMaterial = {
			rows: [],
			facts: new Map(),
			records: new Map(),
			named: new Map()
		};
		if (!wanted.length) return material;
		type DetailRow = {
			id: string;
			entity_id: string;
			predicate: string;
			object_entity_id: string | null;
			value_text: string | null;
			qualifiers: Record<string, unknown> | null;
		};
		const [rows, facts, linkRows] = await Promise.all([
			mapChunks(wanted, ID_CHUNK, async (group) => {
				const { data, error } = await this.db
					.from('knowledge_entities')
					.select('id, summary, created_at, created_via')
					.in('id', group)
					.eq('status', 'active')
					.or(this.visible);
				if (error) throw dbError('Load entries to compare', error);
				return (data ?? []) as ReviewMaterial['rows'];
			}),
			mapChunks(wanted, ID_CHUNK, async (group) => {
				const out: DetailRow[] = [];
				for (let from = 0; ; from += PAGE) {
					const { data, error } = await this.db
						.from('knowledge_facts')
						.select(
							'id, entity_id, predicate, object_entity_id, value_text, qualifiers'
						)
						.in('entity_id', group)
						.eq('owner_user_id', this.userId)
						.eq('status', 'active')
						.in('predicate', [...REVIEW_PREDICATES])
						.order('id')
						.range(from, from + PAGE - 1);
					if (error) throw dbError('Load details to compare', error);
					out.push(...((data ?? []) as DetailRow[]));
					if ((data ?? []).length < PAGE) break;
				}
				return out;
			}),
			mapChunks(wanted, ID_CHUNK, async (group) => {
				const { data, error } = await this.db
					.from('knowledge_record_links')
					.select('entity_id, record_kind, record_id')
					.eq('owner_user_id', this.userId)
					.in('entity_id', group)
					.limit(5000);
				if (error) throw dbError('Count tasks and docs', error);
				return (data ?? []) as Array<{
					entity_id: string;
					record_kind: string;
					record_id: string;
				}>;
			})
		]);
		material.rows = rows;
		material.named = await this.loadEntities(
			facts.flatMap((f) => (f.object_entity_id ? [f.object_entity_id] : []))
		);
		for (const row of linkRows) {
			const set = material.records.get(row.entity_id) ?? new Set<string>();
			set.add(`${row.record_kind}:${row.record_id}`);
			material.records.set(row.entity_id, set);
		}
		for (const fact of facts)
			material.facts.set(fact.entity_id, [
				...(material.facts.get(fact.entity_id) ?? []),
				fact
			]);
		return material;
	}

	private aboutFrom(material: ReviewMaterial): Record<string, KnowledgeReviewAbout> {
		const { named } = material;
		const out: Record<string, KnowledgeReviewAbout> = {};
		for (const row of material.rows) {
			const mine = material.facts.get(row.id) ?? [];
			const of = (predicate: string) => mine.filter((f) => f.predicate === predicate);
			const details: string[] = [];
			// A current job before a past one.
			const job = [...of('works_at')].sort(
				(a, b) =>
					Number(b.qualifiers?.current !== false) -
					Number(a.qualifiers?.current !== false)
			)[0];
			const employer = job?.object_entity_id ? named.get(job.object_entity_id)?.name : null;
			if (employer) {
				const title =
					typeof job?.qualifiers?.title === 'string' ? job.qualifiers.title.trim() : '';
				const line = title ? `${title} at ${employer}` : `Works at ${employer}`;
				// The summary is usually this same line; say it once.
				if (line.toLowerCase() !== (row.summary ?? '').trim().toLowerCase())
					details.push(line);
			}
			const profile = of('profile_url')[0]?.value_text;
			if (profile) details.push(shortUrl(profile));
			for (const predicate of ['phone', 'email', 'address'] as const) {
				const value = of(predicate)[0]?.value_text;
				if (value) details.push(value);
			}
			const placeId = of('located_in')[0]?.object_entity_id;
			const place = placeId ? named.get(placeId)?.name : null;
			if (place) details.push(place);
			out[row.id] = {
				summary: row.summary,
				created_at: row.created_at,
				created_via: row.created_via,
				links: material.records.get(row.id)?.size ?? 0,
				details: details.slice(0, REVIEW_DETAIL_MAX)
			};
		}
		return out;
	}

	/**
	 * What a group of look-alikes share and where they differ. A detail counts only when at
	 * least two of them have it: "one has a phone, the other doesn't" says nothing either way.
	 */
	private evidenceFrom(material: ReviewMaterial, ids: string[]): KnowledgeReviewEvidence {
		const evidence: KnowledgeReviewEvidence = { same: [], different: [] };
		const present = new Set(material.rows.map((r) => r.id));
		const group = unique(ids).filter((id) => present.has(id));
		if (group.length < 2) return evidence;
		/** key → the text to show, per entry, for one kind of detail. */
		const valuesOf = (
			predicate: string,
			key: (value: string) => string,
			objects = false
		): Array<Map<string, string>> =>
			group.map((id) => {
				const out = new Map<string, string>();
				for (const fact of material.facts.get(id) ?? []) {
					if (fact.predicate !== predicate) continue;
					if (objects) {
						const name = fact.object_entity_id
							? material.named.get(fact.object_entity_id)
							: null;
						// Two spellings of one employer that were merged count as the same.
						if (name) out.set(name.id, name.name);
					} else if (fact.value_text) {
						const k = key(fact.value_text);
						if (k) out.set(k, fact.value_text.trim());
					}
				}
				return out;
			});
		const compare = (
			sets: Array<Map<string, string>>,
			same: (shown: string) => string,
			different: (shown: string[]) => string
		) => {
			const holders = sets.filter((set) => set.size);
			if (holders.length < 2) return;
			const shared = [...holders[0]!.keys()].filter((k) => holders.every((h) => h.has(k)));
			if (shared.length) evidence.same.push(same(holders[0]!.get(shared[0]!)!));
			else evidence.different.push(different(holders.map((h) => [...h.values()][0]!)));
		};
		compare(
			valuesOf('email', (v) => v.trim().toLowerCase()),
			(email) => `email ${email}`,
			() => 'emails'
		);
		compare(
			valuesOf('phone', phoneKey),
			(phone) => `phone ${phone}`,
			() => 'phone numbers'
		);
		compare(
			// Only LinkedIn against LinkedIn: a Facebook page next to a LinkedIn profile says nothing.
			valuesOf('profile_url', (v) => {
				const url = shortUrl(v).toLowerCase();
				return url.startsWith('linkedin.com/') ? url : '';
			}),
			() => 'LinkedIn profile',
			() => 'LinkedIn profiles'
		);
		compare(
			valuesOf('works_at', (v) => v, true),
			(employer) => `employer ${employer}`,
			(names) => `employers (${names.slice(0, 3).join(' vs ')})`
		);
		const records = group.map((id) => material.records.get(id) ?? new Set<string>());
		const sharedRecords = [...records[0]!].filter((r) => records.every((set) => set.has(r)));
		if (sharedRecords.length)
			evidence.same.push(
				sharedRecords.length === 1
					? 'a task or doc'
					: `${sharedRecords.length} tasks & docs`
			);
		return evidence;
	}

	/**
	 * The whole duplicates review in one call: same-name groups, "same one?" questions, what
	 * tells each entry apart, what each group shares, and which entry a "Same" answer keeps.
	 */
	async reviewList(limit = 50): Promise<KnowledgeReviewList> {
		const [questions, twins] = await Promise.all([
			this.listMergeCandidates(limit),
			this.listNameTwins(limit)
		]);
		const material = await this.loadReviewMaterial([
			...twins.flatMap((group) => group.ids),
			...questions.flatMap((q) => [q.a.id, q.b.id])
		]);
		const about = this.aboutFrom(material);
		/** Which of two entries survives a "Same" answer, when the question itself doesn't say. */
		const keepOf = (q: KnowledgeMergeQuestion): string => {
			const { a, b } = q;
			if (a.is_self !== b.is_self) return a.is_self ? a.id : b.id;
			// A shared entry can only be kept.
			if ((a.scope === 'public') !== (b.scope === 'public'))
				return a.scope === 'public' ? a.id : b.id;
			// "Laura Svehla" over "Laura": the fuller name is the better label, and the short one
			// stays searchable as another spelling.
			const words = (name: string) => name.trim().split(/\s+/).filter(Boolean).length;
			if (words(a.name) !== words(b.name)) return words(a.name) > words(b.name) ? a.id : b.id;
			const links = (id: string) => about[id]?.links ?? 0;
			if (links(a.id) !== links(b.id)) return links(a.id) > links(b.id) ? a.id : b.id;
			return (about[a.id]?.created_at ?? '') <= (about[b.id]?.created_at ?? '') ? a.id : b.id;
		};
		return {
			candidates: questions.map((q) => ({
				...q,
				keep_id: q.keep_id ?? keepOf(q),
				evidence: this.evidenceFrom(material, [q.a.id, q.b.id])
			})),
			twins: twins.map((group) => ({
				...group,
				evidence: this.evidenceFrom(material, group.ids)
			})),
			about
		};
	}

	/**
	 * Where each detail came from, by fact id: the import or research run that wrote it
	 * ("Imported LinkedIn connections"), else the task, doc, chat or page it was read from,
	 * else how it got in ("Added by you").
	 */
	async factOrigins(
		facts: Array<Pick<KnowledgeFactView, 'id' | 'run_id' | 'created_via' | 'sources'>>
	): Promise<Record<string, string>> {
		const runIds = unique(facts.flatMap((f) => (f.run_id ? [f.run_id] : [])));
		const titles = new Map<string, string>();
		await mapChunks(runIds, ID_CHUNK, async (group) => {
			const { data, error } = await this.db
				.from('knowledge_runs')
				.select('id, title')
				.in('id', group)
				.eq('owner_user_id', this.userId);
			if (error) throw dbError('Load where details came from', error);
			for (const run of (data ?? []) as Array<{ id: string; title: string | null }>)
				if (run.title?.trim()) titles.set(run.id, run.title.trim());
			return [];
		});
		const out: Record<string, string> = {};
		for (const fact of facts) {
			const run = fact.run_id ? titles.get(fact.run_id) : null;
			const source = fact.sources.find((s) => s.title?.trim());
			out[fact.id] =
				run ??
				(source
					? `${SOURCE_ORIGIN[source.type] ? `${SOURCE_ORIGIN[source.type]}: ` : ''}${source.title!.trim()}`
					: (VIA_ORIGIN[fact.created_via] ?? 'Saved earlier'));
		}
		return out;
	}

	/**
	 * Your own entries that share a kind and exact name ("Craig" ×2): the duplicates review offers
	 * each group as one merge. A pair you already answered "Different" never comes back.
	 */
	async listNameTwins(limit = 50): Promise<KnowledgeNameTwins[]> {
		type TwinRow = {
			id: string;
			kind: KnowledgeKind;
			name: string;
			normalized_name: string;
			created_at: string;
		};
		const rows: TwinRow[] = [];
		for (let from = 0; ; from += PAGE) {
			const { data, error } = await this.db
				.from('knowledge_entities')
				.select('id, kind, name, normalized_name, created_at')
				.eq('owner_user_id', this.userId)
				.eq('status', 'active')
				.eq('scope', 'private')
				.eq('is_self', false)
				.order('created_at', { ascending: true })
				// An import creates hundreds of entries in one instant. Without a second, unique
				// sort key the pages overlap, and one entry read twice looks like a pair.
				.order('id', { ascending: true })
				.range(from, from + PAGE - 1);
			if (error) throw dbError('Load names', error);
			const page = (data ?? []) as TwinRow[];
			rows.push(...page);
			if (page.length < PAGE) break;
		}
		const groups = new Map<string, TwinRow[]>();
		const seen = new Set<string>();
		for (const row of rows) {
			if (!row.normalized_name || seen.has(row.id)) continue;
			seen.add(row.id);
			const key = `${row.kind}|${row.normalized_name}`;
			groups.set(key, [...(groups.get(key) ?? []), row]);
		}
		const twins = [...groups.values()].filter((g) => g.length > 1);
		if (!twins.length) return [];
		const ids = twins.flat().map((r) => r.id);
		const rejected = new Set(
			(await this.rejectedPairs(ids)).map(({ a, b }) => [a, b].sort().join('|'))
		);
		const different = (a: TwinRow, b: TwinRow) => rejected.has([a.id, b.id].sort().join('|'));
		const result: KnowledgeNameTwins[] = [];
		for (const group of twins.sort(
			(a, b) => b.length - a.length || a[0]!.name.localeCompare(b[0]!.name)
		)) {
			if (result.length >= limit) break;
			const { kind, name } = group[0]!;
			if (
				group.length <= MERGE_MAX + 1 &&
				!group.some((a, i) => group.slice(i + 1).some((b) => different(a, b)))
			) {
				result.push({ kind, name, ids: group.map((row) => row.id) });
				continue;
			}
			for (let i = 0; i < group.length && result.length < limit; i++)
				for (let j = i + 1; j < group.length && result.length < limit; j++)
					if (!different(group[i]!, group[j]!))
						result.push({ kind, name, ids: [group[i]!.id, group[j]!.id] });
		}
		return result;
	}

	/**
	 * A new private entry, never matched to an existing one by name (identity questions need a
	 * separate entry for "the other Jev"). Returns its id.
	 */
	async createEntry(input: {
		kind: KnowledgeKind;
		name: string;
		via: KnowledgeCreatedVia;
		summary?: string | null;
		circle?: KnowledgeCircle;
	}): Promise<string> {
		if (!isKnowledgeKind(input.kind)) throw new KnowledgeStoreError('Unknown kind.', 'INVALID');
		const name = input.name.trim();
		if (!name || name.length > 300)
			throw new KnowledgeStoreError('Name must be 1–300 characters.', 'INVALID');
		const row: Record<string, unknown> = {
			kind: input.kind,
			name,
			summary: input.summary?.trim().slice(0, 300) || null,
			scope: 'private',
			owner_user_id: this.userId,
			created_via: input.via
		};
		const circle = input.circle
			? {
					circle: input.circle,
					circle_source: 'signals',
					circle_set_at: new Date().toISOString()
				}
			: {};
		let res = await this.db
			.from('knowledge_entities')
			.insert({ ...row, ...circle })
			.select('id')
			.single();
		// Before the circles migration (20261118100000): create without the circle.
		if (res.error && input.circle && (res.error as { code?: string }).code === '42703')
			res = await this.db.from('knowledge_entities').insert(row).select('id').single();
		if (res.error) throw dbError('Create entry', res.error);
		return res.data.id as string;
	}

	/**
	 * Ask the user whether two entries are the same (the duplicates review on /knowledge). An
	 * existing pending question for the pair is left as it is.
	 */
	async addMergeCandidate(
		a: string,
		b: string,
		options: {
			reason: string;
			question?: string | null;
			origin?: 'name' | 'identity';
			score?: number;
		}
	): Promise<void> {
		if (!UUID.test(a) || !UUID.test(b) || a === b)
			throw new KnowledgeStoreError('Pick two different entries.', 'INVALID');
		const rows = await this.loadEntities([a, b]);
		if (!rows.get(a) || !rows.get(b))
			throw new KnowledgeStoreError('Entry not found.', 'NOT_FOUND');
		const [first, second] = a < b ? [a, b] : [b, a];
		const base = {
			owner_user_id: this.userId,
			entity_a: first,
			entity_b: second,
			reason: options.reason.trim().slice(0, 500) || 'Same one?',
			score: Math.min(Math.max(options.score ?? 0.5, 0), 1)
		};
		const extra = {
			...(options.question?.trim()
				? { question: options.question.trim().slice(0, 300) }
				: {}),
			origin: options.origin ?? 'name'
		};
		let { error } = await this.db.from('knowledge_merge_candidates').upsert(
			{ ...base, ...extra },
			{
				onConflict: 'owner_user_id,entity_a,entity_b',
				ignoreDuplicates: true
			}
		);
		if (error && (error as { code?: string }).code === '42703') {
			({ error } = await this.db.from('knowledge_merge_candidates').upsert(base, {
				onConflict: 'owner_user_id,entity_a,entity_b',
				ignoreDuplicates: true
			}));
		}
		if (error) throw dbError('Save merge candidate', error);
	}

	/**
	 * Ask "same one?" about many pairs at once (after an import found near-matching names).
	 * Pairs already asked about, in either state, are left alone. Returns how many were sent.
	 */
	async addNameQuestions(
		pairs: Array<{ a: string; b: string; reason: string; score?: number }>
	): Promise<number> {
		const rows = new Map<string, Record<string, unknown>>();
		for (const pair of pairs) {
			if (!UUID.test(pair.a) || !UUID.test(pair.b) || pair.a === pair.b) continue;
			const [first, second] = pair.a < pair.b ? [pair.a, pair.b] : [pair.b, pair.a];
			rows.set(`${first}|${second}`, {
				owner_user_id: this.userId,
				entity_a: first,
				entity_b: second,
				reason: pair.reason.trim().slice(0, 500) || 'Same one?',
				score: Math.min(Math.max(pair.score ?? 0.5, 0), 1)
			});
		}
		for (const group of chunk([...rows.values()], PAGE)) {
			const { error } = await this.db.from('knowledge_merge_candidates').upsert(group, {
				onConflict: 'owner_user_id,entity_a,entity_b',
				ignoreDuplicates: true
			});
			if (error) throw dbError('Save merge candidates', error);
		}
		return rows.size;
	}

	/**
	 * Every active person the user has, with their employers: what an import compares its new
	 * contacts against to spot the same person under a slightly different name.
	 */
	async listPeopleForNearMatch(): Promise<
		Array<{ id: string; name: string; employerIds: string[] }>
	> {
		const people: Array<{ id: string; name: string; employerIds: string[] }> = [];
		for (let from = 0; ; from += PAGE) {
			const { data, error } = await this.db
				.from('knowledge_entities')
				.select('id, name')
				.eq('owner_user_id', this.userId)
				.eq('kind', 'person')
				.eq('status', 'active')
				.eq('is_self', false)
				.order('id')
				.range(from, from + PAGE - 1);
			if (error) throw dbError('Load people', error);
			for (const row of (data ?? []) as Array<{ id: string; name: string }>)
				people.push({ id: row.id, name: row.name, employerIds: [] });
			if ((data ?? []).length < PAGE) break;
		}
		const byId = new Map(people.map((person) => [person.id, person]));
		for (let from = 0; ; from += PAGE) {
			const { data, error } = await this.db
				.from('knowledge_facts')
				.select('entity_id, object_entity_id')
				.eq('owner_user_id', this.userId)
				.eq('predicate', 'works_at')
				.eq('status', 'active')
				.order('id')
				.range(from, from + PAGE - 1);
			if (error) throw dbError('Load employers', error);
			for (const row of (data ?? []) as Array<{
				entity_id: string;
				object_entity_id: string | null;
			}>) {
				if (row.object_entity_id)
					byId.get(row.entity_id)?.employerIds.push(row.object_entity_id);
			}
			if ((data ?? []).length < PAGE) break;
		}
		return people;
	}

	/**
	 * "Might also be" on a person's card: the user's people who may be this one under another
	 * spelling ("Matt Solo" in the phone, "Matt Solowynsky" on LinkedIn and in tasks), with what
	 * tells each apart. Pairs answered "Different" stay out. Free: names and employers, no model.
	 */
	async similarPeople(entityId: string, limit = 5): Promise<KnowledgeSimilarPerson[]> {
		if (!UUID.test(entityId)) return [];
		const target = (await this.loadEntities([entityId])).get(entityId);
		// A merged entry redirects to the one it went into: that card asks for itself.
		if (!target || target.id !== entityId || target.kind !== 'person' || target.is_self)
			return [];
		const [people, different] = await Promise.all([
			this.listPeopleForNearMatch(),
			this.answeredDifferent(entityId)
		]);
		const me = people.find((p) => p.id === entityId) ?? { id: entityId, name: target.name };
		const matches = findSimilarPeople(me, people, { limit, exclude: different });
		if (!matches.length) return [];
		const ids = matches.map((m) => m.id);
		const [summaries, about] = await Promise.all([
			this.getSummaries(ids),
			this.describeForReview(ids)
		]);
		return matches.flatMap((m) => {
			const summary = summaries.get(m.id);
			if (!summary || summary.id !== m.id) return [];
			return [
				{
					...summary,
					rule: m.rule,
					reason: m.reason,
					score: m.score,
					about: about[m.id] ?? null
				}
			];
		});
	}

	/** Entries the user said are not this one ("Different" / "Not them"). */
	private async answeredDifferent(entityId: string): Promise<Set<string>> {
		const { data, error } = await this.db
			.from('knowledge_merge_candidates')
			.select('entity_a, entity_b')
			.eq('owner_user_id', this.userId)
			.eq('status', 'rejected')
			.or(`entity_a.eq.${entityId},entity_b.eq.${entityId}`)
			.limit(1000);
		if (error) throw dbError('Load answered pairs', error);
		const out = new Set<string>();
		for (const row of (data ?? []) as Array<{ entity_a: string; entity_b: string }>)
			out.add(row.entity_a === entityId ? row.entity_b : row.entity_a);
		return out;
	}

	/**
	 * Look through all of the user's people for look-alikes ("Matt Solo" / "Matt Solowynsky",
	 * "Mike" / "Michael Smith") and ask "same person?" about each pair never asked before, in
	 * the duplicates review. Free: names and employers, no model. Nothing is merged.
	 */
	async sweepSimilarPeople(): Promise<KnowledgeSimilarSweep> {
		const pairs = findSimilarPairs(await this.listPeopleForNearMatch());
		if (!pairs.length) return { found: 0, added: 0 };
		const asked = new Set<string>();
		for (let from = 0; ; from += PAGE) {
			const { data, error } = await this.db
				.from('knowledge_merge_candidates')
				.select('entity_a, entity_b')
				.eq('owner_user_id', this.userId)
				.order('id')
				.range(from, from + PAGE - 1);
			if (error) throw dbError('Load asked pairs', error);
			for (const row of (data ?? []) as Array<{ entity_a: string; entity_b: string }>)
				asked.add(`${row.entity_a}|${row.entity_b}`);
			if ((data ?? []).length < PAGE) break;
		}
		// findSimilarPairs orders each pair the same way the table does (a < b).
		const fresh = pairs.filter((p) => !asked.has(`${p.a}|${p.b}`));
		if (fresh.length)
			await this.addNameQuestions(
				fresh.map((p) => ({ a: p.a, b: p.b, reason: p.reason, score: p.score }))
			);
		return { found: pairs.length, added: fresh.length };
	}

	// -------------------------------------------------------------------------
	// Clean up

	/** Every row of a paged read (`build` adds the filters and a stable order). */
	private async readAll<T>(
		label: string,
		build: () => {
			range(from: number, to: number): PromiseLike<{ data: unknown; error: unknown }>;
		}
	): Promise<T[]> {
		const out: T[] = [];
		for (let from = 0; ; from += PAGE) {
			const { data, error } = await build().range(from, from + PAGE - 1);
			if (error) throw dbError(label, error);
			const rows = (data ?? []) as T[];
			out.push(...rows);
			if (rows.length < PAGE) break;
		}
		return out;
	}

	/**
	 * Remove entries from the user's knowledge so they stay gone: each is hidden (its highlights
	 * leave tasks and docs, search and chat stop finding it) and readers that meet the name again
	 * don't file it a second time (lookupRemovedNames). Own entries only, never the user's own
	 * entry. Returns the ids removed, so an Undo restores exactly those.
	 */
	async removeEntries(ids: string[]): Promise<string[]> {
		const clean = unique(ids.filter((id) => UUID.test(id))).slice(0, REMOVE_MAX);
		const rows = await mapChunks(clean, ID_CHUNK, async (group) => {
			const { data, error } = await this.db
				.from('knowledge_entities')
				.update({ status: 'hidden', hidden_reason: null })
				.in('id', group)
				.eq('owner_user_id', this.userId)
				.eq('is_self', false)
				.eq('status', 'active')
				.select('id');
			if (error) throw dbError('Remove entries', error);
			return (data ?? []) as Array<{ id: string }>;
		});
		return rows.map((row) => row.id);
	}

	/** Undo for removeEntries: entries the user removed come back. Returns the ids restored. */
	async restoreEntries(ids: string[]): Promise<string[]> {
		const clean = unique(ids.filter((id) => UUID.test(id))).slice(0, REMOVE_MAX);
		const rows = await mapChunks(clean, ID_CHUNK, async (group) => {
			const { data, error } = await this.db
				.from('knowledge_entities')
				.update({ status: 'active' })
				.in('id', group)
				.eq('owner_user_id', this.userId)
				.eq('status', 'hidden')
				.is('hidden_reason', null)
				.select('id');
			if (error) throw dbError('Restore entries', error);
			return (data ?? []) as Array<{ id: string }>;
		});
		return rows.map((row) => row.id);
	}

	/**
	 * The Clean up queue: the user's organizations they haven't answered for yet, likeliest junk
	 * or duplicate first, each with where it came from, what names it, who is attached and
	 * which entries may be the same company. `skip` leaves out entries the user passed over this
	 * session. Free: counts and name comparisons over the graph, no model. Nothing is changed.
	 */
	async cleanupQueue(
		options: { source?: KnowledgeSource | null; skip?: string[]; limit?: number } = {}
	): Promise<KnowledgeCleanupQueue> {
		const limit = Math.min(Math.max(options.limit ?? CLEANUP_BATCH, 1), CLEANUP_BATCH);
		const source = isKnowledgeSource(options.source) ? options.source : null;
		const skip = new Set(options.skip ?? []);
		type OrgRow = {
			id: string;
			name: string;
			summary: string | null;
			circle: KnowledgeCircle | null;
			circle_source: KnowledgeCircleSource | null;
			created_via: string;
			enriched_at: string | null;
			created_at: string;
		};
		const own = <Q extends { eq(column: string, value: unknown): Q }>(query: Q) =>
			query.eq('owner_user_id', this.userId);

		const [orgs, linkedinKeys, links, attached, details, different] = await Promise.all([
			this.readAll<OrgRow>('Load organizations', () =>
				own(
					this.db
						.from('knowledge_entities')
						.select(
							'id, name, summary, circle, circle_source, created_via, enriched_at, created_at'
						)
				)
					.eq('kind', 'org')
					.eq('status', 'active')
					.order('id')
			),
			this.readAll<{ entity_id: string }>('Load LinkedIn companies', () =>
				own(this.db.from('knowledge_entity_keys').select('entity_id'))
					.eq('key_type', 'external')
					.like('key_value', 'linkedin-company:%')
					.order('id')
			),
			this.readAll<{ entity_id: string; record_kind: string; record_id: string }>(
				'Load records',
				() =>
					own(
						this.db
							.from('knowledge_record_links')
							.select('entity_id, record_kind, record_id')
					).order('id')
			),
			this.readAll<{ entity_id: string; object_entity_id: string | null }>(
				'Load attached people',
				() =>
					own(this.db.from('knowledge_facts').select('entity_id, object_entity_id'))
						.in('predicate', ['works_at', 'educated_at', 'member_of'])
						.in('status', VISIBLE_FACT_STATUSES)
						.not('object_entity_id', 'is', null)
						.order('id')
			),
			this.readAll<{ entity_id: string }>('Load details', () =>
				own(this.db.from('knowledge_facts').select('entity_id'))
					.in('predicate', [
						'homepage',
						'description',
						'located_in',
						'industry',
						'founded'
					])
					.eq('status', 'active')
					.order('id')
			),
			this.readAll<{ entity_a: string; entity_b: string }>('Load answered pairs', () =>
				own(this.db.from('knowledge_merge_candidates').select('entity_a, entity_b'))
					.eq('status', 'rejected')
					.order('id')
			)
		]);

		const orgIds = new Set(orgs.map((org) => org.id));
		const hasLinkedin = new Set(linkedinKeys.map((row) => row.entity_id));
		const tasks = new Map<string, Set<string>>();
		const documents = new Map<string, Set<string>>();
		const recorded = new Set<string>();
		for (const link of links) {
			if (!orgIds.has(link.entity_id)) continue;
			recorded.add(link.entity_id);
			const bucket =
				link.record_kind === 'task'
					? tasks
					: link.record_kind === 'document'
						? documents
						: null;
			if (!bucket) continue;
			const set = bucket.get(link.entity_id) ?? new Set<string>();
			set.add(link.record_id);
			bucket.set(link.entity_id, set);
		}
		const people = new Map<string, Set<string>>();
		for (const fact of attached) {
			const org = fact.object_entity_id;
			if (!org || !orgIds.has(org)) continue;
			const set = people.get(org) ?? new Set<string>();
			set.add(fact.entity_id);
			people.set(org, set);
		}
		const detailCount = new Map<string, number>();
		for (const fact of details)
			if (orgIds.has(fact.entity_id))
				detailCount.set(fact.entity_id, (detailCount.get(fact.entity_id) ?? 0) + 1);
		const notSame = new Map<string, Set<string>>();
		for (const pair of different) {
			for (const [a, b] of [
				[pair.entity_a, pair.entity_b],
				[pair.entity_b, pair.entity_a]
			] as const) {
				const set = notSame.get(a) ?? new Set<string>();
				set.add(b);
				notSame.set(a, set);
			}
		}

		const sourcesOf = new Map<string, KnowledgeSource[]>(
			orgs.map((org) => [
				org.id,
				knowledgeSourcesOf({
					created_via: org.created_via,
					has_linkedin: hasLinkedin.has(org.id),
					has_records: recorded.has(org.id)
				})
			])
		);
		const recordsOf = (id: string) =>
			(tasks.get(id)?.size ?? 0) + (documents.get(id)?.size ?? 0);
		const index = buildOrgIndex(orgs);

		const scored: Array<{ entry: KnowledgeCleanupEntry; score: number; peopleIds: string[] }> =
			[];
		const bySource: Partial<Record<KnowledgeSource, number>> = {};
		for (const org of orgs) {
			// An entry the user already answered for (part of my world / just a mention) is done.
			if (org.circle_source === 'user' || skip.has(org.id)) continue;
			const sources = sourcesOf.get(org.id)!;
			for (const s of sources) bySource[s] = (bySource[s] ?? 0) + 1;
			if (source && !sources.includes(source)) continue;
			const similar = index.similarTo(org.id, { limit: 3, exclude: notSame.get(org.id) });
			const attachedIds = [...(people.get(org.id) ?? [])];
			const signals = {
				name: org.name,
				sources,
				tasks: tasks.get(org.id)?.size ?? 0,
				documents: documents.get(org.id)?.size ?? 0,
				people: attachedIds.length,
				details: detailCount.get(org.id) ?? 0,
				circle: org.circle,
				researched: Boolean(org.enriched_at),
				similar: similar[0] ?? null
			};
			const { score, reasons } = scoreOrgCleanup(signals);
			scored.push({
				score,
				peopleIds: attachedIds.slice(0, 3),
				entry: {
					id: org.id,
					kind: 'org',
					name: org.name,
					summary: org.summary,
					sources,
					circle: org.circle,
					tasks: signals.tasks,
					documents: signals.documents,
					people: signals.people,
					people_names: [],
					details: signals.details,
					created_at: org.created_at,
					reasons,
					similar: similar.map((match) => ({
						id: match.id,
						name: match.name,
						rule: match.rule,
						reason: match.reason,
						score: match.score,
						sources: sourcesOf.get(match.id) ?? [],
						records: recordsOf(match.id),
						people: people.get(match.id)?.size ?? 0
					}))
				}
			});
		}
		scored.sort(
			(a, b) =>
				b.score - a.score ||
				a.entry.name.localeCompare(b.entry.name, undefined, { sensitivity: 'base' }) ||
				a.entry.id.localeCompare(b.entry.id)
		);
		const page = scored.slice(0, limit);
		const names = await this.loadEntities(unique(page.flatMap((item) => item.peopleIds)));
		for (const item of page)
			item.entry.people_names = item.peopleIds
				.map((id) => names.get(id)?.name)
				.filter((name): name is string => Boolean(name));

		return {
			entries: page.map((item) => item.entry),
			remaining: scored.length,
			by_source: bySource
		};
	}

	/** "Not this one" hints for an entry (and for entries merged into it). Newest first. */
	async listResearchHints(entityId: string): Promise<KnowledgeResearchHint[]> {
		if (!UUID.test(entityId)) return [];
		const { data: merged } = await this.db
			.from('knowledge_entities')
			.select('id')
			.eq('merged_into_id', entityId)
			.eq('owner_user_id', this.userId);
		const ids = [entityId, ...((merged ?? []) as Array<{ id: string }>).map((r) => r.id)];
		const { data, error } = await this.db
			.from('knowledge_research_hints')
			.select('id, label, domains, urls, run_id, created_at')
			.in('entity_id', ids)
			.eq('owner_user_id', this.userId)
			.order('created_at', { ascending: false })
			.limit(20);
		if (error) {
			// Before the migration (20261118100000) there are no hints.
			if ((error as { code?: string }).code === '42P01') return [];
			throw dbError('Load research hints', error);
		}
		return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
			id: row.id as string,
			label: row.label as string,
			domains: (row.domains as string[] | null) ?? [],
			urls: (row.urls as string[] | null) ?? [],
			run_id: (row.run_id as string | null) ?? null,
			created_at: row.created_at as string
		}));
	}

	/**
	 * "Not this one": retract every fact one research run added to this entry, hide entries that
	 * run created which nothing else uses, and remember what the entry is not (a label from the
	 * retracted place and website, the run's website domain, and the pages it read) so the next
	 * research skips it. Returns what changed.
	 */
	async rejectResearchRun(
		entityId: string,
		runId: string
	): Promise<{ retracted: number; hidden: number; hint: KnowledgeResearchHint | null }> {
		if (!UUID.test(entityId) || !UUID.test(runId))
			throw new KnowledgeStoreError('Invalid id.', 'INVALID');
		const entity = (await this.loadEntities([entityId])).get(entityId);
		if (!entity) throw new KnowledgeStoreError('Entry not found.', 'NOT_FOUND');
		const { data: factData, error } = await this.db
			.from('knowledge_facts')
			.select('id, predicate, object_entity_id, value_text, status')
			.eq('entity_id', entity.id)
			.eq('run_id', runId)
			.eq('owner_user_id', this.userId);
		if (error) throw dbError('Load research facts', error);
		const facts = (
			(factData ?? []) as Array<{
				id: string;
				predicate: string;
				object_entity_id: string | null;
				value_text: string | null;
				status: KnowledgeFactStatus;
			}>
		).filter((f) => f.status !== 'retracted');

		const sources = await this.loadCitations(facts.map((f) => f.id));
		const objectIds = unique(
			facts.map((f) => f.object_entity_id).filter((x): x is string => Boolean(x))
		);
		const objects = await this.loadEntities(objectIds);
		let place: string | null = null;
		let homepage: string | null = null;
		for (const fact of facts) {
			if (fact.predicate === 'located_in' && fact.object_entity_id && !place)
				place = objects.get(fact.object_entity_id)?.name ?? null;
			if (fact.predicate === 'homepage' && fact.value_text && !homepage)
				homepage = domainOf(fact.value_text);
		}
		const pageUrls = unique(
			[...sources.values()]
				.flat()
				.map((s) => s.url)
				.filter((u): u is string => Boolean(u))
		).filter((u) => !u.startsWith('https://www.google.com/search'));
		if (!homepage && !place && !pageUrls.length && !facts.length)
			return { retracted: 0, hidden: 0, hint: null };

		if (facts.length) {
			for (const group of chunk(
				facts.map((f) => f.id),
				ID_CHUNK
			)) {
				const { error: retractError } = await this.db
					.from('knowledge_facts')
					.update({ status: 'retracted' })
					.in('id', group)
					.eq('owner_user_id', this.userId);
				if (retractError) throw dbError('Retract research', retractError);
			}
			await this.restoreReplacedValues(entity, facts);
		}

		// Entries this run created (e.g. the wrong company's town) that nothing else uses.
		let hidden = 0;
		if (objectIds.length) {
			const { data: ownRows } = await this.db
				.from('knowledge_entities')
				.select('id, created_via, status')
				.in('id', objectIds)
				.eq('owner_user_id', this.userId);
			const candidates = (
				(ownRows ?? []) as Array<{ id: string; created_via: string; status: string }>
			)
				.filter((r) => r.created_via === 'enrichment' && r.status === 'active')
				.map((r) => r.id);
			for (const id of candidates) {
				const [asSubject, asObject, links] = await Promise.all([
					this.db
						.from('knowledge_facts')
						.select('id')
						.eq('entity_id', id)
						.in('status', VISIBLE_FACT_STATUSES)
						.limit(1),
					this.db
						.from('knowledge_facts')
						.select('id')
						.eq('object_entity_id', id)
						.in('status', VISIBLE_FACT_STATUSES)
						.limit(1),
					this.db.from('knowledge_record_links').select('id').eq('entity_id', id).limit(1)
				]);
				const used = [asSubject, asObject, links].some(
					(r) => ((r.data ?? []) as unknown[]).length > 0
				);
				if (used) continue;
				const { error: hideError } = await this.db
					.from('knowledge_entities')
					.update({ status: 'hidden' })
					.eq('id', id)
					.eq('owner_user_id', this.userId);
				if (!hideError) hidden++;
			}
		}

		const label =
			`not the ${entity.name}${place ? ` in ${place}` : ''}${homepage ? ` (${homepage})` : ''}`.slice(
				0,
				300
			);
		const hintRow = {
			owner_user_id: this.userId,
			entity_id: entity.id,
			label,
			// A whole domain only when the run claimed it as the entry's website; the pages it read
			// are excluded one by one (a directory or LinkedIn page must not block the whole site).
			domains: homepage ? [homepage] : [],
			urls: pageUrls.slice(0, 20),
			run_id: runId
		};
		const { data: hintData, error: hintError } = await this.db
			.from('knowledge_research_hints')
			.insert(hintRow)
			.select('id, label, domains, urls, run_id, created_at')
			.single();
		if (hintError) {
			if ((hintError as { code?: string }).code === '42P01')
				return { retracted: facts.length, hidden, hint: null };
			throw dbError('Save research hint', hintError);
		}
		return {
			retracted: facts.length,
			hidden,
			hint: {
				id: hintData.id,
				label: hintData.label,
				domains: hintData.domains ?? [],
				urls: hintData.urls ?? [],
				run_id: hintData.run_id ?? null,
				created_at: hintData.created_at
			}
		};
	}

	/**
	 * After wrong research is retracted, bring back what it replaced: for each one-value field
	 * (headline, birthday…) the run had made current, the newest earlier value becomes current
	 * again, and the card summary follows the headline.
	 */
	private async restoreReplacedValues(
		entity: EntityRow,
		retracted: Array<{
			id: string;
			predicate: string;
			object_entity_id: string | null;
			value_text: string | null;
			status: KnowledgeFactStatus;
		}>
	): Promise<void> {
		const retractedIds = new Set(retracted.map((f) => f.id));
		const predicates = unique(
			retracted
				.filter(
					(f) =>
						f.status === 'active' &&
						!f.object_entity_id &&
						getKnowledgePredicate(f.predicate)?.cardinality === 'one'
				)
				.map((f) => f.predicate)
		);
		for (const predicate of predicates) {
			const { data, error } = await this.db
				.from('knowledge_facts')
				.select('id, value_text, status')
				.eq('entity_id', entity.id)
				.eq('predicate', predicate)
				.eq('owner_user_id', this.userId)
				.in('status', ['active', 'superseded'])
				.order('created_at', { ascending: false })
				.limit(20);
			if (error) throw dbError('Load replaced values', error);
			const rows = (
				(data ?? []) as Array<{
					id: string;
					value_text: string | null;
					status: KnowledgeFactStatus;
				}>
			).filter((row) => !retractedIds.has(row.id));
			let current = rows.find((row) => row.status === 'active') ?? null;
			if (!current) {
				const previous = rows.find((row) => row.status === 'superseded') ?? null;
				if (previous) {
					const { error: restoreError } = await this.db
						.from('knowledge_facts')
						.update({ status: 'active' })
						.eq('id', previous.id)
						.eq('owner_user_id', this.userId);
					if (restoreError) throw dbError('Restore replaced value', restoreError);
					current = previous;
				}
			}
			if (predicate !== 'headline' || entity.owner_user_id !== this.userId) continue;
			const summary = current?.value_text?.slice(0, 300) ?? null;
			const wrongSummary = retracted.some(
				(f) => f.predicate === 'headline' && f.value_text?.slice(0, 300) === entity.summary
			);
			// Only undo a summary the wrong headline wrote; a hand-edited one stays.
			if (!wrongSummary || summary === entity.summary) continue;
			const { error: summaryError } = await this.db
				.from('knowledge_entities')
				.update({ summary })
				.eq('id', entity.id)
				.eq('owner_user_id', this.userId);
			if (summaryError) throw dbError('Restore summary', summaryError);
			entity.summary = summary;
		}
	}

	/** "Different people" for a same-name group: every pair is answered, so none comes back. */
	async markDifferent(ids: string[]): Promise<void> {
		const list = unique(ids).filter((id) => UUID.test(id));
		if (list.length < 2 || list.length > MERGE_MAX + 1)
			throw new KnowledgeStoreError('Pick two or more entries.', 'INVALID');
		await this.rejectMerge(list, null);
	}

	async resolveMergeCandidate(id: string, _status: 'rejected'): Promise<void> {
		await this.rejectMerge(null, id);
	}

	private async rejectMerge(ids: string[] | null, candidate: string | null): Promise<void> {
		const { error } = await this.db.rpc('knowledge_reject_merge', {
			p_ids: ids,
			p_candidate: candidate,
			p_viewer: this.userId
		});
		if (error?.code === '22023') throw new KnowledgeStoreError(error.message, 'INVALID', error);
		if (error) throw dbError('Save different people', error);
	}

	// -------------------------------------------------------------------------
	// Reads

	async search(
		query: string,
		options: { kinds?: KnowledgeKind[]; limit?: number } = {}
	): Promise<Array<KnowledgeEntitySummary & { matched_on: string; score: number }>> {
		const { data, error } = await this.db.rpc('knowledge_search', {
			p_query: query,
			p_kinds: options.kinds?.length ? options.kinds : null,
			p_limit: Math.min(Math.max(options.limit ?? 20, 1), 100),
			p_viewer: this.userId
		});
		if (error) throw dbError('Search', error);
		return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
			id: row.entity_id as string,
			kind: row.kind as KnowledgeKind,
			name: row.name as string,
			summary: (row.summary as string | null) ?? null,
			scope: row.scope as KnowledgeScope,
			is_self: Boolean(row.is_self),
			image_url: null,
			matched_on: row.matched_on as string,
			score: Number(row.score)
		}));
	}

	/** Ids of entities the user's own entity points at with a predicate (knows, owns). */
	private async selfObjects(predicate: 'knows' | 'owns'): Promise<Set<string>> {
		const selfId = await this.findSelfId();
		const ids = new Set<string>();
		if (!selfId) return ids;
		for (let from = 0; ; from += PAGE) {
			const { data, error } = await this.db
				.from('knowledge_facts')
				.select('object_entity_id')
				.eq('entity_id', selfId)
				.eq('predicate', predicate)
				.eq('owner_user_id', this.userId)
				.in('status', VISIBLE_FACT_STATUSES)
				.order('id')
				.range(from, from + PAGE - 1);
			if (error) throw dbError('Load self relationships', error);
			for (const row of (data ?? []) as Array<{ object_entity_id: string | null }>) {
				if (row.object_entity_id) ids.add(row.object_entity_id);
			}
			if ((data ?? []).length < PAGE) break;
		}
		return ids;
	}

	/**
	 * Browse the user's graph: their private entities plus public entities they have recorded
	 * something about, newest first, with per-kind counts and how many people they know. One
	 * database call (knowledge_list).
	 */
	async list(options: KnowledgeListOptions = {}): Promise<KnowledgeListResult> {
		const kinds = options.kinds?.filter(isKnowledgeKind);
		const { data, error } = await this.db.rpc('knowledge_list', {
			p_kinds: kinds?.length ? kinds : null,
			p_filter: options.filter ?? 'all',
			p_query: options.query?.trim() || null,
			p_limit: Math.min(Math.max(options.limit ?? 50, 1), 500),
			p_offset: Math.max(options.offset ?? 0, 0),
			p_viewer: this.userId,
			// Sent only when set, so the list keeps working against a database without the
			// research filter yet (20261117100000).
			...(options.researched && options.researched !== 'any'
				? { p_researched: options.researched }
				: {}),
			...(options.sort && options.sort !== 'recent' ? { p_sort: options.sort } : {}),
			// Sent only when it flips the sort, so the usual directions keep working against a
			// database without p_dir yet (20261122004500).
			...(options.dir && options.dir !== knowledgeSortDefaultDir(options.sort ?? 'recent')
				? { p_dir: options.dir }
				: {}),
			// Same for views and places (20261118400000).
			...(options.view && options.view !== 'all' ? { p_view: options.view } : {}),
			...(options.place && UUID.test(options.place) ? { p_place: options.place } : {}),
			// And for the source filter (20261124200000).
			...(isKnowledgeSource(options.source) ? { p_source: options.source } : {})
		});
		if (error) throw dbError('List entities', error);
		const result = (data ?? {}) as Partial<KnowledgeListResult>;
		return {
			entities: result.entities ?? [],
			total: Number(result.total ?? 0),
			counts: result.counts ?? {},
			known_count: Number(result.known_count ?? 0),
			...(result.views
				? {
						views: {
							world: Number(result.views.world ?? 0),
							reference: Number(result.views.reference ?? 0),
							dropped: Number(result.views.dropped ?? 0)
						}
					}
				: {}),
			...(result.places ? { places: result.places } : {}),
			...(result.sources ? { sources: result.sources } : {}),
			...(result.researched
				? {
						researched: {
							yes: Number(result.researched.yes ?? 0),
							no: Number(result.researched.no ?? 0)
						}
					}
				: {})
		};
	}

	async getEntity(id: string): Promise<KnowledgeEntityDetail | null> {
		if (!UUID.test(id)) return null;
		const { data: entityRow, error } = await this.db
			.from('knowledge_entities')
			.select(
				ENTITY_COLUMNS +
					', created_via, enriched_at, created_at, updated_at, circle, circle_source, hidden_reason'
			)
			.eq('id', id)
			.or(this.visible)
			.maybeSingle();
		if (error) throw dbError('Load entity', error);
		if (!entityRow) return null;
		const row = entityRow as EntityRow & {
			created_via: KnowledgeCreatedVia;
			enriched_at: string | null;
			created_at: string;
			updated_at: string;
			circle?: KnowledgeCircle;
			circle_source?: KnowledgeCircleSource | null;
			hidden_reason?: string | null;
		};
		const own = row.owner_user_id === this.userId;
		if (row.status === 'merged' && row.merged_into_id)
			return this.getEntity(row.merged_into_id);
		if (row.status === 'hidden' && row.owner_user_id !== this.userId) return null;

		const selfId = row.kind === 'person' ? await this.findSelfId() : null;
		const [outgoing, incoming, links, targets, known] = await Promise.all([
			this.db
				.from('knowledge_facts')
				.select(FACT_COLUMNS)
				.eq('entity_id', id)
				.or(this.visible)
				.neq('status', 'retracted')
				.order('observed_at', { ascending: false })
				.limit(1000),
			this.db
				.from('knowledge_facts')
				.select(FACT_COLUMNS)
				.eq('object_entity_id', id)
				.or(this.visible)
				.in('status', VISIBLE_FACT_STATUSES)
				.order('observed_at', { ascending: false })
				.limit(MAX_INCOMING + 1),
			this.db
				.from('knowledge_record_links')
				.select('id, record_kind, record_id, quote, created_via, created_at')
				.eq('entity_id', id)
				.eq('owner_user_id', this.userId)
				.order('created_at', { ascending: false })
				.limit(100),
			this.db
				.from('knowledge_run_targets')
				.select(
					'run_id, status, fields, summary, facts_added, error, created_at, finished_at'
				)
				.eq('entity_id', id)
				.eq('owner_user_id', this.userId)
				.order('created_at', { ascending: false })
				.limit(10),
			selfId
				? this.db
						.from('knowledge_facts')
						.select('id')
						.eq('entity_id', selfId)
						.eq('predicate', 'knows')
						.eq('object_entity_id', id)
						.eq('owner_user_id', this.userId)
						.in('status', VISIBLE_FACT_STATUSES)
						.limit(1)
				: Promise.resolve({ data: [], error: null })
		]);
		for (const result of [outgoing, incoming, links, targets, known]) {
			if (result.error) throw dbError('Load entity detail', result.error);
		}
		const outRows = (outgoing.data ?? []) as FactRow[];
		const inRowsAll = (incoming.data ?? []) as FactRow[];
		const inRows = inRowsAll.slice(0, MAX_INCOMING);

		const [relatedRows, sources] = await Promise.all([
			this.loadEntities(
				unique([
					...outRows
						.map((f) => f.object_entity_id)
						.filter((x): x is string => Boolean(x)),
					...inRows.map((f) => f.entity_id)
				])
			),
			this.loadCitations([...outRows, ...inRows].map((f) => f.id))
		]);
		const related = new Map([...relatedRows].map(([key, value]) => [key, summarize(value)]));
		// An entry the user removed or hid no longer shows on the cards it was tied to (a
		// person's "Works at" a company they removed). The hidden entry's own card still
		// shows everything.
		const gone = (other: string | null) =>
			Boolean(
				other && row.status !== 'hidden' && relatedRows.get(other)?.status === 'hidden'
			);

		const view = (fact: FactRow, other: string | null): KnowledgeFactView => {
			const def = getKnowledgePredicate(fact.predicate);
			return {
				id: fact.id,
				predicate: fact.predicate,
				label:
					other && fact.object_entity_id !== other
						? (def?.inverseLabel ?? def?.label ?? fact.predicate)
						: (def?.label ?? fact.predicate),
				value: fact.value_text,
				entity: other ? (related.get(other) ?? null) : null,
				qualifiers: fact.qualifiers ?? {},
				scope: fact.scope,
				status: fact.status,
				confidence: fact.confidence,
				valid_from: fact.valid_from,
				valid_to: fact.valid_to,
				observed_at: fact.observed_at,
				created_via: fact.created_via,
				run_id: fact.run_id,
				sources: sources.get(fact.id) ?? []
			};
		};

		return {
			entity: {
				...summarize(row),
				status: row.status,
				created_via: row.created_via,
				enriched_at: row.enriched_at,
				created_at: row.created_at,
				updated_at: row.updated_at,
				// The viewer's own entries only: what the sorter (or they) decided.
				...(own && row.circle
					? {
							circle: row.circle,
							circle_source: row.circle_source ?? null,
							hidden_reason: row.hidden_reason ?? null
						}
					: {})
			},
			facts: outRows
				.filter(
					(f) =>
						!f.object_entity_id ||
						(related.has(f.object_entity_id) && !gone(f.object_entity_id))
				)
				.map((f) => view(f, f.object_entity_id)),
			incoming: inRows
				.filter((f) => related.has(f.entity_id) && !gone(f.entity_id))
				.map((f) => view(f, f.entity_id)),
			incoming_truncated: inRowsAll.length > MAX_INCOMING,
			links: (links.data ?? []) as KnowledgeEntityDetail['links'],
			enrichment: (targets.data ?? []) as KnowledgeEntityDetail['enrichment'],
			known_by_me: ((known.data ?? []) as unknown[]).length > 0
		};
	}

	private async loadCitations(factIds: string[]): Promise<Map<string, KnowledgeSourceView[]>> {
		const out = new Map<string, KnowledgeSourceView[]>();
		type CitationRow = {
			fact_id: string;
			quote: string | null;
			qualifiers?: Record<string, unknown>;
			source: {
				id: string;
				source_type: string;
				url: string | null;
				title: string | null;
				captured_at: string;
				scope: KnowledgeScope;
				owner_user_id: string | null;
			} | null;
		};
		const rows = await mapChunks(unique(factIds), ID_CHUNK, async (group) => {
			const { data, error } = await this.db
				.from('knowledge_fact_sources')
				.select(
					'fact_id, quote, qualifiers, source:knowledge_sources(id, source_type, url, title, captured_at, scope, owner_user_id)'
				)
				.in('fact_id', group);
			if (error) throw dbError('Load sources', error);
			return (data ?? []) as CitationRow[];
		});
		{
			for (const row of rows) {
				const s = row.source;
				if (!s || (s.scope === 'private' && s.owner_user_id !== this.userId)) continue;
				out.set(row.fact_id, [
					...(out.get(row.fact_id) ?? []),
					{
						id: s.id,
						type: s.source_type as KnowledgeSourceView['type'],
						url: s.url,
						title: s.title,
						quote: row.quote,
						qualifiers: row.qualifiers ?? {},
						captured_at: s.captured_at,
						scope: s.scope
					}
				]);
			}
		}
		return out;
	}

	async listMergeCandidates(limit = 50): Promise<KnowledgeMergeQuestion[]> {
		type Row = {
			id: string;
			entity_a: string;
			entity_b: string;
			reason: string;
			score: number;
			question?: string | null;
			origin?: 'name' | 'identity';
		};
		const read = (columns: string, from: number) =>
			this.db
				.from('knowledge_merge_candidates')
				.select(columns)
				.eq('owner_user_id', this.userId)
				.eq('status', 'pending')
				.order('score', { ascending: false })
				.order('created_at', { ascending: false })
				.order('id')
				.range(from, from + size - 1);
		const size = Math.min(limit, 200);
		const questions: KnowledgeMergeQuestion[] = [];
		for (let from = 0; questions.length < size; from += size) {
			let res = await read('id, entity_a, entity_b, reason, score, question, origin', from);
			// Before 20261118100000 there is no question/origin.
			if (res.error && (res.error as { code?: string }).code === '42703')
				res = await read('id, entity_a, entity_b, reason, score', from);
			if (res.error) throw dbError('Load merge candidates', res.error);
			const rows = (res.data ?? []) as Row[];
			const ids = rows.flatMap((r) => [r.entity_a, r.entity_b]);
			const entities = await this.loadEntities(ids);
			const summaries = new Map(
				[...entities]
					.filter(([id, e]) => id === e.id && e.status === 'active')
					.map(([id, e]) => [id, summarize(e)])
			);
			// Which side is the original: not the public identity the check created, else the older.
			const created = new Map<string, string>();
			if (rows.some((r) => r.origin === 'identity')) {
				const { data } = await this.db
					.from('knowledge_entities')
					.select('id, created_at, circle')
					.in('id', unique(ids));
				for (const row of (data ?? []) as Array<{
					id: string;
					created_at: string;
					circle?: string;
				}>)
					created.set(row.id, `${row.circle === 'public' ? '1' : '0'}|${row.created_at}`);
			}
			questions.push(
				...rows
					.filter(
						(r) =>
							summaries.has(r.entity_a) &&
							summaries.has(r.entity_b) &&
							summaries.get(r.entity_a)!.id !== summaries.get(r.entity_b)!.id
					)
					.map((r) => {
						const a = summaries.get(r.entity_a)!;
						const b = summaries.get(r.entity_b)!;
						const origin = r.origin ?? 'name';
						const keep =
							origin === 'identity'
								? (created.get(r.entity_a) ?? '') <= (created.get(r.entity_b) ?? '')
									? a.id
									: b.id
								: null;
						return {
							id: r.id,
							reason: r.reason,
							score: r.score,
							a,
							b,
							question: r.question ?? null,
							origin,
							keep_id: keep
						};
					})
			);
			if (rows.length < size) break;
		}
		return questions.slice(0, size);
	}

	// -------------------------------------------------------------------------
	// Structured query

	async query(spec: KnowledgeQuerySpec): Promise<KnowledgeQueryResult> {
		const notes: string[] = [];
		const limit = Math.min(Math.max(spec.limit ?? 50, 1), MAX_QUERY_ROWS);
		const follow = (spec.follow ?? []).slice(0, 2);
		if ((spec.follow ?? []).length > 2) notes.push('Only the first two steps were followed.');
		for (const step of follow) {
			const def = getKnowledgePredicate(step.predicate);
			if (!def || def.valueType !== 'entity') {
				throw new KnowledgeStoreError(
					`"${step.predicate}" is not a relationship that can be followed.`,
					'INVALID'
				);
			}
		}
		const fields = unique(
			(spec.fields ?? []).filter((f) => {
				const def = getKnowledgePredicate(f);
				if (!def) notes.push(`Unknown field "${f}" was skipped.`);
				return Boolean(def);
			})
		).slice(0, 12);

		// Start set.
		let startIds: string[] = [];
		const startKinds = spec.start.kinds?.filter(isKnowledgeKind);
		if (spec.start.entity_ids?.length) {
			startIds = spec.start.entity_ids.filter((id) => UUID.test(id)).slice(0, MAX_FRONTIER);
		} else if (spec.start.search?.trim()) {
			const hits = await this.search(spec.start.search, {
				...(startKinds ? { kinds: startKinds } : {}),
				limit: 10
			});
			// A name search seeds from the best match(es): the top hit plus any equally strong ones.
			const top = hits[0]?.score ?? 0;
			startIds = hits
				.filter((h) => h.score >= top - 0.05)
				.slice(0, 5)
				.map((h) => h.id);
			if (!startIds.length)
				notes.push(`Nothing in your knowledge matched "${spec.start.search}".`);
		} else if (spec.start.known_by_me || spec.start.owned_by_me) {
			const set = spec.start.known_by_me
				? await this.selfObjects('knows')
				: await this.selfObjects('owns');
			startIds = [...set];
		} else if (startKinds?.length) {
			const listed = await this.list({ kinds: startKinds, limit: MAX_FRONTIER });
			startIds = listed.entities.map((e) => e.id);
		} else {
			throw new KnowledgeStoreError(
				'Start needs entity_ids, search, kinds, known_by_me or owned_by_me.',
				'INVALID'
			);
		}
		const startRows = await this.loadEntities(startIds);
		let frontier = new Map<string, KnowledgeQueryPathStep[]>();
		for (const id of startIds) {
			const row = startRows.get(id);
			if (!row) continue;
			if (
				startKinds?.length &&
				!spec.start.entity_ids?.length &&
				!startKinds.includes(row.kind)
			)
				continue;
			frontier.set(row.id, []);
		}
		const startCount = frontier.size;
		let truncated = false;

		// Hops.
		for (const step of follow) {
			const direction = step.direction ?? 'out';
			const next = new Map<string, KnowledgeQueryPathStep[]>();
			const ids = [...frontier.keys()];
			const edges: FactRow[] = [];
			for (const group of chunk(ids, ID_CHUNK)) {
				const { data, error } = await this.db
					.from('knowledge_facts')
					.select(FACT_COLUMNS)
					.eq('predicate', step.predicate)
					.in(direction === 'out' ? 'entity_id' : 'object_entity_id', group)
					.or(this.visible)
					.in('status', VISIBLE_FACT_STATUSES)
					.limit(1000);
				if (error) throw dbError('Follow relationships', error);
				edges.push(...((data ?? []) as FactRow[]));
				if ((data ?? []).length >= 1000) truncated = true;
			}
			const otherIds = unique(
				edges.map((e) => (direction === 'out' ? e.object_entity_id! : e.entity_id))
			);
			const others = await this.loadEntities(otherIds);
			for (const edge of edges) {
				const from = direction === 'out' ? edge.entity_id : edge.object_entity_id!;
				const to = others.get(
					direction === 'out' ? edge.object_entity_id! : edge.entity_id
				);
				if (!to || to.is_self || (step.kinds?.length && !step.kinds.includes(to.kind)))
					continue;
				if (next.has(to.id) || frontier.has(to.id)) continue;
				const fromPath = frontier.get(from) ?? [];
				next.set(to.id, [
					...fromPath,
					{
						predicate: step.predicate,
						direction,
						entity: summarize(to),
						qualifiers: edge.qualifiers ?? {}
					}
				]);
				if (next.size >= MAX_FRONTIER) {
					truncated = true;
					break;
				}
			}
			frontier = next;
		}

		// Filters.
		if (spec.where?.known_by_me) {
			const known = await this.selfObjects('knows');
			frontier = new Map([...frontier].filter(([id]) => known.has(id)));
		}
		if (spec.where?.owned_by_me) {
			const owned = await this.selfObjects('owns');
			frontier = new Map([...frontier].filter(([id]) => owned.has(id)));
		}

		const ids = [...frontier.keys()];
		if (ids.length > limit) truncated = true;
		const pageIds = ids.slice(0, limit);
		const rows = await this.loadEntities(pageIds);

		// Fields.
		const fieldValues = new Map<string, KnowledgeQueryRow['fields']>();
		if (fields.length && pageIds.length) {
			const factRows: FactRow[] = [];
			for (const group of chunk(pageIds, ID_CHUNK)) {
				const { data, error } = await this.db
					.from('knowledge_facts')
					.select(FACT_COLUMNS)
					.in('entity_id', group)
					.in('predicate', fields)
					.or(this.visible)
					.in('status', VISIBLE_FACT_STATUSES)
					.limit(1000);
				if (error) throw dbError('Load fields', error);
				factRows.push(...((data ?? []) as FactRow[]));
			}
			const objectNames = await this.getSummaries(
				factRows.map((f) => f.object_entity_id).filter((x): x is string => Boolean(x))
			);
			const citationCounts = await this.loadCitations(factRows.map((f) => f.id));
			for (const fact of factRows) {
				const value =
					fact.value_text ??
					(fact.object_entity_id ? objectNames.get(fact.object_entity_id)?.name : null);
				if (!value) continue;
				const entry = fieldValues.get(fact.entity_id) ?? {};
				entry[fact.predicate] = [
					...(entry[fact.predicate] ?? []),
					{
						value,
						qualifiers: fact.qualifiers ?? {},
						status: fact.status,
						source_count: citationCounts.get(fact.id)?.length ?? 0
					}
				];
				fieldValues.set(fact.entity_id, entry);
			}
		}

		const resultRows: KnowledgeQueryRow[] = pageIds
			.map((id) => rows.get(id))
			.filter((row): row is EntityRow => Boolean(row))
			.map((row) => ({
				entity: summarize(row),
				path: frontier.get(row.id) ?? [],
				fields: fieldValues.get(row.id) ?? {}
			}));
		const coverage: KnowledgeQueryResult['coverage'] = {};
		for (const field of fields) {
			const known = resultRows.filter((r) => (r.fields[field]?.length ?? 0) > 0).length;
			coverage[field] = { known, missing: resultRows.length - known };
		}
		return { rows: resultRows, coverage, start_count: startCount, truncated, notes };
	}
}

/** Run small independent writes a few at a time. */
/**
 * Entity resolution is lookup-then-insert across several requests, so two writes for the same
 * user at once (a brain dump queues one task-entity job per task, and the queue runs several
 * jobs in parallel) would each miss the other's new "Louis Arnette" and create a twin. Writes
 * for one user take turns within this process. Writers in other processes (web, chat worker)
 * can still race; a database-side resolve would close that gap.
 */
const resolveTurns = new Map<string, Promise<unknown>>();
async function serializePerUser<T>(userId: string, run: () => Promise<T>): Promise<T> {
	const previous = resolveTurns.get(userId) ?? Promise.resolve();
	const turn = previous.then(run, run);
	const settled = turn.then(
		() => undefined,
		() => undefined
	);
	resolveTurns.set(userId, settled);
	try {
		return await turn;
	} finally {
		if (resolveTurns.get(userId) === settled) resolveTurns.delete(userId);
	}
}

async function inParallel<T>(
	items: T[],
	fn: (item: T) => Promise<void>,
	width = 20
): Promise<void> {
	for (const group of chunk(items, width)) await Promise.all(group.map(fn));
}

function sanitizeQualifiers(
	input: Record<string, unknown> | undefined,
	allowed: readonly string[]
): Record<string, unknown> {
	if (!input || typeof input !== 'object') return {};
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(input)) {
		if (!allowed.includes(key)) continue;
		if (value === null || value === undefined || value === '') continue;
		if (typeof value === 'string') out[key] = value.slice(0, 300);
		else if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
	}
	return out;
}

/**
 * A profile link names its platform ("linkedin", "instagram") whoever saved it: from the link
 * when it is a known platform, otherwise whatever the writer said.
 */
function profilePlatform(
	predicate: string,
	value: string | null,
	qualifiers: Record<string, unknown>
): Record<string, unknown> {
	if (predicate !== 'profile_url' || !value) return qualifiers;
	const profile = socialProfileFromUrl(value);
	return profile ? { ...qualifiers, platform: profile.platform } : qualifiers;
}

function isoDateOrNull(value: string | undefined): string | null {
	if (!value) return null;
	return /^\d{4}-\d{2}-\d{2}$/.test(value)
		? value
		: /^\d{4}-\d{2}$/.test(value)
			? `${value}-01`
			: /^\d{4}$/.test(value)
				? `${value}-01-01`
				: null;
}
