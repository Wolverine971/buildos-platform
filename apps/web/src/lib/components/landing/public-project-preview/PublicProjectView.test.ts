// apps/web/src/lib/components/landing/public-project-preview/PublicProjectView.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PublicProjectView from './PublicProjectView.svelte';

const projects = [
	{ id: 'book', name: 'Fading Crown', featured: true },
	{ id: 'space', name: 'Project Apollo' }
];
const list = () => Response.json({ success: true, data: { projects } });

beforeEach(() => {
	vi.stubGlobal('matchMedia', (media: string) => ({
		media,
		matches: false,
		addEventListener() {},
		removeEventListener() {}
	}));
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

it('shows every project before loading any detail and returns to the filtered tile while a load is pending', async () => {
	const fetch = vi.fn<typeof globalThis.fetch>();
	fetch.mockResolvedValueOnce(list()).mockImplementationOnce(() => new Promise(() => {}));
	vi.stubGlobal('fetch', fetch);
	render(PublicProjectView, { embedded: true });

	const book = await screen.findByRole('button', { name: 'Fading Crown' });
	expect(screen.getByRole('button', { name: 'Project Apollo' })).toBeInTheDocument();
	expect(fetch).toHaveBeenCalledTimes(1);
	const search = screen.getByRole('searchbox', { name: 'Find a project' });
	await fireEvent.input(search, { target: { value: 'crown' } });
	expect(screen.queryByRole('button', { name: 'Project Apollo' })).toBeNull();
	await fireEvent.click(book);
	const [url, init] = fetch.mock.calls[1]!;
	expect(url).toBe('/api/public/projects/book/graph?viewMode=full');
	await fireEvent.click(screen.getByRole('button', { name: 'Back to workspace' }));
	expect(init?.signal?.aborted).toBe(true);
	expect(screen.getByRole('searchbox')).toHaveValue('crown');
	expect(screen.getByRole('button', { name: 'Fading Crown' })).toHaveFocus();
	expect(fetch).toHaveBeenCalledTimes(2);
});

it('preserves a requested project on a seeded embed and offers a return to the collection if the detail fails', async () => {
	const fetch = vi
		.fn<typeof globalThis.fetch>()
		.mockResolvedValueOnce(list())
		.mockResolvedValueOnce(Response.json({ success: false }, { status: 503 }));
	vi.stubGlobal('fetch', fetch);
	render(PublicProjectView, { initialProjectId: 'space', embedded: true });

	await screen.findByText('This project couldn’t load.');
	expect(fetch.mock.calls[1]?.[0]).toBe('/api/public/projects/space/graph?viewMode=full');
	await fireEvent.click(screen.getByRole('button', { name: 'Back to workspace' }));
	expect(screen.getByRole('button', { name: 'Project Apollo' })).toHaveFocus();
});
