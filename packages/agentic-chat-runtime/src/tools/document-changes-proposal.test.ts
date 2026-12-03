// packages/agentic-chat-runtime/src/tools/document-changes-proposal.test.ts
//
// propose_document_changes, the tool chat calls to change the text of several documents.
// What these catch: one document's draft seeing another document's text, a source the person
// cannot read being used, a target outside the project being changed, a card the web cannot
// resolve, one bad draft sinking the rest, and anything being written before the click.
import { describe, expect, it, vi } from 'vitest';
import {
	documentChangeBodyHash,
	parseDocumentChangeDetails,
	parseProposalCardEnvelope,
	parseProposalCardNonCardResult,
	proposalCardSpec,
	type DocumentChangeDetailsV1,
	type DocumentChangesProposalPayloadV1,
	type ProposalCardEnvelopeV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import { AgenticChatToolAccessDeniedError, type AgenticChatToolAccessLevelV1 } from './access-port';
import {
	DocumentDraftError,
	type DocumentDraftInputV1,
	type DocumentDrafterPortV1
} from './document-drafter';
import type {
	DocumentDraftCheckV1,
	DocumentDraftCheckerPortV1,
	DraftCheckLineV1
} from './document-draft-checker';
import { draftDelta } from './document-draft-checker';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import { proposeDocumentChanges } from './document-changes-proposal';
import { executeAgenticChatSharedReadToolV1 } from './shared-read-dispatch';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USER = id(1);
const ACTOR = id(2);
const CARD = id(3);
const SESSION = id(4);
const TURN = id(5);
const CHILD = id(10);
const PARENT = id(11);
const STRANGER = id(12);
const NOW = new Date('2026-12-03T15:00:00.000Z');
const AT = '2026-12-03T06:00:00.000Z';

// A sub-project with question sheets, checked against research that lives in its parent.
const FOLDER = id(100);
const SAM = id(101);
const LEE = id(102);
const JO = id(103);
const TABLE = id(104);
const GONE = id(105);
const SAM_RESEARCH = id(201);
const JO_RESEARCH = id(202);
const KIM_RESEARCH = id(203);
const SECRET = id(301);

type Row = Record<string, unknown> & { id: string; project_id: string };
const doc = (docId: string, projectId: string, title: string, content: string, over = {}): Row => ({
	id: docId,
	project_id: projectId,
	title,
	type_key: 'document.default',
	content,
	props: {},
	updated_at: AT,
	archived_at: null,
	deleted_at: null,
	...over
});
const documents = (): Row[] => [
	doc(FOLDER, CHILD, 'Question sheets', ''),
	doc(SAM, CHILD, 'Sam sheet', '# Sam\n\n1. Where did you grow up?\n2. Award name?'),
	doc(LEE, CHILD, 'Lee sheet', '# Lee\n\n1. Anything?'),
	doc(JO, CHILD, 'Jo sheet', '# Jo\n\n1. Hometown?'),
	doc(TABLE, CHILD, 'Roster table', '| a |', { type_key: 'document.table' }),
	// Archived the way the live table stores it: the state says so, the timestamp is empty.
	doc(GONE, CHILD, 'Old sheet', 'x', { state_key: 'archived' }),
	doc(PUBLISHED, CHILD, 'Public bio', '# Bio'),
	doc(SAM_RESEARCH, PARENT, 'Sam research', 'Sam grew up in Ohio.'),
	doc(JO_RESEARCH, PARENT, 'Jo research', 'Jo is from Texas.'),
	doc(KIM_RESEARCH, PARENT, 'Kim research', 'Kim: service dates unknown.'),
	doc(SECRET, STRANGER, 'Private notes', 'Nobody on this card may read this.')
];
// The sub-project's tree: a folder holding the sheets, and one published page.
const PUBLISHED = id(106);
const projects = (): Row[] =>
	[
		{
			id: CHILD,
			project_id: CHILD,
			name: 'Content ops',
			doc_structure: {
				version: 3,
				root: [
					{
						id: FOLDER,
						order: 0,
						children: [
							{ id: SAM, order: 0 },
							{ id: LEE, order: 1 },
							{ id: JO, order: 2 }
						]
					},
					{ id: PUBLISHED, order: 1, is_public: true, public_status: 'published' }
				]
			}
		},
		{ id: PARENT, project_id: PARENT, name: 'The school' },
		{ id: STRANGER, project_id: STRANGER, name: 'Someone else' }
	] as Row[];

type Level = AgenticChatToolAccessLevelV1;
const RANK: Record<Level, number> = { read: 1, write: 2, admin: 3 };

function context(
	options: {
		access?: Record<string, Level | null>;
		drafter?: DocumentDrafterPortV1 | null;
		checkers?: DocumentDraftCheckerPortV1[];
		rows?: Row[];
		now?: () => Date;
	} = {}
) {
	const rows = options.rows ?? documents();
	const writes = vi.fn();
	const rpc = vi.fn(async () => {
		throw new Error('the proposal tool must never call a database function');
	});
	const from = vi.fn((table: string) => {
		const filters: Array<(row: Row) => boolean> = [];
		const source = () =>
			(table === 'onto_projects' ? projects() : rows).filter((row) =>
				filters.every((keep) => keep(row))
			);
		const query: any = {
			select: () => query,
			eq: (column: string, value: unknown) => (
				filters.push((row) => row[column] === value),
				query
			),
			in: (column: string, values: unknown[]) => (
				filters.push((row) => values.includes(row[column])),
				query
			),
			is: (column: string, value: unknown) => (
				filters.push((row) => (row[column] ?? null) === value),
				query
			),
			insert: (...args: unknown[]) => (writes('insert', table, args), query),
			update: (...args: unknown[]) => (writes('update', table, args), query),
			delete: (...args: unknown[]) => (writes('delete', table, args), query),
			maybeSingle: async () => ({ data: source()[0] ?? null, error: null }),
			then: (resolve: (value: unknown) => void, reject: (error: unknown) => void) =>
				Promise.resolve({ data: source(), error: null }).then(resolve, reject)
		};
		return query;
	});
	const access: Record<string, Level | null> = {
		[CHILD]: 'write',
		[PARENT]: 'read',
		[STRANGER]: null,
		...options.access
	};
	const seen: DocumentDraftInputV1[] = [];
	const drafter: DocumentDrafterPortV1 =
		options.drafter ??
		(async (input) => {
			seen.push(input);
			return {
				content: `# ${input.title}\n\nDrafted from ${input.sources.map((s) => s.title).join(' + ') || 'nothing'}.`,
				summary: `Drafted ${input.title}`,
				kept: ['one thing'],
				removed: input.action === 'rewrite' ? ['one thing'] : [],
				unsure: []
			};
		});
	const ctx = {
		client: { from, rpc },
		userId: USER,
		timezone: null,
		access: {
			getActorId: async () => ACTOR,
			resolveProjectSummaries: async () => [],
			assertProjectAccess: async (projectId: string, level: Level) => {
				const have = access[projectId] ?? null;
				if (!have || RANK[have] < RANK[level]) throw new AgenticChatToolAccessDeniedError();
			},
			assertEntityAccess: async () => undefined
		},
		...(options.drafter === null ? {} : { documentDrafter: drafter }),
		...(options.checkers ? { documentDraftCheckers: options.checkers } : {}),
		proposal: {
			toolExecutionId: CARD,
			sessionId: SESSION,
			turnRunId: TURN,
			startDuplicateCheck: async () => null,
			now: options.now ?? (() => NOW)
		}
	} as unknown as AgenticChatSharedReadContextV1;
	return { ctx, rpc, writes, seen };
}

const GOAL = 'Keep only the questions the research has not answered. Keep background notes.';
const request = () => ({
	project_id: CHILD,
	goal: GOAL,
	changes: [
		{ action: 'rewrite', document_id: SAM, source_document_ids: [SAM_RESEARCH] },
		{
			action: 'rewrite',
			document_id: JO,
			title: 'Jo Park sheet',
			source_document_ids: [JO_RESEARCH]
		},
		{
			action: 'create',
			title: 'Kim sheet',
			parent_id: FOLDER,
			source_document_ids: [KIM_RESEARCH]
		},
		{ action: 'archive', document_id: LEE }
	]
});

function expectCard(result: unknown, args: Record<string, unknown>) {
	const card = parseProposalCardEnvelope(
		JSON.parse(JSON.stringify(result))
	) as ProposalCardEnvelopeV1<DocumentChangesProposalPayloadV1> | null;
	expect(card, 'the stored card must parse the way the web reads it').not.toBeNull();
	expect(card!.kind).toBe('document_changes');
	expect(card!.card_id).toBe(CARD);
	expect(
		proposalCardSpec('document_changes').argumentsMatch(args, card!.client_action.payload)
	).toBe(true);
	// The card itself must fit the live stream whole (64 KiB per entry).
	expect(JSON.stringify(card).length).toBeLessThan(56_000);
	return card!;
}

/** The text stored beside the card, read the way the web reads it before saving. */
function expectDetails(
	result: unknown,
	card: ProposalCardEnvelopeV1<DocumentChangesProposalPayloadV1>
) {
	const stored = JSON.parse(JSON.stringify(result)) as { card_details?: unknown };
	const details = parseDocumentChangeDetails(stored.card_details, card.client_action.payload);
	expect(details, 'the stored text must match the fingerprints on the card').not.toBeNull();
	return details as DocumentChangeDetailsV1;
}

function expectBlocked(result: unknown, reasonCode: string) {
	const stored = parseProposalCardNonCardResult(JSON.parse(JSON.stringify(result)));
	expect(stored, 'expected a plain result, not a card').not.toBeNull();
	expect(stored!.reason_code).toBe(reasonCode);
	return stored!;
}

describe('propose_document_changes', () => {
	it('drafts each document on its own and puts every draft on one card', async () => {
		const { ctx, seen, writes, rpc } = context();
		const result = await proposeDocumentChanges(ctx, request());
		const card = expectCard(result, request());
		const details = expectDetails(result, card);
		const rows = card.client_action.payload.rows;
		expect(rows.map((row) => [row.key, row.action])).toEqual([
			[SAM, 'rewrite'],
			[JO, 'rewrite'],
			['new-3', 'create'],
			[LEE, 'archive']
		]);

		// One call per drafted document, and each saw only its own document and its own source.
		expect(seen).toHaveLength(3);
		const sam = seen.find((input) => input.title === 'Sam sheet')!;
		expect(sam.current).toContain('Where did you grow up');
		expect(sam.sources.map((source) => source.title)).toEqual(['Sam research']);
		expect(JSON.stringify(sam)).not.toContain('Texas');
		// A source in the parent project is named as such.
		expect(sam.sources[0]!.project).toBe('The school');
		expect(seen.every((input) => input.goal === GOAL)).toBe(true);

		const [samRow, joRow, kimRow, leeRow] = rows;
		const SAM_BODY = '# Sam\n\n1. Where did you grow up?\n2. Award name?';
		// The card carries fingerprints; the text itself is stored beside it.
		expect(samRow!.before_hash).toBe(documentChangeBodyHash(SAM_BODY));
		expect(details[SAM]!.before).toBe(SAM_BODY);
		expect(details[SAM]!.after).toContain('Drafted from Sam research');
		expect(details[SAM]).toMatchObject({ kept: ['one thing'], removed: ['one thing'] });
		expect(samRow!.base_updated_at).toBe(AT);
		expect(joRow!.new_title).toBe('Jo Park sheet');
		expect(kimRow).toMatchObject({
			document_id: null,
			parent_id: FOLDER,
			before_hash: null,
			title: 'Kim sheet'
		});
		expect(details['new-3']).toMatchObject({ before: null });
		// An archive has nothing to write, only what it archives to compare against later.
		expect(leeRow).toMatchObject({
			before_hash: documentChangeBodyHash('# Lee\n\n1. Anything?'),
			after_hash: null,
			base_updated_at: AT
		});
		expect(details[LEE]).toBeUndefined();
		expect(JSON.stringify(card)).not.toContain('Where did you grow up');

		// Nothing is written, and the chat model is not handed the bodies.
		expect(writes).not.toHaveBeenCalled();
		expect(rpc).not.toHaveBeenCalled();
		expect(JSON.stringify(card.model_view)).not.toContain('Where did you grow up');
		expect(card.message).toContain('Nothing is saved yet');
	});

	it('runs through the shared dispatch under its tool name', async () => {
		const { ctx } = context();
		const result = await executeAgenticChatSharedReadToolV1({
			toolName: 'propose_document_changes',
			context: ctx,
			arguments: request()
		});
		expectCard(result, request());
	});

	it('keeps the good drafts when one document cannot be drafted', async () => {
		let calls = 0;
		const { ctx } = context({
			drafter: async (input) => {
				calls += 1;
				if (input.title === 'Sam sheet') throw new Error('provider down');
				return {
					content: `# ${input.title}\n\nok`,
					summary: 'ok',
					kept: [],
					removed: [],
					unsure: []
				};
			}
		});
		const card = expectCard(await proposeDocumentChanges(ctx, request()), request());
		expect(card.client_action.payload.rows.map((row) => row.key)).toEqual([JO, 'new-3', LEE]);
		expect(card.client_action.payload.failed).toEqual([
			{
				key: SAM,
				title: 'Sam sheet',
				reason: 'BuildOS could not draft this one. Ask again for it on its own.'
			}
		]);
		// The failed one was tried twice; the others once each.
		expect(calls).toBe(4);
		expect(card.message).toContain('1 could not be drafted');
	});

	it('still corrects a title when the text needs no change', async () => {
		const { ctx } = context({
			drafter: async (input) => {
				if (input.title === 'Jo Park sheet')
					throw new DocumentDraftError(
						'unchanged',
						'Nothing in this document needed to change.'
					);
				return { content: 'new', summary: 'ok', kept: [], removed: [], unsure: [] };
			}
		});
		const card = expectCard(await proposeDocumentChanges(ctx, request()), request());
		const jo = card.client_action.payload.rows.find((row) => row.key === JO)!;
		expect(jo.new_title).toBe('Jo Park sheet');
		expect(jo.after_hash).toBe(jo.before_hash);
	});

	it('says so on the row when a long source was only partly read', async () => {
		const rows = documents().map((row) =>
			row.id === SAM_RESEARCH ? { ...row, content: 'x'.repeat(70_000) } : row
		);
		const { ctx, seen } = context({ rows });
		const card = expectCard(await proposeDocumentChanges(ctx, request()), request());
		expect(seen.find((input) => input.title === 'Sam sheet')!.sources[0]!.truncated).toBe(true);
		expect(card.client_action.payload.rows[0]!.unsure.join(' ')).toContain(
			'Only the first part of "Sam research" was read'
		);
		expect(card.message).toContain('unsure');
	});

	it('explains every problem in the request instead of drafting', async () => {
		const drafter = vi.fn();
		const { ctx } = context({ drafter: drafter as never });
		const args = {
			project_id: CHILD,
			goal: GOAL,
			changes: [
				{ action: 'rewrite', document_id: SAM_RESEARCH },
				{ action: 'rewrite', document_id: TABLE },
				{ action: 'archive', document_id: GONE },
				{ action: 'create' },
				{ action: 'create', title: 'Into the archive', parent_id: GONE },
				{ action: 'archive', document_id: FOLDER },
				{ action: 'archive', document_id: PUBLISHED },
				{ action: 'rewrite', document_id: SAM, source_document_ids: [SECRET] },
				{ action: 'rewrite', document_id: SAM },
				{ action: 'delete', document_id: LEE }
			]
		};
		const blocked = expectBlocked(await proposeDocumentChanges(ctx, args), 'plan_invalid');
		expect(blocked.message).toContain('is not in this project');
		expect(blocked.message).toContain('"Roster table" is a table');
		expect(blocked.message).toContain('"Old sheet" is archived');
		expect(blocked.message).toContain('creates a document but has no title');
		expect(blocked.message).toContain('the folder "Old sheet" is archived');
		expect(blocked.message).toContain('"Question sheets" has documents inside it');
		expect(blocked.message).toContain('"Public bio" is published as a public page');
		expect(blocked.message).toContain(
			`source ${SECRET} was not found or this person cannot read it`
		);
		expect(blocked.message).toContain('names a document another change already covers');
		expect(blocked.message).toContain('has action "delete"');
		expect(blocked.message).not.toContain('Nobody on this card may read this');
		expect(drafter).not.toHaveBeenCalled();
	});

	it('never reads a source body from a project the person cannot read', async () => {
		const { ctx, seen } = context();
		const args = {
			...request(),
			changes: [
				{ action: 'rewrite', document_id: SAM, source_document_ids: [SECRET] },
				request().changes[3]
			]
		};
		expectBlocked(await proposeDocumentChanges(ctx, args), 'plan_invalid');
		expect(seen).toHaveLength(0);
	});

	it('gives a read-only member a reason instead of a card', async () => {
		const { ctx, seen } = context({ access: { [CHILD]: 'read' } });
		expectBlocked(await proposeDocumentChanges(ctx, request()), 'edit_access_required');
		expect(seen).toHaveLength(0);
	});

	it.each([
		['one document', { ...request(), changes: [request().changes[0]] }, 'too_few'],
		[
			'more than 20',
			{ ...request(), changes: Array.from({ length: 21 }, () => request().changes[0]) },
			'too_large'
		],
		['no goal', { ...request(), goal: '  ' }, 'goal_required']
	])('refuses %s', async (_label, args, code) => {
		const { ctx } = context();
		expectBlocked(await proposeDocumentChanges(ctx, args as never), code);
	});

	it('stops starting drafts when time is nearly up, and still shows the ones it finished', async () => {
		// Each draft "takes" 60 seconds on this clock, so the clock passes the 90 second
		// mark while the second one runs and nothing else may start.
		let elapsed = 0;
		const started: string[] = [];
		const extra = [id(401), id(402), id(403)];
		const many = context({
			rows: [
				...documents(),
				...extra.map((docId, index) =>
					doc(docId, CHILD, `Extra sheet ${index + 1}`, `# Extra ${index + 1}\n\n1. Old?`)
				)
			],
			now: () => new Date(NOW.getTime() + elapsed),
			drafter: async (input) => {
				started.push(input.title);
				elapsed += 60_000;
				return {
					content: `# ${input.title}\n\nok`,
					summary: 'ok',
					kept: [],
					removed: [],
					unsure: []
				};
			}
		});
		const args = {
			...request(),
			changes: [
				...request().changes.slice(0, 3),
				...extra.map((docId) => ({ action: 'rewrite', document_id: docId })),
				request().changes[3]
			]
		};
		const card = expectCard(await proposeDocumentChanges(many.ctx, args), args);
		const payload = card.client_action.payload;
		// Two drafts ran; the archive needs no draft, so it is still on the card.
		expect(started).toHaveLength(2);
		expect(payload.rows.map((row) => row.action)).toEqual(['rewrite', 'rewrite', 'archive']);
		expect(payload.failed).toHaveLength(4);
		expect(
			payload.failed.every((row) => row.reason.startsWith('BuildOS ran out of time'))
		).toBe(true);
	});

	it('cuts off one draft that hangs, cancels its call, and keeps the rest', async () => {
		vi.useFakeTimers();
		try {
			let cancelled = false;
			const { ctx } = context({
				drafter: (input) =>
					input.title === 'Sam sheet'
						? new Promise((_resolve, reject) => {
								input.signal?.addEventListener('abort', () => {
									cancelled = true;
									reject(new Error('aborted'));
								});
							})
						: Promise.resolve({
								content: `# ${input.title}\n\nok`,
								summary: 'ok',
								kept: [],
								removed: [],
								unsure: []
							})
			});
			const pending = proposeDocumentChanges(ctx, request());
			await vi.advanceTimersByTimeAsync(70_001);
			const card = expectCard(await pending, request());
			expect(cancelled).toBe(true);
			expect(card.client_action.payload.rows.map((row) => row.key)).toEqual([
				JO,
				'new-3',
				LEE
			]);
			expect(card.client_action.payload.failed).toEqual([
				{
					key: SAM,
					title: 'Sam sheet',
					reason: 'This draft took too long. Ask again for it and it will be drafted on its own card.'
				}
			]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps a 13 document job small enough to show whole, with every word stored beside it', async () => {
		// The size of the job this card was built for: 13 sheets of about 12,000 characters
		// each. All of that text on the card itself would be clipped by the live stream.
		const ids = Array.from({ length: 13 }, (_, index) => id(500 + index));
		const long = (name: string) =>
			`# ${name}\n\n${'A question about the service record?\n'.repeat(320)}`;
		const { ctx } = context({
			rows: [
				...documents(),
				...ids.map((docId, index) =>
					doc(docId, CHILD, `Sheet ${index + 1}`, long(`Sheet ${index + 1}`))
				)
			],
			drafter: async (input) => ({
				content: `${input.current!.slice(0, 6_000)}\n\nTrimmed.`,
				summary: '320 questions down to 150',
				kept: Array(12).fill('A group of questions that is still open'),
				removed: Array(6).fill('A group of questions the research answers'),
				unsure: Array(8).fill('The research gives two different dates for this.')
			})
		});
		const args = {
			project_id: CHILD,
			goal: GOAL,
			changes: ids.map((docId) => ({
				action: 'rewrite',
				document_id: docId,
				source_document_ids: [SAM_RESEARCH, JO_RESEARCH]
			}))
		};
		const result = await proposeDocumentChanges(ctx, args);
		const card = expectCard(result, args);
		const details = expectDetails(result, card);
		expect(card.client_action.payload.rows).toHaveLength(13);
		expect(card.client_action.payload.failed).toEqual([]);
		// Five "not sure" lines show on the card; all eight are with the text.
		expect(card.client_action.payload.rows[0]!.unsure).toHaveLength(5);
		expect(details[ids[0]!]!.unsure).toHaveLength(8);
		expect(details[ids[12]!]!.before).toHaveLength(long('Sheet 13').length);
	});

	it('asks for the job in parts when the text is more than one card can hold', async () => {
		const ids = Array.from({ length: 12 }, (_, index) => id(600 + index));
		const { ctx } = context({
			rows: [
				...documents(),
				...ids.map((docId, index) =>
					doc(docId, CHILD, `Big ${index + 1}`, 'x'.repeat(39_000))
				)
			],
			drafter: async () => ({
				content: 'y'.repeat(20_000),
				summary: 'ok',
				kept: [],
				removed: [],
				unsure: []
			})
		});
		const args = {
			project_id: CHILD,
			goal: GOAL,
			changes: ids.map((docId) => ({ action: 'rewrite', document_id: docId }))
		};
		const blocked = expectBlocked(await proposeDocumentChanges(ctx, args), 'too_large');
		expect(blocked.message).toContain('two or three parts');
	});

	it('says drafting is unavailable on a host without a drafter', async () => {
		const { ctx } = context({ drafter: null });
		expectBlocked(await proposeDocumentChanges(ctx, request()), 'drafting_unavailable');
	});

	it('reports plainly when nothing could be drafted', async () => {
		const { ctx } = context({
			drafter: async () => {
				throw new DocumentDraftError('empty', 'The draft came back empty.');
			}
		});
		const args = { ...request(), changes: request().changes.slice(0, 2) };
		const blocked = expectBlocked(await proposeDocumentChanges(ctx, args), 'drafting_failed');
		expect(blocked.message).toContain('"Sam sheet" (The draft came back empty.)');
	});
});

// A draft is checked line by line before it reaches the card (document-changes-check.ts).
// What these catch: an unproven removal reaching the card, a draft passing as checked when
// a checker failed or only one ran, and a slow check costing the person the whole card.
describe('propose_document_changes with checkers', () => {
	const two = (args = request()) => ({ ...args, changes: args.changes.slice(0, 2) });
	/** The drafter cuts every question from the sheets it is given. */
	const cutAll: DocumentDrafterPortV1 = async (input) => ({
		content: input.title.startsWith('Sam') ? '# Sam' : '# Jo',
		summary: 'Removed every question',
		kept: ['the heading'],
		removed: ['all questions'],
		unsure: []
	});
	type Verdict = DraftCheckLineV1['verdict'];
	/** A checker that gives each removed line the verdict listed for it (default: backed up). */
	const checker =
		(verdicts: Record<string, Verdict> = {}, seen: string[] = []): DocumentDraftCheckerPortV1 =>
		async (input) => {
			seen.push(input.title);
			const delta = draftDelta(input.before, input.after);
			const line = (text: string, added = false): DraftCheckLineV1 => {
				const verdict = verdicts[text] ?? (added ? 'unsupported' : 'supported');
				return {
					text,
					verdict,
					why: '',
					quotes:
						verdict === 'supported'
							? [
									{
										source: input.sources[0]!.title,
										quote: 'grew up in Ohio',
										found: true
									}
								]
							: [],
					ok: verdict === 'supported' || verdict === 'structure'
				};
			};
			const check: DocumentDraftCheckV1 = {
				verdict: 'look',
				reasons: delta.added.map(
					(text) => `Added "${text}", which is in none of the sources.`
				),
				removed: delta.removed.map((text) => line(text)),
				added: delta.added.map((text) => line(text, true))
			};
			return check;
		};

	it('shows the original minus only what both checkers backed up, with the proof', async () => {
		const doubt = { 'Award name?': 'unsupported' as const };
		const { ctx, writes } = context({ drafter: cutAll, checkers: [checker(), checker(doubt)] });
		const result = await proposeDocumentChanges(ctx, two());
		const card = expectCard(result, two());
		const details = expectDetails(result, card);
		const sam = card.client_action.payload.rows.find((row) => row.key === SAM)!;
		expect(sam.check).toEqual({ status: 'checked', removed: 1, kept_back: 1 });
		expect(sam.summary).toBe(
			'1 line taken out, each backed by the research. 1 line the draft wanted out was kept.'
		);
		// The question one checker doubted is back, renumbered; nothing else moved.
		expect(details[SAM]!.after).toBe('# Sam\n\n1. Award name?');
		expect(sam.after_hash).toBe(documentChangeBodyHash('# Sam\n\n1. Award name?'));
		expect(details[SAM]!.proof).toEqual([
			{ line: 'Where did you grow up?', quote: 'grew up in Ohio', source: 'Sam research' }
		]);
		expect(details[SAM]!.put_back).toEqual([
			{ line: 'Award name?', why: 'Nothing in the research settles it.' }
		]);
		// The drafter's own account described the draft before it was rebuilt.
		expect(details[SAM]!.removed).toEqual([]);
		expect(card.model_view).toMatchObject({
			drafts: expect.arrayContaining([
				expect.objectContaining({ key: SAM, check: 'checked' })
			])
		});
		expect(card.message).toContain('checked line by line');
		expect(writes).not.toHaveBeenCalled();
	});

	it('flags a kept line the sources disagree on', async () => {
		const disagree = { 'Award name?': 'sources_disagree' as const };
		const { ctx } = context({ drafter: cutAll, checkers: [checker(disagree), checker()] });
		const result = await proposeDocumentChanges(ctx, two());
		const card = expectCard(result, two());
		const sam = card.client_action.payload.rows.find((row) => row.key === SAM)!;
		expect(sam.unsure).toEqual([
			'The research gives different answers for "Award name?". It was kept.'
		]);
		expect(expectDetails(result, card)[SAM]!.put_back).toEqual([
			{ line: 'Award name?', why: 'The research gives different answers.' }
		]);
	});

	it('leaves a document out when nothing the draft cut could be backed up', async () => {
		const none = {
			'Where did you grow up?': 'partly' as const,
			'Award name?': 'unsupported' as const
		};
		const { ctx } = context({ drafter: cutAll, checkers: [checker(none), checker()] });
		const card = expectCard(await proposeDocumentChanges(ctx, two()), two());
		expect(card.client_action.payload.rows.map((row) => row.key)).toEqual([JO]);
		expect(card.client_action.payload.failed).toEqual([
			{
				key: SAM,
				title: 'Sam sheet',
				reason: 'The research does not settle anything this draft wanted to take out, so the document stays as it is.'
			}
		]);
	});

	it('still corrects the title when nothing in the text could be backed up', async () => {
		const none = { 'Hometown?': 'unsupported' as const };
		const { ctx } = context({ drafter: cutAll, checkers: [checker(none), checker()] });
		const result = await proposeDocumentChanges(ctx, two());
		const card = expectCard(result, two());
		const jo = card.client_action.payload.rows.find((row) => row.key === JO)!;
		expect(jo.new_title).toBe('Jo Park sheet');
		expect(jo.summary).toBe('Title corrected. The text stays as it is.');
		expect(expectDetails(result, card)[JO]!.after).toBe('# Jo\n\n1. Hometown?');
	});

	it('marks a draft as not checked when a checker fails, and shows it as written', async () => {
		const broken: DocumentDraftCheckerPortV1 = async () => {
			throw new Error('provider down');
		};
		const { ctx } = context({ drafter: cutAll, checkers: [checker(), broken] });
		const result = await proposeDocumentChanges(ctx, two());
		const card = expectCard(result, two());
		const sam = card.client_action.payload.rows.find((row) => row.key === SAM)!;
		expect(sam.check).toEqual({ status: 'unchecked', removed: 0, kept_back: 0 });
		expect(sam.unsure[0]).toBe(
			'The line-by-line check did not finish, so this draft is as it was written. Read it before saving.'
		);
		expect(expectDetails(result, card)[SAM]!.after).toBe('# Sam');
		expect(card.message).toContain('could not be checked line by line');
	});

	it('marks a draft that adds text as not checked, with what the check found', async () => {
		const adds: DocumentDrafterPortV1 = async () => ({
			content: '# Sam\n\n1. Award name?\n2. Favorite knot?',
			summary: 'Rewrote the questions',
			kept: [],
			removed: [],
			unsure: []
		});
		const { ctx } = context({ drafter: adds, checkers: [checker(), checker()] });
		const result = await proposeDocumentChanges(ctx, two());
		const card = expectCard(result, two());
		const sam = card.client_action.payload.rows.find((row) => row.key === SAM)!;
		expect(sam.check?.status).toBe('unchecked');
		expect(sam.unsure).toEqual([
			'This draft adds, moves or rewrites text, so it was not checked line by line. Read it before saving.',
			'Added "Favorite knot?", which is in none of the sources.'
		]);
		expect(expectDetails(result, card)[SAM]!.after).toContain('Favorite knot?');
	});

	it('does not call one checker "checked", and never checks a new document', async () => {
		const seen: string[] = [];
		const one = context({ drafter: cutAll, checkers: [checker({}, seen)] });
		const card = expectCard(await proposeDocumentChanges(one.ctx, two()), two());
		expect(card.client_action.payload.rows.map((row) => row.check ?? null)).toEqual([
			null,
			null
		]);
		expect(seen).toEqual([]);

		const both = context({ checkers: [checker({}, seen), checker()] });
		await proposeDocumentChanges(both.ctx, request());
		expect(seen).not.toContain('Kim sheet');
	});

	it('cuts off a check that hangs and still shows the card', async () => {
		vi.useFakeTimers();
		try {
			let cancelled = false;
			const hangs: DocumentDraftCheckerPortV1 = (input) =>
				new Promise((_resolve, reject) => {
					input.signal?.addEventListener('abort', () => {
						cancelled = true;
						reject(new Error('aborted'));
					});
				});
			const { ctx } = context({ drafter: cutAll, checkers: [checker(), hangs] });
			const pending = proposeDocumentChanges(ctx, two());
			await vi.advanceTimersByTimeAsync(35_001);
			const card = expectCard(await pending, two());
			expect(cancelled).toBe(true);
			expect(card.client_action.payload.rows.map((row) => row.check?.status)).toEqual([
				'unchecked',
				'unchecked'
			]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('does not start a check when the tool is nearly out of time', async () => {
		let elapsed = 0;
		const seen: string[] = [];
		const { ctx } = context({
			now: () => new Date(NOW.getTime() + elapsed),
			drafter: async (input) => {
				// The first draft finishes late; the second never starts.
				elapsed += 136_000;
				return cutAll(input);
			},
			checkers: [checker({}, seen), checker({}, seen)]
		});
		const card = expectCard(await proposeDocumentChanges(ctx, two()), two());
		expect(seen).toEqual([]);
		expect(card.client_action.payload.rows[0]!.check?.status).toBe('unchecked');
	});
});
