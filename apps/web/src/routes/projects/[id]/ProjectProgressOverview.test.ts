// apps/web/src/routes/projects/[id]/ProjectProgressOverview.test.ts
// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Milestone, Project, Risk } from '$lib/types/onto';
import type { ProjectTasksCoverage } from '$lib/types/project-full-data';
import ProjectProgressOverview from '$lib/components/project/ProjectProgressOverview.svelte';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const MILESTONE_ID = '33333333-3333-4333-8333-333333333333';

const tasksCoverage: ProjectTasksCoverage = {
	scope: 'all',
	as_of: '2026-08-26T12:00:00.000Z',
	complete: true,
	returned: 10,
	total: 10,
	buckets: {
		backlog: { returned: 1, total: 1, complete: true },
		in_progress: { returned: 2, total: 2, complete: true },
		scheduled: { returned: 1, total: 1, complete: true },
		overdue: { returned: 1, total: 1, complete: true },
		blocked: { returned: 1, total: 1, complete: true },
		done: { returned: 4, total: 4, complete: true }
	}
};

const project = {
	id: PROJECT_ID,
	name: 'Launch project',
	type_key: 'project',
	state_key: 'active',
	props: {},
	start_at: '2026-07-01T12:00:00.000Z',
	end_at: '2026-10-31T12:00:00.000Z',
	created_by: '22222222-2222-4222-8222-222222222222',
	created_at: '2026-07-01T12:00:00.000Z',
	updated_at: '2026-08-26T12:00:00.000Z'
} as Project;

const milestone = {
	id: MILESTONE_ID,
	project_id: PROJECT_ID,
	title: 'Public launch',
	state_key: 'in_progress',
	due_at: '2026-09-15T12:00:00.000Z',
	props: {},
	created_by: '22222222-2222-4222-8222-222222222222',
	created_at: '2026-07-01T12:00:00.000Z',
	updated_at: '2026-08-26T12:00:00.000Z'
} as Milestone;

const highRisk = {
	id: '44444444-4444-4444-8444-444444444444',
	project_id: PROJECT_ID,
	title: 'Approval delay',
	state_key: 'identified',
	impact: 'high',
	props: {},
	created_by: '22222222-2222-4222-8222-222222222222',
	created_at: '2026-07-01T12:00:00.000Z',
	updated_at: '2026-08-26T12:00:00.000Z'
} as Risk;

afterEach(() => {
	cleanup();
});

function milestoneAt(id: string, title: string, dueAt: string, state = 'pending') {
	return { ...milestone, id, title, due_at: dueAt, state_key: state } as Milestone;
}

describe('ProjectProgressOverview', () => {
	it('says progress in one line beside one bar and folds a lone milestone into it', async () => {
		const onOpenTasks = vi.fn();
		const onOpenMilestone = vi.fn();

		render(ProjectProgressOverview, {
			props: {
				project,
				tasksCoverage,
				milestones: [milestone],
				risks: [highRisk],
				onOpenTasks,
				onOpenMilestone
			}
		});

		expect(
			screen.getByText(
				'4 of 10 done · 1 overdue · 1 blocked · 1 high-impact risk · Target Oct 31'
			)
		).toBeInTheDocument();
		const bar = screen.getByRole('img', {
			name: 'Done: 4, In progress: 2, Needs attention: 2, Not started: 2'
		});
		// Each segment explains itself on hover.
		expect([...bar.children].map((segment) => segment.getAttribute('title'))).toEqual([
			'Done: 4',
			'In progress: 2',
			'Needs attention: 2',
			'Not started: 2'
		]);
		// The ring, the task mix and its legend are gone.
		expect(screen.queryByText('40%')).not.toBeInTheDocument();
		expect(screen.queryByText('Task mix')).not.toBeInTheDocument();
		// One or two milestones never get a timeline of their own.
		expect(screen.queryByText('Milestone timeline')).not.toBeInTheDocument();

		await fireEvent.click(screen.getByRole('button', { name: /^Open tasks\./ }));
		expect(onOpenTasks).toHaveBeenCalledOnce();

		const next = screen.getByRole('button', {
			name: /Open milestone Public launch, In progress, Sep 15/
		});
		expect(next).toHaveTextContent('Next: Public launch · Sep 15');
		await fireEvent.click(next);
		expect(onOpenMilestone).toHaveBeenCalledWith(MILESTONE_ID);
	});

	it('shows the full timeline only from three milestones', () => {
		render(ProjectProgressOverview, {
			props: {
				project,
				tasksCoverage,
				milestones: [
					milestoneAt('m-1', 'Outline', '2026-08-01T12:00:00.000Z', 'completed'),
					milestoneAt('m-2', 'Full draft', '2026-09-01T12:00:00.000Z'),
					milestoneAt('m-3', 'Launch', '2026-10-01T12:00:00.000Z')
				],
				risks: [],
				onOpenTasks: vi.fn(),
				onOpenMilestone: vi.fn()
			}
		});

		expect(screen.getByText('Milestone timeline')).toBeInTheDocument();
		expect(
			screen.getByRole('button', { name: /Open milestone Full draft/ })
		).toBeInTheDocument();
		expect(screen.queryByText(/^Next:/)).not.toBeInTheDocument();
		expect(screen.getByText('4 of 10 done · 1 overdue · 1 blocked')).toBeInTheDocument();
	});

	it('folds undated milestones into the "Next" line instead of an empty timeline', () => {
		render(ProjectProgressOverview, {
			props: {
				project,
				tasksCoverage,
				milestones: [
					{ ...milestoneAt('m-1', 'Outline', ''), due_at: null } as Milestone,
					{ ...milestoneAt('m-2', 'Full draft', ''), due_at: null } as Milestone,
					milestoneAt('m-3', 'Launch', '2026-10-01T12:00:00.000Z')
				],
				risks: [],
				onOpenTasks: vi.fn(),
				onOpenMilestone: vi.fn()
			}
		});

		// Only one has a date, so a timeline would show "Today" and little else.
		expect(screen.queryByText('Milestone timeline')).not.toBeInTheDocument();
		expect(screen.getByRole('button', { name: /Open milestone Launch/ })).toHaveTextContent(
			'Next: Launch · Oct 1'
		);
	});

	it('marks a late lone milestone and leaves out what is zero', () => {
		const quiet: ProjectTasksCoverage = {
			...tasksCoverage,
			total: 3,
			buckets: {
				backlog: { returned: 2, total: 2, complete: true },
				in_progress: { returned: 0, total: 0, complete: true },
				scheduled: { returned: 0, total: 0, complete: true },
				overdue: { returned: 0, total: 0, complete: true },
				blocked: { returned: 0, total: 0, complete: true },
				done: { returned: 1, total: 1, complete: true }
			}
		};
		render(ProjectProgressOverview, {
			props: {
				project: { ...project, end_at: null },
				tasksCoverage: quiet,
				milestones: [milestoneAt('m-late', 'Full draft', '2026-08-01T12:00:00.000Z')],
				risks: [],
				onOpenTasks: vi.fn(),
				onOpenMilestone: vi.fn()
			}
		});

		expect(screen.getByText('1 of 3 done')).toBeInTheDocument();
		expect(screen.getByRole('img', { name: 'Done: 1, Not started: 2' })).toBeInTheDocument();
		expect(
			screen.getByRole('button', { name: /Open milestone Full draft, Late/ })
		).toHaveTextContent('Late: Full draft · Aug 1');
	});

	it('hides milestones entirely when there are none', () => {
		render(ProjectProgressOverview, {
			props: {
				project,
				tasksCoverage,
				milestones: [],
				risks: [],
				onOpenTasks: vi.fn(),
				onOpenMilestone: vi.fn()
			}
		});

		expect(screen.queryByText('Milestone timeline')).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /Open milestone/ })).not.toBeInTheDocument();
		expect(screen.queryByText('Today')).not.toBeInTheDocument();
	});
});
