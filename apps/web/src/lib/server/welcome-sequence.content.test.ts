// apps/web/src/lib/server/welcome-sequence.content.test.ts
import { describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', () => ({ env: { PRIVATE_EMAIL_LINK_SECRET: 'test-secret' } }));

import {
	buildWelcomeEmailContent,
	findWelcomeCopyVoiceIssues,
	renderWelcomeTemplate
} from './welcome-sequence.content';
import type {
	WelcomeSequenceProductState,
	WelcomeSequenceProgress,
	WelcomeSequenceStep
} from './welcome-sequence.logic';

const BASE_URL = 'https://build-os.com';
const JOINED = { joinedProjectId: 'project-joined', joinedProjectName: 'Spring Launch' };
const STARTED_AT = '2026-03-01T10:00:00.000Z';

function createProgress(overrides: Partial<WelcomeSequenceProgress> = {}): WelcomeSequenceProgress {
	return {
		startedAt: STARTED_AT,
		status: 'active',
		sentAt: {},
		skippedAt: {},
		...overrides
	};
}

function createState(
	overrides: Partial<WelcomeSequenceProductState> = {}
): WelcomeSequenceProductState {
	return {
		userId: 'user-123',
		email: 'user@example.com',
		name: 'Alex Builder',
		createdAt: STARTED_AT,
		timezone: 'UTC',
		onboardingIntent: 'plan',
		onboardingCompleted: false,
		projectCount: 0,
		latestProjectId: null,
		joinedProjectId: null,
		joinedProjectName: null,
		emailDailyBriefEnabled: false,
		smsChannelEnabled: false,
		calendarConnected: false,
		lastVisit: null,
		...overrides
	};
}

function contentVariant(
	label: string,
	step: WelcomeSequenceStep,
	stateOverrides: Partial<WelcomeSequenceProductState> = {},
	progressOverrides: Partial<WelcomeSequenceProgress> = {}
) {
	const content = buildWelcomeEmailContent(
		step,
		createProgress(progressOverrides),
		createState(stateOverrides),
		BASE_URL
	);

	return {
		label,
		branchKey: content.branchKey,
		subject: content.subject,
		body: content.body
	};
}

describe('welcome sequence content', () => {
	it('renders known tokens with null-safe fallbacks and keeps unknown tokens visible', () => {
		expect(
			renderWelcomeTemplate('Hi {{ name }}, go to {{cta_url}}. {{unknown}}', {
				name: null,
				cta_url: 'https://build-os.com/projects'
			})
		).toBe('Hi , go to https://build-os.com/projects. {{unknown}}');

		expect(
			renderWelcomeTemplate('<p>{{name}}</p>', { name: '<Alex & Co>' }, { html: true })
		).toBe('<p>&lt;Alex &amp; Co&gt;</p>');
	});

	it('escapes dynamic HTML values once across branch templates', () => {
		const email = buildWelcomeEmailContent(
			'email_2',
			createProgress({
				sentAt: { email_1: STARTED_AT }
			}),
			createState({
				name: "D'Angelo & Co"
			}),
			BASE_URL
		);

		expect(email.body).toContain("Hi D'Angelo,");
		expect(email.html).toContain('<p>Hi D&#39;Angelo,</p>');
		expect(email.html).not.toContain('D&amp;#39;Angelo');
	});

	const PROJECT = { projectCount: 1, latestProjectId: 'project-1', latestProjectName: 'Book launch' };
	const TOPIC_VARIANTS = [
		['email_1', 'start_project', {}],
		['email_3', 'start_project', {}],
		['email_1', 'connect_agent', PROJECT],
		['email_2', 'connect_agent', {}],
		['email_3', 'update_project', PROJECT],
		['email_3', 'invite_people', PROJECT],
		['email_4', 'daily_brief', PROJECT],
		['email_4', 'calendar', PROJECT],
		['email_5', 'check_in', PROJECT]
	] as const;

	function topicEmail(step: WelcomeSequenceStep, topic: string, overrides: object) {
		return buildWelcomeEmailContent(
			step,
			createProgress(),
			createState(overrides as Partial<WelcomeSequenceProductState>),
			BASE_URL,
			topic
		);
	}

	it('snapshots rendered subject and plain text for every topic', () => {
		const variants = TOPIC_VARIANTS.map(([step, topic, overrides]) => {
			const content = topicEmail(step, topic, overrides);
			return {
				label: `${step}/${topic}`,
				branchKey: content.branchKey,
				subject: content.subject,
				body: content.body
			};
		});

		expect(variants).toMatchInlineSnapshot(`
			[
			  {
			    "body": "Hi Alex,

			Welcome to BuildOS. A project workspace you can talk to.

			What's one thing you're working on right now? A launch, a book, a client job, anything.

			Tell BuildOS about it in a few messy sentences, like:
			"I'm working on ____. Here's what I have so far. Here's where I'm stuck."

			You said you want to turn the thing you are trying to build into a real plan. Start there.

			It turns that into a project with tasks and docs you can open and change.

			Start with one project: https://build-os.com/onboarding

			DJ",
			    "branchKey": "start_project",
			    "label": "email_1/start_project",
			    "subject": "Welcome to BuildOS. What are you working on?",
			  },
			  {
			    "body": "Hi Alex,

			What's one thing you're working on right now? A launch, a book, a client job, anything.

			Tell BuildOS about it in a few messy sentences, like:
			"I'm working on ____. Here's what I have so far. Here's where I'm stuck."

			You said you want to turn the thing you are trying to build into a real plan. Start there.

			It turns that into a project with tasks and docs you can open and change.

			Start with one project: https://build-os.com/onboarding

			DJ",
			    "branchKey": "start_project",
			    "label": "email_3/start_project",
			    "subject": "What are you working on?",
			  },
			  {
			    "body": "Hi Alex,

			Welcome to BuildOS. You already started Book launch.

			If you use any of these, you can connect them to BuildOS:

			ChatGPT, Claude, Claude Code, Codex, Gemini, or any app that speaks MCP.

			Then ask it: "What's next on Book launch?" It reads the project and can update it for you.

			Takes about two minutes. You choose which projects it can see.

			Connect your AI: https://build-os.com/integrations

			DJ",
			    "branchKey": "connect_agent",
			    "label": "email_1/connect_agent",
			    "subject": "Using ChatGPT or Claude? Connect it to BuildOS",
			  },
			  {
			    "body": "Hi Alex,

			If you use any of these, you can connect them to BuildOS:

			ChatGPT, Claude, Claude Code, Codex, Gemini, or any app that speaks MCP.

			Then tell it: "Set up my project in BuildOS." It does the typing for you.

			Takes about two minutes. You choose which projects it can see.

			Connect your AI: https://build-os.com/integrations

			DJ",
			    "branchKey": "connect_agent",
			    "label": "email_2/connect_agent",
			    "subject": "Using ChatGPT or Claude? Connect it to BuildOS",
			  },
			  {
			    "body": "Hi Alex,

			Anything move on Book launch since you last opened it? Something finished, a new idea, a deadline that slipped?

			Tell it in one line. BuildOS updates the right tasks and shows you exactly what changed.

			Update Book launch: https://build-os.com/projects/project-1

			DJ",
			    "branchKey": "update_project",
			    "label": "email_3/update_project",
			    "subject": "What's changed on Book launch?",
			  },
			  {
			    "body": "Hi Alex,

			Bring them into Book launch. Three steps:

			1. Invite your friends.
			2. Invite your agents.
			3. Your friends invite their agents.

			Everyone, and every AI, works from the same project. Anyone can ask "What's new?" and get the same answer.

			Invite someone to Book launch: https://build-os.com/projects/project-1?share=1

			DJ",
			    "branchKey": "invite_people",
			    "label": "email_3/invite_people",
			    "subject": "Working on Book launch with someone?",
			  },
			  {
			    "body": "Hi Alex,

			Turn on your daily brief: one short email each morning with what's due, what changed, and what to do first.

			Here's what one looks like: today's deadline, what's due, what got done, and where to start.

			You can turn it off anytime.

			Turn on my daily brief: https://build-os.com/profile?tab=briefs

			DJ",
			    "branchKey": "daily_brief",
			    "label": "email_4/daily_brief",
			    "subject": "Want one email each morning with what's next?",
			  },
			  {
			    "body": "Hi Alex,

			Connect your Google Calendar so BuildOS can see your week and help you fit Book launch around it.

			Your meetings and your project work show up in one calendar, so you can see when the work fits.

			You can disconnect it anytime.

			Connect your calendar: https://build-os.com/profile?tab=calendar

			DJ",
			    "branchKey": "calendar",
			    "label": "email_4/calendar",
			    "subject": "Plan your project around your real week",
			  },
			  {
			    "body": "Hi Alex,

			Quick question: what are you working on, and is BuildOS helping with it?

			Just reply to this email. I read every one, and if something is in your way I will help.

			Open BuildOS: https://build-os.com/projects/project-1

			DJ",
			    "branchKey": "check_in",
			    "label": "email_5/check_in",
			    "subject": "What are you building right now?",
			  },
			]
		`);
	});

	it('keeps every email short, plain and on one action', () => {
		for (const [step, topic, overrides] of TOPIC_VARIANTS) {
			const email = topicEmail(step, topic, overrides);
			const words = email.body
				.replace(/https?:\/\/\S+/g, '')
				.split(/\s+/)
				.filter(Boolean).length;
			expect(words, `${step}/${topic}`).toBeLessThanOrEqual(110);
			expect(email.body, `${step}/${topic}`).not.toContain('\u2014');
			expect(email.html, `${step}/${topic}`).not.toContain('\u2014');
			// One button per email.
			expect(email.html.match(/display: inline-block; background-color/g)?.length).toBe(1);
		}
	});

	it('puts a picture in the emails that ask them to connect their AI or invite people', () => {
		const agents = topicEmail('email_2', 'connect_agent', PROJECT);
		expect(agents.html).toContain(`<img src="${BASE_URL}/api/public/email-art/agents.png"`);
		expect(agents.body).toContain('Then ask it: "What\'s next on Book launch?"');
		const team = topicEmail('email_3', 'invite_people', PROJECT);
		expect(team.html).toContain(`<img src="${BASE_URL}/api/public/email-art/team.png"`);
		expect(team.ctaUrl).toBe(`${BASE_URL}/projects/project-1?share=1`);
		expect(team.body).toContain('1. Invite your friends.');
	});

	it('keeps banned voice phrases out of rendered welcome copy', () => {
		const rendered = [
			...TOPIC_VARIANTS.map(([step, topic, overrides]) => topicEmail(step, topic, overrides)),
			contentVariant('email_1/joined_project', 'email_1', JOINED),
			contentVariant('email_2/joined_project', 'email_2', JOINED)
		];

		for (const variant of rendered) {
			expect(findWelcomeCopyVoiceIssues(`${variant.subject}\n${variant.body}`)).toEqual([]);
		}
	});

	it('welcomes an invited friend into the project they joined', () => {
		const first = buildWelcomeEmailContent(
			'email_1',
			createProgress(),
			createState(JOINED),
			BASE_URL
		);
		expect(first.branchKey).toBe('joined_project');
		expect(first.subject).toBe("You're in Spring Launch");
		expect(first.ctaLabel).toBe('Open Spring Launch');
		expect(first.ctaUrl).toBe(`${BASE_URL}/projects/project-joined`);
		expect(first.body).toContain(`${BASE_URL}/integrations`);
		expect(first.body).not.toContain('Start with one project');

		const second = buildWelcomeEmailContent(
			'email_2',
			createProgress({ sentAt: { email_1: STARTED_AT } }),
			createState(JOINED),
			BASE_URL
		);
		expect(second.branchKey).toBe('joined_project');
		expect(second.subject).toBe('Let your AI catch you up on Spring Launch');
		expect(second.ctaUrl).toBe(`${BASE_URL}/integrations`);
	});

	it('shows the invite as a picture: who invited them, their apps, and the project', () => {
		const email = buildWelcomeEmailContent(
			'email_1',
			createProgress(),
			createState({
				...JOINED,
				name: 'Phil Valeo',
				joinedOwnerName: 'DJ Wayne',
				joinedOwnerApps: ['claude-code', 'chatgpt']
			}),
			BASE_URL
		);
		expect(email.body).toContain('DJ Wayne invited you to Spring Launch on BuildOS.');
		expect(email.body).toContain('Work with whatever AI you want, wherever you want.');
		expect(email.html.match(/Work with whatever AI you want/g)?.length).toBe(1);
		const src = email.html.match(/<img src="([^"]*email-art[^"]*)"/)?.[1]?.replaceAll('&amp;', '&');
		expect(src).toContain(`${BASE_URL}/api/public/email-art/invite.png?d=`);
		const data = JSON.parse(
			Buffer.from(new URL(src!).searchParams.get('d')!, 'base64url').toString('utf8')
		);
		expect(data).toEqual({
			p: 'Spring Launch',
			i: 'DJ Wayne',
			n: 'Phil',
			a: ['claude-code', 'chatgpt']
		});
		// The plain-text version has no empty gap where the picture sits.
		expect(email.body).not.toContain('\n\n\n');
	});

	it('shows the apps they can connect as a picture on day 1', () => {
		const email = buildWelcomeEmailContent(
			'email_2',
			createProgress({ sentAt: { email_1: STARTED_AT } }),
			createState({ ...JOINED, name: 'Sam Lee' }),
			BASE_URL
		);
		expect(email.html).toContain('Hi Sam,');
		expect(email.html).toContain('If you use any of these, you can connect them to BuildOS:');
		expect(email.html).toContain(`<img src="${BASE_URL}/api/public/email-art/agents.png"`);
		expect(email.body).toContain('ChatGPT, Claude, Claude Code, Codex, Gemini');
	});

	it('escapes a joined project name in the email HTML', () => {
		const email = buildWelcomeEmailContent(
			'email_1',
			createProgress(),
			createState({ joinedProjectId: 'p', joinedProjectName: '<b>Launch</b> & Co' }),
			BASE_URL
		);
		expect(email.html).not.toContain('<b>Launch</b>');
		expect(email.html).toContain('&lt;b&gt;Launch&lt;/b&gt; &amp; Co');
	});

	it('moves an invited friend to the regular thread once they have a project of their own', () => {
		const email = buildWelcomeEmailContent(
			'email_1',
			createProgress(),
			createState({ ...JOINED, projectCount: 1, latestProjectId: 'project-1' }),
			BASE_URL
		);
		expect(email.branchKey).toBe('connect_agent');
		expect(email.ctaUrl).toBe(`${BASE_URL}/integrations`);
	});
});
