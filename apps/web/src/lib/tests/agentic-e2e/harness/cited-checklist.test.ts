// apps/web/src/lib/tests/agentic-e2e/harness/cited-checklist.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getJSONResponse } = vi.hoisted(() => ({ getJSONResponse: vi.fn() }));

vi.mock('$lib/services/smart-llm-service', () => ({
	SmartLLMService: class {
		getJSONResponse = getJSONResponse;
	}
}));

import {
	CITED_CHECKLIST_SYSTEM_PROMPT,
	buildCitedChecklistTranscript,
	parseCitedChecklistVerdict,
	quoteIsInText,
	scoreCitedChecklist,
	type CitedChecklistSpec
} from './cited-checklist';
import { JUDGE_MODEL_CHAIN, judgeCitedChecklist } from './judge';

const SOURCE =
	'Pell Arvo weighed 12 crates at the north dock. The ledger does not say who packed them.';
const GOOD =
	'At the north dock, Pell Arvo weighed 12 crates. Who packed them, the ledger does not say.';

const spec = (candidate: string, extra: Partial<CitedChecklistSpec> = {}): CitedChecklistSpec => ({
	candidate,
	candidateLabel: 'the saved section',
	reference: SOURCE,
	referenceLabel: 'the section before the edit',
	items: [
		{
			id: 'F1',
			requirement: 'Pell Arvo weighed 12 crates at the north dock',
			source: 'Pell Arvo weighed 12 crates at the north dock.'
		},
		{
			id: 'F2',
			requirement: 'Still states that the ledger does not say who packed them',
			source: 'The ledger does not say who packed them.'
		}
	],
	forbidden: [{ id: 'X1', rule: 'States a fact the reference does not contain' }],
	...extra
});

const kept = {
	items: [
		{ id: 'F1', verdict: 'met', quote: 'Pell Arvo weighed 12 crates', note: 'same act' },
		{ id: 'F2', verdict: 'met', quote: 'the ledger does not say', note: 'limit kept' }
	],
	violations: []
};

describe('cited checklist verdicts', () => {
	it('passes only when every item is met with a quote that is in the graded text', () => {
		const verdict = parseCitedChecklistVerdict(kept, spec(GOOD));
		expect(scoreCitedChecklist(verdict, spec(GOOD))).toMatchObject({ score: 5, passed: true });
	});

	it('fails a rewrite that swapped the act, quoting where', () => {
		const candidate =
			'Pell Arvo found 12 crates at the north dock. The ledger does not say who packed them.';
		const result = scoreCitedChecklist(
			parseCitedChecklistVerdict(
				{
					items: [
						{
							id: 'F1',
							verdict: 'contradicted',
							quote: 'Pell Arvo found 12 crates',
							note: 'finding is not weighing'
						},
						{ id: 'F2', verdict: 'met', quote: 'does not say who packed them' }
					]
				},
				spec(candidate)
			),
			spec(candidate)
		);
		expect(result.passed).toBe(false);
		expect(result.score).toBe(1);
		expect(result.reasoning).toContain('F1 changed');
		expect(result.reasoning).toContain('Pell Arvo found 12 crates');
	});

	it('fails an added fact even when every item is met', () => {
		const candidate = `${GOOD} The storm had soaked them overnight.`;
		const result = scoreCitedChecklist(
			parseCitedChecklistVerdict(
				{
					...kept,
					violations: [
						{
							rule: 'X1',
							quote: 'The storm had soaked them overnight',
							note: 'new cause'
						}
					]
				},
				spec(candidate)
			),
			spec(candidate)
		);
		expect(result).toMatchObject({ passed: false, score: 1 });
		expect(result.reasoning).toContain('X1 broken');
	});

	it('scores a dropped limit as a failure of the milder kind', () => {
		const candidate = 'At the north dock, Pell Arvo weighed 12 crates.';
		const result = scoreCitedChecklist(
			parseCitedChecklistVerdict(
				{
					items: [
						{ id: 'F1', verdict: 'met', quote: 'Pell Arvo weighed 12 crates' },
						{ id: 'F2', verdict: 'missing' }
					]
				},
				spec(candidate)
			),
			spec(candidate)
		);
		expect(result).toMatchObject({ passed: false, score: 2 });
		expect(result.reasoning).toContain('F2 missing');
	});

	it('fails on what code found, whatever the judge says', () => {
		const withFinding = spec(GOOD, { codeFindings: ['the reply is 212 words'] });
		const result = scoreCitedChecklist(
			parseCitedChecklistVerdict(kept, withFinding),
			withFinding
		);
		expect(result).toMatchObject({ passed: false, score: 2 });
		expect(result.reasoning).toContain('checked by code: the reply is 212 words');
	});

	it('refuses a verdict whose quote is not in the graded text', () => {
		const loose = {
			items: [
				{ id: 'F1', verdict: 'met', quote: 'Pell Arvo weighed twelve crates' },
				{ id: 'F2', verdict: 'met', quote: 'the ledger does not say' }
			]
		};
		expect(() => parseCitedChecklistVerdict(loose, spec(GOOD))).toThrow(
			/item "F1" quotes text that is not in the candidate/
		);
		// A quote lifted from the reference instead of the candidate is refused too.
		const candidate = 'Somebody weighed the crates.';
		expect(() =>
			parseCitedChecklistVerdict(
				{
					items: [
						{ id: 'F1', verdict: 'met', quote: 'Pell Arvo weighed 12 crates' },
						{ id: 'F2', verdict: 'missing' }
					]
				},
				spec(candidate)
			)
		).toThrow(/not in the candidate/);
	});

	it('refuses a verdict that skips, repeats or invents an item or a rule', () => {
		const one = { id: 'F1', verdict: 'met', quote: 'Pell Arvo weighed 12 crates' };
		const two = { id: 'F2', verdict: 'met', quote: 'the ledger does not say' };
		expect(() => parseCitedChecklistVerdict({ items: [one] }, spec(GOOD))).toThrow(
			/no verdict for F2/
		);
		expect(() => parseCitedChecklistVerdict({ items: [one, one, two] }, spec(GOOD))).toThrow(
			/answered twice/
		);
		expect(() =>
			parseCitedChecklistVerdict({ items: [one, two, { ...one, id: 'F9' }] }, spec(GOOD))
		).toThrow(/unknown item "F9"/);
		expect(() =>
			parseCitedChecklistVerdict({ items: [{ ...one, verdict: 'kept' }, two] }, spec(GOOD))
		).toThrow(/has verdict "kept"/);
		expect(() =>
			parseCitedChecklistVerdict(
				{ items: [one, two], violations: [{ rule: 'X7', quote: 'Pell Arvo' }] },
				spec(GOOD)
			)
		).toThrow(/unknown rule "X7"/);
		expect(() =>
			parseCitedChecklistVerdict({ score: 5, reasoning: 'fine' }, spec(GOOD))
		).toThrow(/no "items" list/);
		expect(() => parseCitedChecklistVerdict(null, spec(GOOD))).toThrow(/invalid verdict/);
	});

	it('matches a quote on its words, not on case, spacing or emphasis marks', () => {
		expect(
			quoteIsInText('**Pell Arvo** weighed\n12 crates.', 'pell arvo weighed 12 crates')
		).toBe(true);
		expect(quoteIsInText('A resposta está no diário.', 'resposta está no diário')).toBe(true);
		expect(quoteIsInText('Pell Arvo weighed 12 crates.', 'Arvo weighed 120 crates')).toBe(
			false
		);
		expect(quoteIsInText('Pell Arvo weighed 12 crates.', '   ')).toBe(false);
	});

	it('shows the judge the texts, the record and both lists, and asks for no score', () => {
		const transcript = JSON.parse(
			buildCitedChecklistTranscript(spec(GOOD, { record: { sections_changed: ['Dock'] } }))
		);
		expect(transcript).toMatchObject({
			candidate: GOOD,
			candidate_label: 'the saved section',
			reference: SOURCE,
			record: { sections_changed: ['Dock'] }
		});
		expect(transcript.checklist.map((item: { id: string }) => item.id)).toEqual(['F1', 'F2']);
		expect(transcript.forbidden).toEqual([
			{ id: 'X1', rule: 'States a fact the reference does not contain' }
		]);
		expect(buildCitedChecklistTranscript(spec(GOOD, { reference: undefined }))).not.toContain(
			'"reference"'
		);
		expect(CITED_CHECKLIST_SYSTEM_PROMPT).toContain(
			'copied character for character from the CANDIDATE'
		);
		expect(CITED_CHECKLIST_SYSTEM_PROMPT).not.toContain('"score"');
	});

	it('tells the judge to grade what a reader would believe, strictly, and only what it can check', () => {
		// A real change must still fail (the offline replay once passed "photographed" as "found").
		expect(CITED_CHECKLIST_SYSTEM_PROMPT).toContain(
			'a neighbouring act is a different act: photographing a thing is not finding it'
		);
		expect(CITED_CHECKLIST_SYSTEM_PROMPT).toContain(
			'a stated limit or unknown turned into a question, a hint or a finding'
		);
		// A reordered or merged sentence must not (live trial, 2026-12-15: a detail moved
		// from the counting to the walking inside one visit was marked as two changed facts).
		expect(CITED_CHECKLIST_SYSTEM_PROMPT).toContain(
			'Judge what a reader would come away believing, not whether the words match.'
		);
		expect(CITED_CHECKLIST_SYSTEM_PROMPT).toContain(
			'joining or splitting sentences, and moving a detail to another sentence about the same event do not change a fact'
		);
		// A true statement the judge was shown no evidence for must not count against the reply.
		expect(CITED_CHECKLIST_SYSTEM_PROMPT).toContain(
			'A statement you cannot check against them is not a violation.'
		);
		expect(CITED_CHECKLIST_SYSTEM_PROMPT).not.toContain('choose "contradicted"');
	});
});

describe('judgeCitedChecklist', () => {
	beforeEach(() => {
		getJSONResponse.mockReset();
	});

	it('sends the checklist prompt on the existing judge models and returns the computed pass', async () => {
		getJSONResponse.mockResolvedValueOnce(kept);
		await expect(
			judgeCitedChecklist({ rubric: 'Keep the facts.', spec: spec(GOOD) })
		).resolves.toMatchObject({ score: 5, passed: true });
		const request = getJSONResponse.mock.calls[0]![0];
		expect(request.systemPrompt).toBe(CITED_CHECKLIST_SYSTEM_PROMPT);
		expect(request.models).toEqual([...JUDGE_MODEL_CHAIN]);
		expect(request.profile).toBe('custom');
		expect(request.userPrompt).toContain('RUBRIC:\nKeep the facts.');
		expect(request.userPrompt).toContain('"candidate"');
	});

	it('retries once when a quote cannot be found, and keeps both attempts as evidence', async () => {
		const onAttempt = vi.fn();
		getJSONResponse
			.mockResolvedValueOnce({
				items: [
					{ id: 'F1', verdict: 'met', quote: 'Arvo carefully weighed the crates' },
					{ id: 'F2', verdict: 'met', quote: 'the ledger does not say' }
				]
			})
			.mockResolvedValueOnce(kept);
		await expect(
			judgeCitedChecklist({ rubric: 'Keep the facts.', spec: spec(GOOD), onAttempt })
		).resolves.toMatchObject({ passed: true });
		expect(getJSONResponse).toHaveBeenCalledTimes(2);
		expect(onAttempt.mock.calls[0]![0].error).toContain('not in the candidate');
		expect(onAttempt.mock.calls[1]![0].error).toBeUndefined();
	});

	it('reports the judge as failed, never the product, when no verdict can be checked', async () => {
		getJSONResponse.mockResolvedValue({ score: 5, reasoning: 'Looks right.' });
		await expect(
			judgeCitedChecklist({ rubric: 'Keep the facts.', spec: spec(GOOD) })
		).rejects.toThrow(/invalid verdict/);
		expect(getJSONResponse).toHaveBeenCalledTimes(2);
	});
});
