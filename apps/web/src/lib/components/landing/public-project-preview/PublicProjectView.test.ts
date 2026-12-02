// apps/web/src/lib/components/landing/public-project-preview/PublicProjectView.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PublicProjectView from './PublicProjectView.svelte';
import { HAIL_MARY_PROJECT_ID } from './lib/public-project-types';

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

it('keeps the scripted Brainbolt conversation in the public workspace without a chat request or a write', async () => {
	vi.stubGlobal('scrollTo', vi.fn());
	const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
		Response.json({
			success: true,
			data: {
				projects: [
					{ id: HAIL_MARY_PROJECT_ID, name: 'Project Hail Mary', emoji: null },
					{ id: '22222222-2222-2222-2222-222222222222', name: 'Apollo', emoji: ['🚀'] }
				]
			}
		})
	);
	vi.stubGlobal('fetch', fetch);
	render(PublicProjectView, { embedded: true });
	const hailMary = await screen.findByRole('button', { name: 'Project Hail Mary' });
	expect(hailMary.querySelector('.emoji.pair')).toHaveTextContent('🛰️🎵');
	expect(
		screen.getByRole('button', { name: 'Apollo' }).querySelector('.emoji.pair')
	).toHaveTextContent('🚀🌕');
	await fireEvent.click(
		screen.getByRole('button', { name: 'Workspace chat · Play Brainbolt chat replay' })
	);
	const replay = within(
		await screen.findByRole('dialog', { name: 'Brainbolt chat replay' }, { timeout: 5000 })
	);
	expect(replay.getByTestId('agent-chat-user-message')).toHaveTextContent(
		'Tell me what’s happening on Project Hail Mary.'
	);
	await fireEvent.click(replay.getByRole('button', { name: 'Skip to reply' }));
	await fireEvent.click(replay.getByRole('button', { name: 'Ask about Rocky’s numbers' }));
	await fireEvent.click(replay.getByRole('button', { name: 'Skip to reply' }));
	const work = replay.getAllByTestId('turn-ledger').at(-1)!;
	expect(work).toHaveTextContent('Eridian-Human Dictionary');
	expect(work).toHaveTextContent('Eridian Numbering System Analysis');
	await fireEvent.click(
		within(work).getByRole('button', { name: /Eridian Numbering System Analysis/ })
	);
	const excerpt = within(
		screen.getByRole('dialog', { name: 'Eridian Numbering System Analysis' })
	);
	expect(excerpt.getByText(/Eridian numerals use base six/)).toBeInTheDocument();
	await fireEvent.click(excerpt.getByRole('button', { name: 'Close dialog' }));
	await fireEvent.click(replay.getByRole('tab', { name: /Tools/ }));
	expect(replay.getByRole('tabpanel')).toHaveTextContent('get_onto_document_details');
	await fireEvent.click(replay.getByRole('button', { name: 'Play brain dump' }));
	await fireEvent.click(replay.getByRole('button', { name: 'Skip to reply' }));
	await fireEvent.click(replay.getByRole('tab', { name: /Changes/ }));
	expect(replay.getByRole('tabpanel')).toHaveTextContent('Confirm Rocky’s distance units');
	await fireEvent.click(replay.getByRole('button', { name: /task: Confirm Rocky/ }));
	const task = within(screen.getByRole('dialog', { name: /Confirm Rocky’s distance units/ }));
	expect(task.getByText(/Ask Rocky which unit he used/)).toBeInTheDocument();
	await fireEvent.click(task.getByRole('button', { name: 'Close dialog' }));
	await fireEvent.click(replay.getByRole('button', { name: 'Replay chat' }));
	expect(replay.getAllByTestId('agent-chat-user-message')).toHaveLength(1);
	await fireEvent.click(replay.getByRole('button', { name: 'Close modal' }));
	expect(screen.queryByRole('dialog', { name: 'Brainbolt chat replay' })).toBeNull();
	expect(fetch).toHaveBeenCalledTimes(1);
});

it('starts a fresh replay for each opened tile and resolves sources from that project’s public graph', async () => {
	vi.stubGlobal('scrollTo', vi.fn());
	const apollo = { id: '22222222-2222-2222-2222-222222222222', name: 'Project Apollo' };
	const next = { id: 'new-example', name: 'Oral History' };
	const earthrise = {
		id: '22222222-0005-0001-0001-000000000001',
		title: 'Earthrise (Apollo 8)',
		project_id: apollo.id
	};
	const marble = {
		id: '22222222-0013-0001-0002-000000000001',
		title: 'Blue Marble Photograph',
		project_id: apollo.id
	};
	const interview = {
		id: 'interview',
		title: 'First interview',
		description: 'An interview with the town archivist.',
		project_id: next.id
	};
	const detail = (project: typeof apollo, documents: (typeof earthrise)[]) =>
		Response.json({
			success: true,
			data: {
				project,
				source: { documents, tasks: [], plans: [], milestones: [], goals: [], edges: [] }
			}
		});
	const fetch = vi
		.fn<typeof globalThis.fetch>()
		.mockResolvedValueOnce(Response.json({ success: true, data: { projects: [apollo, next] } }))
		.mockResolvedValueOnce(detail(apollo, [earthrise, marble]))
		.mockResolvedValueOnce(detail(next, [earthrise, interview]));
	vi.stubGlobal('fetch', fetch);
	render(PublicProjectView, { embedded: true });

	await fireEvent.click(await screen.findByRole('button', { name: apollo.name }));
	const chat = async () =>
		within(await screen.findByRole('dialog', { name: 'Brainbolt chat replay' }));
	const first = await chat();
	expect(first.getByTestId('agent-chat-user-message')).toHaveTextContent(
		'how Apollo astronauts saw Earth'
	);
	await fireEvent.click(first.getByRole('button', { name: 'Skip to reply' }));
	expect(first.getByTestId('turn-ledger')).toHaveTextContent(earthrise.title);
	expect(first.getByTestId('turn-ledger')).toHaveTextContent(marble.title);
	await fireEvent.click(
		within(first.getByTestId('turn-ledger')).getByRole('button', {
			name: /Earthrise \(Apollo 8\)/
		})
	);
	const excerpt = within(screen.getByRole('dialog', { name: earthrise.title }));
	expect(excerpt.getByText(/lunar horizon in 1968/)).toBeInTheDocument();
	await fireEvent.click(excerpt.getByRole('button', { name: 'Close dialog' }));
	await fireEvent.click(first.getByRole('button', { name: 'Close modal' }));
	await fireEvent.click(screen.getByRole('button', { name: /Project chat/ }));
	expect((await chat()).getAllByTestId('agent-chat-user-message')).toHaveLength(1);
	await fireEvent.click((await chat()).getByRole('button', { name: 'Close modal' }));
	await fireEvent.click(screen.getByRole('button', { name: 'Back to workspace' }));
	await fireEvent.click(screen.getByRole('button', { name: next.name }));
	const second = await chat();
	expect(second.getByTestId('agent-chat-user-message')).toHaveTextContent(next.name);
	await fireEvent.click(second.getByRole('button', { name: 'Skip to reply' }));
	expect(second.getByTestId('turn-ledger')).toHaveTextContent(interview.title);
	expect(second.getByTestId('turn-ledger')).not.toHaveTextContent(earthrise.title);
	expect(fetch).toHaveBeenCalledTimes(3);
});
