// apps/web/src/lib/components/today/TodayTwoWeeks.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CalendarItem } from '$lib/types/calendar-items';
import TodayTwoWeeks from './TodayTwoWeeks.svelte';
import { buildTwoWeeks } from './today-two-weeks';

afterEach(() => {
	cleanup();
});

function event(id: string, title: string, start_at: string, extra: Partial<CalendarItem> = {}) {
	return {
		calendar_item_id: id,
		item_type: 'event',
		item_kind: 'event',
		source_table: 'google_calendar',
		title,
		start_at,
		end_at: null,
		all_day: false,
		timezone: null,
		project_id: null,
		owner_entity_type: null,
		owner_entity_id: null,
		task_id: null,
		event_id: null,
		state_key: null,
		type_key: null,
		props: null,
		created_at: '',
		updated_at: '',
		...extra
	} as CalendarItem;
}

const monday = [
	event('a', 'Weekly planning', '2026-11-23T14:00:00Z', {
		props: { external_link: 'https://calendar.google.com/event?eid=a' },
		calendar_source_label: 'Work'
	}),
	event('b', 'Demo video review', '2026-11-23T18:00:00Z', {
		source_table: 'onto_events',
		project_id: 'project-1',
		task_id: 'task-9'
	}),
	event('c', 'Investor call', '2026-11-23T20:00:00Z'),
	event('d', 'Gym', '2026-11-23T22:30:00Z')
];

function renderStrip(
	items: CalendarItem[],
	compact = false,
	calendarConnected = true,
	readState: 'ready' | 'loading' | 'failed' = 'ready'
) {
	const onOpenTask = vi.fn();
	render(TodayTwoWeeks, {
		props: {
			days: buildTwoWeeks({
				start: '2026-11-15',
				today: '2026-11-21',
				timezone: 'America/New_York',
				items
			}),
			compact,
			calendarConnected,
			readState,
			projectNameOf: (id: string | null) => (id ? 'Launch Project' : null),
			onOpenTask
		}
	});
	return { onOpenTask };
}

describe('TodayTwoWeeks', () => {
	it('shows two Sunday-to-Saturday weeks, one button per day', () => {
		renderStrip(monday);

		const days = screen.getAllByRole('button', { name: /, November \d+/ });
		expect(days).toHaveLength(14);
		expect(days[0]).toHaveAccessibleName('Sunday, November 15: nothing booked');
		expect(days[6]).toHaveAccessibleName('Saturday, November 21, today: nothing booked');
		expect(days[13]).toHaveAccessibleName('Saturday, November 28: nothing booked');
		expect(screen.getByText('This week and next')).toBeInTheDocument();
	});

	it('fits two chips and a count in a busy day, then lists every event when the day is opened', async () => {
		const { onOpenTask } = renderStrip(monday);
		const day = screen.getByRole('button', { name: /^Monday, November 23:/ });

		expect(within(day).getByText('+2 more')).toBeInTheDocument();
		expect(within(day).queryByText('Investor call')).toBeNull();

		await fireEvent.click(day);
		const list = screen.getByRole('list');
		expect(
			within(list)
				.getAllByRole('listitem')
				.map((item) => item.textContent?.replace(/\s+/g, ' ').trim())
		).toEqual([
			'9:00 AM Weekly planning Work',
			'1:00 PM Demo video review Launch Project Open task',
			'3:00 PM Investor call Google Calendar',
			'5:30 PM Gym Google Calendar'
		]);
		expect(
			within(list).getByRole('link', { name: 'Open Weekly planning in Google Calendar' })
		).toHaveAttribute('href', 'https://calendar.google.com/event?eid=a');

		await fireEvent.click(within(list).getByRole('button', { name: 'Open task' }));
		expect(onOpenTask).toHaveBeenCalledWith('task-9', 'project-1');

		// The same day again closes the list.
		await fireEvent.click(day);
		expect(screen.queryByRole('list')).toBeNull();
	});

	it('hides "Open task" for a task with no project that is not on the day', async () => {
		renderStrip([
			event('e', 'Loose task block', '2026-11-23T18:00:00Z', {
				source_table: 'onto_events',
				task_id: 'task-loose'
			})
		]);
		await fireEvent.click(screen.getByRole('button', { name: /Monday, November 23/ }));
		expect(
			within(screen.getByRole('list')).queryByRole('button', { name: 'Open task' })
		).toBeNull();
	});

	it('is one quiet line when nothing is booked, offering Google Calendar only when unconnected', () => {
		renderStrip([]);
		expect(screen.getByText(/Nothing booked\./)).toBeInTheDocument();
		expect(screen.queryAllByRole('button')).toHaveLength(0);
		expect(screen.queryByRole('link', { name: /Connect Google Calendar/ })).toBeNull();
		cleanup();

		renderStrip([], false, false);
		expect(screen.getByRole('link', { name: /Connect Google Calendar/ })).toHaveAttribute(
			'href',
			'/profile?tab=calendar'
		);
	});

	it('keeps the grid instead of "Nothing booked" while Google is still being read', () => {
		renderStrip([], false, true, 'loading');
		expect(screen.queryByText(/Nothing booked/)).toBeNull();
		expect(screen.getByRole('region', { name: /Calendar/ })).toHaveAttribute(
			'aria-busy',
			'true'
		);
		const days = screen.getAllByRole('button', { name: /, November \d+/ });
		expect(days).toHaveLength(14);
		expect(days[0]).toHaveAccessibleName('Sunday, November 15');
		expect(screen.getByText('Loading calendar…')).toBeInTheDocument();
		expect(days.every((day) => day.querySelector('.booking-placeholder'))).toBe(true);
	});

	it('keeps known bookings visible while connected calendars are loading', () => {
		renderStrip(monday, false, true, 'loading');
		expect(screen.getByText('Weekly planning')).toBeInTheDocument();
		expect(document.querySelector('.booking-placeholder')).toBeNull();
	});

	it('never claims "Nothing booked" when the Google read failed', () => {
		renderStrip([], false, true, 'failed');
		expect(screen.queryByText(/Nothing booked/)).toBeNull();
		expect(screen.getByText("Couldn't load Google Calendar")).toBeInTheDocument();
		expect(screen.getAllByRole('button', { name: /, November \d+/ })).toHaveLength(14);
	});

	it('opens the next busy day by default on a phone', () => {
		renderStrip(monday, true);
		expect(screen.getByText('Monday, November 23')).toBeInTheDocument();
		expect(screen.getAllByRole('listitem')).toHaveLength(4);
	});

	it('counts scheduled items by kind and source, including entries beyond the chip limit', async () => {
		const work = {
			calendar_source_label: 'Work · owner@example.com',
			calendar_connection_label: 'owner@example.com'
		};
		renderStrip(
			[
				{ ...monday[0]!, ...work },
				...monday.slice(1),
				event('e', 'Evening review', '2026-11-23T23:00:00Z', work)
			],
			true
		);
		const busyDay = screen.getByRole('button', {
			name: 'Monday, November 23: 2 events from Work · owner@example.com, 1 task from Launch Project, 2 events from Google Calendar'
		});
		const summary = within(busyDay).getByTitle('2 events from Work · owner@example.com');
		expect(within(summary).getByText('Work')).toBeInTheDocument();
		expect(within(summary).getByText('2')).toBeInTheDocument();
		expect(within(busyDay).getByTitle('1 task from Launch Project')).toHaveTextContent(
			'Launch Project'
		);
		expect(within(busyDay).getByText('+2')).toBeInTheDocument();
		const emptyDay = screen.getByRole('button', {
			name: 'Tuesday, November 24: nothing booked'
		});
		await fireEvent.click(emptyDay);
		expect(busyDay).toHaveAttribute('aria-expanded', 'false');
		expect(emptyDay).toHaveAttribute('aria-expanded', 'true');
		expect(screen.getByText('Nothing booked')).toBeInTheDocument();
		await fireEvent.click(summary);
		expect(screen.getAllByRole('listitem')).toHaveLength(5);
		expect(
			within(screen.getByRole('list')).getAllByText('Work · owner@example.com')
		).toHaveLength(2);
	});
});
