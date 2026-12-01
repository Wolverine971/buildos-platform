// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, expect, it } from 'vitest';
import KnowledgeAccountsBoard from './KnowledgeAccountsBoard.svelte';
import type { AccountBoardRow } from './knowledge-client';

afterEach(cleanup);

function phone(id: string, name: string): AccountBoardRow {
	return {
		id,
		name,
		summary: null,
		has: ['phone'],
		weak: [],
		values: { phone: 'Contact' },
		handles: {},
		absent: [],
		suggestions: []
	};
}

it('manual matching retains other phone contacts and excludes explicit different-person decisions', async () => {
	const a = phone('a', 'Alex Coleman');
	a.different_from = ['b'];
	const rows = [a, phone('b', 'Alex Baker'), phone('c', 'Alex Carter')];
	render(KnowledgeAccountsBoard, {
		initial: {
			rows,
			counts: {
				people: 3,
				to_review: 0,
				linked: { phone: 3, instagram: 0, linkedin: 0, facebook: 0 }
			}
		},
		unavailable: false
	});
	await fireEvent.click(screen.getByRole('button', { name: /Everyone/ }));
	const row = screen.getByRole('button', { name: /Alex Coleman/ });
	await fireEvent.click(row);
	await fireEvent.input(screen.getByRole('searchbox', { name: 'Someone else' }), {
		target: { value: 'Alex' }
	});
	const results = within(row.closest('li')!);
	expect(results.queryByText('Alex Baker')).toBeNull();
	expect(results.getByText('Alex Carter')).toBeTruthy();
});
