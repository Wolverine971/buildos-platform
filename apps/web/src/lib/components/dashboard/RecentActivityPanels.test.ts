// apps/web/src/lib/components/dashboard/RecentActivityPanels.test.ts
// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import RecentActivityPanels from './RecentActivityPanels.svelte';
import { createEmptyUserDashboardAnalytics } from '$lib/types/dashboard-analytics';

afterEach(() => {
	cleanup();
});

function task(id: string, title: string, state_key: string, due_at: string | null = null) {
	const at = new Date().toISOString();
	return {
		id,
		project_id: 'project-1',
		project_name: 'Launch',
		title,
		state_key,
		due_at,
		created_at: '2026-01-01T00:00:00.000Z',
		completed_at: null,
		updated_at: at,
		action_label: 'Updated' as const
	};
}

describe('RecentActivityPanels', () => {
	it('colors only Blocked and Overdue; every other status is plain gray', () => {
		const recent = createEmptyUserDashboardAnalytics().recent;
		recent.tasks = [
			task('a', 'Waiting on legal', 'blocked'),
			task('b', 'Send the deck', 'todo', '2020-01-01T00:00:00.000Z'),
			task('c', 'Draft the post', 'todo'),
			task('d', 'Record the demo', 'in_progress')
		];
		render(RecentActivityPanels, { props: { recent } });

		expect(screen.getByText('Blocked').className).toContain('text-warning');
		expect(screen.getByText('Overdue').className).toContain('text-destructive');
		for (const label of ['Todo', 'In Progress']) {
			const pill = screen.getByText(label);
			expect(pill.className).toContain('text-muted-foreground');
			expect(pill.className).not.toMatch(/text-(accent|info|success)/);
		}
	});

	it('names an untitled chat by its first message, never the internal context label', () => {
		const recent = createEmptyUserDashboardAnalytics().recent;
		recent.chatSessions = [
			{
				id: 'chat-1',
				title: 'Untitled chat session',
				summary: null,
				status: 'active',
				context_type: 'global',
				entity_id: null,
				context_label: 'Chat session in global context',
				project_id: null,
				project_name: null,
				message_count: 2,
				last_activity_at: new Date().toISOString(),
				first_message: 'Plan the launch week'
			}
		];
		render(RecentActivityPanels, { props: { recent } });

		expect(screen.getByText('Plan the launch week')).toBeInTheDocument();
		expect(screen.queryByText(/global context/)).toBeNull();
	});
});
