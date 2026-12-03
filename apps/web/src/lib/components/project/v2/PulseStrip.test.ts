// apps/web/src/lib/components/project/v2/PulseStrip.test.ts
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import type { ProjectLogEntryWithMeta } from '@buildos/shared-types';
import type { OntoEvent } from '$lib/types/onto';
import PulseStrip from './PulseStrip.svelte';

const { fetchProjectLogsMock } = vi.hoisted(() => ({
	fetchProjectLogsMock: vi.fn()
}));

vi.mock('$lib/components/project/project-page-data-controller', () => ({
	fetchProjectLogs: fetchProjectLogsMock
}));

const NOW = new Date('2026-05-09T16:00:00.000Z');

function createEvent(overrides: Partial<OntoEvent>): OntoEvent {
	return {
		id: crypto.randomUUID(),
		org_id: null,
		project_id: '11111111-1111-4111-8111-111111111111',
		owner_entity_type: 'project',
		owner_entity_id: '11111111-1111-4111-8111-111111111111',
		type_key: 'meeting',
		state_key: 'scheduled',
		title: 'Project event',
		description: null,
		location: null,
		start_at: '2026-05-09T17:00:00.000Z',
		end_at: '2026-05-09T18:00:00.000Z',
		all_day: false,
		timezone: null,
		recurrence: {},
		external_link: null,
		props: {},
		last_synced_at: null,
		sync_status: 'not_synced',
		sync_error: null,
		deleted_at: null,
		facet_context: null,
		facet_scale: null,
		facet_stage: null,
		created_by: '22222222-2222-4222-8222-222222222222',
		created_at: '2026-05-01T12:00:00.000Z',
		updated_at: '2026-05-01T12:00:00.000Z',
		...overrides
	};
}

function createLog(overrides: Partial<ProjectLogEntryWithMeta> = {}): ProjectLogEntryWithMeta {
	return {
		id: crypto.randomUUID(),
		project_id: '11111111-1111-4111-8111-111111111111',
		entity_type: 'task',
		entity_id: crypto.randomUUID(),
		action: 'updated',
		before_data: null,
		after_data: null,
		changed_by: '22222222-2222-4222-8222-222222222222',
		change_source: 'form',
		chat_session_id: null,
		created_at: '2026-05-09T15:00:00.000Z',
		entity_name: 'Changed task',
		...overrides
	};
}

function renderPulseStrip(
	events: OntoEvent[],
	options: { mode?: 'pulse' | 'workspace'; onOpenCalendar?: () => void } = {}
) {
	render(PulseStrip, {
		props: {
			projectId: '11111111-1111-4111-8111-111111111111',
			tasks: [],
			milestones: [],
			goals: [],
			events,
			mode: options.mode,
			onOpenEntity: vi.fn(),
			onOpenCalendar: options.onOpenCalendar
		}
	});
}

describe('PulseStrip', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(NOW);
		fetchProjectLogsMock.mockResolvedValue({ logs: [], total: 0, hasMore: false });
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.clearAllMocks();
	});

	// Both mobile (tabbed) and desktop (two-column) layouts are in the DOM,
	// gated only by CSS. The mobile tab defaults to History, while scheduled
	// items remain present in the desktop layout.
	it('does not show events that have already ended in Schedule', () => {
		renderPulseStrip([
			createEvent({
				title: 'Past review',
				start_at: '2026-05-09T14:00:00.000Z',
				end_at: '2026-05-09T15:00:00.000Z'
			}),
			createEvent({
				title: 'Future review',
				start_at: '2026-05-09T17:00:00.000Z',
				end_at: '2026-05-09T18:00:00.000Z'
			})
		]);

		expect(screen.queryByText('Past review')).not.toBeInTheDocument();
		expect(screen.getAllByText('Future review').length).toBeGreaterThan(0);
	});

	it('offers "Open calendar" in Schedule only when the project has a calendar', async () => {
		renderPulseStrip([], { mode: 'workspace' });
		expect(screen.queryByRole('button', { name: 'Open calendar' })).not.toBeInTheDocument();
		cleanup();

		const onOpenCalendar = vi.fn();
		renderPulseStrip([], { mode: 'workspace', onOpenCalendar });
		const [link] = screen.getAllByRole('button', { name: 'Open calendar' });
		await fireEvent.click(link!);
		expect(onOpenCalendar).toHaveBeenCalledTimes(1);
	});

	it('keeps an in-progress event without marking it late', () => {
		renderPulseStrip([
			createEvent({
				title: 'Live planning session',
				start_at: '2026-05-09T15:30:00.000Z',
				end_at: '2026-05-09T16:30:00.000Z'
			})
		]);

		expect(screen.getAllByText('Live planning session').length).toBeGreaterThan(0);
		expect(screen.getAllByText('now').length).toBeGreaterThan(0);
		expect(screen.queryByText(/late/i)).not.toBeInTheDocument();
	});

	it('does not display structural edge logs in recent activity', async () => {
		vi.useRealTimers();
		fetchProjectLogsMock.mockResolvedValue({
			logs: [
				createLog({
					entity_type: 'edge',
					entity_name: 'references'
				}),
				createLog({
					entity_type: 'document',
					entity_name: 'Visible project brief'
				})
			],
			total: 2,
			hasMore: false
		});

		renderPulseStrip([]);

		expect((await screen.findAllByText('Visible project brief')).length).toBeGreaterThan(0);
		expect(screen.queryByText('references')).not.toBeInTheDocument();
	});

	it('loads complete history pages in workspace mode', async () => {
		vi.useRealTimers();
		fetchProjectLogsMock
			.mockResolvedValueOnce({
				logs: [
					createLog({
						id: 'log-1',
						entity_id: 'shared-task',
						entity_name: 'First change',
						created_at: new Date().toISOString()
					})
				],
				total: 2,
				hasMore: true
			})
			.mockResolvedValueOnce({
				logs: [
					createLog({
						id: 'log-2',
						entity_id: 'shared-task',
						entity_name: 'Second change',
						created_at: new Date(
							new Date().setDate(new Date().getDate() - 1)
						).toISOString()
					})
				],
				total: 2,
				hasMore: false
			});

		renderPulseStrip([], { mode: 'workspace' });

		const loadMoreButtons = await screen.findAllByRole('button', {
			name: 'Load more activity (1/2)'
		});
		await fireEvent.click(loadMoreButtons[0]!);

		await waitFor(() => {
			expect(fetchProjectLogsMock).toHaveBeenLastCalledWith({
				projectId: '11111111-1111-4111-8111-111111111111',
				limit: 20,
				offset: 1
			});
			expect(screen.getAllByText('Second change').length).toBeGreaterThan(0);
			expect(screen.getAllByText('First change').length).toBeGreaterThan(0);
			expect(screen.getAllByRole('heading', { name: 'Today' })).toHaveLength(2);
			expect(screen.getAllByRole('heading', { name: 'Yesterday' })).toHaveLength(2);
		});
	});

	it('names workspace activity regions and tabs for assistive technology', async () => {
		vi.useRealTimers();
		renderPulseStrip([], { mode: 'workspace' });

		expect(screen.getAllByRole('region', { name: 'Project activity' })).toHaveLength(2);
		expect(screen.getByRole('tablist', { name: 'Project activity views' })).toBeInTheDocument();
		expect(screen.getByRole('tab', { name: 'History' })).toBeInTheDocument();
		expect(screen.getByRole('tab', { name: 'Schedule' })).toBeInTheDocument();
		expect(screen.queryByRole('tab', { name: /Up next/ })).not.toBeInTheDocument();
	});

	it('keeps meaningful provenance without lifetime totals or implementation-only sources', async () => {
		vi.useRealTimers();
		fetchProjectLogsMock.mockResolvedValue({
			logs: [
				createLog({
					id: 'api-log',
					entity_name: 'Imported task',
					change_source: 'api'
				}),
				createLog({
					id: 'chat-log',
					entity_name: 'Discussed task',
					change_source: 'chat'
				})
			],
			total: 2,
			hasMore: false
		});

		renderPulseStrip(
			[
				createEvent({
					title: 'Project review',
					start_at: '2027-05-09T17:00:00.000Z',
					end_at: '2027-05-09T18:00:00.000Z'
				})
			],
			{ mode: 'workspace' }
		);

		expect((await screen.findAllByText('Discussed task')).length).toBeGreaterThan(0);
		expect(screen.queryByText('2 changes')).not.toBeInTheDocument();
		expect(screen.queryByText('1 item')).not.toBeInTheDocument();
		expect(screen.getAllByText('via BuildOS chat').length).toBeGreaterThan(0);
		expect(screen.queryByText('via api')).not.toBeInTheDocument();
	});

	it('names the outside agent and its owner instead of "via agent call"', async () => {
		vi.useRealTimers();
		fetchProjectLogsMock.mockResolvedValue({
			logs: [
				createLog({
					id: 'agent-log',
					entity_name: 'Update welcome email',
					action: 'created',
					change_source: 'agent_call',
					actor_display_name: 'Your Codex (Codex-all-projects)',
					actor_type: 'external_agent',
					source_label: null
				}),
				createLog({
					id: 'gateway-chat-log',
					entity_name: 'START HERE',
					action: 'updated',
					change_source: 'agent_call',
					changed_by_name: 'DJ Wayne',
					source_label: 'BuildOS chat'
				})
			],
			total: 2,
			hasMore: false
		});

		renderPulseStrip([], { mode: 'workspace' });

		expect(
			(await screen.findAllByText('Your Codex (Codex-all-projects) added')).length
		).toBeGreaterThan(0);
		expect(screen.getAllByText('DJ Wayne updated').length).toBeGreaterThan(0);
		expect(screen.getAllByText('via BuildOS chat').length).toBeGreaterThan(0);
		expect(screen.queryByText('via agent call')).not.toBeInTheDocument();
	});
});
