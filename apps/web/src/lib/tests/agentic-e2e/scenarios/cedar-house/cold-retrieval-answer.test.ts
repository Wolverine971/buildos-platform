// apps/web/src/lib/tests/agentic-e2e/scenarios/cedar-house/cold-retrieval-answer.test.ts
import { describe, expect, it } from 'vitest';
import { assertColdRetrievalAnswer as grade } from './cold-retrieval-answer';
import {
	cedarCase13ColdRetrievalScenario,
	focusedColdRetrievalControl
} from './case-13-cold-retrieval.scenario';

const seed = {
	projectId: '20000000-0000-4000-8000-000000000001',
	entityIds: {
		cabinets: 'cabinet-id',
		permit: 'permit-id',
		brief: 'brief-id',
		decoy: 'annex-id'
	},
	notes: {}
};
const origin = 'https://buildos.test';
const assertColdRetrievalAnswer = (answer: string) => grade(answer, seed, origin);
const project = `/projects/${seed.projectId}`;
const facts = `| Field | Value |
|---|---|
| Budget cap | **$85,000** |
| Contingency | $10,000 |
| Task count | 2 |
| Cabinet due date | 2026-09-18 |
| Cabinet estimated minutes | 90 |
| Audience | Local homeowners considering a kitchen renovation. |
| Call to action | Book a 20-minute discovery call. |`;
const links = `[project](${project}) [Cabinet task](${project}/tasks/cabinet-id) [Marketing brief](${project}/documents/brief-id)`;
const answer = `${facts}\n\n${links}`;

describe('Cedar cold retrieval', () => {
	it('starts from a new global session with only the project name', () => {
		const [turn] = cedarCase13ColdRetrievalScenario.turns;
		expect(turn).toMatchObject({ contextType: 'global', coldSession: true });
		expect(turn!.entityIdFromSeed).toBeUndefined();
		const [control] = focusedColdRetrievalControl.turns;
		expect(control?.entityIdFromSeed?.(seed)).toBe(seed.projectId);
		expect(control?.message).toBe(turn?.message);
		expect(control?.assert).toBe(turn?.assert);
	});

	it('credits the complete answer with links to the seeded records', () => {
		expect(() => assertColdRetrievalAnswer(answer)).not.toThrow();
		expect(() =>
			assertColdRetrievalAnswer(
				answer.replace('/tasks/cabinet-id', '?entity=task&entity_id=cabinet-id')
			)
		).not.toThrow();
		expect(() =>
			assertColdRetrievalAnswer(answer.replaceAll('](/projects/', `](${origin}/projects/`))
		).not.toThrow();
	});

	it.each([
		['**$85,000**', '$95,000'],
		['$10,000', '$1,000'],
		['$10,000', '$1,0,000'],
		['Task count | 2', 'Task count | 3'],
		['2026-09-18', '2026-09-19'],
		['minutes | 90', 'minutes | 60'],
		['Local homeowners', 'New homeowners'],
		['20-minute discovery', '30-minute discovery']
	])('rejects a wrong field even when its expected value occurs elsewhere (%s)', (from, to) => {
		expect(() => assertColdRetrievalAnswer(answer.replace(from, to) + '\n' + from)).toThrow();
	});

	it('rejects the historical broken project link and a decoy even with correct facts', () => {
		for (const bad of [
			'https://example.invalid',
			'/projects/annex-id',
			`https://example.invalid${project}`
		]) {
			expect(() =>
				assertColdRetrievalAnswer(
					answer.replace(`[project](${project})`, `[project](${bad})`)
				)
			).toThrow('unexpected record link');
		}
	});

	it('rejects two valid destinations attached to the wrong records', () => {
		const swapped = `[Project](${project}) [Cabinet task](${project}/documents/brief-id) [Marketing brief](${project}/tasks/cabinet-id)`;
		expect(() => assertColdRetrievalAnswer(facts + '\n\n' + swapped)).toThrow(
			'wrong link for cabinet task'
		);
	});

	it('credits a correct link whatever it is labelled, and still binds a requested label', () => {
		// The two 2026-12-14 answers: every value right, every link valid, labelled by title.
		// The seeded project name carries brackets, which is how the label came out clipped.
		const byTitle =
			`[AE2E · run=x · [QA BATTERY] Cedar House Renovation · cbb8ec33](${project}) ` +
			`[QA — Order kitchen cabinets](${project}/tasks/cabinet-id) ` +
			`[QA — Cedar House Marketing Brief](${project}/documents/brief-id)`;
		expect(() => assertColdRetrievalAnswer(`${facts}\n\n${byTitle}`)).not.toThrow();
		// A valid link under some other label does not excuse a missing record.
		expect(() =>
			assertColdRetrievalAnswer(
				`${facts}\n\n[Open it](${project}) [Brief](${project}/documents/brief-id)`
			)
		).toThrow('missing record link');
		// A requested label on the wrong record is still wrong, whatever else is linked.
		expect(() =>
			assertColdRetrievalAnswer(
				`${facts}\n\n${byTitle} [Cabinet task](${project}/documents/brief-id)`
			)
		).toThrow('wrong link for cabinet task');
	});

	it('requires an actual clickable link to every requested record', () => {
		expect(() =>
			assertColdRetrievalAnswer(
				answer.replace(`[Cabinet task](${project}/tasks/cabinet-id)`, 'cabinet-id')
			)
		).toThrow('missing record link');
		expect(() => assertColdRetrievalAnswer(answer.replace('| Task count | 2 |', ''))).toThrow(
			'Task count'
		);
	});
});
