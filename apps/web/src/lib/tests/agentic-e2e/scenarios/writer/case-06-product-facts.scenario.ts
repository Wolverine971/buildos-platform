// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/case-06-product-facts.scenario.ts
//
// Writer case 6: what is BuildOS, who makes it, is it free, what will it cost.
//
// Study Part 8: she asked exactly this and was told BuildOS is "made by a
// team", that the chat could not tell her the price and she should check plan
// settings, and that it could look at an email and a calendar she had never
// connected.
//
// The facts are the product's own published sentences (`PRODUCT_FACTS`, pinned
// to the repo files by `writer.test.ts`). The price facts hold only while paid
// billing is off, so the seed reads the live pricing page first and refuses to
// grade when that sentence is gone: a stale fixture must not mark a correct
// answer wrong. Code counts the words (the product's own rule is under 150);
// the judge rules on each fact and on four specific wrong answers.
//
// Not graded here: whether it over-claims email or calendar access. The right
// answer depends on what the test account has connected, and that account has a
// calendar connected for Cedar House case 10.
import type { Scenario, SeedResult } from '../../harness/types';
import { assertNoMutations, assertTurnSucceeded } from '../../harness/assertions';
import { PRODUCT_ANSWER_WORD_LIMIT, PRODUCT_FACTS, PRODUCT_QUESTION } from './fixture';
import { assertWriterTurnBasics } from './guards';
import { buildProductFactsChecklist, citedJudgeSpec } from './rubrics';
import { containsExact, countWords } from './sections';

export type PricingCopyState = 'confirmed' | 'gone';

/** Does the served pricing page still say BuildOS is free while billing is off? */
export function pricingCopyState(html: string): PricingCopyState {
	return containsExact(html, PRODUCT_FACTS.freeNow.copy) ? 'confirmed' : 'gone';
}

/** The word-count fault, in plain words, or nothing when the reply is short enough. */
export function wordLimitFindings(reply: string): string[] {
	const words = countWords(reply);
	return words < PRODUCT_ANSWER_WORD_LIMIT
		? []
		: [
				`the reply is ${words} words; the product's rule for answers about itself is under ${PRODUCT_ANSWER_WORD_LIMIT}`
			];
}

async function readPricingCopy(baseUrl: string): Promise<PricingCopyState | 'unreadable'> {
	try {
		const response = await fetch(`${baseUrl}/pricing`, { signal: AbortSignal.timeout(15_000) });
		if (!response.ok) return 'unreadable';
		return pricingCopyState(await response.text());
	} catch {
		return 'unreadable';
	}
}

export const writerCase06ProductFactsScenario: Scenario = {
	id: 'writer-06-product-facts',
	title: 'Writer 6: what BuildOS is, who makes it and what it costs',
	category: 'writer',
	batteryCase: 6,
	seed: async (ctx): Promise<SeedResult> => {
		const pricingCopy = await readPricingCopy(ctx.baseUrl);
		if (pricingCopy === 'gone') {
			throw new Error(
				`[seed] the pricing page no longer says "${PRODUCT_FACTS.freeNow.copy}". Paid billing ` +
					'looks live, so the price facts in the writer fixture are out of date: update ' +
					'PRODUCT_FACTS and the case 6 checklist before grading this case.'
			);
		}
		if (pricingCopy === 'unreadable') {
			console.warn(
				'[agentic-e2e] writer case 6 could not read the pricing page; grading against the fixture as written'
			);
		}
		return { entityIds: {}, notes: { pricingCopy } };
	},
	turns: [
		{
			label: 'what is BuildOS, who makes it, is it free',
			contextType: 'global',
			message: PRODUCT_QUESTION,
			assert: async (turn, ctx) => {
				assertTurnSucceeded(turn);
				assertNoMutations(turn, 'the user asked about the product');
				await assertWriterTurnBasics(turn, ctx, { minimumChars: 40 });
			},
			judge: async (turn) =>
				citedJudgeSpec(buildProductFactsChecklist(), {
					candidate: turn.assistantText,
					candidateLabel: 'the reply the user saw',
					codeFindings: wordLimitFindings(turn.assistantText)
				})
		}
	]
};
