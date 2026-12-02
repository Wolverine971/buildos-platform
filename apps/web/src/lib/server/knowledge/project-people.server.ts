// apps/web/src/lib/server/knowledge/project-people.server.ts
//
// The People tab on a project (tasker 168), shaped for browsing: for each of your entries this
// project's tasks and docs name, what each mention said, how many open tasks name it and when
// that work last moved; the tasks and docs themselves (title, state) so the tab can list them;
// and pairs of entries here that look like one entry written two ways. Pure: the endpoint reads
// the rows, this shapes them, so the rules are tested without a database.
import { foldOrgName, personNameTokens } from '@buildos/shared-agent-ops/knowledge';
import type {
	ProjectPeopleEntry,
	ProjectPeopleLookAlike,
	ProjectPeopleRecord
} from '$lib/components/knowledge/project-people';

export type { ProjectPeopleEntry, ProjectPeopleLookAlike, ProjectPeopleRecord };

export const PEOPLE_KINDS = new Set(['person', 'org', 'place']);
/** A mention's sentence is a preview, not the record: long ones are cut. */
export const QUOTE_MAX = 280;

export type LinkRow = {
	record_id: string;
	quote: string | null;
	entity: {
		id: string;
		kind: string;
		name: string;
		summary: string | null;
		status: string;
		image_url?: string | null;
		normalized_name?: string | null;
		normalized_org_name?: string | null;
	} | null;
};

export type CandidateRow = { entity_a: string; entity_b: string; status: string };

/** Fewer words than this says nothing beyond the name ("Phil", "Matt Solo"). */
const QUOTE_MIN_WORDS = 3;

/** The sentence a mention came from, as a short plain-text preview, or null when it adds nothing. */
export function clip(quote: string | null): string | null {
	const text =
		quote
			// Markdown emphasis and code marks read as noise in a one-line preview.
			?.replace(/\*\*|__|`+/g, '')
			.replace(/^#+\s*/, '')
			.replace(/\s+/g, ' ')
			.trim() ?? '';
	if (text.split(' ').filter(Boolean).length < QUOTE_MIN_WORDS) return null;
	return text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX - 1).trimEnd()}…` : text;
}

/** Your entries here, most named first, then most recently active, then A to Z. */
export function buildProjectPeople(
	links: LinkRow[],
	records: Map<string, ProjectPeopleRecord>
): ProjectPeopleEntry[] {
	const byId = new Map<string, ProjectPeopleEntry & { seen: Set<string> }>();
	for (const link of links) {
		const e = link.entity;
		const record = records.get(link.record_id);
		if (!e || e.status !== 'active' || !PEOPLE_KINDS.has(e.kind) || !record) continue;
		const entry = byId.get(e.id) ?? {
			id: e.id,
			kind: e.kind,
			name: e.name,
			summary: e.summary,
			image_url: e.image_url ?? null,
			records: 0,
			open_tasks: 0,
			last_at: null,
			mentions: [],
			seen: new Set<string>()
		};
		byId.set(e.id, entry);
		const quote = clip(link.quote);
		if (entry.seen.has(link.record_id)) {
			// A second link to the same record: keep the first sentence that says something.
			const mention = entry.mentions.find((m) => m.record_id === link.record_id);
			if (mention && !mention.quote && quote) mention.quote = quote;
			continue;
		}
		entry.seen.add(link.record_id);
		entry.records += 1;
		if (record.kind === 'task' && record.state !== 'done') entry.open_tasks += 1;
		if (!entry.last_at || record.updated_at > entry.last_at) entry.last_at = record.updated_at;
		entry.mentions.push({ record_id: link.record_id, quote });
	}
	return [...byId.values()]
		.map(({ seen: _seen, mentions, ...entry }) => ({
			...entry,
			// Newest work first in each card.
			mentions: mentions.sort((a, b) =>
				(records.get(b.record_id)?.updated_at ?? '').localeCompare(
					records.get(a.record_id)?.updated_at ?? ''
				)
			)
		}))
		.sort(
			(a, b) =>
				b.records - a.records ||
				(b.last_at ?? '').localeCompare(a.last_at ?? '') ||
				a.name.localeCompare(b.name)
		);
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Entries here that may be one entry: same kind and the same folded name ("The Cadre" and
 * "Cadre"; "Matt  Solowynsky" and "matt solowynsky"), or a pair already waiting in the duplicates
 * review. A pair the owner marked different never comes back.
 */
export function findLookAlikes(
	links: LinkRow[],
	candidates: CandidateRow[]
): ProjectPeopleLookAlike[] {
	const entities = new Map<string, NonNullable<LinkRow['entity']>>();
	for (const link of links) {
		const e = link.entity;
		if (e && e.status === 'active' && PEOPLE_KINDS.has(e.kind)) entities.set(e.id, e);
	}
	const rejected = new Set(
		candidates
			.filter((c) => c.status === 'rejected')
			.map((c) => pairKey(c.entity_a, c.entity_b))
	);
	const out = new Map<string, ProjectPeopleLookAlike>();
	const add = (a: string, b: string, reason: ProjectPeopleLookAlike['reason']) => {
		const key = pairKey(a, b);
		if (a === b || rejected.has(key) || out.has(key)) return;
		out.set(key, { ids: a < b ? [a, b] : [b, a], reason });
	};

	const groups = new Map<string, string[]>();
	for (const e of entities.values()) {
		const fold =
			e.kind === 'org'
				? (e.normalized_org_name ?? foldOrgName(e.name))
				: personNameTokens(e.name).join(' ') || null;
		if (!fold) continue;
		const key = `${e.kind}:${fold}`;
		groups.set(key, [...(groups.get(key) ?? []), e.id]);
	}
	for (const ids of groups.values()) {
		for (let i = 0; i < ids.length; i++)
			for (let j = i + 1; j < ids.length; j++) add(ids[i]!, ids[j]!, 'same_name');
	}
	for (const c of candidates) {
		if (c.status !== 'pending') continue;
		const a = entities.get(c.entity_a);
		const b = entities.get(c.entity_b);
		if (a && b && a.kind === b.kind) add(a.id, b.id, 'review');
	}
	return [...out.values()];
}
