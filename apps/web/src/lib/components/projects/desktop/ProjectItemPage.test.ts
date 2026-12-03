// apps/web/src/lib/components/projects/desktop/ProjectItemPage.test.ts
// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn() }));
vi.mock('$app/paths', () => ({
	resolve: (route: string, params?: Record<string, string>) =>
		route.replace('[id]', params?.id ?? '')
}));
vi.mock('$app/state', async () => await import('./__fixtures__/page-state.svelte'));
vi.mock('$lib/components/layout/reader-chat-context', () => ({
	getReaderChatContext: () => ({})
}));
vi.mock('./desktop-moves', async (original) => ({
	...(await original<typeof import('./desktop-moves')>()),
	// The rail's list never arrives: the page shows its "no list" note.
	fetchCard: vi.fn(() => new Promise(() => {}))
}));
vi.mock('./DesktopReader.svelte', async () => ({
	default: (await import('./__fixtures__/ReaderStub.svelte')).default
}));

import ProjectItemPage from './ProjectItemPage.svelte';
import type { ProjectItemPageData } from '$lib/server/projects/project-item-page';

afterEach(cleanup);

function pageData(id: string, title: string): ProjectItemPageData {
	return {
		projectId: 'p1',
		item: { kind: 'document', id },
		projectName: 'Launch',
		canWrite: true,
		itemTitle: title,
		card: null,
		seed: null
	};
}

describe('ProjectItemPage', () => {
	// Production (2026-11-20 to 12-02): the page and its reader rendered with data
	// that had no item, and both crashed reading `item.kind` (the reader inside a
	// table doc, through `get documentId`; the page in its header).
	it('keeps showing its item when it is handed data without one', async () => {
		const { rerender } = render(ProjectItemPage, { props: { data: pageData('d1', 'Budget') } });
		expect(await screen.findByTestId('reader-probe')).toHaveTextContent('document:d1');

		// Another route's data, e.g. the project page's, which names no item.
		await rerender({ data: { projectId: 'p1' } as unknown as ProjectItemPageData });

		expect(screen.getByTestId('reader-probe')).toHaveTextContent('document:d1');
		expect(screen.getByRole('link', { name: 'Docs' })).toHaveAttribute(
			'href',
			'/projects/p1?view=docs'
		);
	});

	it('still follows a link to another item on the same page', async () => {
		const { rerender } = render(ProjectItemPage, { props: { data: pageData('d1', 'Budget') } });
		expect(await screen.findByTestId('reader-probe')).toHaveTextContent('document:d1');

		await rerender({ data: pageData('d2', 'Hiring plan') });

		expect(await screen.findByText('Hiring plan')).toBeInTheDocument();
		expect(screen.getByTestId('reader-probe')).toHaveTextContent('document:d2');
	});
});
