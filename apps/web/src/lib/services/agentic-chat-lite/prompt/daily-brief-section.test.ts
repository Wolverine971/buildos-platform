// apps/web/src/lib/services/agentic-chat-lite/prompt/daily-brief-section.test.ts
import { describe, expect, it } from 'vitest';
import {
	DAILY_BRIEF_TOP_MAX_CHARS,
	briefTopHalf,
	buildDailyBriefSection,
	readDailyBrief
} from './daily-brief-section';

const TASK_LINK = '[Send the beta invite](/projects/p-1/tasks/t-1)';

function briefData(overrides: Record<string, unknown> = {}) {
	return {
		brief_id: 'brief-1',
		brief_date: '2026-12-04',
		executive_summary: [
			'# Dec 4, 2026',
			'## Executive Brief',
			'Two projects need attention.',
			'## Attention Required',
			'### Overdue Tasks (1)',
			`- **${TASK_LINK}**`,
			'## Project Details',
			'## [Launch Alpha](/projects/p-1)',
			'### Status',
			'Per-project write-up that should not be repeated.'
		].join('\n'),
		priority_actions: ['Send the beta invite', 'Review onboarding'],
		project_briefs: [
			{ id: 'pb-1', project_id: 'p-1', project_name: 'Launch Alpha', brief_content: 'x' },
			{ id: 'pb-2', project_id: 'p-2', project_name: null, brief_content: 'y' }
		],
		workspace_project_id: 'ws-1',
		...overrides
	};
}

describe('buildDailyBriefSection', () => {
	it('carries the brief top half with its task links, the priorities and the project index', () => {
		const section = buildDailyBriefSection('daily_brief', briefData());
		expect(section?.id).toBe('daily_brief');
		const content = section!.content;
		expect(content).toContain('daily brief for 2026-12-04 [brief-1]');
		expect(content).toContain('Two projects need attention.');
		// The ids "mark these done" needs ride in the links.
		expect(content).toContain(TASK_LINK);
		expect(content).toContain('1. Send the beta invite\n2. Review onboarding');
		expect(content).toContain('- Launch Alpha [p-1]');
		expect(content).toContain('- Untitled project [p-2]');
		// The per-project write-ups are indexed, not repeated.
		expect(content).not.toContain('Per-project write-up');
		expect(section!.slots).toMatchObject({ priorityActions: 2, projectParts: 2 });
	});

	it('renders only for a brief chat with a loaded brief', () => {
		expect(buildDailyBriefSection('global', briefData())).toBeNull();
		expect(buildDailyBriefSection('calendar', briefData())).toBeNull();
		expect(buildDailyBriefSection('daily_brief', null)).toBeNull();
		expect(buildDailyBriefSection('daily_brief', { workspace_project_id: 'ws-1' })).toBeNull();
	});

	it('still renders the priorities and projects when the summary is empty', () => {
		const section = buildDailyBriefSection('daily_brief', briefData({ executive_summary: '' }));
		expect(section?.content).toContain('1. Send the beta invite');
		expect(section?.content).not.toContain('The brief:');
	});
});

describe('briefTopHalf', () => {
	it('cuts a long top half at a section boundary', () => {
		const section = (title: string) => `## ${title}\n${'a'.repeat(400)}`;
		const summary = Array.from({ length: 40 }, (_, i) => section(`Part ${i}`)).join('\n');
		const top = briefTopHalf(summary);
		expect(top.trimmed).toBe(true);
		expect(top.text.length).toBeLessThanOrEqual(DAILY_BRIEF_TOP_MAX_CHARS);
		expect(top.text.endsWith('a')).toBe(true);
		expect(top.text.split('## ').length - 1).toBeGreaterThan(5);
	});

	it('cuts on a line when one section alone runs past the cap', () => {
		const summary = `## Calendar\n${Array.from({ length: 2000 }, (_, i) => `- event ${i}`).join('\n')}`;
		const top = briefTopHalf(summary);
		expect(top.trimmed).toBe(true);
		expect(top.text.length).toBeLessThanOrEqual(DAILY_BRIEF_TOP_MAX_CHARS);
		expect(top.text.startsWith('## Calendar')).toBe(true);
	});
});

describe('readDailyBrief', () => {
	it('drops malformed rows instead of rendering them', () => {
		const brief = readDailyBrief(
			briefData({ priority_actions: ['ok', 3, ''], project_briefs: [{}, 'x'] })
		);
		expect(brief?.priorityActions).toEqual(['ok']);
		expect(brief?.projects).toEqual([]);
	});
});
