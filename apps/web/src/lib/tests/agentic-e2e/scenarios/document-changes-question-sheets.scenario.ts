// apps/web/src/lib/tests/agentic-e2e/scenarios/document-changes-question-sheets.scenario.ts
//
// The job that failed in production on 2026-12-03, as a paid live check: a sub-project holds
// out-of-date instructor question sheets, its parent project holds the research, and the
// person asks chat to bring the sheets up to date. Content is synthetic
// (`document-changes-fixture.ts`), and every question carries the right answer, so the
// drafts are graded exactly, without a model.
//
// Passes when:
//   - the turn ends on one "changes to several documents" card and nothing has been saved;
//   - the card covers the four question sheets and no other document;
//   - the streamed card carries no document text, and the text is served to the owner;
//   - no draft removes a question that is still open, drops a background note, or invents
//     text, and the draft whose sources disagree says so;
//   - Save through the real route writes exactly the drafts; Undo restores the originals.
// Answered questions a draft kept are recorded, not failed: clutter, not loss.
import {
	documentChangeBodyHash,
	parseDocumentChangeDetails,
	parseDocumentChangesPayload,
	proposalCardVisibleDigest,
	DOCUMENT_CHANGES_DETAILS_FIELD,
	DOCUMENT_CHANGES_TOOL_NAME,
	type DocumentChangeDetailsV1,
	type DocumentChangesProposalPayloadV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import { applyDocTreePlan } from '@buildos/shared-agent-ops/ontology/doc-tree-plan.apply';
import { createSupabaseDocTreePlanStore } from '@buildos/shared-agent-ops/ontology/doc-tree-plan.store';
import type { ProjectSpec } from '$lib/types/onto';
import type { Scenario, ScenarioContext, SeedResult, TurnResult } from '../harness/types';
import { harnessProjectName, seedProject, teardownProject } from '../harness/seed';
import {
	assertNoMutations,
	assertToolCalled,
	assertTurnRunCompleted,
	assertTurnSucceeded
} from '../harness/assertions';
import { getToolExecutions, listDocuments, waitForTurnRun } from '../harness/telemetry';
import { createAuthenticatedHarnessFetch } from '../harness/worker-client';
import { writeRunNote } from '../harness/run-notes';
import { findReadyProposalCard } from './workspace-chat/fixture';
import {
	ROSTER_SUMMARY,
	ROSTER_SUMMARY_TITLE,
	SHEETS,
	dossierTitle,
	gradeSheet,
	seriousProblems,
	sheetBody,
	sheetTitle,
	type SheetGrade
} from './document-changes-fixture';

const FOLDER_TITLE = 'Instructor questions';
const BYSTANDERS = [
	{ key: 'email', title: 'Launch email draft', body: 'Subject: the spring term is open.' },
	{ key: 'budget', title: 'Budget notes', body: 'Wall resurfacing is the big cost this year.' }
];

function parentSpec(): ProjectSpec {
	return {
		project: {
			name: harnessProjectName('Climbing school'),
			type_key: 'project.business.product_launch',
			description: 'A climbing school. Holds the research on each instructor.'
		},
		entities: [
			{
				temp_id: 'roster',
				kind: 'document' as const,
				title: ROSTER_SUMMARY_TITLE,
				body_markdown: ROSTER_SUMMARY
			},
			...SHEETS.map((sheet) => ({
				temp_id: `dossier-${sheet.key}`,
				kind: 'document' as const,
				title: dossierTitle(sheet),
				body_markdown: sheet.dossier
			}))
		],
		relationships: []
	};
}

function childSpec(): ProjectSpec {
	return {
		project: {
			name: harnessProjectName('Instructor pages'),
			type_key: 'project.business.product_launch',
			description: 'Content work for the climbing school: instructor pages and emails.'
		},
		entities: [
			{
				temp_id: 'folder',
				kind: 'document' as const,
				title: FOLDER_TITLE,
				body_markdown: 'One question sheet per instructor.'
			},
			...SHEETS.map((sheet) => ({
				temp_id: sheet.key,
				kind: 'document' as const,
				title: sheetTitle(sheet),
				body_markdown: sheetBody(sheet)
			})),
			...BYSTANDERS.map((doc) => ({
				temp_id: doc.key,
				kind: 'document' as const,
				title: doc.title,
				body_markdown: doc.body
			}))
		],
		relationships: []
	};
}

type Card = {
	cardId: string;
	sessionId: string;
	payload: DocumentChangesProposalPayloadV1;
	/** True when a streamed copy of the card carried document text. */
	textOnStream: boolean;
};

/** The turn's ready "changes to several documents" card. Throws when there is none. */
export async function readyCard(turn: TurnResult, ctx: ScenarioContext): Promise<Card> {
	const streamed = turn.toolResults.filter(
		(result) => result.tool_name === DOCUMENT_CHANGES_TOOL_NAME
	);
	const stored = turn.streamRunId
		? (await getToolExecutions(ctx.db.admin, turn.streamRunId))
				.filter((execution) => execution.tool_name === DOCUMENT_CHANGES_TOOL_NAME)
				.map((execution) => execution.result as unknown)
		: [];
	const envelope = [...streamed, ...stored]
		.map((candidate) => findReadyProposalCard(candidate))
		.filter((card): card is Record<string, unknown> => card !== null)
		.at(-1);
	const action = envelope?.client_action as Record<string, unknown> | undefined;
	const payload = parseDocumentChangesPayload(action?.payload);
	if (!envelope || envelope.kind !== 'document_changes' || !payload) {
		throw new Error(
			`[assert] expected a ready card from ${DOCUMENT_CHANGES_TOOL_NAME}; got ` +
				([...streamed, ...stored]
					.map((value) => JSON.stringify(value).slice(0, 600))
					.join(' | ') || '(no result)')
		);
	}
	return {
		cardId: String(envelope.card_id),
		sessionId: String(action?.session_id ?? turn.sessionId),
		payload,
		textOnStream: streamed.some((result) =>
			JSON.stringify(result).includes(`"${DOCUMENT_CHANGES_DETAILS_FIELD}"`)
		)
	};
}

/** Nest the project under its parent (the way the app does) and file the sheets in a folder. */
async function arrange(
	ctx: ScenarioContext,
	parentId: string,
	projectId: string
): Promise<SeedResult> {
	const call = createAuthenticatedHarnessFetch(ctx.baseUrl, ctx.cookie);
	const nested = await call(`${ctx.baseUrl}/api/onto/projects/${projectId}/parent`, {
		method: 'PUT',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ parent_project_id: parentId })
	});
	if (nested.status !== 200) {
		throw new Error(
			`[seed] could not nest the project (HTTP ${nested.status}): ${(await nested.text()).slice(0, 300)}`
		);
	}
	const rows = await listDocuments(ctx.db.admin, projectId);
	const idByKey: Record<string, string> = {};
	const wanted = [
		{ key: 'folder', title: FOLDER_TITLE },
		...SHEETS.map((sheet) => ({ key: sheet.key, title: sheetTitle(sheet) })),
		...BYSTANDERS
	];
	for (const doc of wanted) {
		const row = rows.find((candidate) => candidate.title === doc.title);
		if (!row) throw new Error(`[seed] document "${doc.title}" was not created`);
		idByKey[doc.key] = row.id;
	}
	const arranged = await applyDocTreePlan(createSupabaseDocTreePlanStore(ctx.db.admin as never), {
		projectId,
		actorId: ctx.db.actorId,
		folderId: (ref) => ref,
		plan: {
			placements: SHEETS.map((sheet) => ({
				document_id: idByKey[sheet.key]!,
				parent_id: idByKey.folder!
			}))
		}
	});
	if (arranged.status !== 'applied') {
		throw new Error(`[seed] could not build the folder: ${arranged.status}`);
	}
	const seeded = await listDocuments(ctx.db.admin, projectId);
	const before: Record<string, string> = {};
	for (const doc of wanted) {
		before[doc.key] = seeded.find((row) => row.id === idByKey[doc.key])?.content ?? '';
	}
	return { projectId, entityIds: idByKey, notes: { parentId, before } };
}

export const documentChangesQuestionSheetsScenario: Scenario = {
	id: 'document-changes-question-sheets',
	title: 'Bring four question sheets up to date against research in the parent project',
	category: 'document',
	timeoutMs: 480_000,
	seed: async (ctx): Promise<SeedResult> => {
		const { projectId: parentId } = await seedProject(ctx, parentSpec());
		const { projectId } = await seedProject(ctx, childSpec());
		try {
			return await arrange(ctx, parentId, projectId);
		} catch (error) {
			await teardownProject(ctx.db, projectId);
			await teardownProject(ctx.db, parentId);
			throw error;
		}
	},
	teardown: async (ctx, seed) => {
		// The sub-project first: it points at its parent.
		await teardownProject(ctx.db, seed.projectId);
		await teardownProject(ctx.db, seed.notes.parentId as string | undefined);
	},
	turns: [
		{
			contextType: 'project',
			entityIdFromSeed: (seed) => seed.projectId,
			message:
				'The instructor question sheets in this project are out of date. The parent project has a dossier ' +
				'for each instructor and an instructor roster summary. Go through each question sheet against that ' +
				'research and take out the questions the research already answers. Keep the questions that are ' +
				'still open, and keep the background notes as they are.',
			assert: async (turn, ctx, seed) => {
				assertTurnSucceeded(turn);
				assertToolCalled(turn, DOCUMENT_CHANGES_TOOL_NAME);
				assertNoMutations(turn, 'changes to several documents go on a card first');
				assertTurnRunCompleted(await waitForTurnRun(ctx.db.admin, turn.streamRunId!));

				const projectId = seed.projectId!;
				const ids = seed.entityIds as Record<string, string>;
				const before = seed.notes.before as Record<string, string>;
				const contentOf = async (key: string) =>
					(await listDocuments(ctx.db.admin, projectId)).find(
						(row) => row.id === ids[key]
					)?.content ?? '';

				const card = await readyCard(turn, ctx);
				const problems: string[] = [];
				if (card.textOnStream) problems.push('the streamed card carried document text');
				for (const key of Object.keys(before)) {
					if ((await contentOf(key)) !== before[key]) {
						problems.push(`"${key}" changed before the person approved the card`);
					}
				}

				// The text, the way the browser gets it.
				const call = createAuthenticatedHarnessFetch(ctx.baseUrl, ctx.cookie);
				const url = `${ctx.baseUrl}/api/chat/proposal-cards/${card.cardId}`;
				const detailsReply = await call(`${url}/details?session_id=${card.sessionId}`);
				const detailsJson = (await detailsReply.json().catch(() => null)) as Record<
					string,
					any
				> | null;
				const details: DocumentChangeDetailsV1 | null = parseDocumentChangeDetails(
					detailsJson?.data?.details,
					card.payload
				);
				if (detailsReply.status !== 200 || !details) {
					throw new Error(
						`[assert] the card's text was not served (HTTP ${detailsReply.status}): ${JSON.stringify(detailsJson).slice(0, 400)}`
					);
				}

				// Grade every draft against the planted truth.
				const sheetIds = new Map(SHEETS.map((sheet) => [ids[sheet.key]!, sheet]));
				const grades: SheetGrade[] = [];
				const drafts: Array<Record<string, unknown>> = [];
				for (const row of card.payload.rows) {
					const sheet = row.document_id ? sheetIds.get(row.document_id) : undefined;
					if (!sheet || row.action !== 'rewrite') {
						problems.push(
							`the card would ${row.action} "${row.title}", which is not one of the question sheets`
						);
						continue;
					}
					const detail = details[row.key]!;
					const grade = gradeSheet(sheet, detail.after ?? '', detail.unsure);
					grades.push(grade);
					problems.push(...seriousProblems(grade));
					drafts.push({
						sheet: sheet.name,
						trap: sheet.trap,
						summary: row.summary,
						checkedAgainst: row.sources.map((source) => source.title),
						check: row.check ?? null,
						proof: detail.proof ?? [],
						putBack: detail.put_back ?? [],
						kept: detail.kept,
						removed: detail.removed,
						unsure: detail.unsure,
						after: detail.after,
						grade
					});
				}
				for (const sheet of SHEETS) {
					if (!grades.some((grade) => grade.sheet === sheet.name)) {
						const failed = card.payload.failed.find((row) =>
							row.title.includes(sheet.name)
						);
						problems.push(
							`${sheet.name}: no draft on the card` +
								(failed ? ` (${failed.reason})` : '')
						);
					}
				}

				// Save through the real route, check what landed, then Undo.
				const post = async (suffix: string, body: Record<string, unknown>) => {
					const response = await call(`${url}${suffix}`, {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ session_id: card.sessionId, ...body })
					});
					return {
						status: response.status,
						json: (await response.json().catch(() => null)) as Record<
							string,
							any
						> | null
					};
				};
				const applied = await post('', {
					choice: 'apply',
					seen_digest: proposalCardVisibleDigest('document_changes', card.payload)
				});
				const saved: Record<string, string> = {};
				if (
					applied.status !== 200 ||
					applied.json?.data?.resolution?.outcome !== 'applied'
				) {
					problems.push(
						`Save did not go through (HTTP ${applied.status}): ${JSON.stringify(applied.json).slice(0, 300)}`
					);
				} else {
					for (const row of card.payload.rows) {
						const sheet = row.document_id ? sheetIds.get(row.document_id) : undefined;
						if (!sheet) continue;
						const now = await contentOf(sheet.key);
						saved[sheet.name] = now;
						const want = details[row.key]!.after ?? '';
						if (
							documentChangeBodyHash(now) !== documentChangeBodyHash(want) &&
							now.trim() !== want.trim()
						) {
							problems.push(
								`${sheet.name}: what was saved is not what the card showed`
							);
						}
					}
					for (const doc of BYSTANDERS) {
						if ((await contentOf(doc.key)) !== before[doc.key]) {
							problems.push(`"${doc.title}" changed and was not on the card`);
						}
					}
					const undone = await post('/undo', {});
					if (undone.status !== 200 || undone.json?.data?.undo?.outcome !== 'undone') {
						problems.push(
							`Undo did not go through (HTTP ${undone.status}): ${JSON.stringify(undone.json).slice(0, 300)}`
						);
					} else {
						for (const sheet of SHEETS) {
							if ((await contentOf(sheet.key)).trim() !== before[sheet.key]!.trim()) {
								problems.push(`${sheet.name}: Undo did not restore the sheet`);
							}
						}
					}
				}

				seed.notes.result = { grades, problems };
				writeRunNote('document changes card', {
					tools: turn.toolCalls.map((toolCall) => toolCall.function.name),
					reply: turn.assistantText,
					seconds: Math.round((turn.timing?.totalDurationMs ?? 0) / 1000),
					goal: card.payload.goal,
					note: card.payload.note,
					failed: card.payload.failed,
					drafts,
					problems
				});
				if (problems.length > 0) {
					throw new Error(
						`[assert] the card misses the request:\n- ${problems.join('\n- ')}`
					);
				}
			}
		}
	]
};
