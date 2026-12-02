// apps/web/src/lib/components/notifications/NotificationStack.test.ts
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import NotificationStack from './NotificationStack.svelte';
import type { GenericNotification, Notification } from '$lib/types/notification.types';

function genericNotification(index: number): GenericNotification {
	return {
		id: `notification-${index}`,
		type: 'generic',
		status: 'idle',
		createdAt: index,
		updatedAt: index,
		isMinimized: true,
		isPersistent: false,
		autoCloseMs: null,
		data: { title: `Notification ${index}`, subtitle: `Preview ${index}` },
		progress: { type: 'indeterminate' },
		actions: {}
	};
}

function renderStack(count: number, edit: (item: GenericNotification) => void = () => {}) {
	const items = Array.from({ length: count }, (_, index) => genericNotification(index + 1));
	items.forEach(edit);
	const notifications = new Map<string, Notification>(items.map((item) => [item.id, item]));
	const stack = items.map((item) => item.id);
	return render(NotificationStack, { props: { stack, notifications, expandedId: null } });
}

describe('NotificationStack', () => {
	afterEach(cleanup);

	it('starts as a small pill with no tile floating over the page', () => {
		renderStack(6);

		expect(screen.queryByText('Notification 6')).not.toBeInTheDocument();
		expect(screen.queryByText('Notification 1')).not.toBeInTheDocument();

		// The spinner is decorative, so the name says what it shows.
		const toggle = screen.getByRole('button', { name: '6 updates · 6 running' });
		expect(toggle).toHaveAttribute('aria-expanded', 'false');
		expect(toggle).toHaveAttribute('aria-controls', 'notification-stack-list');
		expect(toggle).not.toHaveClass('sm:hidden');
	});

	it('keeps even a lone running notification collapsed until the pill is clicked', async () => {
		renderStack(1, (item) => {
			item.status = 'processing';
		});

		expect(screen.queryByText('Notification 1')).not.toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: '1 update · 1 running' }));
		expect(screen.getByText('Notification 1')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute(
			'aria-expanded',
			'true'
		);
	});

	it('expands every tile into the scrollable column and collapses back', async () => {
		renderStack(6);

		await fireEvent.click(screen.getByRole('button', { name: '6 updates · 6 running' }));
		const list = document.getElementById('notification-stack-list');
		for (let index = 1; index <= 6; index += 1) {
			expect(list).toHaveTextContent(`Notification ${index}`);
		}

		const collapse = screen.getByRole('button', { name: 'Show less' });
		expect(collapse).toHaveAttribute('aria-expanded', 'true');

		await fireEvent.click(collapse);
		expect(screen.queryByText('Notification 1')).not.toBeInTheDocument();
		expect(screen.getByRole('button', { name: '6 updates · 6 running' })).toHaveAttribute(
			'aria-expanded',
			'false'
		);
	});

	it('says on the pill when something failed, and the failure opens from it', async () => {
		renderStack(3, (item) => {
			item.status = item.id === 'notification-2' ? 'error' : 'success';
		});

		const pill = screen.getByRole('button', { name: '3 updates · 1 failed' });
		expect(screen.queryByText('Notification 2')).not.toBeInTheDocument();
		await fireEvent.click(pill);
		expect(screen.getByText('Notification 2')).toBeInTheDocument();
	});

	it('names a finished stack as done, not just a count', () => {
		renderStack(2, (item) => {
			item.status = 'success';
		});
		expect(screen.getByRole('button', { name: '2 updates · all done' })).toBeInTheDocument();
	});
});
