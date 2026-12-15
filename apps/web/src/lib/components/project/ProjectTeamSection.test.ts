// apps/web/src/lib/components/project/ProjectTeamSection.test.ts
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import ProjectTeamSection from './ProjectTeamSection.svelte';
import type { ProjectTeamActivity, ProjectTeamPayload } from '$lib/types/project-team';

vi.mock('$app/paths', () => ({
	resolve: (path: string, params: Record<string, string> = {}) =>
		path.replace(/\[(\w+)\]/g, (_, key: string) => params[key] ?? '')
}));

const PROJECT = 'p-cadre';
const DJ = 'actor-dj';
const PHIL = 'actor-phil';
const recent = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

function line(overrides: Partial<ProjectTeamActivity>): ProjectTeamActivity {
	return {
		id: `line-${Math.random()}`,
		actorId: DJ,
		actorName: 'DJ Wayne',
		agentName: 'Codex',
		verb: 'created',
		entityType: 'document',
		count: 3,
		titles: ['Dossier A', 'Dossier B', 'Dossier C'],
		entityId: null,
		projectId: PROJECT,
		projectName: null,
		at: recent(5),
		isNew: false,
		quiet: false,
		...overrides
	};
}

function payload(): ProjectTeamPayload {
	return {
		projectId: PROJECT,
		shared: true,
		viewerActorId: DJ,
		windowDays: 30,
		members: [
			{
				actorId: PHIL,
				name: 'Phillip Velayo',
				role: 'editor',
				isMe: false,
				joinedAt: recent(180),
				lastOpenedAt: null,
				hereNow: false,
				ownEdits: 0,
				agents: [
					{
						key: 'caller:c',
						name: 'Claude',
						edits: 0,
						lastEditAt: null,
						lastLookAt: recent(150)
					}
				],
				idleAgentCount: 0
			},
			{
				actorId: DJ,
				name: 'DJ Wayne',
				role: 'owner',
				isMe: true,
				joinedAt: null,
				lastOpenedAt: recent(1),
				hereNow: false,
				ownEdits: 4,
				agents: [],
				idleAgentCount: 3
			}
		],
		activity: [
			line({ id: 'dj-docs' }),
			line({
				id: 'dj-reads',
				verb: 'looked',
				count: 8,
				titles: ['the project status'],
				quiet: true
			}),
			line({
				id: 'phil-look',
				actorId: PHIL,
				actorName: 'Phillip Velayo',
				agentName: 'Claude',
				verb: 'looked',
				count: 2,
				titles: ['doc “App features”', 'the project status'],
				at: recent(150)
			})
		],
		comments: [
			{
				id: 'c-dj',
				rootId: 'c-dj',
				authorActorId: DJ,
				authorName: 'DJ Wayne',
				body: 'Venue is booked.',
				entityType: 'project',
				entityId: PROJECT,
				entityTitle: null,
				projectId: PROJECT,
				projectName: null,
				createdAt: recent(10),
				unread: false
			}
		],
		unreadComments: 0,
		since: null,
		degraded: []
	};
}

beforeEach(() => {
	vi.stubGlobal(
		'fetch',
		vi.fn(
			async () => new Response(JSON.stringify({ success: true, data: { team: payload() } }))
		)
	);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

function renderSection() {
	return render(ProjectTeamSection, {
		props: {
			projectId: PROJECT,
			canPost: true,
			canInvite: true,
			onInvite: vi.fn(),
			onOpenEntity: vi.fn(),
			onSeeAllActivity: vi.fn()
		}
	});
}

describe('ProjectTeamSection on wider screens', () => {
	beforeEach(() => localStorage.removeItem('buildos:project-team-open'));

	it('starts as one row: head count with agents, no per-agent lines', async () => {
		renderSection();
		const toggle = await screen.findByRole('button', { name: /Team · 2 people, \d+ agents?/ });
		expect(toggle).toHaveAttribute('aria-expanded', 'false');
		expect(toggle).toHaveTextContent('No one else has opened it yet');
		expect(screen.queryByText('You added 3 docs')).not.toBeInTheDocument();
		expect(screen.queryByText('Venue is booked.')).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'See all activity' })).not.toBeInTheDocument();
	});

	it('opens to the people beside the feed, and remembers it', async () => {
		renderSection();
		const toggle = await screen.findByRole('button', { name: /Team · 2 people/ });
		await fireEvent.click(toggle);
		expect(toggle).toHaveAttribute('aria-expanded', 'true');
		expect(localStorage.getItem('buildos:project-team-open')).toBe('1');
		expect(screen.getByText('You added 3 docs')).toBeInTheDocument();
		expect(screen.getByText('Venue is booked.')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'See all activity' })).toBeInTheDocument();
	});
});

describe('ProjectTeamSection person filter', () => {
	// These read the opened section: the row was opened on an earlier visit.
	beforeEach(() => localStorage.setItem('buildos:project-team-open', '1'));
	afterEach(() => localStorage.removeItem('buildos:project-team-open'));

	it('puts the page Share button in the Team header when given one', async () => {
		const onShare = vi.fn();
		render(ProjectTeamSection, {
			props: {
				projectId: PROJECT,
				canPost: true,
				canInvite: true,
				onInvite: vi.fn(),
				onOpenEntity: vi.fn(),
				onSeeAllActivity: vi.fn(),
				onShare
			}
		});
		await screen.findByText('You added 3 docs');
		await fireEvent.click(screen.getByRole('button', { name: 'Share' }));
		expect(onShare).toHaveBeenCalledTimes(1);
	});

	it('shows everyone merged by default, without an agent’s reads during its edits', async () => {
		renderSection();
		expect(await screen.findByText('You added 3 docs')).toBeInTheDocument();
		expect(screen.getByText("Phillip's Claude looked at 2 things")).toBeInTheDocument();
		expect(screen.queryByText(/Your Codex looked at/)).not.toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Everyone' })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
	});

	it('clicking a person shows only what they and their agents did and looked at', async () => {
		renderSection();
		await screen.findByText('You added 3 docs');
		await fireEvent.click(
			screen.getByRole('button', { name: /Show activity for Phillip Velayo/ })
		);

		expect(screen.getByText("Phillip's Claude looked at 2 things")).toBeInTheDocument();
		expect(screen.getByText('doc “App features”, the project status')).toBeInTheDocument();
		expect(screen.queryByText('You added 3 docs')).not.toBeInTheDocument();
		expect(screen.getByText('No comments from Phillip yet.')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Phillip' })).toHaveAttribute(
			'aria-pressed',
			'true'
		);

		// Clicking the same person again goes back to everyone.
		await fireEvent.click(
			screen.getByRole('button', { name: /Show activity for Phillip Velayo/ })
		);
		expect(screen.getByText('You added 3 docs')).toBeInTheDocument();
	});

	it('your own view includes your agent’s reads and your comments', async () => {
		renderSection();
		await screen.findByText('You added 3 docs');
		await fireEvent.click(screen.getByRole('button', { name: 'You' }));

		expect(screen.getByText('Your Codex looked at 8 things')).toBeInTheDocument();
		expect(screen.getByText('You added 3 docs')).toBeInTheDocument();
		expect(screen.queryByText(/Phillip's Claude/)).not.toBeInTheDocument();
		expect(screen.getByText('Venue is booked.')).toBeInTheDocument();

		await fireEvent.click(screen.getByRole('button', { name: 'Everyone' }));
		expect(screen.getByText("Phillip's Claude looked at 2 things")).toBeInTheDocument();
	});
});

describe('ProjectTeamSection on phones', () => {
	beforeEach(() => {
		localStorage.removeItem('buildos:project-team-open');
		vi.stubGlobal(
			'matchMedia',
			vi.fn((query: string) => ({
				matches: query.includes('max-width: 639px'),
				media: query,
				onchange: null,
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
				addListener: vi.fn(),
				removeListener: vi.fn(),
				dispatchEvent: vi.fn()
			}))
		);
	});

	async function openTeamRow() {
		const toggle = await screen.findByRole('button', { name: /Team · 2/ });
		expect(toggle).toHaveAttribute('aria-expanded', 'false');
		await fireEvent.click(toggle);
		expect(toggle).toHaveAttribute('aria-expanded', 'true');
		return toggle;
	}

	it('starts as one row: faces, head count and who was last here, nothing else', async () => {
		renderSection();
		const toggle = await screen.findByRole('button', { name: /Team · 2/ });
		expect(toggle).toHaveTextContent('No one else has opened it yet');
		expect(screen.queryByText('Phillip Velayo')).not.toBeInTheDocument();
		expect(screen.queryByText('You added 3 docs')).not.toBeInTheDocument();
		expect(screen.queryByText('Venue is booked.')).not.toBeInTheDocument();
	});

	it('folds what changed since you looked into the row', async () => {
		const team = payload();
		team.since = {
			at: recent(480),
			edits: 2,
			windowLimited: false,
			joined: [],
			byType: { task: 2 },
			newComments: 1
		};
		team.members[0]!.lastOpenedAt = recent(240);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify({ success: true, data: { team } })))
		);
		renderSection();
		const toggle = await screen.findByRole('button', { name: /Team · 2/ });
		expect(toggle).toHaveTextContent(
			/2 tasks changed · 1 new comment since you looked · Phillip opened 4 hours ago/
		);
	});

	it('opens to one line per person; a person opens to their agents and can filter the feed', async () => {
		renderSection();
		await openTeamRow();

		const phil = screen.getByRole('button', { name: /Phillip Velayo/ });
		expect(phil).toHaveTextContent('not opened');
		expect(screen.queryByText('Claude')).not.toBeInTheDocument();

		await fireEvent.click(phil);
		expect(screen.getByText('Claude')).toBeInTheDocument();

		await fireEvent.click(screen.getByRole('button', { name: "Show only Phillip's activity" }));
		expect(screen.getByText("Phillip's Claude looked at 2 things")).toBeInTheDocument();
		expect(screen.queryByText('You added 3 docs')).not.toBeInTheDocument();
	});

	it('keeps activity and comments closed until tapped, and remembers the row open', async () => {
		renderSection();
		await openTeamRow();
		expect(localStorage.getItem('buildos:project-team-open')).toBe('1');

		await fireEvent.click(screen.getByRole('button', { name: /Recent activity/ }));
		expect(screen.getByText('You added 3 docs')).toBeInTheDocument();

		expect(screen.queryByText('Venue is booked.')).not.toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: /Comments and updates/ }));
		expect(screen.getByText('Venue is booked.')).toBeInTheDocument();
	});
});
