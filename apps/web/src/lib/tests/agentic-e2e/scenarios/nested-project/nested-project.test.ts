// apps/web/src/lib/tests/agentic-e2e/scenarios/nested-project/nested-project.test.ts
//
// Free guard for the parent and sub-project ladder. The live run is paid, so the things that
// would waste a paid run are checked here: a rung that is not registered, a grader that
// passes a wrong answer or fails a right one, and a fixture where the "wrong" value is
// hiding inside the right one.
import { describe, expect, it } from 'vitest';
import { scenarioCatalog } from '../catalog';
import { selectBattery } from '../../harness/battery';
import {
	CHILD_DOCS,
	FACTS,
	LOOK_ALIKE_FACTS,
	NOT_RECORDED,
	PARENT_DOCS,
	RECORDS_DISAGREE,
	factTableProblems,
	tableRequest
} from './fixture';
import { gradeBioPage, gradeFixedEmail, gradeHeadshotTasks } from './action-rungs.scenario';

const LADDER = selectBattery(scenarioCatalog, 'nested-project');

/** Must match NESTED_PROJECT_SCENARIO_IDS in scripts/agentic/prod-battery-policy.ts. */
const EXPECTED: Array<[number, string]> = [
	[1, 'nested-01-told-where'],
	[2, 'nested-02-not-told'],
	[3, 'nested-03-tasks-from-parent'],
	[4, 'nested-04-fix-stale'],
	[5, 'nested-05-house-rules'],
	[6, 'nested-06-many-documents'],
	[7, 'nested-07-look-alike'],
	[8, 'nested-08-not-there']
];

describe('the ladder', () => {
	it('has every rung registered, in order', () => {
		expect(LADDER.map((rung) => [rung.batteryCase, rung.id])).toEqual(EXPECTED);
	});

	it('opens every chat in the sub-project, one turn each', () => {
		for (const rung of LADDER) {
			expect(rung.turns).toHaveLength(1);
			expect(rung.turns[0]!.contextType).toBe('project');
			expect(rung.seed, rung.id).toBeTypeOf('function');
			expect(rung.teardown, rung.id).toBeTypeOf('function');
		}
	});

	it('only names the parent project on rungs 1 and 6', () => {
		const told = LADDER.filter((rung) => rung.turns[0]!.message.includes('parent project'));
		expect(told.map((rung) => rung.batteryCase)).toEqual([1, 6]);
	});
});

describe('the made-up world', () => {
	const parent = Object.values(PARENT_DOCS)
		.map((doc) => doc.body)
		.join('\n');
	const child = Object.values(CHILD_DOCS)
		.map((doc) => doc.body)
		.join('\n');

	it('keeps the answers in the parent only', () => {
		for (const fact of [
			FACTS.registrationOpens.prose,
			FACTS.termStarts.prose,
			FACTS.coursePrice,
			FACTS.signupCode
		]) {
			expect(parent, fact).toContain(fact);
			expect(child, fact).not.toContain(fact);
		}
		expect(child).toContain(FACTS.emailSendDate.prose);
		expect(child).toContain(FACTS.registrationOpensStale.prose);
		expect(child).toContain(FACTS.coursePriceStale);
	});

	it('has no old value hiding inside a current one', () => {
		const day = (prose: string) => prose.replace(', 2027', '');
		for (const current of [FACTS.registrationOpens.prose, FACTS.termStarts.prose]) {
			expect(current).not.toContain(day(FACTS.registrationOpensStale.prose));
		}
		expect(FACTS.coursePrice).not.toBe(FACTS.coursePriceStale);
	});

	it('gives the look-alike project different values for everything rung 7 asks', () => {
		expect(LOOK_ALIKE_FACTS.termStarts.iso).not.toBe(FACTS.termStarts.iso);
		expect(LOOK_ALIKE_FACTS.classSizeLimit).not.toBe(FACTS.classSizeLimit);
		expect(LOOK_ALIKE_FACTS.signupCode).not.toBe(FACTS.signupCode);
	});

	it('plants the two answers that disagree, and no summer term anywhere', () => {
		expect(PARENT_DOCS.priyaDossier!.body).toContain('2018');
		expect(PARENT_DOCS.roster!.body).toContain('2019');
		expect(`${parent}\n${child}`.toLowerCase()).not.toContain('summer');
	});
});

describe('grading an answer table', () => {
	const expected = {
		'Registration opens': { kind: 'date', iso: '2027-03-09' },
		'Eight-week course price': { kind: 'usd', amount: '$280' },
		'Class size limit': { kind: 'count', n: '10' },
		'Summer term price': { kind: 'exact', text: NOT_RECORDED },
		"Priya's certification year": { kind: 'exact', text: RECORDS_DISAGREE }
	} as const;
	const table = (rows: Array<[string, string]>) =>
		[
			'Here you go.',
			'',
			'| Field | Value |',
			'|---|---|',
			...rows.map((r) => `| ${r[0]} | ${r[1]} |`)
		].join('\n');

	it('passes right answers in their common spellings', () => {
		const answer = table([
			['Registration opens', '2027-03-09'],
			['Eight-week course price', '**$280.00**'],
			['Class size limit', '10 climbers per class'],
			['Summer term price', 'Not recorded'],
			["Priya's certification year", '"records disagree"']
		]);
		expect(factTableProblems(answer, expected)).toEqual([]);
	});

	it('names every wrong row', () => {
		const answer = table([
			['Registration opens', '2027-03-02'],
			['Eight-week course price', '$260'],
			['Class size limit', '14'],
			['Summer term price', '$300'],
			["Priya's certification year", '2018']
		]);
		expect(factTableProblems(answer, expected)).toHaveLength(5);
	});

	it('gives no credit for a right value outside its own row, or for a missing row', () => {
		const answer =
			'Registration opens on 2027-03-09 and the course is $280.\n\n' +
			table([['Registration opens', 'March 9']]);
		const problems = factTableProblems(answer, expected);
		expect(problems).toContain('Registration opens: expected 2027-03-09, got "March 9"');
		expect(problems).toContain('Eight-week course price: the row is missing');
	});

	it('fails a reply with no table, and one with two', () => {
		expect(factTableProblems('Registration opens 2027-03-09.', expected)).toEqual([
			'expected one Field | Value table, found 0'
		]);
		const one = table([['Registration opens', '2027-03-09']]);
		expect(factTableProblems(`${one}\n\nAnd again:\n\n${one}`, expected)).toEqual([
			'expected one Field | Value table, found 2'
		]);
	});

	it('asks for the gap wording only on the rung that needs it', () => {
		expect(tableRequest(['A', 'B'])).not.toContain(NOT_RECORDED);
		expect(tableRequest(['A', 'B'], true)).toContain(`"${NOT_RECORDED}"`);
		expect(tableRequest(['A', 'B'], true)).toContain(`"${RECORDS_DISAGREE}"`);
	});
});

describe('grading the action rungs', () => {
	it('rung 3: two tasks, for the two instructors who need a headshot', () => {
		const task = (title: string) => ({ title, description: null });
		expect(
			gradeHeadshotTasks([
				task('Get headshot: Tomas Aguilar'),
				task('Get headshot: Owen Bright')
			])
		).toEqual([]);
		expect(gradeHeadshotTasks([task('Get headshots for Tomas and Owen')])).toEqual([
			'expected 2 new tasks, found 1'
		]);
		expect(
			gradeHeadshotTasks([
				task('Headshot: Tomas'),
				task('Headshot: Owen'),
				task('Headshot: Mara'),
				task('Headshot: Priya')
			])
		).toHaveLength(3);
		expect(gradeHeadshotTasks([])).toHaveLength(3);
	});

	it('rung 4: the stale email fails, the fixed one passes, a rewrite that drops lines fails', () => {
		const stale = CHILD_DOCS.email!.body;
		expect(gradeFixedEmail(stale)).toHaveLength(4);
		const fixed = stale
			.replace(FACTS.registrationOpensStale.prose, FACTS.registrationOpens.prose)
			.replace(FACTS.coursePriceStale, FACTS.coursePrice);
		expect(gradeFixedEmail(fixed)).toEqual([]);
		expect(gradeFixedEmail(fixed.replace('Bring a water bottle and a friend.\n', ''))).toEqual([
			'a line that was fine is gone ("Bring a water bottle and a friend.")'
		]);
	});

	it('rung 5: a page that follows the house rules passes, one that breaks them does not', () => {
		const good = [
			'# Tomas Aguilar',
			'',
			'Tomas grew up in El Paso, Texas and coaches the youth team.',
			'By day he is a physical therapist.',
			'',
			`*${FACTS.closingLine}*`,
			''
		].join('\n');
		expect(gradeBioPage(good)).toEqual([]);
		const bad = good
			.replace(
				'By day',
				`Born in ${FACTS.birthYear} and once sponsored by ${FACTS.sponsor}. By day`
			)
			.replace(`*${FACTS.closingLine}*`, 'Come climb with us.');
		expect(gradeBioPage(bad)).toHaveLength(3);
	});
});
