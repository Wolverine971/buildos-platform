// apps/web/src/lib/components/today/TodayPickCard.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import TodayPickCard from './TodayPickCard.svelte';
import type { TodayPick } from './today-picks';

// jsdom has no Web Animations; the card's slide-in needs a stub that finishes at once.
Element.prototype.animate = vi.fn(() => {
	let finish: ((event: AnimationPlaybackEvent) => void) | null = null;
	return {
		cancel: vi.fn(),
		currentTime: 0,
		finished: Promise.resolve(),
		playState: 'finished',
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
		get onfinish() {
			return finish;
		},
		set onfinish(handler: ((event: AnimationPlaybackEvent) => void) | null) {
			finish = handler;
			if (handler) setTimeout(() => handler({} as AnimationPlaybackEvent), 0);
		}
	} as unknown as Animation;
});

afterEach(() => {
	cleanup();
});

const task = {
	id: 'task-1',
	project_id: 'project-1',
	project_name: 'Launch Project',
	title: 'Write launch plan',
	description: null,
	state_key: 'todo',
	due_at: null,
	start_at: null,
	priority: null,
	updated_at: '2026-11-21T00:00:00Z',
	bucket: 'due_soon' as const
};

const taskPick: TodayPick = {
	key: 'task:task-1',
	kind: 'due',
	title: task.title,
	projectId: 'project-1',
	projectName: 'Launch Project',
	why: 'Due tomorrow.',
	task,
	waiting: null
};

/** An ask the morning pass wrote with no task behind it. */
const askPick: TodayPick = {
	key: 'waiting:ask-1',
	kind: 'waiting',
	title: 'Your approval on the script draft',
	projectId: 'project-1',
	projectName: 'Launch Project',
	why: 'BuildOS agent is waiting on you since Nov 9.',
	task: null,
	waiting: {
		id: 'ask-1',
		direction: 'on_you',
		who: 'BuildOS agent',
		who_kind: 'agent',
		what: 'Your approval on the script draft',
		project_id: 'project-1',
		project_name: 'Launch Project',
		task_id: null,
		since: '2026-11-09'
	}
};

function renderCard(pick: TodayPick) {
	const handlers = {
		onOpen: vi.fn(),
		onTaskState: vi.fn(),
		onAskStatus: vi.fn()
	};
	render(TodayPickCard, { props: { picks: [pick], time: 'afternoon', ...handlers } });
	return handlers;
}

const secondPick: TodayPick = {
	...taskPick,
	key: 'task:task-2',
	title: 'Email the beta list',
	task: { ...task, id: 'task-2', title: 'Email the beta list' }
};

function renderDeck(picks: TodayPick[], rememberKey: string | null = null) {
	const handlers = {
		onOpen: vi.fn(),
		onTaskState: vi.fn(),
		onAskStatus: vi.fn(),
		onBrowse: vi.fn()
	};
	const view = render(TodayPickCard, {
		props: { picks, time: 'afternoon', rememberKey, ...handlers }
	});
	return { ...view, handlers };
}

const shownTitle = () => screen.getByRole('heading', { level: 2 }).textContent?.trim();

/** A finger drag across the card, as a phone sends it. */
async function swipeBy(element: HTMLElement, dx: number) {
	const at = (type: string, x: number, time: number) => {
		const event = new Event(type, { bubbles: true, cancelable: true });
		Object.assign(event, {
			pointerId: 1,
			pointerType: 'touch',
			isPrimary: true,
			clientX: x,
			clientY: 100
		});
		Object.defineProperty(event, 'timeStamp', { value: time });
		element.dispatchEvent(event);
	};
	at('pointerdown', 200, 0);
	at('pointermove', 200 + dx / 2, 150);
	at('pointermove', 200 + dx, 300);
	at('pointerup', 200 + dx, 300);
	await tick();
}

describe('TodayPickCard', () => {
	it('links the title to the task and the project name to the project, with no Open or Done button', async () => {
		const handlers = renderCard(taskPick);

		expect(screen.getByRole('link', { name: 'Open project Launch Project' })).toHaveAttribute(
			'href',
			'/projects/project-1'
		);
		expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();

		await fireEvent.click(
			screen.getByRole('button', { name: 'Open task "Write launch plan"' })
		);
		expect(handlers.onOpen).toHaveBeenCalledWith(taskPick);
	});

	it('changes the task status from the menu and ignores a pick of the status it already has', async () => {
		const handlers = renderCard(taskPick);
		const trigger = () => screen.getByRole('button', { name: 'Status: To do. Change status' });

		await fireEvent.click(trigger());
		expect(
			screen.getAllByRole('menuitemradio').map((item) => item.textContent?.trim())
		).toEqual(['To do', 'In progress', 'Blocked', 'Done']);
		expect(screen.getByRole('menuitemradio', { name: 'To do' })).toHaveAttribute(
			'aria-checked',
			'true'
		);

		await fireEvent.click(screen.getByRole('menuitemradio', { name: 'In progress' }));
		expect(handlers.onTaskState).toHaveBeenCalledWith(taskPick, 'in_progress');
		expect(screen.queryByRole('menu')).toBeNull();

		await fireEvent.click(trigger());
		await fireEvent.click(screen.getByRole('menuitemradio', { name: 'To do' }));
		expect(handlers.onTaskState).toHaveBeenCalledTimes(1);
	});

	it('gives an ask with no task a plain title and Handled / Not needed instead of task statuses', async () => {
		const handlers = renderCard(askPick);

		expect(screen.queryByRole('button', { name: /^Open task/ })).toBeNull();
		expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(askPick.title);
		expect(
			screen.getByRole('link', { name: 'Open project Launch Project' })
		).toBeInTheDocument();

		await fireEvent.click(screen.getByRole('button', { name: 'Change status' }));
		expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0);
		await fireEvent.click(screen.getByRole('menuitem', { name: /Not needed/ }));
		expect(handlers.onAskStatus).toHaveBeenCalledWith(askPick, 'dismissed');
		expect(handlers.onTaskState).not.toHaveBeenCalled();
	});

	it('steps through the deck with Next and Previous, with no "Not this" button', async () => {
		renderDeck([taskPick, secondPick, askPick]);

		expect(screen.queryByRole('button', { name: 'Not this' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Previous suggestion' })).toBeNull();
		expect(screen.getByText('1 of 3')).toBeInTheDocument();
		expect(shownTitle()).toBe('Write launch plan');

		await fireEvent.click(screen.getByRole('button', { name: 'Next suggestion' }));
		expect(shownTitle()).toBe('Email the beta list');
		expect(screen.getByText('2 of 3')).toBeInTheDocument();
		expect(screen.getByText('Or this')).toBeInTheDocument();

		await fireEvent.click(screen.getByRole('button', { name: 'Next suggestion' }));
		expect(shownTitle()).toBe(askPick.title);
		expect(screen.getByRole('button', { name: 'Next suggestion' })).toBeDisabled();

		await fireEvent.click(screen.getByRole('button', { name: 'Previous suggestion' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Previous suggestion' }));
		expect(shownTitle()).toBe('Write launch plan');
		expect(screen.queryByRole('button', { name: 'Previous suggestion' })).toBeNull();
	});

	it('swipes left for the next card and right to go back, and a short drag stays put', async () => {
		renderDeck([taskPick, secondPick]);
		const card = screen.getByRole('region', { name: 'What to work on' });

		await swipeBy(card, -20);
		expect(shownTitle()).toBe('Write launch plan');

		await swipeBy(card, -120);
		expect(shownTitle()).toBe('Email the beta list');

		// Nothing past the last card: the drag springs back.
		await swipeBy(card, -120);
		expect(shownTitle()).toBe('Email the beta list');

		await swipeBy(card, 120);
		expect(shownTitle()).toBe('Write launch plan');
	});

	it('moves to the card that took its place when the shown one leaves the deck', async () => {
		const { rerender } = renderDeck([taskPick, secondPick, askPick]);
		await fireEvent.click(screen.getByRole('button', { name: 'Next suggestion' }));
		expect(shownTitle()).toBe('Email the beta list');

		await rerender({ picks: [taskPick, askPick] });
		expect(shownTitle()).toBe(askPick.title);
		expect(screen.getByText('2 of 2')).toBeInTheDocument();

		// A reorder keeps you on the same item.
		await rerender({ picks: [askPick, taskPick] });
		expect(shownTitle()).toBe(askPick.title);
	});

	it('reports each step with its position and how it was reached', async () => {
		const { handlers } = renderDeck([taskPick, secondPick, askPick]);
		const card = screen.getByRole('region', { name: 'What to work on' });

		await fireEvent.click(screen.getByRole('button', { name: 'Next suggestion' }));
		await swipeBy(card, -120);
		await fireEvent.keyDown(screen.getByRole('button', { name: 'Previous suggestion' }), {
			key: 'ArrowLeft'
		});
		expect(handlers.onBrowse.mock.calls.map(([step]) => step)).toEqual([
			{ position: 2, total: 3, via: 'button' },
			{ position: 3, total: 3, via: 'swipe' },
			{ position: 2, total: 3, via: 'key' }
		]);
	});

	it('comes back to the card you were on today', async () => {
		localStorage.clear();
		renderDeck([taskPick, secondPick, askPick], 'deck:2026-12-02');
		await fireEvent.click(screen.getByRole('button', { name: 'Next suggestion' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Next suggestion' }));
		cleanup();

		renderDeck([taskPick, secondPick, askPick], 'deck:2026-12-02');
		await tick();
		expect(shownTitle()).toBe(askPick.title);
		cleanup();

		// The saved card was finished elsewhere: land on the card that took its place.
		renderDeck([taskPick, secondPick], 'deck:2026-12-02');
		await tick();
		expect(shownTitle()).toBe('Email the beta list');
		cleanup();

		// A new day starts on card 1.
		renderDeck([taskPick, secondPick, askPick], 'deck:2026-12-03');
		await tick();
		expect(shownTitle()).toBe('Write launch plan');
		localStorage.clear();
	});

	it('shows the next card peeking out only while there is a next card', async () => {
		const { container } = renderDeck([taskPick, secondPick]);
		const peek = () => container.querySelector('.deck-peek');
		expect(peek()).toHaveClass('shown');
		await fireEvent.click(screen.getByRole('button', { name: 'Next suggestion' }));
		expect(peek()).not.toHaveClass('shown');
		cleanup();

		const single = renderDeck([taskPick]);
		expect(single.container.querySelector('.deck-peek')).toBeNull();
	});

	it('renders nothing when there is no pick and nothing was just done', () => {
		const handlers = { onOpen: vi.fn(), onTaskState: vi.fn(), onAskStatus: vi.fn() };
		render(TodayPickCard, { props: { picks: [], time: 'afternoon', ...handlers } });
		expect(screen.queryByRole('region', { name: 'What to work on' })).toBeNull();
		cleanup();

		render(TodayPickCard, {
			props: { picks: [], time: 'afternoon', lastDone: 'Write launch plan', ...handlers }
		});
		expect(screen.getByText(/Marked done: Write launch plan/)).toBeInTheDocument();
	});
});
