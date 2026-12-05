// packages/agentic-chat-runtime/src/working-set/working-set.ts
//
// Carry a turn's context forward (tasker 151, moved here for real chat in tasker 153). A turn
// ends with a small working set:
//   carry:   the records and document sections the turn used. The next turn starts with their
//            text already loaded, so it doesn't read them again.
//   scanned: everything else it looked at, shown to the next turn as a short note.
// The working set holds pointers (ids, section anchors, the record version), never text. The
// next turn loads the text again, and only when the record hasn't changed. Ids are checked
// against the current records of the project each one names, so a forged id loads nothing.
//
// In real chat the set belongs to the chat, not to one project (v2, 2026-12-05): every item
// names its own project, so a chat that looks at two projects, an Everything chat, or a chat
// that moved to another project keeps what it was working from.
//
// Pure: no I/O. Callers run the reads.
import type { ContextFinderEntity } from '../context-finder/packets';

export type WorkingSetKind = 'document' | 'task' | 'goal' | 'plan' | 'milestone' | 'risk';

function clip(text: string, max: number): string {
	const clean = text.replace(/\s+/g, ' ').trim();
	return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

/** Carried text per project, per turn. Over this, the oldest items become a note. */
export const CARRY_MAX_CHARS = 10_000;
/** Turns an item may go unused before it drops from carried text to the note. */
export const CARRY_IDLE_TURNS = 2;
/** A document read whole carries only when it is this short; longer ones carry by section. */
export const CARRY_WHOLE_DOC_MAX_CHARS = 4_000;
/** Scanned items listed by name; the rest are a count. */
export const SCANNED_SHOWN = 12;
/** Size guess for a record that was kept but not read this turn. */
const RECORD_GUESS_CHARS = 1_200;

export type CarryItem = {
	id: string;
	kind: WorkingSetKind;
	title: string;
	/** Document sections, as `read_document_section` anchors. Empty = the whole record or short doc. */
	anchors: string[];
	headings: string[];
	/** The record's version (updated_at) when its text was last loaded. */
	version: string | null;
	/** Size of the carried text. */
	chars: number;
	/** Turns since a decision or keep line last used it; 0 = used this turn. */
	idle: number;
};

export type ScannedItem = { id: string; kind: WorkingSetKind; title: string };

export type WorkingSet = { carry: CarryItem[]; scanned: ScannedItem[]; scannedCount: number };

export const EMPTY_WORKING_SET: WorkingSet = Object.freeze({
	carry: [],
	scanned: [],
	scannedCount: 0
}) as WorkingSet;

/** One read the thread made this turn. */
export type ReadTrace = Omit<CarryItem, 'idle'> & {
	/** A document read without naming sections. */
	whole: boolean;
	/** The document's full length when known. */
	docChars: number | null;
};

export type KeepLine = { items: { ref: string; sections: string[] }[] };

// ---------------------------------------------------------------------------
// Start of a turn: what to load
// ---------------------------------------------------------------------------

export type RehydratePlan<T extends CarryItem = CarryItem> = {
	/** Unchanged since last turn: load their text now. */
	load: { item: T; entity: ContextFinderEntity }[];
	/** Edited since last turn: not loaded; the thread rereads if it needs them. */
	changed: { item: T; entity: ContextFinderEntity }[];
	/** Kept but past the budget: listed as a note. */
	over: { item: T; entity: ContextFinderEntity }[];
	/** Archived, deleted, or not in this project (or a forged id): dropped. */
	gone: T[];
};

export function planRehydrate<T extends CarryItem>(
	carry: readonly T[],
	byId: ReadonlyMap<string, ContextFinderEntity>
): RehydratePlan<T> {
	const plan: RehydratePlan<T> = { load: [], changed: [], over: [], gone: [] };
	let budget = CARRY_MAX_CHARS;
	for (const item of [...carry].sort((a, b) => a.idle - b.idle)) {
		const entity = byId.get(item.id);
		if (!entity || entity.kind !== item.kind) {
			plan.gone.push(item);
			continue;
		}
		if (item.version !== null && entity.version !== item.version) {
			plan.changed.push({ item, entity });
			continue;
		}
		if (item.chars > budget) {
			plan.over.push({ item, entity });
			continue;
		}
		budget -= item.chars;
		plan.load.push({ item, entity });
	}
	return plan;
}

const KIND_WORD: Record<WorkingSetKind, string> = {
	document: 'doc',
	task: 'task',
	goal: 'goal',
	plan: 'plan',
	milestone: 'milestone',
	risk: 'risk'
};

export function carryLabel(item: Pick<CarryItem, 'kind' | 'title' | 'headings'>): string {
	const title = clip(item.title, 50);
	if (item.headings.length)
		return `${title} › ${item.headings.map((h) => clip(h, 30)).join(', ')}`;
	return item.kind === 'document' ? title : `${KIND_WORD[item.kind]} ${title}`;
}

/** The project a carried record sits in, when that is not the chat's own project. */
export type CarriedFrom = { id: string; name: string };

const fromName = (from: CarriedFrom) => clip(from.name, 40) || 'another project';
/** On a loaded record's line: the name and the id a tool call would need. */
const fromLine = (from?: CarriedFrom | null) =>
	from ? ` · from project "${fromName(from)}" (project_id ${from.id})` : '';
/** In the one-line notes: the name only. */
const fromNote = (from?: CarriedFrom | null) => (from ? ` (from "${fromName(from)}")` : '');

/**
 * The "Carried from last turn" block at the top of the thread prompt. `from` is set only on
 * records outside the chat's own project; without it every line reads as it always has.
 */
export function carriedBlock(input: {
	loaded: { item: CarryItem; ref: string; text: string; from?: CarriedFrom | null }[];
	changed: { item: CarryItem; ref: string; from?: CarriedFrom | null }[];
	over: { item: CarryItem; ref: string; from?: CarriedFrom | null }[];
	scanned: { ref: string; title: string; from?: CarriedFrom | null }[];
	scannedCount: number;
}): string {
	if (
		!input.loaded.length &&
		!input.changed.length &&
		!input.over.length &&
		!input.scanned.length
	)
		return '';
	const lines: string[] = [];
	if (input.loaded.length) {
		lines.push(
			"Carried from last turn (already loaded below; don't read these sections again):"
		);
		for (const { item, ref, text, from } of input.loaded) {
			lines.push(`--- ↺ ${ref} · ${carryLabel(item)}${fromLine(from)}`, text.trim());
		}
		lines.push('--- end of carried text');
	}
	if (input.changed.length) {
		lines.push(
			`Changed since last turn (read again if a piece needs it): ${input.changed
				.map(({ item, ref, from }) => `${ref} ${carryLabel(item)}${fromNote(from)}`)
				.join(' · ')}`
		);
	}
	const seen = [
		...input.over.map(({ item, ref, from }) => `${ref} ${carryLabel(item)}${fromNote(from)}`),
		...input.scanned.map(({ ref, title, from }) => `${ref} ${clip(title, 50)}${fromNote(from)}`)
	];
	if (seen.length) {
		const hidden = Math.max(0, input.scannedCount - input.scanned.length);
		lines.push(
			`Looked at before, not loaded (read one if you need it): ${seen.join(' · ')}${hidden ? ` (+${hidden} more)` : ''}`
		);
	}
	return lines.join('\n');
}

// ---------------------------------------------------------------------------
// End of a turn: what to carry
// ---------------------------------------------------------------------------

/** Long documents read whole are too big to carry; the keep line narrows them to sections. */
function carryable(item: Pick<CarryItem, 'kind' | 'anchors' | 'chars'>): boolean {
	return (
		item.kind !== 'document' ||
		item.anchors.length > 0 ||
		item.chars <= CARRY_WHOLE_DOC_MAX_CHARS
	);
}

/** A keep-line item, resolved against this turn's index. */
export type KeptItem = Omit<CarryItem, 'idle' | 'chars'> & { chars: number | null };

export function keptItem(
	entity: ContextFinderEntity,
	resolved: { anchors: string[]; headings: string[] } | null,
	readChars: number | null
): KeptItem {
	let chars = readChars;
	if (resolved?.anchors.length) {
		chars = entity.sections
			.filter((section) => section.anchor && resolved.anchors.includes(section.anchor))
			.reduce((total, section) => total + Math.max(0, section.end - section.start), 0);
	}
	if (!chars) {
		const known = (entity as { textChars?: number | null }).textChars;
		chars =
			entity.kind === 'document'
				? (known ?? (entity.fullText.length || null))
				: entity.fullText.length || RECORD_GUESS_CHARS;
	}
	return {
		id: entity.id,
		kind: entity.kind as WorkingSetKind,
		title: entity.title,
		anchors: resolved?.anchors ?? [],
		headings: resolved?.headings ?? [],
		version: entity.version ?? null,
		chars
	};
}

export function buildWorkingSet(input: {
	/** Last turn's carry that was still valid this turn (loaded, changed or over budget). */
	carriedIn: readonly CarryItem[];
	/** Reads this turn actually ran. */
	reads: readonly ReadTrace[];
	/** Ids the turn's decision lines cite. */
	used: ReadonlySet<string>;
	/** The keep line, resolved; null when the thread didn't write one. */
	keep: readonly KeptItem[] | null;
	/** Records the search picked this turn. */
	related: readonly ScannedItem[];
	previousScanned: readonly ScannedItem[];
}): WorkingSet {
	const next = new Map<string, CarryItem>();
	const put = (item: CarryItem) => {
		if (!carryable(item)) return;
		const existing = next.get(item.id);
		if (!existing) {
			next.set(item.id, { ...item });
			return;
		}
		// Same record twice: union the sections, keep the freshest version.
		if (!existing.anchors.length || !item.anchors.length) {
			next.set(item.id, {
				...existing,
				anchors: [],
				headings: [],
				chars: Math.max(existing.chars, item.chars),
				idle: Math.min(existing.idle, item.idle)
			});
			return;
		}
		const anchors = [...existing.anchors];
		const headings = [...existing.headings];
		item.anchors.forEach((anchor, index) => {
			if (anchors.includes(anchor)) return;
			anchors.push(anchor);
			headings.push(item.headings[index] ?? anchor);
		});
		const added = anchors.length - existing.anchors.length;
		const chars =
			existing.chars + Math.round((item.chars * added) / Math.max(1, item.anchors.length));
		// Too much together: keep what was put first (this turn's reads) rather than lose both.
		if (chars > CARRY_MAX_CHARS) return;
		next.set(item.id, {
			...existing,
			anchors,
			headings,
			chars,
			idle: Math.min(existing.idle, item.idle)
		});
	};

	if (input.keep) {
		const readChars = new Map(input.reads.map((read) => [read.id, read.chars]));
		for (const kept of input.keep) {
			put({
				...kept,
				chars: kept.chars ?? readChars.get(kept.id) ?? RECORD_GUESS_CHARS,
				idle: 0
			});
		}
	} else {
		for (const read of input.reads) {
			if (!input.used.has(read.id)) continue;
			const chars =
				read.whole && read.kind === 'document' ? (read.docChars ?? read.chars) : read.chars;
			put({
				id: read.id,
				kind: read.kind,
				title: read.title,
				anchors: read.anchors,
				headings: read.headings,
				version: read.version,
				chars,
				idle: 0
			});
		}
		for (const item of input.carriedIn) if (input.used.has(item.id)) put({ ...item, idle: 0 });
	}
	// Carried items nobody used this turn fade: still loaded next turn, then a note.
	for (const item of input.carriedIn) {
		if (next.has(item.id)) continue;
		const idle = item.idle + 1;
		if (idle < CARRY_IDLE_TURNS) put({ ...item, idle });
	}

	const carry: CarryItem[] = [];
	const overflow: ScannedItem[] = [];
	let budget = CARRY_MAX_CHARS;
	for (const item of [...next.values()].sort((a, b) => a.idle - b.idle)) {
		if (item.chars > budget) {
			overflow.push(item);
			continue;
		}
		budget -= item.chars;
		carry.push(item);
	}

	const carried = new Set(carry.map((item) => item.id));
	const scanned: ScannedItem[] = [];
	const seen = new Set<string>();
	for (const item of [
		...overflow,
		...input.reads,
		...input.carriedIn,
		...input.related,
		...input.previousScanned
	]) {
		if (carried.has(item.id) || seen.has(item.id)) continue;
		seen.add(item.id);
		scanned.push({ id: item.id, kind: item.kind, title: item.title });
	}
	return { carry, scanned: scanned.slice(0, SCANNED_SHOWN), scannedCount: scanned.length };
}

/** One line for the planner: what this project's thread is working on. */
export function workingOnLine(set: Pick<WorkingSet, 'carry' | 'scannedCount'>): string {
	if (!set.carry.length) return '';
	return `working on: ${set.carry.map((item) => carryLabel(item)).join('; ')}`;
}

// ---------------------------------------------------------------------------
// Real chat (tasker 153, phase B): the working set from a finished turn's tool calls
// ---------------------------------------------------------------------------

/**
 * The older stored shape: one project for the whole set. Still read (a chat's last turn may
 * have been written before v2), no longer written by real chat.
 */
export type TurnWorkingSetV1 = {
	version: 1;
	project_id: string;
	carry: CarryItem[];
	scanned: ScannedItem[];
	scanned_count: number;
};

/** A carried item and the project it sits in. */
export type TurnCarryItem = CarryItem & { project_id: string };
export type TurnScannedItem = ScannedItem & { project_id: string };

/**
 * Stored on the turn's `last_turn_context` as `working_set`: pointers only. The set belongs to
 * the chat; each item names its own project.
 */
export type TurnWorkingSetV2 = {
	version: 2;
	carry: TurnCarryItem[];
	scanned: TurnScannedItem[];
	scanned_count: number;
};

/** One finished tool call, as the worker's finalizer holds it. */
export type WorkingSetToolExecution = {
	toolName: string;
	arguments: unknown;
	result: unknown;
	success: boolean;
};

const RECORD_KINDS: readonly WorkingSetKind[] = ['task', 'goal', 'plan', 'milestone', 'risk'];
const MAX_TURN_CARRY_ITEMS = 12;

const asRecord = (value: unknown): Record<string, unknown> | null =>
	value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;

const text = (value: unknown): string | null =>
	typeof value === 'string' && value.trim() ? value.trim() : null;

function parseArgs(value: unknown): Record<string, unknown> {
	if (typeof value === 'string') {
		try {
			return asRecord(JSON.parse(value)) ?? {};
		} catch {
			return {};
		}
	}
	return asRecord(value) ?? {};
}

/** The tool's own payload: executions wrap it as `{ result }` on some paths. */
function payloadOf(result: unknown): Record<string, unknown> | null {
	const outer = asRecord(result);
	if (!outer) return null;
	return asRecord(outer.result) && !('document_id' in outer) ? asRecord(outer.result) : outer;
}

/** The record a detail read or a write returned: `{ task: {...} }`, `{ document: {...} }`. */
function recordIn(
	payload: Record<string, unknown>
): { kind: WorkingSetKind; row: Record<string, unknown> } | null {
	for (const kind of ['document', ...RECORD_KINDS] as WorkingSetKind[]) {
		const row = asRecord(payload[kind]);
		if (row && text(row.id)) return { kind, row };
	}
	return null;
}

/** One read of a finished turn and the project its record sits in. */
type TurnRead = ReadTrace & { project_id: string };

/**
 * What a finished turn used, read off its tool calls:
 *   - document sections it read (`read_document_section` anchors);
 *   - records it opened in detail, and short documents read whole;
 *   - records it created or changed.
 * Search and list results don't count: the model didn't choose to open them.
 *
 * A record's project is the one its own result row names. A row that names none belongs to
 * `homeProjectId` (the chat's own project) when the chat has one, and is left out otherwise: a
 * project is never guessed. A section read always says which project its document is in.
 */
function collectTurnReads(
	executions: readonly WorkingSetToolExecution[],
	homeProjectId: string | null
): TurnRead[] {
	const reads: TurnRead[] = [];
	for (const execution of executions) {
		if (!execution.success) continue;
		const payload = payloadOf(execution.result);
		if (!payload) continue;
		const args = parseArgs(execution.arguments);

		if (execution.toolName === 'read_document_section') {
			const id = text(payload.document_id) ?? text(args.document_id);
			const projectId = text(payload.project_id);
			if (!id || !projectId || payload.found === false) continue;
			// The tool answers in three shapes (`readDocumentSection` in tools/ontology-reads.ts):
			// several sections as `sections[]`, one section as top-level `anchor`/`heading`
			// (also when the other requested anchors sat inside it), or the body with neither.
			const totalChars =
				typeof payload.total_chars === 'number'
					? payload.total_chars
					: typeof payload.content === 'string'
						? payload.content.length
						: 0;
			const single = text(payload.anchor);
			const sections = Array.isArray(payload.sections)
				? payload.sections.flatMap((entry) => {
						const section = asRecord(entry);
						const anchor = section && text(section.anchor);
						return section && anchor
							? [
									{
										anchor,
										heading: text(section.heading) ?? anchor,
										chars: typeof section.chars === 'number' ? section.chars : 0
									}
								]
							: [];
					})
				: single
					? [
							{
								anchor: single,
								heading: text(payload.heading) ?? single,
								chars: totalChars
							}
						]
					: [];
			const bodyChars = totalChars;
			reads.push({
				id,
				kind: 'document',
				title: text(payload.title) ?? 'Document',
				anchors: sections.map((section) => section.anchor),
				headings: sections.map((section) => section.heading),
				version: null,
				chars: sections.length
					? sections.reduce((total, section) => total + section.chars, 0)
					: bodyChars,
				whole: sections.length === 0,
				docChars: sections.length ? null : bodyChars,
				project_id: projectId
			});
			continue;
		}

		const found = recordIn(payload);
		if (!found) continue;
		const projectId = text(found.row.project_id) ?? homeProjectId;
		if (!projectId) continue;
		const id = text(found.row.id)!;
		const isDetail = /^get_onto_[a-z]+_details$/.test(execution.toolName);
		const isWrite = /^(create|update)_onto_[a-z]+$/.test(execution.toolName);
		if (!isDetail && !isWrite) continue;
		// A written document's text changed under it; the next turn reads it fresh.
		if (isWrite && found.kind === 'document') continue;
		const content = typeof found.row.content === 'string' ? found.row.content : '';
		const description = typeof found.row.description === 'string' ? found.row.description : '';
		reads.push({
			id,
			kind: found.kind,
			title: text(found.row.title) ?? text(found.row.name) ?? found.kind,
			anchors: [],
			headings: [],
			// Carried text always reloads from the current index, so it is never stale; the
			// version only marks "changed since", which real chat doesn't need yet.
			version: null,
			chars:
				found.kind === 'document'
					? content.length
					: Math.max(200, Math.min(RECORD_GUESS_CHARS, description.length + 200)),
			whole: found.kind === 'document',
			docChars: found.kind === 'document' ? content.length : null,
			project_id: projectId
		});
	}
	return reads;
}

/**
 * The one-project set of a finished project-chat turn (the shape before v2): only records in
 * the chat's own project are kept. Null when the turn used nothing. Real chat now writes
 * `buildTurnWorkingSet`; this stays for callers and stored sets that predate it.
 */
export function buildTurnWorkingSetV1(input: {
	projectId: string;
	executions: readonly WorkingSetToolExecution[];
	/** Last turn's carry, for fading items this turn didn't touch. */
	carriedIn?: readonly CarryItem[];
	previousScanned?: readonly ScannedItem[];
}): TurnWorkingSetV1 | null {
	const reads = collectTurnReads(input.executions, input.projectId).filter(
		(read) => read.project_id === input.projectId
	);
	const set = buildWorkingSet({
		carriedIn: input.carriedIn ?? [],
		reads,
		used: new Set(reads.map((read) => read.id)),
		keep: null,
		related: [],
		previousScanned: input.previousScanned ?? []
	});
	if (!set.carry.length && !set.scanned.length) return null;
	return {
		version: 1,
		project_id: input.projectId,
		carry: set.carry.slice(0, MAX_TURN_CARRY_ITEMS),
		scanned: set.scanned,
		scanned_count: set.scannedCount
	};
}

/**
 * What a finished chat turn used, as the working set the next turn in the same chat starts
 * with. Same rule as ever (used this turn or last comes back in full, older ones become the
 * one-line note), for records of any project the turn opened. Null when there is nothing.
 */
export function buildTurnWorkingSet(input: {
	/** The chat's own project, when it has one: the home of a result row that names none. */
	projectId: string | null;
	executions: readonly WorkingSetToolExecution[];
	/** Last turn's carry, for fading items this turn didn't touch. */
	carriedIn?: readonly TurnCarryItem[];
	previousScanned?: readonly TurnScannedItem[];
}): TurnWorkingSetV2 | null {
	const reads = collectTurnReads(input.executions, input.projectId);
	const carriedIn = input.carriedIn ?? [];
	const previousScanned = input.previousScanned ?? [];
	// Where each record sits. This turn's own read is the newest word on it.
	const projectOf = new Map<string, string>();
	for (const item of [...previousScanned, ...carriedIn, ...reads])
		projectOf.set(item.id, item.project_id);
	const set = buildWorkingSet({
		carriedIn,
		reads,
		used: new Set(reads.map((read) => read.id)),
		keep: null,
		related: [],
		previousScanned
	});
	if (!set.carry.length && !set.scanned.length) return null;
	const inProject = <T extends { id: string }>(items: readonly T[]) =>
		items.flatMap((item) => {
			const projectId = projectOf.get(item.id);
			return projectId ? [{ ...item, project_id: projectId }] : [];
		});
	return {
		version: 2,
		carry: inProject(set.carry.slice(0, MAX_TURN_CARRY_ITEMS)),
		scanned: inProject(set.scanned),
		scanned_count: set.scannedCount
	};
}

const STORED_KINDS = new Set<string>(['document', ...RECORD_KINDS]);

/** The items of a stored set, checked one by one. `projectOf` null drops the item. */
function readStoredItems(
	raw: Record<string, unknown>,
	projectOf: (item: Record<string, unknown>) => string | null
): { carry: TurnCarryItem[]; scanned: TurnScannedItem[]; scannedCount: number } {
	const strings = (list: unknown) =>
		Array.isArray(list)
			? list.filter((entry): entry is string => typeof entry === 'string')
			: [];
	const carry: TurnCarryItem[] = (Array.isArray(raw.carry) ? raw.carry : []).flatMap((entry) => {
		const item = asRecord(entry);
		if (!item || !text(item.id) || !STORED_KINDS.has(String(item.kind))) return [];
		const projectId = projectOf(item);
		if (!projectId) return [];
		return [
			{
				id: text(item.id)!,
				kind: item.kind as WorkingSetKind,
				title: text(item.title) ?? '',
				anchors: strings(item.anchors).slice(0, 8),
				headings: strings(item.headings).slice(0, 8),
				version: text(item.version),
				chars:
					typeof item.chars === 'number' && item.chars >= 0
						? item.chars
						: RECORD_GUESS_CHARS,
				idle: typeof item.idle === 'number' && item.idle >= 0 ? item.idle : 0,
				project_id: projectId
			}
		];
	});
	const scanned: TurnScannedItem[] = (Array.isArray(raw.scanned) ? raw.scanned : []).flatMap(
		(entry) => {
			const item = asRecord(entry);
			const projectId =
				item && text(item.id) && STORED_KINDS.has(String(item.kind))
					? projectOf(item)
					: null;
			return item && projectId
				? [
						{
							id: text(item.id)!,
							kind: item.kind as WorkingSetKind,
							title: text(item.title) ?? '',
							project_id: projectId
						}
					]
				: [];
		}
	);
	return {
		carry: carry.slice(0, MAX_TURN_CARRY_ITEMS),
		scanned: scanned.slice(0, SCANNED_SHOWN),
		scannedCount: typeof raw.scanned_count === 'number' ? raw.scanned_count : scanned.length
	};
}

/** A stored v1 working set, checked; null for anything malformed or for another project. */
export function readTurnWorkingSetV1(value: unknown, projectId: string): TurnWorkingSetV1 | null {
	const raw = asRecord(value);
	if (!raw || raw.version !== 1 || raw.project_id !== projectId) return null;
	const items = readStoredItems(raw, () => projectId);
	return {
		version: 1,
		project_id: projectId,
		carry: items.carry.map(({ project_id: _project, ...item }) => item),
		scanned: items.scanned.map(({ project_id: _project, ...item }) => item),
		scanned_count: items.scannedCount
	};
}

/**
 * A stored working set of either shape, checked, as v2. A v1 set gives its one project to
 * every item. Null for anything malformed; an item that names no project is dropped, and a
 * record listed twice counts once. Nothing here is trusted beyond its shape: the caller checks
 * that the user can read each project and reloads every record from the database.
 */
export function readTurnWorkingSet(value: unknown): TurnWorkingSetV2 | null {
	const raw = asRecord(value);
	if (!raw) return null;
	let projectOf: (item: Record<string, unknown>) => string | null;
	if (raw.version === 1) {
		const projectId = text(raw.project_id);
		if (!projectId) return null;
		projectOf = () => projectId;
	} else if (raw.version === 2) {
		projectOf = (item) => text(item.project_id);
	} else return null;
	const items = readStoredItems(raw, projectOf);
	const once = <T extends { id: string }>(list: readonly T[], taken = new Set<string>()) =>
		list.filter((item) => !taken.has(item.id) && taken.add(item.id));
	const carry = once(items.carry);
	const carried = new Set(carry.map((item) => item.id));
	return {
		version: 2,
		carry,
		scanned: once(items.scanned.filter((item) => !carried.has(item.id))),
		scanned_count: items.scannedCount
	};
}

// ---------------------------------------------------------------------------
// Real chat: the next turn reloads what the last one used
// ---------------------------------------------------------------------------

/** Current records by project id, for a set whose items sit in several projects. */
export type TurnCarryEntities = ReadonlyMap<string, readonly ContextFinderEntity[]>;

/** Each item's current record, looked up inside the project the item names and nowhere else. */
function entityLookup(
	entities: TurnCarryEntities
): (item: { id: string; project_id: string }) => ContextFinderEntity | undefined {
	const byProject = new Map<string, Map<string, ContextFinderEntity>>();
	for (const [projectId, list] of entities)
		byProject.set(projectId, new Map(list.map((entity) => [entity.id, entity])));
	return (item) => byProject.get(item.project_id)?.get(item.id);
}

function planCarry<T extends CarryItem>(
	carry: readonly T[],
	byId: ReadonlyMap<string, ContextFinderEntity>
): { plan: RehydratePlan<T>; textIds: string[] } {
	const plan = planRehydrate(carry, byId);
	const trust = (entry: { item: T; entity: ContextFinderEntity }) => {
		const anchors = entry.item.anchors.filter((anchor) =>
			entry.entity.sections.some((section) => section.anchor === anchor)
		);
		return {
			entity: entry.entity,
			item: {
				...entry.item,
				title: entry.entity.title,
				anchors,
				headings: anchors.map(
					(anchor) =>
						entry.entity.sections.find((section) => section.anchor === anchor)
							?.heading ?? anchor
				)
			}
		};
	};
	// A carried section that no longer exists drops the item; it never widens to the whole doc.
	const lost = (entry: { item: T }) =>
		entry.item.kind === 'document' &&
		entry.item.anchors.length > 0 &&
		!byId
			.get(entry.item.id)
			?.sections.some(
				(section) => section.anchor && entry.item.anchors.includes(section.anchor)
			);
	for (const key of ['load', 'changed', 'over'] as const) {
		plan.gone.push(...plan[key].filter(lost).map((entry) => entry.item));
		plan[key] = plan[key].filter((entry) => !lost(entry)).map(trust);
	}
	return {
		plan,
		textIds: plan.load
			.filter(({ entity }) => entity.kind === 'document' && !entity.textLoaded)
			.map(({ entity }) => entity.id)
	};
}

/**
 * Step 1, before any text loads: which carried items still exist in this project (titles and
 * section anchors taken from the current index, never from the stored set), and which documents
 * need their text read.
 */
export function planTurnCarry(input: {
	set: TurnWorkingSetV1;
	entities: readonly ContextFinderEntity[];
}): { plan: RehydratePlan; textIds: string[] } {
	return planCarry(input.set.carry, new Map(input.entities.map((entity) => [entity.id, entity])));
}

/**
 * Step 1 for a chat's set (v2): the same plan, one budget for the whole chat. Each item is
 * matched only against the current records of the project it names, so an id that sits
 * somewhere else (moved, forged, or in a project that was not loaded) is gone.
 */
export function planChatCarry(input: { set: TurnWorkingSetV2; entities: TurnCarryEntities }): {
	plan: RehydratePlan<TurnCarryItem>;
	textIds: string[];
} {
	const find = entityLookup(input.entities);
	const byId = new Map<string, ContextFinderEntity>();
	for (const item of input.set.carry) {
		const entity = find(item);
		if (entity) byId.set(item.id, entity);
	}
	return planCarry(input.set.carry, byId);
}

/** The carried text of one item: its sections, a short document whole, or the record. */
export function carriedText(item: CarryItem, entity: ContextFinderEntity): string {
	if (entity.kind !== 'document') return entity.fullText.trim();
	if (!entity.textLoaded) return '';
	if (!item.anchors.length) return entity.fullText.trim();
	const picked = entity.sections.filter(
		(section) => section.anchor && item.anchors.includes(section.anchor)
	);
	// A section includes its subsections: skip one that sits inside another picked section.
	return picked
		.filter(
			(section) =>
				!picked.some(
					(other) =>
						other !== section &&
						other.start <= section.start &&
						section.end <= other.end &&
						(other.start < section.start || section.end < other.end)
				)
		)
		.map((section) => entity.fullText.slice(section.start, section.end).trim())
		.filter(Boolean)
		.join('\n\n');
}

function renderCarry<T extends CarryItem, S extends ScannedItem>(input: {
	plan: RehydratePlan<T>;
	scanned: readonly S[];
	scannedCount: number;
	/** The item's current record, with document text when it loaded. */
	entityOf: (item: T | S) => ContextFinderEntity | undefined;
	/** The item's project, for records outside the chat's own; null inside it. */
	fromOf: (item: T | S) => CarriedFrom | null;
}): {
	block: string;
	loaded: T[];
	carry: T[];
	scanned: S[];
	notes: { changed: number; notLoaded: number };
} {
	const loaded: { item: T; text: string }[] = [];
	const over = [...input.plan.over];
	let room = CARRY_MAX_CHARS;
	for (const { item, entity: planned } of input.plan.load) {
		const entity = input.entityOf(item) ?? planned;
		const body = carriedText(item, entity);
		// No text (the document read failed): keep the item as a pointer the agent can read,
		// so it stays in the set instead of vanishing for good.
		if (!body || body.length > room) {
			over.push({ item, entity });
			continue;
		}
		room -= body.length;
		loaded.push({ item: { ...item, chars: body.length }, text: body });
	}
	const ref = (item: { kind: string; id: string }) => `${item.kind} ${item.id}`;
	const scanned = input.scanned.flatMap((entry) => {
		const entity = input.entityOf(entry);
		return entity?.kind === entry.kind ? [{ entry, entity }] : [];
	});
	const block = carriedBlock({
		loaded: loaded.map(({ item, text: body }) => ({
			item,
			ref: ref(item),
			text: body,
			from: input.fromOf(item)
		})),
		changed: input.plan.changed.map(({ item }) => ({
			item,
			ref: ref(item),
			from: input.fromOf(item)
		})),
		over: over.map(({ item }) => ({ item, ref: ref(item), from: input.fromOf(item) })),
		scanned: scanned.map(({ entry, entity }) => ({
			ref: ref(entity),
			title: entity.title,
			from: input.fromOf(entry)
		})),
		scannedCount: scanned.length + Math.max(0, input.scannedCount - input.scanned.length)
	});
	return {
		block,
		loaded: loaded.map(({ item }) => item),
		carry: [
			...loaded.map(({ item }) => item),
			...over.map(({ item }) => item),
			...input.plan.changed.map(({ item }) => item)
		],
		// Titles come from the current record, never from the stored set.
		scanned: scanned.map(({ entry, entity }) => ({ ...entry, title: entity.title })),
		notes: { changed: input.plan.changed.length, notLoaded: over.length + scanned.length }
	};
}

/**
 * Step 2, once document text is in: the "Carried from last turn" block for the prompt, the
 * items it loaded, and `carryIn` (everything still valid) for the end of the turn to fade.
 * Real chat cites records by id, so the block shows ids where the lab showed refs.
 */
export function renderTurnCarry(input: {
	set: TurnWorkingSetV1;
	plan: RehydratePlan;
	entities: readonly ContextFinderEntity[];
}): {
	block: string;
	loaded: CarryItem[];
	carryIn: TurnWorkingSetV1;
	/** Lines in the block that name records without loading them. */
	notes: { changed: number; notLoaded: number };
} {
	const byId = new Map(input.entities.map((entity) => [entity.id, entity]));
	const out = renderCarry({
		plan: input.plan,
		scanned: input.set.scanned,
		scannedCount: input.set.scanned_count,
		entityOf: (item) => byId.get(item.id),
		fromOf: () => null
	});
	return {
		block: out.block,
		loaded: out.loaded,
		notes: out.notes,
		carryIn: {
			version: 1,
			project_id: input.set.project_id,
			carry: out.carry,
			scanned: out.scanned.map((entry) => ({
				kind: entry.kind,
				id: entry.id,
				title: entry.title
			})),
			scanned_count: input.set.scanned_count
		}
	};
}

/**
 * Step 2 for a chat's set (v2). Records inside `projectId` (the chat's own project, null for
 * a chat without one) read exactly as before; a record from any other project says which
 * project it is from on its line, by the name in `projectNames`.
 */
export function renderChatCarry(input: {
	set: TurnWorkingSetV2;
	plan: RehydratePlan<TurnCarryItem>;
	entities: TurnCarryEntities;
	projectId: string | null;
	projectNames: ReadonlyMap<string, string>;
}): {
	block: string;
	loaded: TurnCarryItem[];
	carryIn: TurnWorkingSetV2;
	/** Lines in the block that name records without loading them. */
	notes: { changed: number; notLoaded: number };
} {
	const find = entityLookup(input.entities);
	const out = renderCarry<TurnCarryItem, TurnScannedItem>({
		plan: input.plan,
		scanned: input.set.scanned,
		scannedCount: input.set.scanned_count,
		entityOf: find,
		fromOf: (item) =>
			item.project_id === input.projectId
				? null
				: { id: item.project_id, name: input.projectNames.get(item.project_id) ?? '' }
	});
	return {
		block: out.block,
		loaded: out.loaded,
		notes: out.notes,
		carryIn: {
			version: 2,
			carry: out.carry,
			scanned: out.scanned.map((entry) => ({
				kind: entry.kind,
				id: entry.id,
				title: entry.title,
				project_id: entry.project_id
			})),
			scanned_count: input.set.scanned_count
		}
	};
}
