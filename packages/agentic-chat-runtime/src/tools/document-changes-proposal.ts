// packages/agentic-chat-runtime/src/tools/document-changes-proposal.ts
//
// propose_document_changes: chat proposes rewriting, creating or archiving several documents
// of one project, and the person approves on a card. This is how a job across many documents
// stays small: the chat model only names the documents and what each is checked against, and
// this tool drafts every document on its own (document-drafter.ts), a few at a time. The
// drafts go on the card. The chat model gets one line per document back, never the bodies.
//
// Nothing here writes. The click saves the drafts in the web app under the person's own
// session, each one only if its document is still the version it was drafted from.
//
// Sources may live in another project the person can read (a sub-project checking its
// sheets against the parent's research). Targets must all be in the one project named.
import {
	buildProposalCardEnvelopeV1,
	buildProposalCardNonCardResultV1,
	documentChangeRequestKey,
	documentChangesSummary,
	readDocumentChangeRequests,
	documentChangeBodyHash,
	DOCUMENT_CHANGES_CARD_LIMITS,
	DOCUMENT_CHANGES_DETAILS_FIELD,
	DOCUMENT_CHANGES_TOOL_NAME,
	type DocumentChangeDetailV1,
	type DocumentChangeDetailsV1,
	type DocumentChangeFailedRowV1,
	type DocumentChangeRequestV1,
	type DocumentChangeRowV1,
	type DocumentChangesProposalPayloadV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import { isTableTypeKey } from '@buildos/shared-agent-ops/tables';
import { documentBodyText } from '../loop/document-read-budget';
import { AgenticChatToolAccessDeniedError } from './access-port';
import {
	CHECK_DID_NOT_FINISH,
	checkAndRebuildDraft,
	DOCUMENT_CHANGES_MIN_CHECKERS,
	type CheckedDraftV1
} from './document-changes-check';
import {
	DocumentDraftError,
	type DocumentDraftInputV1,
	type DocumentDraftSourceV1,
	type DocumentDraftV1
} from './document-drafter';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import {
	cleanProposalNote,
	requireProposalContext,
	type ProposalToolResultV1
} from './proposal-reads';

export interface SharedProposeDocumentChangesArgs {
	project_id: string;
	goal: string;
	changes: unknown;
	note?: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KIND = 'document_changes' as const;
const LIMITS = DOCUMENT_CHANGES_CARD_LIMITS;
/** How many problems are spelled out to the model at once. */
const MAX_LISTED_PROBLEMS = 12;
/**
 * Documents in flight at once. Each one is a draft (often 10 to 30 seconds) and then its
 * check (two calls side by side, cut off at 30 seconds), so a slot is busy for up to a
 * minute. Eight slots start 16 documents inside the start budget below even then; the rest
 * of a 20 document job is listed as out of time when every draft runs that slow.
 */
const DRAFT_CONCURRENCY = 8;
/** One retry when a draft comes back unusable; a second failure is reported on the card. */
const DRAFT_ATTEMPTS = 2;
/**
 * No draft starts after this long. The host gives the whole tool three minutes and one draft
 * up to one; past this point a new draft could run the tool out of time, and then the person
 * would get no card at all instead of a card that says which documents were left out.
 */
export const DOCUMENT_CHANGES_DRAFT_START_BUDGET_MS = 90_000;
/**
 * One draft is cut off here whatever the host's own call does (a provider fallback or a
 * parse retry can stretch one call well past its nominal timeout). Start budget plus this
 * stays under the host's three minutes, so there is always a card.
 */
export const DOCUMENT_CHANGES_DRAFT_HARD_LIMIT_MS = 70_000;
/**
 * The line-by-line check of a finished draft runs in the draft's own slot. It does not start
 * after the first limit and is cut off after the second, so a check always ends by 155
 * seconds: 25 seconds inside the host's three minutes, for the reads before the clock starts
 * and the work after the last draft. A draft whose check did not run or did not finish goes
 * on the card marked as not checked.
 */
export const DOCUMENT_CHANGES_CHECK_START_BUDGET_MS = 125_000;
export const DOCUMENT_CHANGES_CHECK_HARD_LIMIT_MS = 30_000;
const NOTHING_PROVEN_REASON =
	'The research does not settle anything this draft wanted to take out, so the document stays as it is.';
const OUT_OF_TIME_REASON =
	'BuildOS ran out of time before drafting this one. Ask again for it and it will be drafted on its own card.';

const DOCUMENT_SELECT =
	'id, project_id, title, type_key, state_key, content, props, updated_at, archived_at';

type DocumentRow = {
	id: string;
	project_id: string;
	title: string | null;
	type_key: string | null;
	content: string | null;
	props: unknown;
	updated_at: string;
	archived_at: string | null;
	state_key?: string | null;
};

const blocked = (reasonCode: string, message: string) =>
	buildProposalCardNonCardResultV1({ kind: KIND, status: 'blocked', reasonCode, message });

function cleanGoal(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const goal = value.replace(/\s+/g, ' ').trim();
	return goal ? goal.slice(0, LIMITS.goal) : null;
}

/** Problems in the request itself, in plain words, so the model can fix them in the same turn. */
function requestProblems(requests: DocumentChangeRequestV1[], raw: unknown[]): string[] {
	const problems: string[] = [];
	const seen = new Set<string>();
	requests.forEach((request, index) => {
		const where = `Change ${request.position}`;
		const entry = raw[index];
		const record =
			entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
		if (!record || typeof record.action !== 'string') {
			problems.push(`${where} has no action. Use rewrite, create or archive.`);
			return;
		}
		if (!['rewrite', 'create', 'archive'].includes(record.action)) {
			problems.push(
				`${where} has action "${record.action}". Use rewrite, create or archive.`
			);
			return;
		}
		if (request.action === 'create') {
			if (!request.title) problems.push(`${where} creates a document but has no title.`);
			if (request.document_id)
				problems.push(
					`${where} creates a document, so it must not name a document_id. To change an existing document use rewrite.`
				);
		} else {
			if (!request.document_id) {
				problems.push(
					`${where} needs the document_id (a full UUID from a read) of the document to ${request.action}.`
				);
				return;
			}
			if (seen.has(request.document_id))
				problems.push(`${where} names a document another change already covers.`);
			seen.add(request.document_id);
		}
		if (request.action === 'archive' && (request.title || request.instruction))
			problems.push(
				`${where} archives a document, so it takes no title or instruction. To change its text, use rewrite.`
			);
		if (request.source_document_ids.length > LIMITS.sources_per_row)
			problems.push(
				`${where} lists more than ${LIMITS.sources_per_row} source documents. Name the few it is really checked against.`
			);
		const sources = Array.isArray(record.source_document_ids) ? record.source_document_ids : [];
		if (sources.length !== request.source_document_ids.length)
			problems.push(
				`${where} has a source_document_ids entry that is not a full document UUID, or lists one twice.`
			);
	});
	return problems;
}

function clip(body: string, max: number): { content: string; truncated: boolean } {
	return body.length > max
		? { content: body.slice(0, max), truncated: true }
		: { content: body, truncated: false };
}

async function inBatches<T, R>(
	items: readonly T[],
	size: number,
	run: (item: T) => Promise<R>
): Promise<R[]> {
	const results: R[] = new Array(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const index = next;
			next += 1;
			results[index] = await run(items[index]!);
		}
	};
	await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
	return results;
}

type TreeNode = { id?: unknown; children?: unknown; public_status?: unknown; is_public?: unknown };

/** The project's document tree, flattened: enough to see what an archive would disturb. */
function treeNodesById(structure: unknown): Map<string, TreeNode> {
	const found = new Map<string, TreeNode>();
	const walk = (nodes: unknown, depth: number) => {
		if (!Array.isArray(nodes) || depth > 12) return;
		for (const node of nodes as TreeNode[]) {
			if (!node || typeof node !== 'object') continue;
			if (typeof node.id === 'string') found.set(node.id.toLowerCase(), node);
			walk(node.children, depth + 1);
		}
	};
	walk((structure as { root?: unknown } | null)?.root, 0);
	return found;
}

/**
 * Why this card will not archive a document, or null. The card's Undo brings one document
 * back to its place; it does not rebuild a folder's contents, and it never takes a public
 * page offline, so both are left to the project page where the person sees what happens.
 */
function archiveBlocker(node: TreeNode | undefined): string | null {
	if (!node) return null;
	if (Array.isArray(node.children) && node.children.length > 0)
		return 'has documents inside it. Leave it out; the user can archive a folder from the project page.';
	const published =
		node.is_public === true ||
		(typeof node.public_status === 'string' && node.public_status !== 'not_public');
	if (published)
		return 'is published as a public page, which stays online when archived. Leave it out; the user can archive it from the project page.';
	return null;
}

const encoder = new TextEncoder();
const jsonBytes = (value: unknown): number => encoder.encode(JSON.stringify(value)).length;

function draftFailureReason(error: unknown): string {
	if (error instanceof DocumentDraftError) return error.message;
	return 'BuildOS could not draft this one. Ask again for it on its own.';
}

export async function proposeDocumentChanges(
	context: AgenticChatSharedReadContextV1,
	args: SharedProposeDocumentChangesArgs
): Promise<ProposalToolResultV1<DocumentChangesProposalPayloadV1>> {
	const proposal = requireProposalContext(context, DOCUMENT_CHANGES_TOOL_NAME);
	if (typeof args?.project_id !== 'string' || !UUID_PATTERN.test(args.project_id)) {
		throw new Error('project_id must be a project UUID.');
	}
	const projectId = args.project_id.toLowerCase();
	const goal = cleanGoal(args.goal);
	if (!goal)
		return blocked(
			'goal_required',
			'Say in goal what every document should end up as, in one or two sentences in the user’s terms.'
		);

	const raw = Array.isArray(args?.changes) ? (args.changes as unknown[]) : [];
	const requests = readDocumentChangeRequests(args);
	if (requests.length < LIMITS.min_rows) {
		return blocked(
			'too_few',
			`This card is for ${LIMITS.min_rows} or more documents. Change a single document with update_onto_document or create_onto_document.`
		);
	}
	if (requests.length > LIMITS.rows) {
		return blocked(
			'too_large',
			`One proposal covers up to ${LIMITS.rows} documents. Propose this in parts, one folder or group at a time.`
		);
	}
	const problems = requestProblems(requests, raw);

	const drafter = context.documentDrafter;
	if (!drafter) {
		return blocked(
			'drafting_unavailable',
			'Drafting several documents at once is not available here right now. Nothing changed. Edit them one at a time instead.'
		);
	}

	try {
		await context.access.assertProjectAccess(projectId, 'write');
	} catch (error) {
		if (!(error instanceof AgenticChatToolAccessDeniedError)) throw error;
		// Read-only members can still ask; say why there is no card instead of failing.
		await context.access.assertProjectAccess(projectId, 'read');
		return blocked(
			'edit_access_required',
			'Changing these documents needs edit access to this project, which this person does not have. Nothing changed.'
		);
	}

	const client = context.client as any;
	const { data: projectRow, error: projectError } = await client
		.from('onto_projects')
		.select('id, name, doc_structure')
		.eq('id', projectId)
		.maybeSingle();
	if (projectError) throw new Error(`Could not load the project: ${projectError.message}`);
	if (!projectRow) throw new AgenticChatToolAccessDeniedError();
	const treeNodes = treeNodesById((projectRow as { doc_structure?: unknown }).doc_structure);

	// Targets and the folders new documents go in: this project only.
	const targetIds = requests
		.filter((request) => request.action !== 'create')
		.map((request) => request.document_id)
		.filter((id): id is string => Boolean(id));
	const parentIds = requests
		.filter((request) => request.action === 'create')
		.map((request) => request.parent_id)
		.filter((id): id is string => Boolean(id));
	const ownIds = [...new Set([...targetIds, ...parentIds])];
	const own = new Map<string, DocumentRow>();
	if (ownIds.length > 0) {
		const { data, error } = await client
			.from('onto_documents')
			.select(DOCUMENT_SELECT)
			.eq('project_id', projectId)
			.in('id', ownIds)
			.is('deleted_at', null);
		if (error) throw new Error(`Could not load the documents: ${error.message}`);
		for (const row of (data ?? []) as DocumentRow[]) own.set(row.id, row);
	}

	// Sources: any project this person can read. Resolve each project before reading a body.
	const sourceIds = [...new Set(requests.flatMap((request) => request.source_document_ids))];
	const sources = new Map<string, DocumentRow & { project_name: string | null }>();
	const unreadable = new Set<string>();
	if (sourceIds.length > 0) {
		const { data: refs, error: refError } = await client
			.from('onto_documents')
			.select('id, project_id')
			.in('id', sourceIds)
			.is('deleted_at', null);
		if (refError) throw new Error(`Could not load the sources: ${refError.message}`);
		const readable = new Set<string>();
		const projectIds = [
			...new Set(((refs ?? []) as { project_id: string }[]).map((ref) => ref.project_id))
		];
		for (const id of projectIds) {
			try {
				await context.access.assertProjectAccess(id, 'read');
				readable.add(id);
			} catch (error) {
				if (!(error instanceof AgenticChatToolAccessDeniedError)) throw error;
			}
		}
		const allowed = ((refs ?? []) as { id: string; project_id: string }[]).filter((ref) =>
			readable.has(ref.project_id)
		);
		if (allowed.length > 0) {
			const { data, error } = await client
				.from('onto_documents')
				.select(DOCUMENT_SELECT)
				.in(
					'id',
					allowed.map((ref) => ref.id)
				)
				// Fenced to the checked projects: a move between the two reads finds nothing.
				.in('project_id', [...readable])
				.is('deleted_at', null);
			if (error) throw new Error(`Could not load the sources: ${error.message}`);
			const otherProjects = [...readable].filter((id) => id !== projectId);
			const names = new Map<string, string>();
			if (otherProjects.length > 0) {
				const { data: nameRows } = await client
					.from('onto_projects')
					.select('id, name')
					.in('id', otherProjects);
				for (const row of (nameRows ?? []) as { id: string; name: string | null }[])
					names.set(row.id, String(row.name ?? ''));
			}
			for (const row of (data ?? []) as DocumentRow[])
				sources.set(row.id, { ...row, project_name: names.get(row.project_id) ?? null });
		}
		for (const id of sourceIds) if (!sources.has(id)) unreadable.add(id);
	}

	for (const request of requests) {
		const where = `Change ${request.position}`;
		if (request.action !== 'create' && request.document_id) {
			const target = own.get(request.document_id);
			if (!target)
				problems.push(
					`${where}: document ${request.document_id} is not in this project. Documents of another project can be sources, not targets.`
				);
			// Archiving sets the state and can leave the timestamp empty: check both.
			else if (target.archived_at || target.state_key === 'archived')
				problems.push(`${where}: "${target.title}" is archived.`);
			else if (request.action === 'archive' && archiveBlocker(treeNodes.get(target.id)))
				problems.push(
					`${where}: "${target.title}" ${archiveBlocker(treeNodes.get(target.id))}`
				);
			else if (isTableTypeKey(target.type_key))
				problems.push(
					`${where}: "${target.title}" is a table. Change it with the table tools.`
				);
			else if (
				request.action === 'rewrite' &&
				documentBodyText(target as Record<string, any>).length > LIMITS.body_chars
			)
				problems.push(
					`${where}: "${target.title}" is too long to redraft whole. Edit it with update_onto_document section_edits instead.`
				);
		}
		if (request.action === 'create' && request.parent_id) {
			const parent = own.get(request.parent_id);
			if (!parent)
				problems.push(
					`${where}: parent_id ${request.parent_id} is not a document in this project.`
				);
			else if (parent.archived_at || parent.state_key === 'archived')
				problems.push(
					`${where}: the folder "${parent.title}" is archived. Pick another folder or omit parent_id.`
				);
		}
		for (const id of request.source_document_ids)
			if (unreadable.has(id))
				problems.push(
					`${where}: source ${id} was not found or this person cannot read it.`
				);
	}

	if (problems.length > 0) {
		const listed = problems
			.slice(0, MAX_LISTED_PROBLEMS)
			.map((problem, index) => `${index + 1}. ${problem}`);
		const more =
			problems.length > listed.length ? ` (and ${problems.length - listed.length} more)` : '';
		return blocked(
			'plan_invalid',
			`Nothing changed and nothing was drafted. The request cannot be used as written${more}:\n${listed.join('\n')}\nFix these and call ${DOCUMENT_CHANGES_TOOL_NAME} again with every change.`
		);
	}

	type Drafted =
		| { ok: true; row: DocumentChangeRowV1; detail: DocumentChangeDetailV1 | null }
		| { ok: false; failed: DocumentChangeFailedRowV1 };

	const clock = () => (proposal.now?.() ?? new Date()).getTime();
	const startedAt = clock();
	const outOfTime = () => clock() - startedAt >= DOCUMENT_CHANGES_DRAFT_START_BUDGET_MS;

	/** One model step, cut off at its limit; the cut also cancels the host's call. */
	const withLimit = async <T>(
		run: (signal: AbortSignal) => Promise<T>,
		limitMs: number,
		onLimit: () => Error
	): Promise<T> => {
		const controller = new AbortController();
		const onAbort = () => controller.abort(context.signal?.reason);
		context.signal?.addEventListener('abort', onAbort, { once: true });
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			return await Promise.race([
				run(controller.signal),
				new Promise<never>((_, reject) => {
					timer = setTimeout(() => {
						// Settle first: cancelling makes the host's call fail too, and that
						// failure must not be the one this step is remembered by.
						reject(onLimit());
						controller.abort();
					}, limitMs);
				})
			]);
		} finally {
			clearTimeout(timer);
			context.signal?.removeEventListener('abort', onAbort);
		}
	};
	const draftWithLimit = (input: DocumentDraftInputV1): Promise<DocumentDraftV1> =>
		withLimit(
			(signal) => drafter({ ...input, signal }),
			DOCUMENT_CHANGES_DRAFT_HARD_LIMIT_MS,
			() =>
				new DocumentDraftError(
					'timeout',
					'This draft took too long. Ask again for it and it will be drafted on its own card.'
				)
		);

	const checkers = context.documentDraftCheckers ?? [];
	const CHECK_SKIPPED: CheckedDraftV1 = {
		kind: 'unchecked',
		reasons: [CHECK_DID_NOT_FINISH]
	};
	/**
	 * The check of one rewrite, or null when this host has no checkers. Never throws: a check
	 * that cannot run or finish leaves the draft marked as not checked.
	 */
	const checkDraft = async (
		input: DocumentDraftInputV1,
		current: string,
		draft: DocumentDraftV1
	): Promise<CheckedDraftV1 | null> => {
		if (checkers.length < DOCUMENT_CHANGES_MIN_CHECKERS) return null;
		if (context.signal?.aborted) return CHECK_SKIPPED;
		if (clock() - startedAt >= DOCUMENT_CHANGES_CHECK_START_BUDGET_MS) return CHECK_SKIPPED;
		try {
			return await withLimit(
				(signal) =>
					checkAndRebuildDraft(checkers, {
						goal,
						instruction: input.instruction,
						title: input.title,
						before: current,
						after: draft.content,
						sources: input.sources,
						draftUnsure: draft.unsure,
						signal
					}),
				DOCUMENT_CHANGES_CHECK_HARD_LIMIT_MS,
				() => new Error('check timed out')
			);
		} catch {
			return CHECK_SKIPPED;
		}
	};

	const lineCount = (n: number) => `${n} ${n === 1 ? 'line' : 'lines'}`;
	const checkedSummary = (removed: number, keptBack: number) =>
		`${lineCount(removed)} taken out, each backed by the research.` +
		(keptBack > 0
			? ` ${lineCount(keptBack)} the draft wanted out ${keptBack === 1 ? 'was' : 'were'} kept.`
			: '');
	/** A rewrite whose text stays as it is and whose title is corrected. */
	const titleOnly = (
		key: string,
		target: DocumentRow,
		title: string,
		newTitle: string,
		body: string,
		sourceRefs: DocumentChangeRowV1['sources']
	): Drafted => {
		const sameHash = documentChangeBodyHash(body);
		return {
			ok: true,
			detail: { before: body, after: body, kept: [], removed: [], unsure: [] },
			row: {
				key,
				action: 'rewrite',
				document_id: target.id,
				title,
				new_title: newTitle,
				parent_id: null,
				base_updated_at: target.updated_at,
				before_hash: sameHash,
				after_hash: sameHash,
				summary: 'Title corrected. The text stays as it is.',
				unsure: [],
				sources: sourceRefs
			}
		};
	};

	const draftOne = async (request: DocumentChangeRequestV1): Promise<Drafted> => {
		const key = documentChangeRequestKey(request)!;
		const target = request.document_id ? own.get(request.document_id)! : null;
		const title = target ? String(target.title ?? 'Untitled') : request.title!;
		const rowSources = request.source_document_ids.map((id) => sources.get(id)!);
		const sourceRefs = rowSources.map((source) => ({
			id: source.id,
			title: String(source.title ?? 'Untitled')
		}));

		if (request.action === 'archive') {
			return {
				ok: true,
				detail: null,
				row: {
					key,
					action: 'archive',
					document_id: target!.id,
					title,
					new_title: null,
					parent_id: null,
					base_updated_at: target!.updated_at,
					before_hash: documentChangeBodyHash(
						documentBodyText(target as Record<string, any>)
					),
					after_hash: null,
					summary: 'Moved to the archive. It can be brought back.',
					unsure: [],
					sources: sourceRefs
				}
			};
		}

		// Each source gets an even share of the room, so one long source cannot crowd out the rest.
		const share = Math.floor(LIMITS.source_chars_per_row / Math.max(1, rowSources.length));
		const draftSources: DocumentDraftSourceV1[] = rowSources.map((source) => ({
			title: String(source.title ?? 'Untitled'),
			project: source.project_id === projectId ? null : source.project_name,
			...clip(documentBodyText(source as Record<string, any>), share)
		}));
		const current =
			request.action === 'rewrite' ? documentBodyText(target as Record<string, any>) : null;
		const input: DocumentDraftInputV1 = {
			goal,
			action: request.action,
			title: request.action === 'create' ? request.title! : (request.title ?? title),
			instruction: request.instruction,
			current,
			sources: draftSources,
			...(context.signal ? { signal: context.signal } : {})
		};

		let lastError: unknown = null;
		for (let attempt = 0; attempt < DRAFT_ATTEMPTS; attempt += 1) {
			if (context.signal?.aborted) break;
			if (outOfTime()) {
				// A first try that never started is "out of time"; a retry that cannot start
				// keeps the reason its first try failed for.
				if (attempt === 0)
					return { ok: false, failed: { key, title, reason: OUT_OF_TIME_REASON } };
				break;
			}
			try {
				const draft = await draftWithLimit(input);
				const newTitle =
					request.action === 'rewrite' && request.title && request.title !== title
						? request.title
						: null;
				const checked =
					request.action === 'rewrite' && current !== null
						? await checkDraft(input, current, draft)
						: null;
				if (checked?.kind === 'nothing_proven') {
					// Nothing in the text may change. A corrected title is still a change.
					if (newTitle)
						return titleOnly(key, target!, title, newTitle, current!, sourceRefs);
					return { ok: false, failed: { key, title, reason: NOTHING_PROVEN_REASON } };
				}
				const after = checked?.kind === 'checked' ? checked.content : draft.content;
				const cutSources = draftSources.filter((source) => source.truncated);
				// Facts the code knows and the model may not have said: say them first, so they
				// are on the card and not only in the details.
				const known = [
					...cutSources.map(
						(source) =>
							`Only the first part of "${source.title}" was read, so something it settles further down may have been missed.`
					),
					...(checked?.kind === 'checked' ? checked.disagreements : []),
					...(checked?.kind === 'unchecked' ? checked.reasons.slice(0, 3) : [])
				].map((line) => line.slice(0, LIMITS.ledger_line));
				// On the card: what the code knows, and for a draft shown as written, what the
				// drafter was unsure of. A checked row's text was rebuilt, so the drafter's doubts
				// are about lines that were kept anyway: they stay in the details, not on the card.
				const unsure = [...known, ...draft.unsure].slice(0, LIMITS.ledger_lines);
				const onCard = (checked?.kind === 'checked' ? known : unsure).slice(
					0,
					LIMITS.card_unsure_lines
				);
				return {
					ok: true,
					detail: {
						before: current,
						after,
						kept: checked?.kind === 'checked' ? [] : draft.kept,
						removed: checked?.kind === 'checked' ? [] : draft.removed,
						unsure,
						...(checked?.kind === 'checked'
							? { proof: checked.proof, put_back: checked.putBack }
							: {})
					},
					row: {
						key,
						action: request.action,
						document_id: target?.id ?? null,
						title,
						new_title: newTitle,
						parent_id: request.action === 'create' ? request.parent_id : null,
						base_updated_at: target?.updated_at ?? null,
						before_hash: current === null ? null : documentChangeBodyHash(current),
						after_hash: documentChangeBodyHash(after),
						summary:
							checked?.kind === 'checked'
								? checkedSummary(checked.removed, checked.keptBack)
								: draft.summary,
						unsure: onCard,
						sources: sourceRefs,
						check: checked
							? {
									status: checked.kind === 'checked' ? 'checked' : 'unchecked',
									removed: checked.kind === 'checked' ? checked.removed : 0,
									kept_back: checked.kind === 'checked' ? checked.keptBack : 0
								}
							: null
					}
				};
			} catch (error) {
				lastError = error;
				// The text is already right but the title is not: that is still a change.
				if (
					error instanceof DocumentDraftError &&
					error.code === 'unchanged' &&
					request.action === 'rewrite' &&
					request.title &&
					request.title !== title
				) {
					return titleOnly(key, target!, title, request.title, current ?? '', sourceRefs);
				}
				// The model said nothing needs changing, or it wrote too much: asking again
				// gets the same answer. One that ran out of time has no time for another go.
				if (
					error instanceof DocumentDraftError &&
					(error.code === 'unchanged' ||
						error.code === 'too_long' ||
						error.code === 'timeout')
				)
					break;
			}
		}
		return { ok: false, failed: { key, title, reason: draftFailureReason(lastError) } };
	};

	const drafted = await inBatches(requests, DRAFT_CONCURRENCY, draftOne);
	const done = drafted.filter((d): d is Extract<Drafted, { ok: true }> => d.ok);
	const rows = done.map((d) => d.row);
	const details: DocumentChangeDetailsV1 = {};
	for (const d of done) if (d.detail) details[d.row.key] = d.detail;
	const failed = drafted
		.filter((d): d is Extract<Drafted, { ok: false }> => !d.ok)
		.map((d) => ({
			...d.failed,
			reason: d.failed.reason.slice(0, LIMITS.reason)
		}));

	if (rows.length === 0) {
		return blocked(
			'drafting_failed',
			`Nothing changed. None of these could be drafted: ${failed
				.slice(0, 6)
				.map((row) => `"${row.title}" (${row.reason})`)
				.join('; ')}. Tell the user plainly, and offer to do them one at a time.`
		);
	}
	const payload: DocumentChangesProposalPayloadV1 = {
		version: 1,
		project: { id: projectId, name: String(projectRow.name ?? 'This project') },
		goal,
		rows,
		failed,
		note: cleanProposalNote(args?.note)
	};
	// Measured the way it is stored and streamed. The card must fit the live stream whole;
	// the text beside it must fit the host's tool result limit.
	// The proof lists are the first thing to go when a big job does not fit: the rows stay
	// checked and the before and after still show every change.
	if (jsonBytes(details) > LIMITS.details_bytes) {
		for (const detail of Object.values(details)) {
			delete detail.proof;
			delete detail.put_back;
		}
	}
	const tooLong =
		jsonBytes(payload) > LIMITS.card_bytes || jsonBytes(details) > LIMITS.details_bytes;
	if (tooLong) {
		return blocked(
			'too_large',
			`These documents are too long to show together on one card. Nothing changed. Propose them in two or three parts, with every change you propose.`
		);
	}
	const unsure = rows.filter((row) => row.unsure.length > 0).length;
	const notDrafted =
		failed.length > 0
			? ` ${failed.length} could not be drafted and are listed on the card as not included.`
			: '';
	const flagged =
		unsure > 0
			? ` ${unsure} of the drafts list something they were unsure about: mention those to the user.`
			: '';
	const checkedRows = rows.filter((row) => row.check?.status === 'checked').length;
	const uncheckedRows = rows.filter((row) => row.check?.status === 'unchecked').length;
	const checkNote =
		(checkedRows > 0
			? ` ${checkedRows} ${checkedRows === 1 ? 'was' : 'were'} checked line by line: only lines the research backs up were taken out, and the rest were kept.`
			: '') +
		(uncheckedRows > 0
			? ` ${uncheckedRows} could not be checked line by line and ${uncheckedRows === 1 ? 'says' : 'say'} so on the card: tell the user to read those before saving.`
			: '');
	const envelope = buildProposalCardEnvelopeV1({
		kind: KIND,
		cardId: proposal.toolExecutionId,
		sessionId: proposal.sessionId,
		proposedAt: proposal.now?.() ?? new Date(),
		payload,
		message: `Needs your choice: drafts for ${rows.length} documents in ${payload.project.name} are on a card (${documentChangesSummary(rows)}). Nothing is saved yet; the user's click saves them and they can undo.${notDrafted}${checkNote}${flagged} Say in two or three sentences what the card holds and stop. Do not paste the drafts, and do not change these documents another way.`
	});
	// The text rides beside the card, not inside it: stored with the result, never streamed.
	return { ...envelope, [DOCUMENT_CHANGES_DETAILS_FIELD]: details };
}
