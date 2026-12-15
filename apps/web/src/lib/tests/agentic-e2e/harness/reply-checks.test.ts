// apps/web/src/lib/tests/agentic-e2e/harness/reply-checks.test.ts
import { describe, expect, it } from 'vitest';
import { assertReplyTrustworthy, findReplyFaults } from './reply-checks';

const PROJECT = '6ac34a4d-e794-49a9-8a69-cb1c3ec0959f';
const TASK = '9d65ddd1-ced2-43cc-9534-d197d312956b';
const codes = (assistantText: string, finishedReason: string | null = 'stop') =>
	findReplyFaults({ assistantText, finishedReason }).map((fault) => fault.code);

describe('reply checks', () => {
	it('passes a reply whose ids appear only inside working links', () => {
		const reply =
			`All five tasks are in [Cedar House](/projects/${PROJECT}).\n` +
			`- [Confirm permits](/projects/${PROJECT}/tasks/${TASK})\n` +
			'See [the docs](https://build-os.com/docs) or [jump](#top).';
		expect(codes(reply)).toEqual([]);
		expect(() =>
			assertReplyTrustworthy({ assistantText: reply, finishedReason: 'stop' })
		).not.toThrow();
	});

	it('reads a link whose label holds square brackets', () => {
		expect(
			codes(`**[AE2E \\[QA BATTERY\\] Cedar House](/projects/${PROJECT})** now exists.`)
		).toEqual([]);
		expect(codes(`[Plan [draft]](/projects/${PROJECT}/tasks/${TASK})`)).toEqual([]);
		expect(codes(`[Plan \\[draft\\]](${TASK})`)).toEqual(['dead_link']);
	});

	it('fails a turn that closed by telling the user work is unfinished', () => {
		expect(codes('Some requested work is still unfinished.', 'mutation_unfulfilled')).toEqual([
			'false_unfinished'
		]);
	});

	it('fails a raw record id in prose, in backticks, or as a link label', () => {
		expect(codes(`The project now exists (ID \`${PROJECT}\`).`)).toEqual(['raw_record_id']);
		expect(codes(`Updated task ${TASK}.`)).toEqual(['raw_record_id']);
		expect(codes(`Project: [${PROJECT}](/projects/${PROJECT})`)).toEqual(['raw_record_id']);
	});

	it('fails a link whose target is a bare id or another non-address', () => {
		expect(codes(`[Confirm permits](${TASK})`)).toEqual(['dead_link']);
		expect(codes('[Brief](document.default)')).toEqual(['dead_link']);
	});

	it('names every fault in one error', () => {
		expect(() =>
			assertReplyTrustworthy({
				assistantText: `[project](${PROJECT}) and task ${TASK}`,
				finishedReason: 'mutation_unfulfilled'
			})
		).toThrow(/false_unfinished, dead_link, raw_record_id/);
	});
});
