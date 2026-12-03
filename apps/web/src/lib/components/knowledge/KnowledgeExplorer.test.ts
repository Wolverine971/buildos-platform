// apps/web/src/lib/components/knowledge/KnowledgeExplorer.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({
	afterNavigate: vi.fn(),
	goto: vi.fn(() => Promise.resolve()),
	invalidateAll: vi.fn(() => Promise.resolve())
}));
const appState = vi.hoisted(() => ({
	navigating: { to: null as { url: URL } | null },
	page: { url: new URL('http://localhost/knowledge/explore') }
}));
vi.mock('$app/navigation', () => nav);
vi.mock('$app/state', () => appState);

import KnowledgeExplorer from './KnowledgeExplorer.svelte';
import ExplorePage from '../../../routes/knowledge/explore/+page.svelte';
import { knowledgeApi, type KnowledgeListResult } from './knowledge-client';
import {
	exploreHref,
	type ExploreGroup,
	type ExploreItem,
	type ExplorePayload
} from './explore-types';

beforeEach(() => {
	appState.navigating.to = null;
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	vi.restoreAllMocks();
});

const people = (count: number, prefix: string): ExploreItem[] =>
	Array.from({ length: count }, (_, index) => ({
		kind: 'person' as const,
		id: `${prefix}-${index + 1}`,
		name: `${prefix} ${index + 1}`
	}));

function payload(over: Partial<ExplorePayload> = {}): ExplorePayload {
	const groups: ExploreGroup[] = [
		{
			key: 'orgs',
			side: 'left',
			label: 'Organizations',
			items: [
				{
					kind: 'org',
					id: 'cadre-training',
					name: 'The Cadre Training',
					note: 'Works at · Founder'
				}
			],
			total: 1
		},
		{
			key: 'with',
			side: 'left',
			label: 'People named with them',
			items: [
				{
					kind: 'person',
					id: 'rod',
					name: 'Rod Chamberlin',
					count: 7,
					count_label: 'Named in 7 of the same tasks and documents'
				},
				...people(11, 'Friend')
			],
			total: 12
		},
		{
			key: 'know',
			side: 'left',
			label: 'People you know',
			items: people(40, 'Contact'),
			total: 1412
		},
		{
			key: 'w-cadre',
			side: 'right',
			label: 'The Cadre',
			head: { kind: 'project', id: 'cadre', name: 'The Cadre' },
			items: [
				{ kind: 'task', id: 'brief', name: 'Share the launch brief' },
				{ kind: 'task', id: 'welcome', name: 'Welcome sequence', done: true },
				{ kind: 'document', id: 'offer', name: 'Offer Strategy' }
			],
			total: 3
		}
	];
	return {
		center: {
			kind: 'person',
			id: 'phil',
			name: 'Phil Velayo',
			kind_label: 'Person',
			href: '/knowledge?e=phil',
			open_label: 'Open card'
		},
		groups,
		totals: { person: 1423, org: 1, project: 1, task: 2, document: 1 },
		notes: [],
		...over
	};
}

const list = (name: string) => screen.getByRole('list', { name });
const linksIn = (name: string) => within(list(name)).getAllByRole('link');

describe('KnowledgeExplorer', () => {
	it('draws the middle with its kind and a way to open the real thing', () => {
		render(KnowledgeExplorer, { explore: payload() });

		expect(screen.getByRole('heading', { level: 2, name: 'Phil Velayo' })).toBeInTheDocument();
		expect(screen.getByText('Person')).toBeInTheDocument();
		expect(screen.getByRole('link', { name: 'Open card' })).toHaveAttribute(
			'href',
			'/knowledge?e=phil'
		);
		expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
	});

	it('marks your own entry, and leaves out the open link when there is nowhere to go', () => {
		const base = payload();
		render(KnowledgeExplorer, {
			explore: { ...base, center: { ...base.center, is_self: true, href: null } }
		});

		expect(screen.getByText('Person · you')).toBeInTheDocument();
		expect(screen.queryByRole('link', { name: 'Open card' })).not.toBeInTheDocument();
	});

	it('says in one line what it is tied to', () => {
		render(KnowledgeExplorer, { explore: payload() });
		const line = screen.getByText(/is tied to/).closest('p');
		expect(line).toHaveTextContent(
			'Phil Velayo is tied to 1,423 people · 1 organization · 1 project · 2 tasks · 1 document'
		);
	});

	it('heads each group with its label and how many there are', () => {
		render(KnowledgeExplorer, { explore: payload() });

		expect(
			screen.getByRole('heading', { level: 3, name: 'People named with them 12' })
		).toBeInTheDocument();
		expect(
			screen.getByRole('heading', { level: 3, name: 'People you know 1,412' })
		).toBeInTheDocument();
		// A plain heading is not something to click.
		expect(
			screen.queryByRole('link', { name: /People named with them/ })
		).not.toBeInTheDocument();
	});

	it('makes every box a link that puts that thing in the middle', () => {
		render(KnowledgeExplorer, { explore: payload() });

		const org = screen.getByRole('link', { name: /The Cadre Training/ });
		expect(org).toHaveAttribute('href', exploreHref('org', 'cadre-training'));
		expect(org).toHaveAttribute('data-sveltekit-noscroll');
		expect(org).toHaveAttribute('data-sveltekit-keepfocus');
		expect(screen.getByRole('link', { name: /Share the launch brief/ })).toHaveAttribute(
			'href',
			'/knowledge/explore?task=brief'
		);
		expect(screen.getByRole('link', { name: /Offer Strategy/ })).toHaveAttribute(
			'href',
			'/knowledge/explore?doc=offer'
		);
	});

	it('shows why a thing is here and how often, with the count said in full', () => {
		render(KnowledgeExplorer, { explore: payload() });

		const org = screen.getByRole('link', { name: /The Cadre Training/ });
		expect(within(org).getByText('Works at · Founder')).toBeInTheDocument();
		expect(org.getAttribute('title')).toBe(
			'The Cadre Training\nOrganization\nWorks at · Founder'
		);

		const rod = screen.getByRole('link', { name: /Rod Chamberlin/ });
		const count = within(rod).getByTitle('Named in 7 of the same tasks and documents');
		expect(count).toHaveTextContent('7');
		// A screen reader hears the sentence, not a bare number.
		expect(rod).toHaveAccessibleName(
			'Rod Chamberlin Named in 7 of the same tasks and documents'
		);
	});

	it('strikes through a finished task', () => {
		render(KnowledgeExplorer, { explore: payload() });

		const done = screen.getByRole('link', { name: /Welcome sequence/ });
		expect(done).toHaveAttribute('data-done');
		expect(done).toHaveAccessibleName('Welcome sequence (done)');
		expect(done.getAttribute('title')).toContain('Task · Done');
		expect(screen.getByRole('link', { name: /Share the launch brief/ })).not.toHaveAttribute(
			'data-done'
		);
	});

	it('shows eight of a group, and "+N more" brings in the rest', async () => {
		render(KnowledgeExplorer, { explore: payload() });

		expect(linksIn('People named with them')).toHaveLength(8);
		await fireEvent.click(
			screen.getByRole('button', { name: '+4 more in People named with them' })
		);

		await waitFor(() => expect(linksIn('People named with them')).toHaveLength(12));
		expect(screen.queryByRole('button', { name: /in People named with them/ })).toBeNull();
		// The keyboard lands on the first one that just appeared.
		await waitFor(() => expect(screen.getByRole('link', { name: 'Friend 8' })).toHaveFocus());
	});

	it('says how many were left out when there are more than were sent', async () => {
		render(KnowledgeExplorer, { explore: payload() });

		expect(screen.queryByText(/^Showing 40 of/)).not.toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: '+32 more in People you know' }));
		await fireEvent.click(
			await screen.findByRole('button', { name: '+16 more in People you know' })
		);

		expect(
			await screen.findByText('Showing 40 of 1,412. Search to find someone.')
		).toBeInTheDocument();
		expect(linksIn('People you know')).toHaveLength(40);
		expect(screen.queryByRole('button', { name: /in People you know/ })).toBeNull();
	});

	it('hides a kind with its Show button, and brings it back', async () => {
		render(KnowledgeExplorer, { explore: payload() });

		const show = within(screen.getByRole('group', { name: 'Show' }));
		expect(show.getAllByRole('button').map((button) => button.textContent?.trim())).toEqual([
			'People',
			'Organizations',
			'Projects',
			'Tasks',
			'Documents'
		]);

		const peopleButton = show.getByRole('button', { name: 'People' });
		expect(peopleButton).toHaveAttribute('aria-pressed', 'true');
		await fireEvent.click(peopleButton);

		expect(peopleButton).toHaveAttribute('aria-pressed', 'false');
		expect(screen.queryByRole('link', { name: /Rod Chamberlin/ })).not.toBeInTheDocument();
		expect(screen.queryByRole('list', { name: 'People you know' })).not.toBeInTheDocument();
		expect(screen.getByRole('link', { name: /The Cadre Training/ })).toBeInTheDocument();

		await fireEvent.click(peopleButton);
		expect(peopleButton).toHaveAttribute('aria-pressed', 'true');
		expect(screen.getByRole('link', { name: /Rod Chamberlin/ })).toBeInTheDocument();
	});

	it('keeps a project on screen with its tasks hidden, and drops it with projects hidden', async () => {
		render(KnowledgeExplorer, { explore: payload() });
		const show = within(screen.getByRole('group', { name: 'Show' }));

		await fireEvent.click(show.getByRole('button', { name: 'Tasks' }));
		expect(screen.queryByRole('link', { name: /Share the launch brief/ })).toBeNull();
		expect(screen.getByRole('link', { name: /Offer Strategy/ })).toBeInTheDocument();
		expect(screen.getByRole('link', { name: /^The Cadre\b(?! Training)/ })).toBeInTheDocument();

		await fireEvent.click(show.getByRole('button', { name: 'Projects' }));
		expect(screen.queryByRole('link', { name: /Offer Strategy/ })).toBeNull();
		expect(screen.queryByRole('link', { name: /^The Cadre\b(?! Training)/ })).toBeNull();
	});

	it('says so when everything is switched off', async () => {
		const base = payload();
		render(KnowledgeExplorer, { explore: { ...base, groups: base.groups.slice(0, 1) } });

		await fireEvent.click(screen.getByRole('button', { name: 'Organizations' }));
		expect(screen.getByText('Everything here is switched off.')).toBeInTheDocument();
		expect(screen.queryByText(/Nothing is tied to/)).not.toBeInTheDocument();
	});

	it('makes a project heading a link to that project as the middle', () => {
		render(KnowledgeExplorer, { explore: payload() });

		const heading = screen.getByRole('heading', { level: 3, name: 'The Cadre 3' });
		const link = within(heading).getByRole('link');
		expect(link).toHaveAttribute('href', exploreHref('project', 'cadre'));
		expect(link).toHaveAttribute('data-sveltekit-noscroll');
	});

	it('shows the notes about what was left out', () => {
		render(KnowledgeExplorer, {
			explore: payload({ notes: ['Only the newest 300 tasks and documents were read.'] })
		});
		expect(
			screen.getByText('Only the newest 300 tasks and documents were read.')
		).toBeInTheDocument();
	});

	it('says so when nothing is tied to the middle', () => {
		render(KnowledgeExplorer, { explore: payload({ groups: [], totals: {} }) });

		expect(screen.getByText('Nothing is tied to Phil Velayo yet.')).toBeInTheDocument();
		expect(
			screen.getByText('Names in your tasks and documents show up here once they are saved.')
		).toBeInTheDocument();
		expect(screen.getByText(/has nothing tied to it yet/)).toBeInTheDocument();
		expect(screen.queryByRole('group', { name: 'Show' })).not.toBeInTheDocument();
	});

	it('reads in order: the middle, the left groups, then the work', () => {
		render(KnowledgeExplorer, { explore: payload() });

		const headings = screen
			.getAllByRole('heading')
			.map((heading) => heading.textContent?.trim());
		expect(headings[0]).toBe('Phil Velayo');
		expect(headings.slice(1).map((text) => text?.replace(/\s+/g, ' '))).toEqual([
			'Organizations 1',
			'People named with them 12',
			'People you know 1,412',
			'The Cadre 3'
		]);
		// The connector lines are decoration.
		expect(document.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
		expect(document.querySelectorAll('svg path').length).toBeGreaterThan(10);
	});

	it('keeps a trail of where you came from, and starts each middle at eight again', async () => {
		const first = payload();
		const { rerender } = render(KnowledgeExplorer, { explore: first });
		const trail = () => within(screen.getByRole('navigation', { name: 'Where you came from' }));

		const current = () =>
			trail().getByText((_, node) => node?.getAttribute('aria-current') === 'page');
		expect(current()).toHaveTextContent('Phil Velayo');
		expect(trail().queryByRole('link')).not.toBeInTheDocument();

		await fireEvent.click(
			screen.getByRole('button', { name: '+4 more in People named with them' })
		);
		await waitFor(() => expect(linksIn('People named with them')).toHaveLength(12));
		await fireEvent.click(screen.getByRole('button', { name: 'Organizations' }));

		const second = payload({
			center: {
				kind: 'org',
				id: 'cadre-training',
				name: 'The Cadre Training',
				kind_label: 'Organization',
				href: '/knowledge?e=cadre-training',
				open_label: 'Open card'
			}
		});
		await rerender({ explore: second });

		expect(trail().getByRole('link', { name: 'Phil Velayo' })).toHaveAttribute(
			'href',
			exploreHref('person', 'phil')
		);
		expect(current()).toHaveTextContent('The Cadre Training');
		// Same group key, new middle: back to the first eight. The Show choice carries over.
		expect(linksIn('People named with them')).toHaveLength(8);
		expect(screen.getByRole('button', { name: 'Organizations' })).toHaveAttribute(
			'aria-pressed',
			'false'
		);

		// Going back to an earlier stop cuts the trail there.
		await rerender({ explore: first });
		expect(trail().queryByRole('link')).not.toBeInTheDocument();
		expect(current()).toHaveTextContent('Phil Velayo');
	});

	it('dims the drawing and says Loading while another middle is on its way', () => {
		appState.navigating.to = { url: new URL('http://localhost/knowledge/explore?e=rod') };
		render(KnowledgeExplorer, { explore: payload() });

		expect(screen.getByRole('status')).toHaveTextContent('Loading…');
		expect(document.querySelector('[data-loading]')).not.toBeNull();
		// Still drawn, not blanked.
		expect(screen.getByRole('link', { name: /The Cadre Training/ })).toBeInTheDocument();
	});

	it('does not dim when leaving for another page', () => {
		appState.navigating.to = { url: new URL('http://localhost/knowledge') };
		render(KnowledgeExplorer, { explore: payload() });

		expect(screen.queryByRole('status')).not.toBeInTheDocument();
		expect(document.querySelector('[data-loading]')).toBeNull();
	});

	it('scrolls back to its top after a click to a new middle, but not on Back', () => {
		const scrollIntoView = vi.fn();
		Element.prototype.scrollIntoView = scrollIntoView;
		render(KnowledgeExplorer, { explore: payload() });
		const section = screen.getByRole('region', { name: 'Everything tied to Phil Velayo' });
		vi.spyOn(section, 'getBoundingClientRect').mockReturnValue({ top: -300 } as DOMRect);

		const afterNavigate = nav.afterNavigate.mock.calls[0]?.[0] as (navigation: unknown) => void;
		const url = new URL('http://localhost/knowledge/explore?e=rod');
		const from = { url: new URL('http://localhost/knowledge/explore') };

		afterNavigate({ type: 'popstate', from, to: { url } });
		afterNavigate({
			type: 'link',
			from: { url: new URL('http://localhost/knowledge') },
			to: { url }
		});
		expect(scrollIntoView).not.toHaveBeenCalled();

		const middle = screen.getByRole('heading', { level: 2, name: 'Phil Velayo' });
		expect(middle).not.toHaveFocus();

		// A pick from the search box: scroll, but leave the keyboard where it is.
		afterNavigate({ type: 'goto', from, to: { url } });
		expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' });
		expect(middle).not.toHaveFocus();

		// A click on a box: the keyboard moves to the new middle.
		afterNavigate({ type: 'link', from, to: { url } });
		expect(scrollIntoView).toHaveBeenCalledTimes(2);
		expect(middle).toHaveFocus();
	});

	it('is a map when there is room, scaled to fit, and a list when there is not', async () => {
		let report: (width: number) => void = () => {};
		const disconnect = vi.fn();
		vi.stubGlobal(
			'ResizeObserver',
			class {
				constructor(callback: ResizeObserverCallback) {
					report = (width) =>
						callback(
							[{ contentRect: { width } } as ResizeObserverEntry],
							this as unknown as ResizeObserver
						);
				}
				observe() {}
				disconnect = disconnect;
			}
		);
		try {
			const { unmount } = render(KnowledgeExplorer, { explore: payload() });
			const section = screen.getByRole('region', { name: 'Everything tied to Phil Velayo' });
			const fit = section.querySelector<HTMLElement>('.fit')!;
			// Not measured yet: CSS decides by screen width.
			expect(section).toHaveAttribute('data-form', 'auto');
			expect(fit.style.getPropertyValue('--fit')).toBe('');

			report(1600);
			await waitFor(() => expect(section).toHaveAttribute('data-form', 'map'));
			expect(fit.style.getPropertyValue('--fit')).toBe('1');

			report(1136);
			await waitFor(() => expect(fit.style.getPropertyValue('--fit')).toBe('0.8'));
			expect(section).toHaveAttribute('data-form', 'map');

			// Any smaller and the words would be too small to read.
			report(900);
			await waitFor(() => expect(section).toHaveAttribute('data-form', 'list'));
			// The same boxes, as rows.
			expect(screen.getByRole('link', { name: /The Cadre Training/ })).toBeInTheDocument();

			unmount();
			expect(disconnect).toHaveBeenCalledTimes(1);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe('the explorer page', () => {
	const found = (entities: Array<{ id: string; name: string; kind: string }>) =>
		({
			entities,
			total: entities.length,
			counts: {},
			known_count: 0
		}) as unknown as KnowledgeListResult;

	const pageData = (over: Record<string, unknown> = {}) => ({
		explore: payload(),
		missing: false,
		unavailable: false,
		...over
	});
	const renderPage = (over: Record<string, unknown> = {}) =>
		render(ExplorePage, { data: pageData(over) as never });
	const box = () =>
		screen.getByRole('combobox', { name: 'Find a person, organization or place' });

	it('draws the explorer under its title, with a way back to Knowledge', () => {
		renderPage();

		expect(screen.getByRole('heading', { level: 1, name: 'Explorer' })).toBeInTheDocument();
		expect(screen.getByRole('link', { name: 'Knowledge' })).toHaveAttribute(
			'href',
			'/knowledge'
		);
		expect(screen.getByRole('heading', { level: 2, name: 'Phil Velayo' })).toBeInTheDocument();
	});

	it('finds a saved entry with the free list read and puts it in the middle', async () => {
		const listCall = vi.spyOn(knowledgeApi, 'list').mockResolvedValue(
			found([
				{ id: 'rod', name: 'Rod Chamberlin', kind: 'person' },
				{ id: 'recon', name: 'Recon', kind: 'org' },
				{ id: 'site', name: 'rodsite.com', kind: 'website' }
			])
		);
		renderPage();

		await fireEvent.input(box(), { target: { value: 'ro' } });
		const options = await screen.findAllByRole('option');
		expect(listCall).toHaveBeenCalledTimes(1);
		expect(listCall).toHaveBeenCalledWith({ q: 'ro', view: 'all', limit: 8 });
		expect(options.map((option) => option.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
			'Rod Chamberlin Person',
			'Recon Organization',
			'rodsite.com Website'
		]);
		expect(box()).toHaveAttribute('aria-expanded', 'true');
		expect(options[0]).toHaveAttribute('aria-selected', 'true');

		await fireEvent.keyDown(box(), { key: 'ArrowDown' });
		expect(options[1]).toHaveAttribute('aria-selected', 'true');
		expect(box()).toHaveAttribute('aria-activedescendant', options[1]!.id);
		await fireEvent.keyDown(box(), { key: 'Enter' });

		expect(nav.goto).toHaveBeenCalledWith(exploreHref('org', 'recon'), {
			noScroll: true,
			keepFocus: true
		});
		expect(box()).toHaveValue('');
		expect(screen.queryAllByRole('option')).toHaveLength(0);
	});

	it('opens anything else that is saved as an entry of its own', async () => {
		vi.spyOn(knowledgeApi, 'list').mockResolvedValue(
			found([{ id: 'site', name: 'rodsite.com', kind: 'website' }])
		);
		renderPage();

		await fireEvent.input(box(), { target: { value: 'rods' } });
		await fireEvent.click(await screen.findByRole('option'));
		expect(nav.goto).toHaveBeenCalledWith('/knowledge/explore?e=site', expect.anything());
	});

	it('waits for two letters, and only asks once while you type', async () => {
		const listCall = vi.spyOn(knowledgeApi, 'list').mockResolvedValue(found([]));
		renderPage();

		await fireEvent.input(box(), { target: { value: 'r' } });
		await fireEvent.input(box(), { target: { value: 'ro' } });
		await fireEvent.input(box(), { target: { value: 'rod' } });

		expect(await screen.findByText('Nothing saved by that name.')).toBeInTheDocument();
		expect(listCall).toHaveBeenCalledTimes(1);
		expect(listCall).toHaveBeenCalledWith(expect.objectContaining({ q: 'rod' }));
	});

	it('throws away an answer that arrives after the text has changed', async () => {
		let answerFirst: (value: KnowledgeListResult) => void = () => {};
		const listCall = vi
			.spyOn(knowledgeApi, 'list')
			.mockImplementationOnce(
				() => new Promise<KnowledgeListResult>((resolve) => (answerFirst = resolve))
			)
			.mockResolvedValue(found([{ id: 'recon', name: 'Recon', kind: 'org' }]));
		renderPage();

		await fireEvent.input(box(), { target: { value: 'ro' } });
		await waitFor(() => expect(listCall).toHaveBeenCalledTimes(1));
		await fireEvent.input(box(), { target: { value: 'rec' } });
		answerFirst(found([{ id: 'rod', name: 'Rod Chamberlin', kind: 'person' }]));

		expect(await screen.findByRole('option', { name: /Recon/ })).toBeInTheDocument();
		expect(screen.queryByRole('option', { name: /Rod Chamberlin/ })).not.toBeInTheDocument();
	});

	it('closes the matches on Escape, then clears the text', async () => {
		vi.spyOn(knowledgeApi, 'list').mockResolvedValue(
			found([{ id: 'rod', name: 'Rod Chamberlin', kind: 'person' }])
		);
		renderPage();

		await fireEvent.input(box(), { target: { value: 'rod' } });
		await screen.findByRole('option');
		await fireEvent.keyDown(box(), { key: 'Escape' });
		expect(box()).toHaveAttribute('aria-expanded', 'false');
		expect(box()).toHaveValue('rod');

		await fireEvent.keyDown(box(), { key: 'Enter' });
		expect(nav.goto).not.toHaveBeenCalled();

		await fireEvent.keyDown(box(), { key: 'Escape' });
		expect(box()).toHaveValue('');
	});

	it('says so when the search fails', async () => {
		vi.spyOn(knowledgeApi, 'list').mockRejectedValue(new Error('offline'));
		renderPage();

		await fireEvent.input(box(), { target: { value: 'rod' } });
		expect(await screen.findByText('Search did not work. Try again.')).toBeInTheDocument();
	});

	it('offers the search when you have no entry of your own yet', () => {
		renderPage({ explore: null });

		expect(
			screen.getByRole('heading', { level: 2, name: 'Pick where to start' })
		).toBeInTheDocument();
		expect(box()).toBeInTheDocument();
		expect(screen.queryByRole('navigation', { name: 'Where you came from' })).toBeNull();
	});

	it('says so when the thing asked for is not there', () => {
		renderPage({ explore: null, missing: true });

		expect(
			screen.getByRole('heading', { level: 2, name: "That one isn't here" })
		).toBeInTheDocument();
		expect(screen.getByRole('link', { name: 'Start from you' })).toHaveAttribute(
			'href',
			'/knowledge/explore'
		);
		expect(box()).toBeInTheDocument();
	});

	it('offers another try when the read failed', async () => {
		renderPage({ explore: null, unavailable: true });

		expect(
			screen.getByRole('heading', { level: 2, name: "The explorer couldn't load" })
		).toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(nav.invalidateAll).toHaveBeenCalledTimes(1);
	});
});
