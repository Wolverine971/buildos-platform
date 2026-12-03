// apps/web/src/lib/components/knowledge/knowledge-neighborhood.ts
//
// Turns what an entry card knows about the organizations around it into a plain picture:
// boxes for organizations, dots for people, and the lines between them. No drawing library in
// here, so it runs anywhere and is easy to test. `attachments/knowledge-neighborhood.ts` draws
// the result.
import type { KnowledgeOrgContext, KnowledgeOrgTie } from './knowledge-client';

export type NeighborhoodTieHow = KnowledgeOrgTie['how'];

export interface NeighborhoodNode {
	/** The entry id. The "+N more people" dot gets a made-up id (`more:<center id>`). */
	id: string;
	kind: 'org' | 'person';
	/** What is written on it. Organizations with people get a second line after `\n`. */
	label: string;
	/** The entry the card is about. */
	center: boolean;
	/** The "+N more people" dot. It stands for people who are not drawn and opens nothing. */
	more: boolean;
}

export interface NeighborhoodEdge {
	id: string;
	/** The smaller thing: the organization filed under `target`, or the person tied to it. */
	source: string;
	/** The organization `source` belongs to. */
	target: string;
	/** `filed`: one organization is filed under another. `tie`: a person is tied to one. */
	kind: 'filed' | 'tie';
	/** Tie lines only (the line from the "+N more people" dot has none). */
	how?: NeighborhoodTieHow;
	/** Short words for the line, shown when someone points at it: "works at", "studied at, past". */
	label?: string;
}

export interface KnowledgeNeighborhood {
	nodes: NeighborhoodNode[];
	edges: NeighborhoodEdge[];
}

export interface BuildNeighborhoodOptions {
	/** Most people drawn around an organization. The rest become one "+N more people" dot. */
	maxPeople?: number;
}

export const NEIGHBORHOOD_MAX_PEOPLE = 18;

const TIE_WORDS: Record<NeighborhoodTieHow, string> = {
	works_at: 'works at',
	member_of: 'was part of',
	educated_at: 'studied at'
};

/** "1 person", "4 people". */
export function peopleCount(count: number): string {
	return count === 1 ? '1 person' : `${count} people`;
}

/** "1 organization", "4 organizations". */
export function organizationCount(count: number): string {
	return count === 1 ? '1 organization' : `${count} organizations`;
}

/** "works at", "was part of, past". */
export function tieLabel(tie: Pick<KnowledgeOrgTie, 'how' | 'current'>): string {
	const words = TIE_WORDS[tie.how] ?? 'tied to';
	return tie.current ? words : `${words}, past`;
}

export function buildNeighborhood(
	context: KnowledgeOrgContext,
	options: BuildNeighborhoodOptions = {}
): KnowledgeNeighborhood {
	const requested = options.maxPeople ?? NEIGHBORHOOD_MAX_PEOPLE;
	const maxPeople = Number.isFinite(requested) ? Math.max(0, Math.floor(requested)) : 0;
	const center = context.center;

	const nodes: NeighborhoodNode[] = [];
	const edges: NeighborhoodEdge[] = [];
	const nodeIds = new Set<string>();
	const orgIds = new Set<string>();
	const edgesById = new Map<string, NeighborhoodEdge>();

	const addNode = (node: NeighborhoodNode): boolean => {
		if (!node.id || nodeIds.has(node.id)) return false;
		nodeIds.add(node.id);
		nodes.push(node);
		return true;
	};
	/** Adds a line only when both of its ends are in the picture. Same ends twice is one line. */
	const addEdge = (edge: NeighborhoodEdge): NeighborhoodEdge | null => {
		if (edge.source === edge.target) return null;
		if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) return null;
		const existing = edgesById.get(edge.id);
		if (existing) return existing;
		edgesById.set(edge.id, edge);
		edges.push(edge);
		return edge;
	};
	const tieEdge = (personId: string, tie: KnowledgeOrgTie): NeighborhoodEdge => ({
		id: `tie:${personId}>${tie.org_id}`,
		source: personId,
		target: tie.org_id,
		kind: 'tie',
		how: tie.how,
		label: tieLabel(tie)
	});

	for (const org of context.orgs ?? []) {
		const added = addNode({
			id: org.id,
			kind: 'org',
			label: org.people > 0 ? `${org.name}\n${peopleCount(org.people)}` : org.name,
			center: org.id === center.id,
			more: false
		});
		if (added) orgIds.add(org.id);
	}

	for (const link of context.links ?? []) {
		if (!orgIds.has(link.child_id) || !orgIds.has(link.parent_id)) continue;
		addEdge({
			id: `filed:${link.child_id}>${link.parent_id}`,
			source: link.child_id,
			target: link.parent_id,
			kind: 'filed'
		});
	}

	if (center.kind === 'person') {
		addNode({ id: center.id, kind: 'person', label: center.name, center: true, more: false });
		for (const tie of context.ties ?? []) {
			if (!orgIds.has(tie.org_id)) continue;
			const id = `tie:${center.id}>${tie.org_id}`;
			const existing = edgesById.get(id);
			if (existing) {
				// Two ties to the same organization (worked there and studied there) share one line.
				const words = tieLabel(tie);
				const parts = existing.label ? existing.label.split(' · ') : [];
				if (!parts.includes(words)) existing.label = [...parts, words].join(' · ');
				continue;
			}
			addEdge(tieEdge(center.id, tie));
		}
		return { nodes, edges };
	}

	// Organization in the middle. A person whose organizations are all missing from the picture
	// is left out: a dot with no line would say nothing about where they belong. They still
	// count toward "+N more people".
	let drawn = 0;
	for (const person of context.people ?? []) {
		if (drawn >= maxPeople) break;
		if (nodeIds.has(person.id)) continue;
		const first = (person.ties ?? []).find((tie) => orgIds.has(tie.org_id));
		if (!first) continue;
		addNode({ id: person.id, kind: 'person', label: person.name, center: false, more: false });
		addEdge(tieEdge(person.id, first));
		drawn += 1;
	}

	const rest = (context.people_total ?? 0) - drawn;
	if (rest > 0 && orgIds.has(center.id)) {
		const id = `more:${center.id}`;
		addNode({
			id,
			kind: 'person',
			label: rest === 1 ? '+1 more person' : `+${rest} more people`,
			center: false,
			more: true
		});
		addEdge({ id: `tie:${id}>${center.id}`, source: id, target: center.id, kind: 'tie' });
	}

	return { nodes, edges };
}
