// apps/worker/src/workers/project-loop/auditEvidence.ts
import { MAX_PROJECT_LOOP_CONTEXT_DOCUMENTS } from '@buildos/shared-agent-ops';
import type {
	ProjectAuditEvidenceRef,
	ProjectAuditRecommendation,
	ProjectSuggestionEvidenceRef
} from '@buildos/shared-types';
import type { AuditActivityRow } from './auditMemory';
import { scrubHandleTokens } from './cleanupSynthesis';
import type { LoopContext } from './generators';
import { asRecord, asString, asUnknownArray } from './reviewValues';

type RawAuditEvidenceRef = {
	entity_type?: unknown;
	entity_id?: unknown;
	label?: unknown;
	title?: unknown;
	reason?: unknown;
	excerpt?: unknown;
	updated_at?: unknown;
};

/**
 * Catalog entries shown to the synthesis model. It cites them by handle: "E1" is the first.
 * A handle is a token we issue, so one that leaks into prose can be removed exactly; the bare
 * numbers the prompt used before could not be told from real numbers ("task 55", "49, 50").
 */
const AUDIT_EVIDENCE_CATALOG_MAX = 90;
const AUDIT_EVIDENCE_HANDLE_PREFIX = 'E';

/**
 * Record types a recommendation can be about. The project itself and activity-log lines are
 * not: "do this for the project" is the generic homework nobody accepted (0 of 44).
 */
const AUDIT_TARGET_ENTITY_TYPES = new Set<ProjectAuditEvidenceRef['entity_type']>([
	'goal',
	'document',
	'task',
	'milestone',
	'risk',
	'calendar_event'
]);

export function compactAuditText(
	value: string | null | undefined,
	maxLength: number
): string | null {
	const normalized = value?.replace(/\s+/g, ' ').trim();
	if (!normalized) return null;
	return normalized.length <= maxLength
		? normalized
		: `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

export function auditEvidenceRef(params: {
	entity_type: ProjectAuditEvidenceRef['entity_type'];
	entity_id?: string | null;
	label: string;
	reason?: string;
	updated_at?: string | null;
}): ProjectAuditEvidenceRef {
	return {
		entity_type: params.entity_type,
		...(params.entity_id ? { entity_id: params.entity_id } : {}),
		label: params.label,
		...(params.reason ? { reason: params.reason } : {}),
		...(params.updated_at ? { updated_at: params.updated_at } : {})
	};
}

function auditEvidenceKey(
	ref: Pick<ProjectAuditEvidenceRef, 'entity_type' | 'entity_id' | 'label'>
): string {
	return `${ref.entity_type}:${ref.entity_id ?? ref.label.toLowerCase()}`;
}

/**
 * What the audit can see about a document besides its title: its state, whether it is empty,
 * and where it sits. An archive or a move is judged on these, not on the title alone.
 */
function describeAuditDocument(
	doc: LoopContext['documents'][number],
	titles: ReadonlyMap<string, string>
): string {
	const size =
		typeof doc.content_chars === 'number'
			? doc.content_chars === 0
				? 'empty'
				: `${doc.content_chars} characters`
			: null;
	const parentTitle = doc.parent_id ? titles.get(doc.parent_id) : null;
	return [
		doc.state_key ? `Document state: ${doc.state_key}` : 'Project document',
		size,
		parentTitle ? `under "${parentTitle}"` : null
	]
		.filter(Boolean)
		.join(', ');
}

export function buildCompleteAuditEvidenceCatalog(params: {
	ctx: LoopContext;
	recentActivity: AuditActivityRow[];
	packet: { evidenceRefs: ProjectAuditEvidenceRef[] };
}): ProjectAuditEvidenceRef[] {
	const documentTitles = new Map(
		[...params.ctx.documents, ...(params.ctx.moreDocuments ?? [])].map((doc) => [
			doc.id,
			doc.title
		])
	);
	const refs: ProjectAuditEvidenceRef[] = [
		...params.packet.evidenceRefs,
		auditEvidenceRef({
			entity_type: 'project',
			entity_id: params.ctx.projectId,
			label: params.ctx.projectName,
			reason: 'Project record'
		}),
		...params.ctx.goals.slice(0, 10).map((goal) =>
			auditEvidenceRef({
				entity_type: 'goal',
				entity_id: goal.id,
				label: goal.name,
				reason: goal.description ?? 'Project goal'
			})
		),
		...params.ctx.documents.slice(0, MAX_PROJECT_LOOP_CONTEXT_DOCUMENTS).map((doc) =>
			auditEvidenceRef({
				entity_type: 'document',
				entity_id: doc.id,
				label: doc.title,
				reason: describeAuditDocument(doc, documentTitles),
				updated_at: doc.updated_at
			})
		),
		...params.ctx.tasks.slice(0, 30).map((task) =>
			auditEvidenceRef({
				entity_type: 'task',
				entity_id: task.id,
				label: task.title,
				reason: task.state_key ? `Task state: ${task.state_key}` : 'Project task',
				updated_at: task.updated_at
			})
		),
		...params.recentActivity.slice(0, 30).map((row) =>
			auditEvidenceRef({
				entity_type: 'project_log',
				entity_id: row.entity_id,
				label: `${row.entity_type ?? 'entity'} ${row.action ?? 'changed'}`,
				reason: row.created_at ?? undefined
			})
		)
	];

	const seen = new Set<string>();
	return refs.filter((ref) => {
		const key = auditEvidenceKey(ref);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

export function describeAuditEvidenceCatalog(catalog: ProjectAuditEvidenceRef[]): string {
	if (!catalog.length) return '(none)';
	return catalog
		.slice(0, AUDIT_EVIDENCE_CATALOG_MAX)
		.map((ref, index) => {
			const id = ref.entity_id ? ` id=${ref.entity_id}` : '';
			const reason = ref.reason ? ` — ${compactAuditText(ref.reason, 120)}` : '';
			const updated = ref.updated_at ? ` updated=${ref.updated_at}` : '';
			return `${AUDIT_EVIDENCE_HANDLE_PREFIX}${index + 1} ${ref.entity_type}${id}: "${ref.label}"${updated}${reason}`;
		})
		.join('\n');
}

/**
 * The catalog entry a citation names: its handle ("E12"), or the bare position (12) that
 * prompts before handles asked for.
 */
function auditCatalogEntry(
	raw: unknown,
	catalog: ProjectAuditEvidenceRef[]
): ProjectAuditEvidenceRef | undefined {
	const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
	const match = /^E?(\d+)$/i.exec(text);
	if (!match) return undefined;
	const position = Number(match[1]);
	return position >= 1 && position <= AUDIT_EVIDENCE_CATALOG_MAX
		? catalog[position - 1]
		: undefined;
}

/**
 * Model prose for the user, clipped, with any leaked evidence handle removed the way the
 * cleanup roll-up removes its own: a parenthetical of handles is dropped and a bare handle
 * becomes the record's title. Only handles that name a catalog entry are touched.
 */
export function auditProse(
	value: unknown,
	maxLength: number,
	catalog: ProjectAuditEvidenceRef[]
): string | null {
	return compactAuditText(
		scrubHandleTokens(
			asString(value),
			AUDIT_EVIDENCE_HANDLE_PREFIX,
			(handle) => auditCatalogEntry(handle, catalog)?.label
		),
		maxLength
	);
}

export function sanitizeAuditEvidenceRefs(
	value: unknown,
	catalog: ProjectAuditEvidenceRef[]
): ProjectAuditEvidenceRef[] {
	const byId = new Map<string, ProjectAuditEvidenceRef>();
	const byLabel = new Map<string, ProjectAuditEvidenceRef>();
	for (const ref of catalog) {
		if (ref.entity_id) byId.set(`${ref.entity_type}:${ref.entity_id}`, ref);
		byLabel.set(`${ref.entity_type}:${ref.label.toLowerCase()}`, ref);
	}

	const refs: ProjectAuditEvidenceRef[] = [];
	const seen = new Set<string>();
	for (const raw of asUnknownArray(value)) {
		// Catalog handles (the current prompt) cost a few tokens where a repeated
		// {entity_type, entity_id, label} object cost ~40; that output is what timed out.
		if (typeof raw === 'number' || typeof raw === 'string') {
			const cited = auditCatalogEntry(raw, catalog);
			if (!cited) continue;
			const key = auditEvidenceKey(cited);
			if (seen.has(key)) continue;
			seen.add(key);
			refs.push(cited);
			continue;
		}
		const record = asRecord(raw) as RawAuditEvidenceRef | null;
		if (!record) continue;
		const entityType = asString(record.entity_type);
		if (!entityType) continue;
		const entityId = asString(record.entity_id);
		const label = asString(record.label) ?? asString(record.title);
		const match =
			(entityId ? byId.get(`${entityType}:${entityId}`) : null) ??
			(label ? byLabel.get(`${entityType}:${label.toLowerCase()}`) : null);
		if (!match) continue;
		const key = auditEvidenceKey(match);
		if (seen.has(key)) continue;
		seen.add(key);
		refs.push({
			...match,
			...(asString(record.reason) ? { reason: asString(record.reason) as string } : {}),
			...(asString(record.excerpt) ? { excerpt: asString(record.excerpt) as string } : {})
		});
	}
	return refs.slice(0, 6);
}

/** The records the model was shown that a recommendation may point at, by id. */
function auditTargetRecords(
	catalog: ProjectAuditEvidenceRef[]
): Map<string, ProjectAuditEvidenceRef> {
	const targets = new Map<string, ProjectAuditEvidenceRef>();
	for (const ref of catalog.slice(0, AUDIT_EVIDENCE_CATALOG_MAX)) {
		if (!ref.entity_id || !AUDIT_TARGET_ENTITY_TYPES.has(ref.entity_type)) continue;
		if (!targets.has(ref.entity_id)) targets.set(ref.entity_id, ref);
	}
	return targets;
}

/**
 * The id of the catalog document a model named, by its id or its catalog handle. Null when it
 * names nothing the model was shown, or a record that is not a document.
 */
export function auditCatalogDocumentId(
	value: unknown,
	catalog: ProjectAuditEvidenceRef[]
): string | null {
	const named = asString(value);
	if (!named) return null;
	const targets = auditTargetRecords(catalog);
	const record =
		targets.get(named) ?? targets.get(auditCatalogEntry(named, catalog)?.entity_id ?? '');
	return record?.entity_type === 'document' && record.entity_id ? record.entity_id : null;
}

/**
 * Keep only recommendations that point at one real record: the target the model named (by
 * id, or by its catalog handle), or failing that, for advice only, the only record it cites.
 * Each kept recommendation carries that record as `target_entity_*` and among its evidence,
 * so the light review can close it when the record is archived or deleted.
 */
export function withAuditRecommendationTargets(
	recommendations: ProjectAuditRecommendation[],
	catalog: ProjectAuditEvidenceRef[]
): ProjectAuditRecommendation[] {
	const targets = auditTargetRecords(catalog);
	const targeted: ProjectAuditRecommendation[] = [];
	for (const recommendation of recommendations) {
		const namedId = asString(recommendation.target_entity_id);
		const named = namedId
			? (targets.get(namedId) ??
				targets.get(auditCatalogEntry(namedId, catalog)?.entity_id ?? ''))
			: undefined;
		const cited = new Map<string, ProjectAuditEvidenceRef>();
		for (const ref of recommendation.evidence_refs ?? []) {
			const record = ref.entity_id ? targets.get(ref.entity_id) : undefined;
			if (record?.entity_id) cited.set(record.entity_id, record);
		}
		// A change is made to the record the model named and nothing else: the only cited
		// record is often the one that replaced it, so it is never guessed as the target.
		const target =
			named ??
			(!recommendation.change && cited.size === 1 ? [...cited.values()][0] : undefined);
		if (!target?.entity_id) continue;
		const evidenceRefs = recommendation.evidence_refs ?? [];
		targeted.push({
			...recommendation,
			target_entity_type: target.entity_type,
			target_entity_id: target.entity_id,
			evidence_refs: evidenceRefs.some(
				(ref) =>
					ref.entity_type === target.entity_type && ref.entity_id === target.entity_id
			)
				? evidenceRefs
				: [target, ...evidenceRefs].slice(0, 6)
		});
	}
	return targeted;
}

function suggestionEvidenceType(
	type: ProjectAuditEvidenceRef['entity_type']
): ProjectSuggestionEvidenceRef['entity_type'] {
	if (
		type === 'project' ||
		type === 'goal' ||
		type === 'document' ||
		type === 'task' ||
		type === 'calendar_event' ||
		type === 'external'
	) {
		return type;
	}
	return 'unknown';
}

export function auditEvidenceToSuggestionEvidence(
	ref: ProjectAuditEvidenceRef
): ProjectSuggestionEvidenceRef {
	return {
		entity_type: suggestionEvidenceType(ref.entity_type),
		...(ref.entity_id ? { entity_id: ref.entity_id } : {}),
		title: ref.label,
		...(ref.reason ? { reason: ref.reason } : {}),
		...(ref.excerpt ? { excerpt: ref.excerpt } : {}),
		...(ref.updated_at ? { updated_at: ref.updated_at } : {})
	};
}
