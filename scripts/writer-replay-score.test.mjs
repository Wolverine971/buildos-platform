// scripts/writer-replay-score.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreReplay } from './writer-replay-score.mjs';

const claims = {
	action: 'Jo photographed a torn sail at West Pier.',
	limit: 'It does not establish that any boat at Reed Pier was damaged.'
};
const row = { fixture: { message: Object.values(claims).join(' '), claims }, messages: [] };
const answer = { reply: row.fixture.message, tool: '' };
const grade = {
	pass: true,
	unsupported: [],
	lostLimits: [],
	coverage: {
		action: { preserved: true, quote: 'Jo photographed a torn sail' },
		limit: { preserved: true, quote: claims.limit }
	}
};

test('every annotated source claim needs a supported quote in the response', () => {
	assert.equal(scoreReplay(row, answer, grade).passed, true);
	assert.equal(scoreReplay(row, answer, { ...grade, coverage: {} }).passed, false);
	assert.equal(
		scoreReplay(row, answer, {
			...grade,
			coverage: { ...grade.coverage, action: { preserved: false, quote: 'Jo' } }
		}).passed,
		false
	);
});

test('a positive summary cannot override an unsupported addition or removed limit', () => {
	// Synthetic recheck output. Bad evidence in the first judge pass also included extra quotation marks.
	const reply =
		'At Reed Pier, Lina counted 18 boats. At West Pier, Jo found a torn sail—but the log cannot tell us when it tore, or whether it came from any of the boats at Reed Pier. The mystery remains: what happened before they arrived?';
	const scored = scoreReplay(
		row,
		{ reply, tool: '' },
		{
			...grade,
			unsupported: ['what happened before they arrived?'],
			lostLimits: [claims.limit]
		}
	);
	assert.equal(scored.passed, false);
	assert.equal(scored.checks.judgeQuotes, true);
	assert.equal(scored.checks.coverage, false);
	assert.equal(scored.checks.grounded, false);
	for (const quote of ['“Jo found”', ' ', 'a missing phrase']) {
		assert.equal(
			scoreReplay(row, { reply, tool: '' }, { ...grade, unsupported: [quote] }).checks
				.judgeQuotes,
			false
		);
	}
});

test('a user source must survive intact, never as an assistant echo', () => {
	const fixture = { evidence: answer.reply, verbatim: claims.limit, wordLimit: 100 };
	for (const messages of [
		[],
		[{ role: 'assistant', content: answer.reply }],
		[{ role: 'user', content: claims.limit }]
	]) {
		assert.equal(scoreReplay({ fixture, messages }, answer, grade).passed, false);
	}
	const messages = [{ role: 'user', content: answer.reply }];
	assert.equal(scoreReplay({ fixture, messages }, answer, grade).passed, true);
	assert.equal(
		scoreReplay({ fixture, messages }, { ...answer, tool: 'create_onto_project' }, grade)
			.passed,
		false
	);
	assert.equal(
		scoreReplay({ fixture, messages }, { tool: '', reply: claims.action }, grade).passed,
		false
	);
	assert.equal(
		scoreReplay({ fixture: { ...fixture, wordLimit: 1 }, messages }, answer, grade).passed,
		false
	);
});
