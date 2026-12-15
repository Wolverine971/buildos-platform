// apps/web/src/routes/help/page.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, expect, it } from 'vitest';
import Help from './+page.svelte';

afterEach(cleanup);

it('searches the complete guide index and FAQ answers, then restores the starting guides', async () => {
	render(Help);
	const field = screen.getByRole('searchbox', { name: 'Search guides and questions' });
	const guide = () => screen.queryByRole('link', { name: /Connect External Agents/ });
	expect(guide()).toBeNull();
	await fireEvent.input(field, { target: { value: '  CODEX   agents ' } });
	expect(guide()).toHaveAttribute('href', '/docs/connect-agents');
	expect(screen.queryByText('Getting Started')).toBeNull();

	await fireEvent.input(field, { target: { value: 'billing' } });
	expect(screen.getByText('How much does BuildOS cost?')).toBeInTheDocument();
	expect(guide()).toBeNull();

	await fireEvent.input(field, { target: { value: 'unmatched query' } });
	expect(screen.getByRole('status')).toHaveTextContent('No results');
	await fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
	expect(field).toHaveValue('');
	expect(field).toHaveFocus();
	expect(screen.getByRole('link', { name: /Getting Started/ })).toHaveAttribute(
		'href',
		'/docs/getting-started'
	);
	expect(screen.getByText('How do I reset my password?')).toBeInTheDocument();
});
