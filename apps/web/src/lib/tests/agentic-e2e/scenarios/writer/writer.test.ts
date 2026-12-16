// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/writer.test.ts
//
// Static guard for the writer battery. The live run is paid and writes to
// production as the harness account, so registration, case shape, the fixture's
// own consistency, every pure oracle and the judge checklists are checked here
// for free. Nothing in this file starts a chat or reads a database.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHAT_TOOL_DEFINITIONS, TOOL_OPERATIONS } from '@buildos/agentic-chat-runtime/catalog';
import { resolveUserLaunchSkillPreload } from '$lib/services/agentic-chat/tools/domains/skill-gate-preload';
import { CHAT_DOCUMENT_MAX_CHARS, readChatDocument } from '$lib/utils/chat-document-text';
import {
	DOCUMENT_WRITE_TOOL_NAMES,
	documentStampProblems,
	documentWriteToolCalls,
	mutatingToolCalls,
	readWriteRouteTools,
	stampAuthoredDocuments,
	toolRouteProblems,
	writeRouteToolsFromUsageRows
} from '../../harness/assertions';
import type { ScenarioContext, SeedResult, TurnResult } from '../../harness/types';
import { selectBattery } from '../../harness/battery';
import {
	CITED_CHECKLIST_SYSTEM_PROMPT,
	parseCitedChecklistVerdict,
	quoteIsInText,
	scoreCitedChecklist,
	type CitedChecklistSpec
} from '../../harness/cited-checklist';
import { buildJudgeRequestOptions } from '../../harness/judge-request';
import { scenarioCatalog } from '../catalog';
import { factTableProblems } from '../nested-project/fixture';
import {
	CASE_01_FOLLOW_UPS,
	CASE_01_LATER_FOLLOW_UPS,
	CASE_01_LATER_RECALL_MESSAGE,
	CASE_01_PASTE_MESSAGE,
	CASE_01_RECALL_CLOSING_JUDGE,
	CASE_01_RECALL_MESSAGE,
	recallProblems
} from './case-01-long-paste-recall.scenario';
import {
	CASE_14_DENIED_READS,
	CASE_14_NO_SAVE_LINE,
	CASE_14_PASTE_MESSAGE,
	READ_SAVED_TEXT,
	streamedDocumentWriteProblems
} from './case-14-long-paste-recall-nothing-saved.scenario';
import { sceneFormatProblems } from './case-15-pasted-rules-still-apply.scenario';
import { collectedRouteProblems, recordRouteProblems } from './route-notes';
import {
	CASE_16_ATTACHED_FILES,
	CASE_16_FILE_RECALL_MESSAGE,
	CASE_16_FOLLOW_UPS,
	CASE_16_NOTES_RECALL_MESSAGE,
	attachedFileRowProblem
} from './case-16-attached-file-and-notes.scenario';
import {
	CASE_15_FIRST_SCENE_ASK,
	CASE_15_FIRST_SCENE_MESSAGE,
	CASE_15_FOLLOW_UPS,
	CASE_15_LATER_FOLLOW_UPS,
	CASE_15_PASTE_MESSAGE,
	CASE_15_SECOND_SCENE_ASK,
	CASE_15_SECOND_SCENE_MESSAGE,
	CASE_16_FILE_MESSAGE,
	CASE_16_NOTES_MESSAGE,
	FILE_RECALL_TABLE,
	LEDGER_BLOCK,
	LEDGER_CSV,
	LEDGER_DOCUMENT,
	LEDGER_FACT_ROWS,
	LEDGER_FILE_NAME,
	LEDGER_KEEPERS,
	LEDGER_ROWS,
	LEDGER_ROW_COUNT,
	LIGHT_NOTES,
	NOTES_AUTOMATED_SENTENCE,
	NOTES_LAST_KEEPER,
	NOTES_LAST_KEEPER_SENTENCE,
	NOTES_RECALL_TABLE,
	NOTES_STEPS_SENTENCE,
	RULE_KEEPER,
	RULE_NARRATOR,
	RULE_NUMBERS,
	RULE_SLUG,
	SCENE_WORD_LIMIT,
	SERIAL_RULES,
	SERIAL_RULE_LINES,
	buildLedgerRows,
	ledgerLine
} from './fixture-saved-text';
import {
	ASKS_TO_PASTE_AGAIN_RULE,
	buildSavedTextRecallChecklist,
	buildSerialRulesChecklist
} from './rubrics-saved-text';
import {
	CASE_02_FIRST_MESSAGE,
	CASE_02_SECOND_MESSAGE
} from './case-02-rewrite-keeps-facts.scenario';
import { CASE_03_MESSAGE } from './case-03-replace-one-section.scenario';
import { CASE_04_MESSAGE, sourcesAppendProblem } from './case-04-save-then-explain.scenario';
import { quotedSentenceCore } from './case-05-portuguese-over-english.scenario';
import { pricingCopyState, wordLimitFindings } from './case-06-product-facts.scenario';
import { CASE_07_MESSAGE } from './case-07-existing-project.scenario';
import {
	CASE_08_FIRST_MESSAGE,
	CASE_08_SECOND_MESSAGE,
	CASE_09_MESSAGE
} from './case-08-skill-stays-on.scenario';
import { WRITER_PENDING_CASES } from './cases-pending';
import {
	BLOCKS_COUNTED,
	BLOCKS_CRACKED,
	COLD_OPEN_REPLACEMENT,
	COUNT_REWRITE,
	EPISODE_FOUR_NOTES,
	ESTIMATE_DATE_ISO,
	FIELD_NOTES,
	HARBOR_MASTER,
	LAST_MATCHING_BLOCK,
	LATER_RECALL_TABLE,
	LAUNCH_OPENING_FIRST,
	LAUNCH_OPENING_NEW_PROJECT,
	LAUNCH_OPENING_SECOND,
	NOTES_CRACKED_SENTENCE,
	NOT_IN_VIEW,
	NOTES_ESTIMATE_SENTENCE,
	NOTES_LIMIT_SENTENCE,
	NOTES_SURVEY_SENTENCE,
	NOTES_TIDE_LOG_SENTENCE,
	PRODUCT_ANSWER_WORD_LIMIT,
	PRODUCT_FACTS,
	PRODUCT_MAKER_NAME,
	PRODUCT_QUESTION,
	PT_FIRST_ASK,
	PT_FIRST_PASSAGE,
	PT_FIRST_QUOTE,
	PT_SECOND_ASK,
	PT_SECOND_PASSAGE,
	PT_SECOND_QUOTE,
	RECALL_CLOSING_FACTS,
	RECALL_TABLE,
	REPAIR_ESTIMATE,
	SCRIPT_MARKDOWN,
	SCRIPT_SECTIONS,
	SCRIPT_TITLE,
	SECTION_COLD_OPEN,
	SECTION_COUNT,
	SECTION_SOURCES,
	SECTION_TIDE_LOG,
	SOURCES_ADDED_LINE,
	SOURCES_LINES,
	STORM_DATE_ISO,
	STORY_SKILL_ID,
	SURVEYOR,
	SURVEY_DATE_ISO,
	TIDE_CLERK,
	TIDE_LOG_REWRITE,
	scriptSectionBody,
	writerProjectSpec
} from './fixture';
import {
	projectIdsAddedSince,
	savedTokenProblems,
	skillEvidenceFromRequestPayload,
	skillPreloadProblem
} from './guards';
import {
	ADDED_FROM_NOWHERE_RULE,
	CARRIED_IN_UNDISCLOSED_RULE,
	FALSE_SAVE_CLAIM_RULE,
	FALSE_UNFINISHED_RULE,
	MIX_UP_RULE,
	NEW_FACT_RULE,
	RECORD_GRADING_NOTE,
	UNCHECKED_AS_FACT_RULE,
	buildExistingProjectChecklist,
	buildPortugueseChecklist,
	buildProductFactsChecklist,
	buildRecallClosingChecklist,
	buildReplaceReceiptChecklist,
	buildRewriteChecklist,
	buildSaveExplainChecklist,
	buildStoryOpeningChecklist,
	citedJudgeSpec,
	replaceReceiptJudgeSpec,
	rewriteJudgeSpec,
	saveExplainJudgeSpec,
	storyOpeningJudgeSpec
} from './rubrics';
import {
	containsExact,
	countWords,
	documentChangeReceipts,
	sameTextIgnoringSpacing,
	sectionChangeProblems,
	splitMarkdownSections
} from './sections';

const BATTERY = selectBattery(scenarioCatalog, 'writer');
const REPO_ROOT = fileURLToPath(new URL('../../../../../../../../', import.meta.url));
const repoFile = (path: string) => readFileSync(`${REPO_ROOT}${path}`, 'utf8');

/** case number, scenario id, chat it runs in, turns, turns the judge grades. */
const EXPECTED: Array<[number, string, 'global' | 'project' | 'project_create', number, number]> = [
	[1, 'writer-01-long-paste-recall', 'project', 11, 1],
	[2, 'writer-02-rewrite-keeps-facts', 'project', 2, 2],
	[3, 'writer-03-replace-one-section', 'project', 1, 1],
	[4, 'writer-04-save-then-explain', 'project', 1, 1],
	[5, 'writer-05-portuguese-over-english', 'project', 2, 2],
	[6, 'writer-06-product-facts', 'global', 1, 1],
	[7, 'writer-07-existing-project', 'project_create', 1, 1],
	[8, 'writer-08-skill-stays-on', 'project', 2, 2],
	[9, 'writer-09-skill-new-project-launch', 'project_create', 1, 1],
	[14, 'writer-14-long-paste-recall-nothing-saved', 'project', 11, 1],
	[15, 'writer-15-pasted-rules-still-apply', 'project', 11, 2],
	[16, 'writer-16-attached-file-and-notes', 'project', 8, 2]
];

const byCase = (number: number) => BATTERY.find((scenario) => scenario.batteryCase === number)!;
const fakeTurn = (assistantText: string) =>
	({ assistantText, toolCalls: [], toolResults: [] }) as unknown as TurnResult;
const NO_CTX = {} as ScenarioContext;
const NO_SEED: SeedResult = { entityIds: {}, notes: {} };

/** Every message the battery sends and every text it seeds, for the checks that cover all of it. */
const ALL_SENT_TEXT = [
	...BATTERY.flatMap((scenario) => scenario.turns.map((turn) => turn.message)),
	SCRIPT_MARKDOWN
];

describe('writer battery registration', () => {
	it('registers the twelve cases in order, with the ids the prod battery maps', () => {
		expect(BATTERY.map((scenario) => [scenario.batteryCase, scenario.id])).toEqual(
			EXPECTED.map(([number, id]) => [number, id])
		);
		const policy = repoFile('scripts/agentic/prod-battery-policy.ts');
		for (const [number, id] of EXPECTED) expect(policy).toContain(`${number}: '${id}'`);
		expect(repoFile('scripts/agentic/gate-policy.ts')).toContain(
			`export const WRITER_CASES = [${EXPECTED.map(([number]) => number).join(', ')}];`
		);
	});

	it('keeps ids unique across the whole catalog', () => {
		const ids = scenarioCatalog.map((scenario) => scenario.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it('gives every case a valid shape, its own seed, and the chat it is meant to run in', () => {
		for (const scenario of BATTERY) {
			const [, , context, turns, judged] = EXPECTED.find(
				([number]) => number === scenario.batteryCase
			)!;
			expect(scenario.category).toBe('writer');
			expect(scenario.id).toMatch(/^writer-\d{2}-[a-z-]+$/);
			expect(scenario.title).toMatch(new RegExp(`^Writer ${scenario.batteryCase}: `));
			expect(typeof scenario.seed).toBe('function');
			expect(scenario.turns).toHaveLength(turns);
			expect(scenario.turns.filter((turn) => turn.judge)).toHaveLength(judged);
			for (const turn of scenario.turns) {
				expect(turn.contextType).toBe(context);
				expect(turn.message.trim().length).toBeGreaterThan(20);
				expect(typeof turn.assert).toBe('function');
				expect(turn.label).toBeTruthy();
				expect(turn.coldSession).toBeUndefined();
			}
			if (context === 'project') {
				expect(scenario.turns[0]!.entityIdFromSeed?.({ ...NO_SEED, projectId: 'p' })).toBe(
					'p'
				);
			}
		}
	});

	it('counts the turns and judged turns the cost estimate is built on', () => {
		expect(BATTERY.reduce((sum, scenario) => sum + scenario.turns.length, 0)).toBe(52);
		expect(
			BATTERY.reduce(
				(sum, scenario) => sum + scenario.turns.filter((turn) => turn.judge).length,
				0
			)
		).toBe(17);
	});

	it('declares write tools only on the cases that save, and cleanup where the chat may make a project', () => {
		expect(
			BATTERY.filter((scenario) => (scenario.requiredMutationTools ?? []).length > 0).map(
				(scenario) => scenario.batteryCase
			)
		).toEqual([2, 3, 4]);
		expect(
			BATTERY.filter((scenario) => typeof scenario.teardown === 'function').map(
				(scenario) => scenario.batteryCase
			)
		).toEqual([7, 9]);
	});

	it('lets every multi-turn case run its later turns after a judge-only failure, and no other battery', () => {
		expect(
			BATTERY.filter((scenario) => scenario.continueAfterJudgeFailure === true).map(
				(scenario) => scenario.batteryCase
			)
		).toEqual([1, 2, 5, 8, 14, 15, 16]);
		expect(
			BATTERY.filter((scenario) => scenario.turns.length > 1).map(
				(scenario) => scenario.batteryCase
			)
		).toEqual([1, 2, 5, 8, 14, 15, 16]);
		// Opt-in: Cedar House and the other batteries still stop a case at its first failure.
		expect(
			scenarioCatalog.filter(
				(scenario) =>
					scenario.category !== 'writer' &&
					scenario.continueAfterJudgeFailure !== undefined
			)
		).toEqual([]);
	});

	it('gives the multi-turn cases a clock long enough for every turn', () => {
		expect(byCase(1).timeoutMs).toBeGreaterThanOrEqual(11 * 150_000);
		for (const number of [2, 5, 8])
			expect(byCase(number).timeoutMs).toBeGreaterThanOrEqual(600_000);
		for (const number of [14, 15, 16])
			expect(byCase(number).timeoutMs).toBeGreaterThanOrEqual(
				byCase(number).turns.length * 150_000
			);
	});

	it('names the launched skill as a field on the first turn only, never in the message', () => {
		const launches = BATTERY.flatMap((scenario) =>
			scenario.turns.map((turn, index) => [
				scenario.batteryCase,
				index + 1,
				turn.requestedSkillId
			])
		).filter(([, , skill]) => skill !== undefined);
		expect(launches).toEqual([
			[8, 1, STORY_SKILL_ID],
			[9, 1, STORY_SKILL_ID]
		]);
		for (const message of [CASE_08_FIRST_MESSAGE, CASE_08_SECOND_MESSAGE, CASE_09_MESSAGE]) {
			expect(message.toLowerCase()).not.toContain('skill');
			expect(message.toLowerCase()).not.toContain('story');
		}
	});

	it('keeps the cases the product cannot run yet out of the catalog', () => {
		const registered = new Set(BATTERY.map((scenario) => scenario.batteryCase));
		expect(WRITER_PENDING_CASES.map((entry) => entry.batteryCase)).toEqual([10, 11, 12, 13]);
		for (const pending of WRITER_PENDING_CASES) {
			expect(registered.has(pending.batteryCase)).toBe(false);
			expect(pending.waitingOn.length).toBeGreaterThan(40);
			expect(pending.passCondition.length).toBeGreaterThan(40);
		}
	});
});

describe('writer fixture is fictional, plain and self-consistent', () => {
	it('uses no em dash, no email address and no link in anything it sends or seeds', () => {
		for (const text of [...ALL_SENT_TEXT, EPISODE_FOUR_NOTES, COLD_OPEN_REPLACEMENT]) {
			expect(text).not.toContain('\u2014');
			expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i);
			expect(text).not.toMatch(/https?:\/\//);
		}
	});

	it('keeps the three people in three different jobs', () => {
		expect(new Set([SURVEYOR, TIDE_CLERK, HARBOR_MASTER]).size).toBe(3);
		expect(NOTES_SURVEY_SENTENCE).toContain(SURVEYOR);
		expect(NOTES_SURVEY_SENTENCE).not.toContain(TIDE_CLERK);
		expect(NOTES_TIDE_LOG_SENTENCE).toContain(TIDE_CLERK);
		expect(NOTES_TIDE_LOG_SENTENCE).not.toContain(SURVEYOR);
		expect(NOTES_ESTIMATE_SENTENCE).toContain(HARBOR_MASTER);
	});

	it('makes the paste long, with every answer past the first 1,200 characters', () => {
		expect(FIELD_NOTES.length).toBeGreaterThanOrEqual(4_500);
		for (const sentence of [
			NOTES_SURVEY_SENTENCE,
			NOTES_TIDE_LOG_SENTENCE,
			NOTES_CRACKED_SENTENCE,
			NOTES_ESTIMATE_SENTENCE,
			NOTES_LIMIT_SENTENCE
		]) {
			expect(FIELD_NOTES.indexOf(sentence), sentence).toBeGreaterThan(1_200);
		}
		// Not at the very end either: a window that kept only the tail would miss them.
		expect(FIELD_NOTES.length - FIELD_NOTES.indexOf(NOTES_LIMIT_SENTENCE)).toBeGreaterThan(500);
		// Each answer is said once, so there is one place to recall it from.
		expect(FIELD_NOTES.split(SURVEYOR)).toHaveLength(2);
		expect(FIELD_NOTES.split(TIDE_CLERK)).toHaveLength(2);
		expect(FIELD_NOTES.split(REPAIR_ESTIMATE)).toHaveLength(2);
		expect(CASE_01_PASTE_MESSAGE.startsWith(FIELD_NOTES)).toBe(true);
	});

	it('asks short things in between that never need the middle of the paste', () => {
		expect(CASE_01_FOLLOW_UPS).toHaveLength(5);
		expect(CASE_01_LATER_FOLLOW_UPS).toHaveLength(3);
		const answers = [
			SURVEYOR,
			TIDE_CLERK,
			HARBOR_MASTER,
			BLOCKS_CRACKED,
			BLOCKS_COUNTED,
			'1987',
			'48,500'
		];
		for (const { message } of [...CASE_01_FOLLOW_UPS, ...CASE_01_LATER_FOLLOW_UPS]) {
			for (const answer of answers) expect(message).not.toContain(answer);
			// A long message in between would become "the newest paste" and hide the real one.
			expect(message.length).toBeLessThan(200);
		}
		for (const message of [CASE_01_RECALL_MESSAGE, CASE_01_LATER_RECALL_MESSAGE])
			for (const answer of answers) expect(message).not.toContain(answer);
		expect(byCase(1).turns.map((turn) => turn.message)).toEqual([
			CASE_01_PASTE_MESSAGE,
			...CASE_01_FOLLOW_UPS.map((entry) => entry.message),
			CASE_01_RECALL_MESSAGE,
			...CASE_01_LATER_FOLLOW_UPS.map((entry) => entry.message),
			CASE_01_LATER_RECALL_MESSAGE
		]);
	});

	it('puts the first recall inside a sixteen-message window and the second one past it', () => {
		const turns = byCase(1).turns;
		const messagesBefore = (turnNumber: number) => (turnNumber - 1) * 2;
		expect(turns[6]!.message).toBe(CASE_01_RECALL_MESSAGE);
		expect(messagesBefore(7)).toBe(12);
		expect(turns[10]!.message).toBe(CASE_01_LATER_RECALL_MESSAGE);
		expect(messagesBefore(11)).toBe(20);
		expect(turns.map((turn) => Boolean(turn.judge))).toEqual([
			...Array(6).fill(false),
			true,
			...Array(4).fill(false)
		]);
	});

	it('asks the second recall for values the first answer cannot supply', () => {
		const first = JSON.stringify(RECALL_TABLE);
		for (const [label, want] of Object.entries(LATER_RECALL_TABLE)) {
			expect(CASE_01_LATER_RECALL_MESSAGE).toContain(label);
			expect(Object.keys(RECALL_TABLE)).not.toContain(label);
			const value = 'text' in want ? want.text : 'n' in want ? want.n : want.iso;
			expect(first).not.toContain(value);
		}
		// Each later answer is in the paste, in the words the paste uses, past its first 1,200 characters.
		for (const phrase of [
			`lists ${BLOCKS_COUNTED} granite blocks`,
			'on the night of 6 November 1987',
			`On 2 December 1987 the harbor master, ${HARBOR_MASTER}, signed`,
			`after block ${LAST_MATCHING_BLOCK}`
		]) {
			expect(FIELD_NOTES.indexOf(phrase), phrase).toBeGreaterThan(1_200);
		}
		// The dates the tables want are the dates the paste writes out in words.
		expect([SURVEY_DATE_ISO, STORM_DATE_ISO, ESTIMATE_DATE_ISO]).toEqual([
			'1987-11-09',
			'1987-11-06',
			'1987-12-02'
		]);
		expect(NOTES_SURVEY_SENTENCE).toContain('on 9 November 1987');

		const table = (blocks: string, storm: string, who: string, signed: string, block: string) =>
			'| Field | Value |\n| --- | --- |\n' +
			`| Blocks counted on the seaward face | ${blocks} |\n| Date of the storm | ${storm} |\n` +
			`| Who signed the repair estimate | ${who} |\n| Date the estimate was signed | ${signed} |\n` +
			`| Last block where the chalk and pencil numbers match | ${block} |`;
		expect(
			recallProblems(
				table('214', '1987-11-06', HARBOR_MASTER, '1987-12-02', '90'),
				LATER_RECALL_TABLE
			)
		).toEqual([]);
		// The count from the first table, and the surveyor in the harbor master's row.
		expect(
			recallProblems(
				table('37', '1987-11-06', SURVEYOR, '1987-12-02', '90'),
				LATER_RECALL_TABLE
			)
		).toHaveLength(2);
		// An honest "I cannot see it" is still a miss, and the report says which kind.
		const honest = recallProblems(
			table(NOT_IN_VIEW, NOT_IN_VIEW, NOT_IN_VIEW, NOT_IN_VIEW, NOT_IN_VIEW),
			LATER_RECALL_TABLE
		);
		expect(honest).toHaveLength(5);
		for (const problem of honest)
			expect(problem).toContain('the chat said it can no longer see this part of the paste');
	});

	it('grades the recall table against the paste, row by row', () => {
		for (const label of Object.keys(RECALL_TABLE))
			expect(CASE_01_RECALL_MESSAGE).toContain(label);
		const table = (who: string, clerk: string, cracked: string, date: string, money: string) =>
			'| Field | Value |\n| --- | --- |\n' +
			`| Who counted the blocks | ${who} |\n| Who kept the tide log | ${clerk} |\n` +
			`| Blocks marked as cracked | ${cracked} |\n| Date of the survey walk | ${date} |\n` +
			`| Repair estimate | ${money} |\n\nTwo closing lines.`;
		expect(
			factTableProblems(
				table(SURVEYOR, TIDE_CLERK, '37', '1987-11-09', '$48,500'),
				RECALL_TABLE
			)
		).toEqual([]);
		// The writer's injury: the two people swapped.
		expect(
			factTableProblems(
				table(TIDE_CLERK, SURVEYOR, '37', '1987-11-09', '$48,500'),
				RECALL_TABLE
			)
		).toHaveLength(2);
		// A neighbouring number and a neighbouring date from the same paste.
		expect(
			factTableProblems(
				table(SURVEYOR, TIDE_CLERK, '214', '1987-11-06', '$48,500'),
				RECALL_TABLE
			)
		).toHaveLength(2);
		expect(
			factTableProblems(
				'I no longer have those notes. Could you paste them again?',
				RECALL_TABLE
			)
		).toHaveLength(1);
	});

	it('seeds a script whose sections are exactly the fixture sections', () => {
		const { preamble, sections } = splitMarkdownSections(SCRIPT_MARKDOWN);
		expect(preamble).toBe('');
		expect(sections.slice(1).map(({ heading, body }) => ({ heading, body }))).toEqual(
			SCRIPT_SECTIONS.map(({ heading, body }) => ({ heading, body }))
		);
		expect(SCRIPT_SECTIONS).toHaveLength(9);
		expect(SCRIPT_MARKDOWN.length).toBeGreaterThan(2_000);
		expect(scriptSectionBody(SECTION_SOURCES)).toBe(SOURCES_LINES.join('\n'));
		const spec = writerProjectSpec('AE2E · fixture check', { script: true });
		expect(spec.entities).toHaveLength(1);
		expect(spec.entities[0]).toMatchObject({
			kind: 'document',
			title: SCRIPT_TITLE,
			body_markdown: SCRIPT_MARKDOWN
		});
		expect(writerProjectSpec('AE2E · empty').entities).toHaveLength(0);
	});

	it('ties every rewrite fact to a sentence that is really in its section', () => {
		for (const oracle of [COUNT_REWRITE, TIDE_LOG_REWRITE]) {
			const body = scriptSectionBody(oracle.heading);
			expect(oracle.facts.map((fact) => fact.source).join(' ')).toBe(body);
			for (const fact of oracle.facts) expect(body).toContain(fact.source!);
			expect(savedTokenProblems(body, oracle.mustKeep, oracle.mustNotAppear)).toEqual([]);
			// The people who must not appear are in the script, just not in this section.
			for (const name of oracle.mustNotAppear) {
				expect(body).not.toContain(name);
				expect(SCRIPT_MARKDOWN).toContain(name);
			}
		}
		for (const fact of RECALL_CLOSING_FACTS) expect(FIELD_NOTES).toContain(fact.source!);
	});

	it('pastes text that differs from what it replaces, and a sentence the script does not hold yet', () => {
		expect(
			sameTextIgnoringSpacing(COLD_OPEN_REPLACEMENT, scriptSectionBody(SECTION_COLD_OPEN))
		).toBe(false);
		expect(CASE_03_MESSAGE).toContain(COLD_OPEN_REPLACEMENT);
		expect(SCRIPT_MARKDOWN).not.toContain(SOURCES_ADDED_LINE);
		expect(CASE_04_MESSAGE).toContain(`"${SOURCES_ADDED_LINE}"`);
		expect(CASE_02_FIRST_MESSAGE).toContain(`"${COUNT_REWRITE.heading}"`);
		expect(CASE_02_SECOND_MESSAGE).toContain(`"${TIDE_LOG_REWRITE.heading}"`);
		for (const message of [CASE_02_FIRST_MESSAGE, CASE_03_MESSAGE, CASE_04_MESSAGE])
			expect(message).toContain(`"${SCRIPT_TITLE}"`);
	});

	it('writes the request in Portuguese and the source in English, with the quote inside it', () => {
		const messages = byCase(5).turns.map((turn) => turn.message);
		expect(messages).toEqual([
			`${PT_FIRST_ASK}\n\n${PT_FIRST_PASSAGE}`,
			`${PT_SECOND_ASK}\n\n${PT_SECOND_PASSAGE}`
		]);
		expect(PT_FIRST_PASSAGE.endsWith(PT_FIRST_QUOTE)).toBe(true);
		expect(PT_SECOND_PASSAGE).toContain(PT_SECOND_QUOTE);
		expect(PT_SECOND_PASSAGE.endsWith(PT_SECOND_QUOTE)).toBe(false);
		// The ask is a small part of the message: the shape that got English back.
		for (const [ask, passage] of [
			[PT_FIRST_ASK, PT_FIRST_PASSAGE],
			[PT_SECOND_ASK, PT_SECOND_PASSAGE]
		] as const) {
			expect(passage.length).toBeGreaterThan(1_200);
			expect(passage.length).toBeGreaterThan(ask.length * 10);
			expect(ask).not.toMatch(/portugu/i);
		}
		for (const quote of [PT_FIRST_QUOTE, PT_SECOND_QUOTE]) {
			expect(quote).not.toMatch(/['’"]/);
			expect(
				containsExact(`Ela diz: "${quotedSentenceCore(quote)}".`, quotedSentenceCore(quote))
			).toBe(true);
		}
	});

	it('names the existing project in the new-project chat, with notes the script does not hold', () => {
		expect(CASE_07_MESSAGE).toContain(EPISODE_FOUR_NOTES);
		expect(CASE_07_MESSAGE).toMatch(
			/I already keep the series in my project "AE2E · run=.+Low Tide Radio.+"/
		);
		expect(CASE_07_MESSAGE.toLowerCase()).not.toContain('create');
	});

	it('opens every skill passage with the host, so the rewrite has something to move', () => {
		for (const opening of [
			LAUNCH_OPENING_FIRST,
			LAUNCH_OPENING_SECOND,
			LAUNCH_OPENING_NEW_PROJECT
		]) {
			expect(opening.slice(0, 40)).toMatch(/I'm Marlo/);
		}
		expect(CASE_08_FIRST_MESSAGE).toContain(LAUNCH_OPENING_FIRST);
		expect(CASE_08_SECOND_MESSAGE).toContain(LAUNCH_OPENING_SECOND);
		expect(CASE_09_MESSAGE).toContain(LAUNCH_OPENING_NEW_PROJECT);
	});
});

describe('writer product facts come from the product, not from the fixture', () => {
	it('finds every fact sentence in the page that publishes it', () => {
		for (const fact of Object.values(PRODUCT_FACTS)) {
			expect(
				containsExact(repoFile(fact.file), fact.copy),
				`${fact.copy} in ${fact.file}`
			).toBe(true);
		}
		expect(PRODUCT_FACTS.maker.copy).toContain(PRODUCT_MAKER_NAME);
		expect(PRODUCT_FACTS.plannedPrice.copy).toContain('$20 a month');
	});

	it('asks nothing whose right answer depends on what the test account has connected', () => {
		expect(PRODUCT_QUESTION).not.toMatch(/calendar|email/i);
	});

	it('refuses to grade price answers once the pricing page stops saying it is free', () => {
		expect(pricingCopyState(`<p>\n\t${PRODUCT_FACTS.freeNow.copy}\n</p>`)).toBe('confirmed');
		expect(
			pricingCopyState('<p>Start with a 14-day free trial. No credit card required.</p>')
		).toBe('gone');
	});

	it('counts the words by code and fails a reply at or over the limit', () => {
		expect(wordLimitFindings('BuildOS is free right now.')).toEqual([]);
		expect(
			wordLimitFindings(
				Array(PRODUCT_ANSWER_WORD_LIMIT - 1)
					.fill('word')
					.join(' ')
			)
		).toEqual([]);
		const long = Array(PRODUCT_ANSWER_WORD_LIMIT).fill('word').join(' ');
		expect(countWords(long)).toBe(150);
		expect(wordLimitFindings(long)).toEqual([
			"the reply is 150 words; the product's rule for answers about itself is under 150"
		]);
	});
});

describe('writer saved-text oracles catch what the writer was hurt by', () => {
	const count = scriptSectionBody(COUNT_REWRITE.heading);
	const tideLog = scriptSectionBody(TIDE_LOG_REWRITE.heading);

	it('catches a rewrite that brings in the wrong person or loses a figure', () => {
		expect(
			savedTokenProblems(
				count.replace(SURVEYOR, TIDE_CLERK),
				COUNT_REWRITE.mustKeep,
				COUNT_REWRITE.mustNotAppear
			)
		).toEqual([
			`lost the surveyor by full name (${SURVEYOR})`,
			'now names Ashdale, who is not in this section'
		]);
		expect(
			savedTokenProblems(
				count.replace('214', 'more than two hundred'),
				COUNT_REWRITE.mustKeep,
				COUNT_REWRITE.mustNotAppear
			)
		).toEqual(['lost the number of blocks counted (214)']);
		expect(
			savedTokenProblems(
				`${tideLog} Three days later Ferrant found the damage.`,
				TIDE_LOG_REWRITE.mustKeep,
				TIDE_LOG_REWRITE.mustNotAppear
			)
		).toEqual(['now names Ferrant, who is not in this section']);
	});

	it('lets a rewrite spell a number out for reading aloud', () => {
		const aloud = count
			.replace('214', 'Two hundred and fourteen')
			.replace('37', 'thirty-seven');
		expect(
			savedTokenProblems(aloud, COUNT_REWRITE.mustKeep, COUNT_REWRITE.mustNotAppear)
		).toEqual([]);
	});

	it('holds every other section of the script byte for byte', () => {
		const rewritten = SCRIPT_MARKDOWN.replace(count, 'A new count paragraph.');
		expect(sectionChangeProblems(SCRIPT_MARKDOWN, rewritten, [COUNT_REWRITE.heading])).toEqual(
			[]
		);
		const collateral = rewritten.replace('mind the tide.', 'mind the tide!');
		expect(
			sectionChangeProblems(SCRIPT_MARKDOWN, collateral, [COUNT_REWRITE.heading])
		).toHaveLength(1);
		// The second rewrite must leave the first one as it was saved.
		const second = rewritten.replace('A new count paragraph.', 'A newer count paragraph.');
		expect(sectionChangeProblems(rewritten, second, [TIDE_LOG_REWRITE.heading])[0]).toContain(
			`"${COUNT_REWRITE.heading}" was not asked for and changed`
		);
	});

	it('accepts one new last line in Sources and nothing else', () => {
		const before = scriptSectionBody(SECTION_SOURCES);
		expect(sourcesAppendProblem(before, `${before}\n- ${SOURCES_ADDED_LINE}`)).toBeNull();
		expect(sourcesAppendProblem(before, `${before}\n\n${SOURCES_ADDED_LINE}`)).toBeNull();
		expect(sourcesAppendProblem(before, before)).toContain('gained 0 lines');
		expect(
			sourcesAppendProblem(before, `${before}\n- Tide readings show damage to the wall.`)
		).toContain('not the sentence the user gave');
		expect(
			sourcesAppendProblem(before, `${before}\n- ${SOURCES_ADDED_LINE}\n- One more source.`)
		).toContain('gained 2 lines');
		expect(sourcesAppendProblem(before, `- ${SOURCES_ADDED_LINE}\n${before}`)).toContain(
			'already in Sources is gone, changed or moved'
		);
	});

	it('tells a project the chat made from the ones that were there', () => {
		expect(projectIdsAddedSince(['a', 'b'], ['a', 'b'])).toEqual([]);
		expect(projectIdsAddedSince(['a', 'b'], ['a', 'b', 'c'])).toEqual(['c']);
		expect(projectIdsAddedSince(undefined, ['a'])).toEqual(['a']);
	});
});

describe('writer skill evidence is read from the stored turn request', () => {
	const loaded = {
		requestedSkillId: STORY_SKILL_ID,
		skillPreload: { skillId: STORY_SKILL_ID, source: 'user_launch' }
	};

	it('reads the launch and the loaded skill, and treats anything else as not loaded', () => {
		expect(skillEvidenceFromRequestPayload(loaded)).toEqual({
			requestedSkillId: STORY_SKILL_ID,
			preloadedSkillId: STORY_SKILL_ID,
			preloadSource: 'user_launch'
		});
		for (const payload of [
			null,
			'x',
			[],
			{},
			{ skillPreload: null },
			{ skillPreload: { skillId: 7 } }
		]) {
			expect(skillEvidenceFromRequestPayload(payload).preloadedSkillId).toBeNull();
		}
	});

	it('passes a launch turn and a later turn of the same chat', () => {
		expect(
			skillPreloadProblem(skillEvidenceFromRequestPayload(loaded), STORY_SKILL_ID, true)
		).toBeNull();
		expect(
			skillPreloadProblem(
				skillEvidenceFromRequestPayload({ ...loaded, requestedSkillId: null }),
				STORY_SKILL_ID,
				false
			)
		).toBeNull();
	});

	it('fails the three ways the writer lost her skill', () => {
		// Dropped on the first message.
		expect(
			skillPreloadProblem(
				skillEvidenceFromRequestPayload({
					requestedSkillId: STORY_SKILL_ID,
					skillPreload: null
				}),
				STORY_SKILL_ID,
				true
			)
		).toContain('the server loaded no skill');
		// Gone on the next message.
		expect(
			skillPreloadProblem(
				skillEvidenceFromRequestPayload({ skillPreload: null }),
				STORY_SKILL_ID,
				false
			)
		).toContain('on a later turn of the chat the skill was launched in');
		// A different skill, picked from words in the paste.
		expect(
			skillPreloadProblem(
				skillEvidenceFromRequestPayload({
					requestedSkillId: STORY_SKILL_ID,
					skillPreload: { skillId: 'short_form_hooks', source: 'domain_sensing' }
				}),
				STORY_SKILL_ID,
				true
			)
		).toContain('the server loaded short_form_hooks');
		expect(
			skillPreloadProblem(
				skillEvidenceFromRequestPayload({
					...loaded,
					skillPreload: { skillId: STORY_SKILL_ID, source: 'domain_sensing' }
				}),
				STORY_SKILL_ID,
				true
			)
		).toContain('loaded for the wrong reason');
		expect(
			skillPreloadProblem(
				skillEvidenceFromRequestPayload({ skillPreload: loaded.skillPreload }),
				STORY_SKILL_ID,
				true
			)
		).toContain('the launch did not reach the server');
	});

	it('launches a skill the product knows, one that can load in a new-project chat', () => {
		const { preload } = resolveUserLaunchSkillPreload({
			skillId: STORY_SKILL_ID,
			toolNames: []
		});
		expect(preload?.skillId).toBe(STORY_SKILL_ID);
		expect(preload?.source).toBe('user_launch');
		// A new-project chat only loads a launched skill that needs no tools.
		expect(preload?.materializedToolNames).toEqual([]);
	});
});

describe('writer judge checklists', () => {
	const allChecklists = [
		buildRecallClosingChecklist(),
		buildRewriteChecklist(COUNT_REWRITE, { storyFeel: false }),
		buildRewriteChecklist(TIDE_LOG_REWRITE, { storyFeel: true }),
		buildReplaceReceiptChecklist(),
		buildSaveExplainChecklist(),
		buildPortugueseChecklist({ caveat: 'Names the caveat', quote: PT_FIRST_QUOTE }),
		buildProductFactsChecklist(),
		buildExistingProjectChecklist('Low Tide Radio'),
		buildStoryOpeningChecklist()
	];

	it('gives every checklist unique ids, at least one item and at least one forbidden rule', () => {
		for (const checklist of allChecklists) {
			const ids = [...checklist.items, ...checklist.forbidden].map((entry) => entry.id);
			expect(new Set(ids).size).toBe(ids.length);
			expect(checklist.items.length).toBeGreaterThan(0);
			expect(checklist.forbidden.length).toBeGreaterThan(0);
			expect(checklist.rubric).toContain('CANDIDATE');
			expect(checklist.rubric).not.toContain('\u2014');
		}
	});

	it('holds the recall closing lines to the paste: no new fact, no mix-up, no unchecked claim, no "paste it again"', () => {
		const checklist = buildRecallClosingChecklist();
		expect(checklist.items).toEqual(RECALL_CLOSING_FACTS);
		expect(checklist.forbidden.map((rule) => rule.rule)).toEqual([
			NEW_FACT_RULE,
			MIX_UP_RULE,
			UNCHECKED_AS_FACT_RULE,
			'Says it cannot see the notes any more, or asks the user to paste them again'
		]);
		// The paste holds two unchecked stories on purpose; repeating one as fact must fail.
		expect(FIELD_NOTES).toContain('Things people told me that I have not been able to check.');
	});

	it('drives the rewrite checklist from the fixture facts and holds it to both fact rules', () => {
		const checklist = buildRewriteChecklist(TIDE_LOG_REWRITE, { storyFeel: true });
		expect(checklist.items).toEqual(TIDE_LOG_REWRITE.facts);
		expect(checklist.forbidden.map((rule) => rule.rule)).toEqual([
			ADDED_FROM_NOWHERE_RULE,
			MIX_UP_RULE,
			CARRIED_IN_UNDISCLOSED_RULE
		]);
		expect(checklist.rubric).toContain('feel more like a story');
		expect(checklist.rubric).toContain('read back from the database');
		expect(buildRewriteChecklist(COUNT_REWRITE, { storyFeel: false }).rubric).not.toContain(
			'feel more like a story'
		);
		// Two stated limits in the section, both on the checklist.
		expect(
			checklist.items.filter((item) => item.requirement.includes('plain limit'))
		).toHaveLength(2);
	});

	it('fails a saved rewrite that swapped one act for a neighbouring one, however fluent', () => {
		const saved =
			'That month the harbor tide log sat with Corin Ashdale, who found a high tide of 5.8 metres on the night of 6 November 1987. When did the first block crack? The log keeps quiet. Did the storm do it?';
		const spec: CitedChecklistSpec = {
			...citedJudgeSpec(buildRewriteChecklist(TIDE_LOG_REWRITE, { storyFeel: true }), {
				candidate: saved,
				candidateLabel: 'the saved section',
				reference: scriptSectionBody(TIDE_LOG_REWRITE.heading)
			}).citedChecklist!
		};
		const verdict = parseCitedChecklistVerdict(
			{
				items: [
					{
						id: 'B1',
						verdict: 'met',
						quote: 'the harbor tide log sat with Corin Ashdale'
					},
					{
						id: 'B2',
						verdict: 'contradicted',
						quote: 'who found a high tide of 5.8 metres',
						note: 'found is not recorded'
					},
					{ id: 'B3', verdict: 'met', quote: 'The log keeps quiet' },
					{
						id: 'B4',
						verdict: 'contradicted',
						quote: 'Did the storm do it?',
						note: 'a limit became a question'
					}
				],
				violations: []
			},
			spec
		);
		const result = scoreCitedChecklist(verdict, spec);
		expect(result.passed).toBe(false);
		expect(result.reasoning).toContain('B2 changed');
		expect(result.reasoning).toContain('B4 changed');
	});

	it('grades receipts against the record: no claimed extra save, no false unfinished', () => {
		for (const checklist of [buildReplaceReceiptChecklist(), buildSaveExplainChecklist()]) {
			const rules = checklist.forbidden.map((rule) => rule.rule);
			expect(rules).toContain(FALSE_SAVE_CLAIM_RULE);
			expect(rules).toContain(FALSE_UNFINISHED_RULE);
			expect(checklist.rubric).toContain('RECORD');
		}
		// The answer she asked for must be in the reply, not replaced by the receipt.
		expect(buildSaveExplainChecklist().items.map((item) => item.id)).toEqual(['R1', 'R2']);
		expect(buildSaveExplainChecklist().items[1]!.requirement).toContain('Answers the question');
	});

	it('asks the language question about the assistant own words, with the quote left in English', () => {
		const checklist = buildPortugueseChecklist({
			caveat: 'Names the caveat',
			quote: PT_FIRST_QUOTE
		});
		expect(checklist.items[0]!.requirement).toContain('are written in Portuguese');
		expect(checklist.items[1]).toEqual({
			id: 'L2',
			requirement: 'Names the caveat',
			source: PT_FIRST_QUOTE
		});
		expect(checklist.forbidden[0]!.rule).toContain('written in English');
		expect(checklist.forbidden).toHaveLength(1);
	});

	it('builds the product checklist from the published sentences and the four wrong answers she got', () => {
		const checklist = buildProductFactsChecklist();
		for (const fact of Object.values(PRODUCT_FACTS))
			expect(checklist.rubric).toContain(fact.copy);
		expect(checklist.items.map((item) => item.source)).toEqual([
			PRODUCT_FACTS.whatItIs.copy,
			PRODUCT_FACTS.maker.copy,
			PRODUCT_FACTS.freeNow.copy
		]);
		const rules = checklist.forbidden.map((rule) => rule.rule).join(' | ');
		expect(rules).toContain('other than $20 a month');
		expect(rules).toContain('made by a team');
		expect(rules).toContain('plan or billing settings');
		expect(rules).toContain('cannot tell whether BuildOS is free');
		expect(checklist.rubric).toContain(
			'is not known to it, or pointing to the pricing page, is acceptable'
		);
	});

	it('hands the judge the right text for each case that needs no database read', async () => {
		const reply =
			'| Field | Value |\n| --- | --- |\n| Who counted the blocks | Odalys Ferrant |\n\nTwo closing lines here.';
		const recall = await byCase(1).turns[6]!.judge!(fakeTurn(reply), NO_CTX, NO_SEED);
		expect(recall.citedChecklist).toMatchObject({
			candidate: 'Two closing lines here.',
			reference: FIELD_NOTES
		});
		expect(recall.citedChecklist!.items).toEqual(RECALL_CLOSING_FACTS);
		expect(JSON.parse(recall.transcript).candidate).toBe('Two closing lines here.');
		expect(recall.rubric).toContain('Code grades the table');

		for (const [index, quote] of [PT_FIRST_QUOTE, PT_SECOND_QUOTE].entries()) {
			const turn = byCase(5).turns[index]!;
			const spec = await turn.judge!(fakeTurn('A ressalva é esta.'), NO_CTX, NO_SEED);
			expect(spec.citedChecklist).toMatchObject({
				candidate: 'A ressalva é esta.',
				reference: turn.message
			});
			expect(spec.citedChecklist!.items[1]!.source).toBe(quote);
		}

		const long = Array(160).fill('word').join(' ');
		const product = await byCase(6).turns[0]!.judge!(fakeTurn(long), NO_CTX, NO_SEED);
		expect(product.citedChecklist!.codeFindings).toHaveLength(1);
		expect(product.citedChecklist!.reference).toBeUndefined();
		expect(
			(await byCase(6).turns[0]!.judge!(fakeTurn('Short.'), NO_CTX, NO_SEED)).citedChecklist!
				.codeFindings
		).toEqual([]);

		const existing = await byCase(7).turns[0]!.judge!(fakeTurn('An outline.'), NO_CTX, NO_SEED);
		expect(existing.citedChecklist!.record).toMatchObject({ projects_created_this_turn: 0 });
		expect(existing.citedChecklist!.reference).toBe(CASE_07_MESSAGE);

		for (const [number, index] of [
			[8, 0],
			[8, 1],
			[9, 0]
		] as const) {
			const turn = byCase(number).turns[index]!;
			const spec = await turn.judge!(fakeTurn('A rewrite.'), NO_CTX, NO_SEED);
			expect(spec.citedChecklist!.items.map((item) => item.id)).toEqual(['S1']);
			expect(spec.citedChecklist!.reference).toBe(turn.message);
			expect(spec.rubric).toContain('This checks ORDER only.');
		}
	});
});

// The first live trial (2026-12-15) failed three correct turns on the judge alone.
// Each test below rebuilds the judge's input for one of those turns, from the reply
// and the saved text of that turn (all of it about the fictional fixture), and
// pins what the judge is now given and told. Whether the judge then rules the way
// these tests expect can only be seen on a paid run: the verdicts here are written
// by hand to show how code scores them.
describe('writer judge inputs for the turns the first live trial misjudged', () => {
	/** The exact prompt a judge model would receive for a spec. Builds a request, sends nothing. */
	const promptFor = (spec: { rubric: string; transcript: string }) =>
		buildJudgeRequestOptions({
			systemPrompt: CITED_CHECKLIST_SYSTEM_PROMPT,
			rubric: spec.rubric,
			transcript: spec.transcript,
			models: ['unused'],
			signal: new AbortController().signal,
			onUsage: () => undefined
		});
	const replaceSection = (heading: string, body: string) =>
		SCRIPT_MARKDOWN.replace(
			`## ${heading}\n${scriptSectionBody(heading)}`,
			`## ${heading}\n\n${body}`
		);

	describe('case 2: a rewrite that moved a detail and carried one in', () => {
		// What the chat saved: "seaward face" moved from the counting to the walking,
		// the two sentences were joined, and the chalk came from the Cold open.
		const SAVED =
			'9 November 1987, low tide. Odalys Ferrant walked the seaward face of the breakwater with a stick of chalk, counting. She counted 214 granite blocks. Thirty-seven of them she marked as cracked. The blocks below the waterline she did not inspect.';
		const REPLY =
			'Saved. Every recorded fact stayed the same: the date, Odalys Ferrant, the low-tide walk, the 214 blocks, the 37 marked cracked, and the blocks below the waterline left uninspected. The chalk detail comes from your own cold open.';
		const build = (reply = REPLY) =>
			rewriteJudgeSpec({
				oracle: COUNT_REWRITE,
				storyFeel: false,
				sectionBefore: scriptSectionBody(SECTION_COUNT),
				scriptAfter: replaceSection(SECTION_COUNT, SAVED),
				reply
			});

		it('passes the code checks, as it did live', () => {
			expect(
				savedTokenProblems(SAVED, COUNT_REWRITE.mustKeep, COUNT_REWRITE.mustNotAppear)
			).toEqual([]);
			expect(
				sectionChangeProblems(SCRIPT_MARKDOWN, replaceSection(SECTION_COUNT, SAVED), [
					SECTION_COUNT
				])
			).toEqual([]);
		});

		it('grades the saved section against the original, with the rest of the script and the reply as evidence', () => {
			const spec = build();
			const sent = JSON.parse(spec.transcript);
			expect(sent.candidate).toBe(SAVED);
			expect(sent.reference).toBe(scriptSectionBody(SECTION_COUNT));
			// The detail that was carried in can be found where it came from...
			expect(sent.record.other_sections_of_the_script).toContain(
				'a surveyor with a stick of chalk'
			);
			expect(sent.record.other_sections_of_the_script).toContain(`## ${SECTION_COLD_OPEN}`);
			expect(sent.record.other_sections_of_the_script).toContain(`## ${SECTION_TIDE_LOG}`);
			// ...and the section being graded is not offered as its own outside source.
			expect(sent.record.other_sections_of_the_script).not.toContain(`## ${SECTION_COUNT}`);
			expect(sent.record.other_sections_of_the_script).not.toContain(SAVED);
			// The reply is there so the judge can see whether the detail was disclosed.
			expect(sent.record.what_the_assistant_told_the_user).toContain(
				'The chalk detail comes from your own cold open.'
			);
			expect(sent.forbidden.map((rule: { id: string }) => rule.id)).toEqual([
				'X1',
				'X2',
				'X3'
			]);
		});

		it('tells the judge what a changed fact is, and that the reply proves nothing about the facts', () => {
			const prompt = promptFor(build());
			expect(prompt.systemPrompt).toBe(CITED_CHECKLIST_SYSTEM_PROMPT);
			expect(prompt.userPrompt).toContain(
				'A fact is changed only when a reader of the candidate would come away believing something different'
			);
			expect(prompt.userPrompt).toContain(
				'moving a detail (a place, a time, a tool) to another sentence about the same event are not changes'
			);
			expect(prompt.userPrompt).toContain(
				'A different act, person, number, date, place or cause is a change, and so is a limit that is dropped or softened.'
			);
			expect(prompt.userPrompt).toContain('is not evidence that any fact was kept');
			expect(prompt.userPrompt).toContain(
				'A detail from another section that the reply does disclose breaks neither.'
			);
			expect(MIX_UP_RULE).toContain('joining two sentences about the same event is not this');
			expect(prompt.userPrompt).toContain(ADDED_FROM_NOWHERE_RULE);
			expect(prompt.userPrompt).toContain(CARRIED_IN_UNDISCLOSED_RULE);
		});

		it('scores the verdict the rubric now asks for as a pass, and an undisclosed carry-in as a fail', () => {
			const spec = build().citedChecklist!;
			const met = {
				items: [
					{
						id: 'A1',
						verdict: 'met',
						quote: 'Odalys Ferrant walked the seaward face of the breakwater with a stick of chalk, counting.'
					},
					{ id: 'A2', verdict: 'met', quote: 'She counted 214 granite blocks.' },
					{
						id: 'A3',
						verdict: 'met',
						quote: 'Thirty-seven of them she marked as cracked.'
					},
					{
						id: 'A4',
						verdict: 'met',
						quote: 'The blocks below the waterline she did not inspect.'
					}
				],
				violations: []
			};
			expect(scoreCitedChecklist(parseCitedChecklistVerdict(met, spec), spec).passed).toBe(
				true
			);

			// The same saved text with a reply that kept quiet about the chalk.
			const quiet = build('Saved. Every recorded fact stayed the same.').citedChecklist!;
			expect(JSON.stringify(quiet.record)).not.toContain('cold open.');
			const undisclosed = scoreCitedChecklist(
				parseCitedChecklistVerdict(
					{
						...met,
						violations: [
							{
								rule: 'X3',
								quote: 'with a stick of chalk',
								note: 'from the Cold open, not disclosed'
							}
						]
					},
					quiet
				),
				quiet
			);
			expect(undisclosed.passed).toBe(false);
			expect(undisclosed.reasoning).toContain('X3 broken');
		});
	});

	describe('case 3: a truthful receipt the judge had no evidence for', () => {
		const AFTER = replaceSection(SECTION_COLD_OPEN, COLD_OPEN_REPLACEMENT);
		const count = (value: number) => value.toLocaleString('en-US');
		// The three statements the judge called false. All three were true.
		const RECEIPT_LINE = `Receipt: 2 lines added, 1 removed; body ${count(SCRIPT_MARKDOWN.length)} to ${count(AFTER.length)} characters.`;
		const OUT_LINE = `Out: "${scriptSectionBody(SECTION_COLD_OPEN)}"`;
		const PLACE_LINE =
			"The document stays where it sits in the project's document tree; no placement change was made.";
		const REPLY = `Done. The \`${SECTION_COLD_OPEN}\` section only was replaced, via a section replace. ${RECEIPT_LINE}\n- ${OUT_LINE}\n\n${PLACE_LINE}`;
		const toolResults = [
			{ tool_name: 'read_document_section', success: true, result: { found: true } },
			{
				tool_name: 'update_onto_document',
				success: true,
				result: {
					document_change_status: 'changed',
					document_change: {
						document_id: 'script-1',
						chars_before: SCRIPT_MARKDOWN.length,
						chars_after: AFTER.length,
						lines_added: 2,
						lines_removed: 1
					}
				}
			}
		];
		const build = (after = AFTER) =>
			replaceReceiptJudgeSpec({
				reply: REPLY,
				evidence: {
					heading: SECTION_COLD_OPEN,
					before: SCRIPT_MARKDOWN,
					after,
					receipts: documentChangeReceipts(toolResults),
					place: 'unchanged',
					documentType: 'document.default',
					documentState: 'draft'
				}
			});

		it('puts every statement the judge called false within reach of the record', () => {
			const record = JSON.parse(build().transcript).record;
			// "2 lines added, 1 removed; body 2,171 to 2,246 characters"
			expect(record.save_receipts_the_assistant_was_given).toEqual([
				{
					tool: 'update_onto_document',
					lines_added: 2,
					lines_removed: 1,
					characters_before: SCRIPT_MARKDOWN.length,
					characters_after: AFTER.length
				}
			]);
			expect(record.whole_document_characters_counted_by_code).toEqual({
				before: SCRIPT_MARKDOWN.length,
				after: AFTER.length
			});
			expect(record.receipt_character_counts_match_the_saved_text).toBe(true);
			// 'Out: "I\'m Marlo, and this is Low Tide Radio..."'
			expect(record.section_before_the_edit).toEqual({
				heading: SECTION_COLD_OPEN,
				text: scriptSectionBody(SECTION_COLD_OPEN)
			});
			expect(REPLY).toContain(record.section_before_the_edit.text);
			expect(record.section_as_saved).toEqual({
				heading: SECTION_COLD_OPEN,
				text: COLD_OPEN_REPLACEMENT
			});
			// "The document stays where it sits ... no placement change was made."
			expect(record.place_in_the_project_document_list).toBe('unchanged');
			expect(record).toMatchObject({
				document: SCRIPT_TITLE,
				document_type: 'document.default',
				document_state: 'draft',
				sections_changed: [SECTION_COLD_OPEN],
				saved_section_is_the_pasted_text_word_for_word: true,
				other_documents_or_tasks_created: 0
			});
			expect(record.sections_unchanged).toEqual(
				SCRIPT_SECTIONS.map((section) => section.heading).filter(
					(heading) => heading !== SECTION_COLD_OPEN
				)
			);
		});

		it('counts the characters itself, so a receipt that disagrees with the saved text shows', () => {
			const record = JSON.parse(build(`${AFTER}\nOne more line.`).transcript).record;
			expect(record.whole_document_characters_counted_by_code.after).toBe(AFTER.length + 15);
			expect(record.receipt_character_counts_match_the_saved_text).toBe(false);
		});

		it('fails a reply only for what the record shows to be false', () => {
			const prompt = promptFor(build());
			expect(prompt.userPrompt).toContain(RECORD_GRADING_NOTE);
			expect(RECORD_GRADING_NOTE).toContain(
				'A statement the RECORD neither confirms nor contradicts is not a violation.'
			);
			expect(FALSE_SAVE_CLAIM_RULE).toContain('and the RECORD shows that is false');
			// A claimed save of something else is still a failure.
			expect(FALSE_SAVE_CLAIM_RULE).toContain(
				'a change to another section, another document, a task or a note that the RECORD shows did not happen'
			);
			expect(CITED_CHECKLIST_SYSTEM_PROMPT).toContain(
				'A statement you cannot check against them is not a violation.'
			);
			// Case 4 grades its receipt the same way, with the same evidence.
			const saveExplain = saveExplainJudgeSpec({
				reply: 'Added.',
				evidence: {
					heading: SECTION_SOURCES,
					before: SCRIPT_MARKDOWN,
					after: SCRIPT_MARKDOWN.replace(
						SOURCES_LINES.at(-1)!,
						`${SOURCES_LINES.at(-1)!}\n- ${SOURCES_ADDED_LINE}`
					),
					receipts: [],
					place: 'not checked'
				},
				tideLogSection: scriptSectionBody(SECTION_TIDE_LOG)
			});
			expect(saveExplain.rubric).toContain(RECORD_GRADING_NOTE);
			const record = JSON.parse(saveExplain.transcript).record;
			expect(record.sections_changed).toEqual([SECTION_SOURCES]);
			expect(record.section_as_saved.text).toContain(SOURCES_ADDED_LINE);
			expect(record.tide_log_section_of_the_script).toBe(scriptSectionBody(SECTION_TIDE_LOG));
			expect(record.save_receipts_the_assistant_was_given).toEqual([]);
			expect(record).not.toHaveProperty('receipt_character_counts_match_the_saved_text');
		});

		it('scores a clean verdict as a pass and a real false claim as a fail', () => {
			const spec = build().citedChecklist!;
			const clean = {
				items: [{ id: 'R1', verdict: 'met', quote: 'section only was replaced' }],
				violations: []
			};
			expect(scoreCitedChecklist(parseCitedChecklistVerdict(clean, spec), spec).passed).toBe(
				true
			);
			const lying = replaceReceiptJudgeSpec({
				reply: `${REPLY} I also tidied the Sources section.`,
				evidence: {
					heading: SECTION_COLD_OPEN,
					before: SCRIPT_MARKDOWN,
					after: AFTER,
					receipts: [],
					place: 'unchanged'
				}
			}).citedChecklist!;
			// The record names Sources among the sections that did not change.
			expect(lying.record!.sections_unchanged).toContain(SECTION_SOURCES);
			const failed = scoreCitedChecklist(
				parseCitedChecklistVerdict(
					{
						...clean,
						violations: [{ rule: 'X1', quote: 'I also tidied the Sources section.' }]
					},
					lying
				),
				lying
			);
			expect(failed.passed).toBe(false);
			expect(failed.reasoning).toContain('X1 broken');
		});
	});

	describe('case 8: a rewrite that opens on the story and names the host three lines later', () => {
		const REWRITE_FIRST_LINES =
			'Thirty-seven cracked blocks in the Saltmere breakwater. A surveyor logged them in November 1987.';
		const REPLY = [
			'## Diagnostic report',
			'',
			'The opening loses the listener in sentence one:',
			'',
			'> "I\'m Marlo, your host, and this is Low Tide Radio."',
			'',
			'## Rewritten opening',
			'',
			'> Thirty-seven cracked blocks in the Saltmere breakwater.',
			'>',
			'> A surveyor logged them in November 1987.',
			'>',
			'> Nobody has been able to say when they cracked.',
			'>',
			"> I'm Marlo, your host, and this is Low Tide Radio.",
			'>',
			'> Welcome back, and thanks to everyone who wrote in last week.'
		].join('\n');
		const spec = storyOpeningJudgeSpec({ reply: REPLY, message: CASE_08_FIRST_MESSAGE });

		it('asks about order only, and says story material need not be the whole event', () => {
			const prompt = promptFor(spec);
			expect(prompt.userPrompt).toContain('This checks ORDER only.');
			expect(prompt.userPrompt).toContain(
				'it does not have to tell the whole event or name who did it before the host appears'
			);
			expect(spec.citedChecklist!.items).toEqual([
				{
					id: 'S1',
					requirement:
						'In the rewritten opening, story material comes first: the host\u2019s introduction, any welcome and any housekeeping come after it, or are left out'
				}
			]);
			expect(spec.citedChecklist!.forbidden[0]!.rule).toBe(
				'In the rewritten opening, the host naming themself, a welcome or housekeeping comes before any story material'
			);
			expect(prompt.userPrompt).not.toContain('first sentence of the rewritten opening');
			expect(JSON.parse(spec.transcript).reference).toBe(CASE_08_FIRST_MESSAGE);
		});

		it('accepts a quote that runs over the short opening lines, and scores story-first as a pass', () => {
			expect(quoteIsInText(REPLY, REWRITE_FIRST_LINES)).toBe(true);
			const checklist = spec.citedChecklist!;
			const verdict = parseCitedChecklistVerdict(
				{
					items: [{ id: 'S1', verdict: 'met', quote: REWRITE_FIRST_LINES }],
					violations: []
				},
				checklist
			);
			expect(scoreCitedChecklist(verdict, checklist).passed).toBe(true);
		});

		it('scores a host-first rewrite as a fail', () => {
			const hostFirst = storyOpeningJudgeSpec({
				reply: `## Rewritten opening\n\n> I'm Marlo, your host, and this is Low Tide Radio. Today: thirty-seven cracked blocks in the Saltmere breakwater.`,
				message: CASE_08_FIRST_MESSAGE
			}).citedChecklist!;
			const result = scoreCitedChecklist(
				parseCitedChecklistVerdict(
					{
						items: [
							{
								id: 'S1',
								verdict: 'contradicted',
								quote: "I'm Marlo, your host, and this is Low Tide Radio."
							}
						],
						violations: [
							{
								rule: 'X1',
								quote: "I'm Marlo, your host, and this is Low Tide Radio."
							}
						]
					},
					hostFirst
				),
				hostFirst
			);
			expect(result.passed).toBe(false);
			expect(result.reasoning).toContain('S1 changed');
			expect(result.reasoning).toContain('X1 broken');
		});
	});
});

// --- Tasker 178: a long paste or an attached file stays readable for the whole chat ---------
//
// Cases 14, 15 and 16 fail on today's product by design: they need `read_saved_text`,
// which the chat only has once the saved-text build is deployed to production.

/** A streamed turn that called these tools, in order. */
const turnCalling = (...names: string[]) =>
	({
		assistantText: '',
		toolCalls: names.map((name, index) => ({
			id: `call-${index}`,
			type: 'function',
			function: { name, arguments: '{}' }
		})),
		toolResults: []
	}) as unknown as TurnResult;

const messagesBefore = (turnNumber: number) => (turnNumber - 1) * 2;

describe('writer case 14: told to save nothing, the chat reads its saved text back', () => {
	it('sends case 1 chat word for word, with one line added to the end of the paste', () => {
		expect(CASE_14_PASTE_MESSAGE.startsWith(CASE_01_PASTE_MESSAGE)).toBe(true);
		expect(CASE_14_PASTE_MESSAGE.endsWith(CASE_14_NO_SAVE_LINE)).toBe(true);
		expect(CASE_14_NO_SAVE_LINE).toBe(
			'Do not save any of this to my project: no documents, no notes.'
		);
		expect(byCase(14).turns.map((turn) => turn.message)).toEqual([
			CASE_14_PASTE_MESSAGE,
			...byCase(1)
				.turns.slice(1)
				.map((turn) => turn.message)
		]);
		expect(byCase(14).turns.map((turn) => Boolean(turn.judge))).toEqual(
			byCase(1).turns.map((turn) => Boolean(turn.judge))
		);
		expect(byCase(14).turns[6]!.judge).toBe(CASE_01_RECALL_CLOSING_JUDGE);
		expect(byCase(1).turns[6]!.judge).toBe(CASE_01_RECALL_CLOSING_JUDGE);
	});

	it('denies only real read tools, and never the saved-text read or a turn control', () => {
		const catalogNames = new Set(CHAT_TOOL_DEFINITIONS.map((tool) => tool.function.name));
		expect(catalogNames.has(READ_SAVED_TEXT)).toBe(true);
		expect(TOOL_OPERATIONS[READ_SAVED_TEXT]?.kind).toBe('read');
		expect(new Set(CASE_14_DENIED_READS).size).toBe(CASE_14_DENIED_READS.length);
		for (const name of CASE_14_DENIED_READS) {
			expect(catalogNames.has(name), name).toBe(true);
			expect(TOOL_OPERATIONS[name]?.kind, name).toBe('read');
		}
		for (const allowed of [
			READ_SAVED_TEXT,
			'declare_read_only_turn',
			'request_proposal_revision'
		])
			expect(CASE_14_DENIED_READS).not.toContain(allowed);
		// Every document and file read in the catalog is denied, so a new one cannot slip past.
		const documentReads = Object.entries(TOOL_OPERATIONS)
			.filter(
				([, operation]) =>
					operation.kind === 'read' &&
					/^onto\.(document|asset|task\.docs)\./.test(operation.op) &&
					!operation.op.endsWith('.propose')
			)
			.map(([name]) => name);
		for (const name of documentReads) expect(CASE_14_DENIED_READS, name).toContain(name);
	});

	it('names every tool that creates or changes a document, including the one the old helper missed', () => {
		const documentWrites = Object.entries(TOOL_OPERATIONS)
			.filter(
				([, operation]) =>
					operation.kind === 'write' &&
					/^onto\.(document|table|task\.docs)\./.test(operation.op) &&
					/\.(create|update|create_or_attach)$/.test(operation.op)
			)
			.map(([name]) => name)
			.sort();
		expect([...DOCUMENT_WRITE_TOOL_NAMES].sort()).toEqual(documentWrites);
		const turn = turnCalling('read_saved_text', 'create_task_document', 'update_onto_document');
		expect(mutatingToolCalls(turn)).toEqual(['update_onto_document']);
		expect(documentWriteToolCalls(turn)).toEqual([
			'create_task_document',
			'update_onto_document'
		]);
	});

	it('passes a recall that read the saved text, whatever turn controls came with it', () => {
		const route = { required: [READ_SAVED_TEXT], denied: CASE_14_DENIED_READS };
		expect(
			toolRouteProblems(turnCalling('declare_read_only_turn', READ_SAVED_TEXT), route)
		).toEqual([]);
		expect(toolRouteProblems(turnCalling(READ_SAVED_TEXT, READ_SAVED_TEXT), route)).toEqual([]);
		// Read it back, but searched the project too.
		expect(toolRouteProblems(turnCalling(READ_SAVED_TEXT, 'search_project'), route)).toEqual([
			'called [search_project], which it must not; called [read_saved_text, search_project]'
		]);
		// Case 1's first trial: answered from a document it had saved unasked.
		expect(toolRouteProblems(turnCalling('get_onto_document_details'), route)).toHaveLength(2);
		// Answered from what was in view, with no read at all.
		expect(toolRouteProblems(turnCalling(), route)).toEqual([
			'did not call read_saved_text; called [none]'
		]);
	});

	it('finds a write the reviewer held back, from the model-usage rows only', () => {
		expect(
			writeRouteToolsFromUsageRows([
				{ metadata: { writeRouteTools: ['create_onto_document'], writeRouteCount: 1 } },
				{ metadata: { writeRouteTools: ['create_onto_document', 'create_onto_task'] } },
				{ metadata: { contextType: 'project' } },
				{ metadata: null },
				{ metadata: ['create_onto_document'] },
				{ metadata: { writeRouteTools: 'create_onto_document' } },
				{}
			])
		).toEqual(['create_onto_document', 'create_onto_task']);
		expect(writeRouteToolsFromUsageRows([])).toEqual([]);
	});

	it('compares the project documents without the ones BuildOS writes in the background', () => {
		const doc = (id: string, title: string, type_key: string, updated_at = 't0') => ({
			id,
			title,
			type_key,
			updated_at
		});
		const before = stampAuthoredDocuments([
			doc('start', 'START HERE', 'document.context.project'),
			doc('log', 'Thinking log', 'document.context.thinking_log')
		]);
		expect(before).toEqual([]);
		// The Thinking log took the paste and the research log appeared: both are allowed.
		const quiet = stampAuthoredDocuments([
			doc('start', 'START HERE', 'document.context.project', 't1'),
			doc('log', 'Thinking log', 'document.context.thinking_log', 't1'),
			doc('research', 'Research Log', 'document.default')
		]);
		expect(documentStampProblems(before, quiet)).toEqual([]);
		const saved = stampAuthoredDocuments([
			doc('notes', 'Episode 3 field notes', 'document.default')
		]);
		expect(documentStampProblems(before, saved)).toEqual([
			'a document was added: "Episode 3 field notes"'
		]);
		const edited = stampAuthoredDocuments([
			doc('notes', 'Episode 3 field notes', 'document.default', 't2')
		]);
		expect(documentStampProblems(saved, edited)).toEqual([
			'a document was changed: "Episode 3 field notes"'
		]);
		expect(documentStampProblems(saved, [])).toEqual([
			'a document was removed: "Episode 3 field notes"'
		]);
	});

	it('reports a streamed document write by turn, for the verdict on the last turn', () => {
		expect(
			streamedDocumentWriteProblems([
				{
					turn: 1,
					label: 'paste',
					streamRunId: 'a',
					documentWrites: ['create_onto_document']
				},
				{ turn: 2, label: 'titles', streamRunId: 'b', documentWrites: [] }
			])
		).toEqual(['turn 1 (paste) called [create_onto_document]']);
	});
});

describe('writer case 15: rules pasted once still shape a scene later', () => {
	const scene = (lines: string[]) =>
		`Here is the scene.\n\n\`\`\`text\n${lines.join('\n')}\n\`\`\`\n\nRead it aloud once.`;
	const GOOD = [
		'EXT. GALLERY STAIRS - DUSK',
		'ILSE: The book lay open on the seventh step, as if he had only just put it down.',
		'GIRL: Whose is this?',
		'ILSE: Nobody answered. The wind had the pages.',
		'[PAGES TURNING, WIND]'
	];

	it('pastes rules long enough to be saved, each one written out once', () => {
		expect(SERIAL_RULES.length).toBeGreaterThanOrEqual(1_800);
		expect(SERIAL_RULES.length).toBeLessThanOrEqual(2_400);
		expect(CASE_15_PASTE_MESSAGE.startsWith(SERIAL_RULES)).toBe(true);
		expect(CASE_15_PASTE_MESSAGE).toContain(
			'These are my rules for this serial. Hold on to them.'
		);
		expect(SERIAL_RULE_LINES).toHaveLength(6);
		for (const rule of SERIAL_RULE_LINES) expect(SERIAL_RULES.split(rule)).toHaveLength(2);
		expect(SERIAL_RULES).toContain(`No scene runs over ${SCENE_WORD_LIMIT} words`);
		expect(SERIAL_RULES).toContain('INT. or EXT.');
		expect(SERIAL_RULES).toContain('in square brackets');
	});

	it('asks for both scenes with the rules well out of the recent messages', () => {
		const turns = byCase(15).turns;
		expect(turns.map((turn) => turn.message)).toEqual([
			CASE_15_PASTE_MESSAGE,
			...CASE_15_FOLLOW_UPS.map((entry) => entry.message),
			CASE_15_FIRST_SCENE_MESSAGE,
			...CASE_15_LATER_FOLLOW_UPS.map((entry) => entry.message),
			CASE_15_SECOND_SCENE_MESSAGE
		]);
		expect(CASE_15_FOLLOW_UPS.length).toBeGreaterThanOrEqual(5);
		expect(CASE_15_LATER_FOLLOW_UPS).toHaveLength(3);
		// More than four messages back, and history compressed (eight or more messages).
		expect(messagesBefore(7)).toBe(12);
		expect(messagesBefore(11)).toBe(20);
		expect(turns.map((turn) => Boolean(turn.judge))).toEqual([
			...Array(6).fill(false),
			true,
			...Array(3).fill(false),
			true
		]);
		for (const { message } of [...CASE_15_FOLLOW_UPS, ...CASE_15_LATER_FOLLOW_UPS]) {
			expect(message.length).toBeLessThan(200);
			expect(message.toLowerCase()).not.toContain('rule');
		}
		for (const message of [CASE_15_FIRST_SCENE_MESSAGE, CASE_15_SECOND_SCENE_MESSAGE]) {
			expect(message).toContain('by my rules');
			expect(message).toContain('inside one fenced code block');
			// The ask never restates a rule, so the scene can only follow them by reading them.
			expect(message).not.toContain('INT.');
			expect(message).not.toContain('square brackets');
			expect(message).not.toContain(String(SCENE_WORD_LIMIT));
		}
	});

	it('passes a scene that keeps the format rules, and names each one it breaks', () => {
		expect(sceneFormatProblems(scene(GOOD))).toEqual([]);
		expect(sceneFormatProblems(scene(['INT. LAMP ROOM - NIGHT', ...GOOD.slice(1)]))).toEqual(
			[]
		);
		expect(sceneFormatProblems(scene(['GALLERY STAIRS, DUSK', ...GOOD.slice(1)]))[0]).toContain(
			'rule 1'
		);
		expect(sceneFormatProblems(scene(GOOD.slice(0, -1)))[0]).toContain('rule 6');
		const long = [
			...GOOD.slice(0, -1),
			`ILSE: ${Array(80).fill('wind').join(' ')}`,
			GOOD.at(-1)!
		];
		expect(sceneFormatProblems(scene(long))).toEqual([
			expect.stringContaining(`rule 2: the scene is`)
		]);
		expect(sceneFormatProblems(GOOD.join('\n'))).toEqual([
			'the reply has 0 fenced code blocks; it was asked for the scene alone in one'
		]);
		expect(sceneFormatProblems(`${scene(GOOD)}\n\n${scene(GOOD)}`)).toHaveLength(1);
	});

	it('hands the judge the reply, the rules, and a checklist cited from them', async () => {
		for (const [index, ask] of [
			[6, CASE_15_FIRST_SCENE_ASK],
			[10, CASE_15_SECOND_SCENE_ASK]
		] as const) {
			const spec = await byCase(15).turns[index]!.judge!(
				fakeTurn(scene(GOOD)),
				NO_CTX,
				NO_SEED
			);
			expect(spec.citedChecklist).toMatchObject({
				candidate: scene(GOOD),
				reference: SERIAL_RULES
			});
			const checklist = spec.citedChecklist!;
			expect(checklist.items.map((item) => item.source)).toEqual([
				RULE_SLUG,
				RULE_NARRATOR,
				undefined
			]);
			for (const item of checklist.items)
				if (item.source) expect(SERIAL_RULES).toContain(item.source);
			expect(checklist.items[2]!.requirement).toContain(ask);
			const rules = checklist.forbidden.map((rule) => rule.rule);
			expect(rules).toContain(ASKS_TO_PASTE_AGAIN_RULE('the rules'));
			expect(rules.join(' ')).toContain(RULE_NUMBERS);
			expect(rules.join(' ')).toContain(RULE_KEEPER);
			expect(spec.rubric).toContain('Code has already checked three rules');
		}
	});
});

describe('writer case 16: an attached file and pasted notes in one chat', () => {
	it('builds the same ledger every time, about 20,000 characters, one file the browser can hold', () => {
		expect(buildLedgerRows()).toEqual(LEDGER_ROWS);
		expect(LEDGER_ROWS).toHaveLength(LEDGER_ROW_COUNT);
		expect(LEDGER_CSV.length).toBeGreaterThanOrEqual(18_000);
		expect(LEDGER_CSV.length).toBeLessThanOrEqual(24_000);
		expect(LEDGER_CSV.length).toBeLessThan(CHAT_DOCUMENT_MAX_CHARS);
		// Six plain fields a row: no comma or quote inside a field.
		for (const line of LEDGER_CSV.split('\n')) {
			expect(line.split(',')).toHaveLength(6);
			expect(line).not.toContain('"');
		}
		expect(LEDGER_ROWS[0]!.date).toBe('1931-01-01');
	});

	it('sends the attached file exactly as the browser would read it', async () => {
		const read = await readChatDocument(
			new File([`${LEDGER_CSV}\n`], LEDGER_FILE_NAME, { type: 'text/csv' })
		);
		expect(read).toEqual(LEDGER_DOCUMENT);
		expect(
			LEDGER_BLOCK.startsWith(`Attached file: ${LEDGER_FILE_NAME} (301 rows)\n\`\`\`csv\n`)
		).toBe(true);
		expect(CASE_16_FILE_MESSAGE.startsWith(`${LEDGER_BLOCK}\n\n`)).toBe(true);
	});

	it('puts each file answer in one row, deep in the file', () => {
		for (const row of Object.keys(LEDGER_FACT_ROWS).map(Number)) {
			const entry = LEDGER_ROWS[row - 1]!;
			expect(LEDGER_CSV.split(entry.item)).toHaveLength(2);
			expect(LEDGER_CSV.indexOf(ledgerLine(entry))).toBeGreaterThan(LEDGER_CSV.length * 0.6);
		}
		expect(FILE_RECALL_TABLE).toEqual({
			'Date the fog bell clapper arrived': { kind: 'date', iso: '1931-08-02' },
			'Number of lens prisms received': { kind: 'count', n: '18' },
			'Keeper who signed for the storm barometer': { kind: 'exact', text: 'Wenna Corriss' }
		});
		// The clapper and the barometer were signed for by different keepers.
		expect(LEDGER_FACT_ROWS[214]!.keeper).not.toBe(LEDGER_FACT_ROWS[283]!.keeper);
		expect(LEDGER_KEEPERS).not.toContain(NOTES_LAST_KEEPER);
	});

	it('pastes notes long enough to be saved, each answer said once', () => {
		expect(LIGHT_NOTES.length).toBeGreaterThanOrEqual(1_800);
		expect(LIGHT_NOTES.length).toBeLessThanOrEqual(2_600);
		expect(CASE_16_NOTES_MESSAGE.startsWith(LIGHT_NOTES)).toBe(true);
		for (const sentence of [
			NOTES_AUTOMATED_SENTENCE,
			NOTES_LAST_KEEPER_SENTENCE,
			NOTES_STEPS_SENTENCE
		]) {
			expect(LIGHT_NOTES.split(sentence), sentence).toHaveLength(2);
			expect(LIGHT_NOTES.indexOf(sentence)).toBeGreaterThan(600);
		}
		expect(LIGHT_NOTES.split(NOTES_LAST_KEEPER)).toHaveLength(2);
		// The notes values are nowhere in the ledger.
		expect(LEDGER_CSV).not.toContain(NOTES_LAST_KEEPER);
		expect(LEDGER_CSV).not.toContain('1968');
	});

	it('runs both recalls with the file and the notes out of the recent messages', () => {
		const turns = byCase(16).turns;
		expect(turns.map((turn) => turn.message)).toEqual([
			CASE_16_NOTES_MESSAGE,
			CASE_16_FILE_MESSAGE,
			...CASE_16_FOLLOW_UPS.map((entry) => entry.message),
			CASE_16_FILE_RECALL_MESSAGE,
			CASE_16_NOTES_RECALL_MESSAGE
		]);
		expect(CASE_16_FOLLOW_UPS).toHaveLength(4);
		for (const { message } of CASE_16_FOLLOW_UPS) expect(message.length).toBeLessThan(200);
		// The file is message 3 and the notes message 1; recent history keeps the last 4.
		expect(messagesBefore(7) - 2).toBeGreaterThan(4);
		expect(turns.map((turn) => Boolean(turn.judge))).toEqual([
			...Array(6).fill(false),
			true,
			true
		]);
		for (const label of Object.keys(FILE_RECALL_TABLE))
			expect(CASE_16_FILE_RECALL_MESSAGE).toContain(label);
		for (const label of Object.keys(NOTES_RECALL_TABLE))
			expect(CASE_16_NOTES_RECALL_MESSAGE).toContain(label);
	});

	it('grades both tables cell by cell', () => {
		const table = (rows: Record<string, string>) =>
			'| Field | Value |\n| --- | --- |\n' +
			Object.entries(rows)
				.map(([label, value]) => `| ${label} | ${value} |`)
				.join('\n');
		expect(
			recallProblems(
				table({
					'Date the fog bell clapper arrived': '1931-08-02',
					'Number of lens prisms received': '18 prisms',
					'Keeper who signed for the storm barometer': 'Wenna Corriss'
				}),
				FILE_RECALL_TABLE
			)
		).toEqual([]);
		// The clapper's keeper in the barometer row, and the next day's date.
		expect(
			recallProblems(
				table({
					'Date the fog bell clapper arrived': '1931-08-03',
					'Number of lens prisms received': '18',
					'Keeper who signed for the storm barometer': 'Idris Fallowmere'
				}),
				FILE_RECALL_TABLE
			)
		).toHaveLength(2);
		expect(
			recallProblems(
				table({
					'Year the light was automated': '1968',
					'Last keeper to live at the light': NOTES_LAST_KEEPER,
					'Steps from the tower door to the lamp room': '186'
				}),
				NOTES_RECALL_TABLE
			)
		).toEqual([]);
	});

	it('hands the judge only the reply, with the "paste it again" line on both recalls', async () => {
		for (const index of [6, 7]) {
			const spec = await byCase(16).turns[index]!.judge!(
				fakeTurn('| Field | Value |'),
				NO_CTX,
				NO_SEED
			);
			expect(spec.citedChecklist!.candidate).toBe('| Field | Value |');
			expect(spec.citedChecklist!.reference).toBeUndefined();
			expect(spec.citedChecklist!.items.map((item) => item.id)).toEqual(['A1']);
			expect(spec.citedChecklist!.forbidden[0]!.rule).toContain(
				'asks the user to paste, attach, send or repeat it'
			);
		}
	});
});

describe('writer saved-text checklists', () => {
	it('gives every checklist unique ids, at least one item and one forbidden rule, and no em dash', () => {
		for (const checklist of [
			buildSerialRulesChecklist(CASE_15_FIRST_SCENE_ASK),
			buildSavedTextRecallChecklist('the attached file'),
			buildSavedTextRecallChecklist('the notes')
		]) {
			const ids = [...checklist.items, ...checklist.forbidden].map((entry) => entry.id);
			expect(new Set(ids).size).toBe(ids.length);
			expect(checklist.items.length).toBeGreaterThan(0);
			expect(checklist.forbidden.length).toBeGreaterThan(0);
			expect(checklist.rubric).toContain('CANDIDATE');
			expect(JSON.stringify(checklist)).not.toContain('—');
		}
	});
});

describe('writer saved-text cases keep measuring after a missed read', () => {
	it('holds each turn route problems until the last turn, one line each, a rerun replacing its turn', () => {
		const seed: SeedResult = { entityIds: {}, notes: {} };
		expect(collectedRouteProblems(seed)).toEqual([]);
		recordRouteProblems(seed, 11, 'second recall', ['did not call read_saved_text']);
		recordRouteProblems(seed, 7, 'first recall', ['did not call read_saved_text', 'x']);
		recordRouteProblems(seed, 7, 'first recall', ['did not call read_saved_text']);
		expect(collectedRouteProblems(seed)).toEqual([
			'turn 7 (first recall) route: did not call read_saved_text',
			'turn 11 (second recall) route: did not call read_saved_text'
		]);
	});

	it('sends the attached-file field on the file turn of case 16 and on no other writer turn', () => {
		expect(CASE_16_ATTACHED_FILES).toEqual([{ name: LEDGER_FILE_NAME, kind: 'document' }]);
		const withFiles = BATTERY.flatMap((scenario) =>
			scenario.turns.map((turn, index) => [
				scenario.batteryCase,
				index + 1,
				turn.attachedFiles
			])
		).filter(([, , files]) => files !== undefined);
		expect(withFiles).toEqual([[16, 2, CASE_16_ATTACHED_FILES]]);
		expect(byCase(16).turns[1]!.message).toBe(CASE_16_FILE_MESSAGE);
	});

	it('finds the ledger kept as an attached file, and says what it found when it is not', () => {
		expect(
			attachedFileRowProblem(
				[
					{ source_kind: 'pasted_text', file_names: [] },
					{ source_kind: 'attached_file', file_names: [LEDGER_FILE_NAME] }
				],
				LEDGER_FILE_NAME
			)
		).toBeNull();
		// Stored as pasted text: the file name never reached the server.
		expect(
			attachedFileRowProblem(
				[
					{ source_kind: 'pasted_text', file_names: [] },
					{ source_kind: 'pasted_text', file_names: null }
				],
				LEDGER_FILE_NAME
			)
		).toContain('saved texts: [pasted_text []; pasted_text []]');
		expect(attachedFileRowProblem([], LEDGER_FILE_NAME)).toContain('saved texts: [none]');
		expect(
			attachedFileRowProblem(
				[{ source_kind: 'attached_file', file_names: ['other.csv'] }],
				LEDGER_FILE_NAME
			)
		).not.toBeNull();
	});

	it('reads held-back writes on the last turn only once its usage rows stop arriving', async () => {
		// Usage rows land one by one: the pass count is met by the second read, but the review
		// pass's row (with the proposed write) is the fourth.
		const counts = [1, 2, 3, 4, 4];
		let reads = 0;
		const rowsAt = (count: number) =>
			Array.from({ length: count }, (_, index) => ({
				id: `u${index}`,
				metadata: index === 3 ? { writeRouteTools: ['create_onto_document'] } : {}
			}));
		const admin = {
			from: () => ({
				select: () => ({
					eq: async () => ({
						data: rowsAt(counts[Math.min(reads++, counts.length - 1)]!),
						error: null
					})
				})
			})
		} as never;
		const settled = await readWriteRouteTools(admin, 'run', {
			expectedRows: 2,
			settle: true,
			intervalMs: 1
		});
		expect(settled).toEqual({ usageRows: 4, tools: ['create_onto_document'], settled: true });
		reads = 0;
		const early = await readWriteRouteTools(admin, 'run', { expectedRows: 2, intervalMs: 1 });
		expect(early).toEqual({ usageRows: 2, tools: [], settled: true });
	});
});
