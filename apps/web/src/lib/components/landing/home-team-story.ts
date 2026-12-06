// apps/web/src/lib/components/landing/home-team-story.ts
// The homepage's "and so can your friends, your agents, and their agents" story, drawn by
// HomeTeamStepper: the projects you have going, the people you invite, the AI apps each of them uses,
// and the three invite steps. Sample people, plain words.

import type { ConnectAppId } from '$lib/components/agent-setup/connect/connect-guides';

export type TeamAgent = { app: ConnectAppId; label: string };
export type TeamMember = {
	id: 'you' | 'maya' | 'jordan';
	name: string;
	/** Who they are to you. */
	role: string;
	agents: TeamAgent[];
};

/** How much of the picture is showing: 0 = just you, then one layer per step. */
export type TeamLevel = 0 | 1 | 2 | 3;

/**
 * Who a project is shared with: 'team' is the project everyone in the picture joins,
 * a member id is a project shared with just that friend, 'private' is yours alone.
 */
export type ProjectSharing = 'team' | 'private' | Exclude<TeamMember['id'], 'you'>;

export type WorkspaceProject = {
	name: string;
	emoji: string;
	/** The tile's color on the Projects page: moving, being shaped, gone quiet, parked. */
	pulse: 'moving' | 'shaping' | 'quiet' | 'parked';
	/** Open tasks by state, for the tile's task bar. */
	tasks: { overdue: number; in_progress: number; scheduled: number; backlog: number };
	sharing: ProjectSharing;
};

/** Your workspace, as the Projects page shows it: some projects shared, some private. */
export const WORKSPACE: WorkspaceProject[] = [
	{
		name: '[your project]',
		emoji: '🚀',
		pulse: 'moving',
		tasks: { overdue: 1, in_progress: 3, scheduled: 4, backlog: 6 },
		sharing: 'team'
	},
	{
		name: '[another project]',
		emoji: '📚',
		pulse: 'shaping',
		tasks: { overdue: 0, in_progress: 2, scheduled: 2, backlog: 5 },
		sharing: 'maya'
	},
	{
		name: '[side project]',
		emoji: '🎙️',
		pulse: 'quiet',
		tasks: { overdue: 0, in_progress: 1, scheduled: 1, backlog: 4 },
		sharing: 'private'
	},
	{
		name: '[client work]',
		emoji: '💼',
		pulse: 'moving',
		tasks: { overdue: 0, in_progress: 2, scheduled: 3, backlog: 2 },
		sharing: 'jordan'
	},
	{
		name: '[personal]',
		emoji: '🏡',
		pulse: 'parked',
		tasks: { overdue: 0, in_progress: 0, scheduled: 1, backlog: 3 },
		sharing: 'private'
	}
];

export const SHARED_PROJECT = WORKSPACE.find((project) => project.sharing === 'team')!;

export const TEAM: TeamMember[] = [
	{
		id: 'you',
		name: 'You',
		role: 'Started the project',
		agents: [
			{ app: 'chatgpt', label: 'ChatGPT' },
			{ app: 'claude-code', label: 'Claude Code' }
		]
	},
	{
		id: 'maya',
		name: 'Maya',
		role: 'Friend, runs ops',
		agents: [{ app: 'claude', label: 'Claude' }]
	},
	{
		id: 'jordan',
		name: 'Jordan',
		role: 'Friend, builds the site',
		agents: [
			{ app: 'codex', label: 'Codex' },
			{ app: 'chatgpt', label: 'ChatGPT' }
		]
	}
];

/** The level at which a person shows up, and the level at which their AI apps do. */
export function memberLevels(member: TeamMember): { person: TeamLevel; agents: TeamLevel } {
	return member.id === 'you' ? { person: 0, agents: 2 } : { person: 1, agents: 3 };
}

export type TeamStep = {
	level: Exclude<TeamLevel, 0>;
	title: string;
	body: string;
	/** What someone in the picture says once this step is done. */
	quote: { who: string; text: string };
	cta: { label: string; href: string };
};

export const TEAM_STEPS: TeamStep[] = [
	{
		level: 1,
		title: 'Invite your friends',
		body: 'Share a project. They see the same tasks, docs, and what changed.',
		quote: { who: 'Maya', text: 'I’ll take the venue. Marked it mine.' },
		cta: { label: 'Start a project and invite them', href: '/auth/register' }
	},
	{
		level: 2,
		title: 'Invite your agents',
		body: 'Connect ChatGPT, Claude, Codex, or the AI you already use. It reads and updates the project.',
		quote: { who: 'Your Claude Code', text: 'Drafted the launch email. 3 tasks updated.' },
		cta: { label: 'Connect your AI', href: '/integrations' }
	},
	{
		level: 3,
		title: 'Invite your friends’ agents',
		body: 'Their AI connects too. Ask yours “What’s new?” and hear what everyone did.',
		quote: { who: 'Jordan’s Codex', text: 'Pricing page shipped. Marked it done.' },
		cta: { label: 'See how agents connect', href: '/integrations' }
	}
];

export const TEAM_HEADLINE = 'And so can your friends, your agents, and their agents.';
export const TEAM_SUBHEAD =
	'Each project is one shared place. Invite the people you work with, connect the AI you each use, and everyone stays on the same page.';
