// apps/web/src/lib/components/project/empty-project.test.ts
import { describe, expect, it } from 'vitest';
import { firstThinkingLogWords, isEmptyProject } from './empty-project';

const empty = {
	taskTotal: 0,
	taskCount: 0,
	goals: [],
	plans: [],
	milestones: [],
	risks: [],
	childProjectCount: 0
};

describe('isEmptyProject', () => {
	it('is empty with no tasks and no goals, plans, milestones or risks', () => {
		expect(isEmptyProject(empty)).toBe(true);
		expect(isEmptyProject({ ...empty, goals: [{ deleted_at: '2026-01-01' }] })).toBe(true);
	});

	it('is not empty once anything is tracked, or when it holds sub-projects', () => {
		expect(isEmptyProject({ ...empty, taskTotal: 1 })).toBe(false);
		expect(isEmptyProject({ ...empty, risks: [{ deleted_at: null }] })).toBe(false);
		expect(isEmptyProject({ ...empty, childProjectCount: 2 })).toBe(false);
	});
});

describe('firstThinkingLogWords', () => {
	const log = [
		'# Thinking log — Clients',
		'',
		'_Your own words from project chats, newest first._',
		'',
		'## 2026-08-02 · Pricing',
		'',
		'_From a project chat_',
		'',
		'A later message.',
		'',
		'## 2026-08-01 · Getting clients',
		'',
		'_From chat "New project" · 9:14 AM_',
		'',
		"I'm working on getting **clients** for my business",
		'',
		'And a second paragraph.'
	].join('\n');

	it('reads the first message of the oldest entry', () => {
		expect(firstThinkingLogWords(log)).toBe("I'm working on getting clients for my business");
	});

	it('clips long words at a word boundary', () => {
		const long = `## 2026-08-01 · Topic\n\n_From a project chat_\n\n${'word '.repeat(80)}`;
		const quote = firstThinkingLogWords(long, 40)!;
		expect(quote.endsWith('…')).toBe(true);
		expect(quote.length).toBeLessThanOrEqual(41);
		expect(quote).not.toMatch(/wor…$/);
	});

	it('returns null when there is nothing the user said', () => {
		expect(firstThinkingLogWords(null)).toBeNull();
		expect(firstThinkingLogWords('# Thinking log\n\n_Intro only._')).toBeNull();
		expect(firstThinkingLogWords('## 2026-08-01 · Topic\n\n_From a project chat_')).toBeNull();
	});
});
