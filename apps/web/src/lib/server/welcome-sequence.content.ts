// apps/web/src/lib/server/welcome-sequence.content.ts
import {
	BRAND_TAGLINE,
	FIRST_PROJECT_PROMPT,
	START_PROJECT_CTA
} from '$lib/constants/brand';
import { generateMinimalEmailHTML } from '$lib/utils/emailTemplate';
import {
	agentsArtUrl,
	calendarArtUrl,
	dailyBriefArtUrl,
	inviteArtUrl,
	teamArtUrl
} from '$lib/server/email-art/email-art-links';
import {
	hasReturnedForSecondSession,
	pickWelcomeTopic,
	WELCOME_TOPICS,
	type WelcomeSequenceProductState,
	type WelcomeSequenceProgress,
	type WelcomeSequenceStep,
	type WelcomeTopic
} from './welcome-sequence.logic';

export interface WelcomeEmailContent {
	step: WelcomeSequenceStep;
	branchKey: string;
	subject: string;
	body: string;
	html: string;
	ctaLabel: string;
	ctaUrl: string;
}

export const WELCOME_COPY_BANNED_PHRASES = [
	'cognitive sovereignty',
	'citizens',
	'empire',
	'as an ai',
	'ai-powered',
	'powered by ai',
	'artificial intelligence',
	'large language model'
] as const;

type WelcomeTemplateTokens = Record<string, string | number | boolean | null | undefined>;

function escapeHtml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');
}

export function renderWelcomeTemplate(
	template: string,
	tokens: WelcomeTemplateTokens,
	options: { html?: boolean } = {}
): string {
	return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) => {
		if (!(key in tokens)) {
			return match;
		}

		const value = tokens[key];
		const rendered = value == null ? '' : String(value);
		return options.html ? escapeHtml(rendered) : rendered;
	});
}

export function findWelcomeCopyVoiceIssues(content: string): string[] {
	const lowerContent = content.toLowerCase();
	return WELCOME_COPY_BANNED_PHRASES.filter((phrase) => lowerContent.includes(phrase));
}

function firstName(name: string | null): string | null {
	if (!name) return null;
	const trimmed = name.trim();
	if (!trimmed) return null;
	return trimmed.split(/\s+/)[0] ?? null;
}

function getPlainGreeting(name: string | null): string {
	const resolvedFirstName = firstName(name);
	return resolvedFirstName ? `Hi ${resolvedFirstName},` : 'Hi,';
}

function getIntentHook(intent: string | null): string | null {
	switch (intent) {
		case 'organize':
			return 'get everything you are juggling into one place';
		case 'plan':
			return 'turn the thing you are trying to build into a real plan';
		case 'unstuck':
			return 'get one clear next move instead of ten loose ones';
		case 'explore':
			return 'start messy and see what becomes worth building';
		default:
			return null;
	}
}

function renderButton(label: string, url: string): string {
	return `
		<div style="margin: 28px 0;">
			<a
				href="${escapeHtml(url)}"
				style="display: inline-block; background-color: #D96C1E; color: #FAF9F7; padding: 12px 20px; border-radius: 6px; text-decoration: none; font-weight: 600;"
			>${escapeHtml(label)}</a>
		</div>
	`;
}

function wrapEmailHtml(
	subject: string,
	bodyHtml: string,
	ctaLabel: string,
	ctaUrl: string
): string {
	return generateMinimalEmailHTML({
		subject,
		content: `${bodyHtml}${renderButton(ctaLabel, ctaUrl)}<p style="margin-top: 24px;">DJ</p>`
	});
}

function getWelcomeUrls(baseUrl: string, state: WelcomeSequenceProductState) {
	const latestProjectUrl = state.latestProjectId
		? `${baseUrl}/projects/${state.latestProjectId}`
		: `${baseUrl}/projects`;

	return {
		start: state.onboardingCompleted ? `${baseUrl}/projects` : `${baseUrl}/onboarding`,
		openApp: state.onboardingCompleted ? `${baseUrl}/projects` : `${baseUrl}/onboarding`,
		project: latestProjectUrl,
		briefs: `${baseUrl}/profile?tab=briefs`,
		calendar: `${baseUrl}/profile?tab=calendar`,
		notifications: `${baseUrl}/profile?tab=notifications`
	};
}

/** A picture in an email. The plain-text version gets `text` in its place. */
type EmailArt = { art: string; alt: string; text: string };

function artHtml(art: EmailArt): string {
	return `<img src="${escapeHtml(art.art)}" alt="${escapeHtml(art.alt)}" width="560" style="display:block;width:100%;max-width:560px;height:auto;border:0;border-radius:12px;margin:20px 0;" />`;
}

// Keep the first-session copy identical in text and HTML; escape each paragraph once.
function buildProjectInvitation(
	state: WelcomeSequenceProductState,
	step: WelcomeSequenceStep,
	branchKey: string,
	subject: string,
	ctaLabel: string,
	ctaUrl: string,
	paragraphs: (string | EmailArt | null)[]
): WelcomeEmailContent {
	const parts = paragraphs.filter((part): part is string | EmailArt => part !== null);
	const body = [
		getPlainGreeting(state.name),
		...parts
			.map((part) => (typeof part === 'string' ? part : part.text))
			.filter((line) => line.length > 0),
		`${ctaLabel}: ${ctaUrl}`,
		'DJ'
	].join('\n\n');
	const html = wrapEmailHtml(
		subject,
		[getPlainGreeting(state.name), ...parts]
			.map((part) =>
				typeof part === 'string'
					? `<p>${escapeHtml(part).replaceAll('\n', '<br />')}</p>`
					: artHtml(part)
			)
			.join('\n'),
		ctaLabel,
		ctaUrl
	);
	return { step, branchKey, subject, body, html, ctaLabel, ctaUrl };
}

function connectUrl(baseUrl: string): string {
	return `${baseUrl}/integrations`;
}

const AGENTS_TEXT = 'ChatGPT, Claude, Claude Code, Codex, Gemini, or any app that speaks MCP.';

// Invited in: they joined someone else's project and have none of their own yet.
function buildJoinedEmail1(
	state: WelcomeSequenceProductState,
	baseUrl: string
): WelcomeEmailContent {
	const name = state.joinedProjectName ?? 'your project';
	const owner = state.joinedOwnerName?.trim() || null;
	const invitee = firstName(state.name) ?? 'You';
	const picture = state.joinedProjectName
		? inviteArtUrl(baseUrl, {
				project: state.joinedProjectName,
				inviter: owner ?? 'Your teammate',
				agents: state.joinedOwnerApps ?? [],
				invitee
			})
		: null;
	return buildProjectInvitation(
		state,
		'email_1',
		'joined_project',
		`You're in ${name}`,
		`Open ${name}`,
		`${baseUrl}/projects/${state.joinedProjectId}`,
		[
			owner
				? `${owner} invited you to ${name} on BuildOS.`
				: `You joined ${name} on BuildOS.`,
			picture
				? {
						art: picture,
						alt: `${owner ?? 'Your teammate'} and their AI apps connected to ${name}. You, with a dashed line: not connected yet. Work with whatever AI you want, wherever you want.`,
						text: 'Work with whatever AI you want, wherever you want. Just stay connected.'
					}
				: null,
			`Connect the AI you already use and it stays on the same page as ${owner ?? 'everyone else'}: ask it what's new in ${name}. Setup takes about two minutes: ${connectUrl(baseUrl)}`,
			'Or open the project and look around: the tasks, the docs, and what is next.',
			'When you want a project of your own, tell BuildOS what you are working on and it sets one up.'
		]
	);
}

function buildJoinedEmail2(
	state: WelcomeSequenceProductState,
	baseUrl: string
): WelcomeEmailContent {
	const name = state.joinedProjectName ?? 'your project';
	return buildProjectInvitation(
		state,
		'email_2',
		'joined_project',
		`Let your AI catch you up on ${name}`,
		'Connect your AI',
		connectUrl(baseUrl),
		[
			'If you use any of these, you can connect them to BuildOS:',
			{
				art: agentsArtUrl(baseUrl),
				alt: 'ChatGPT, Claude, Claude Code, Codex, Gemini and any MCP app, all connecting to BuildOS',
				text: AGENTS_TEXT
			},
			`Then it can read ${name} for you. When BuildOS asks which projects it can see, make sure ${name} is ticked.`,
			`Then ask it: "What's new in ${name}, and where could I help?"`,
			'You choose which projects it can see, and you can turn it off anytime.'
		]
	);
}

// ---------------------------------------------------------------------------
// The thread: one short email per topic, one action each. The topic is picked in
// welcome-sequence.logic.ts from the person's state at send time.
// ---------------------------------------------------------------------------

function projectName(state: WelcomeSequenceProductState): string {
	return state.latestProjectName?.trim() || 'your project';
}

function projectUrl(state: WelcomeSequenceProductState, baseUrl: string): string {
	return getWelcomeUrls(baseUrl, state).project;
}

/** The first email opens with a welcome, whatever it is about. */
function welcomeLine(step: WelcomeSequenceStep, line: string): string | null {
	return step === 'email_1' ? line : null;
}

function startProjectEmail(
	step: WelcomeSequenceStep,
	state: WelcomeSequenceProductState,
	baseUrl: string
): WelcomeEmailContent {
	const intentHook = getIntentHook(state.onboardingIntent);
	return buildProjectInvitation(
		state,
		step,
		'start_project',
		step === 'email_1' ? 'Welcome to BuildOS. What are you working on?' : 'What are you working on?',
		START_PROJECT_CTA,
		getWelcomeUrls(baseUrl, state).start,
		[
			welcomeLine(step, `Welcome to BuildOS. ${BRAND_TAGLINE}`),
			"What's one thing you're working on right now? A launch, a book, a client job, anything.",
			`Tell BuildOS about it in a few messy sentences, like:\n"${FIRST_PROJECT_PROMPT}"`,
			intentHook ? `You said you want to ${intentHook}. Start there.` : null,
			'It turns that into a project with tasks and docs you can open and change.'
		]
	);
}

function connectAgentEmail(
	step: WelcomeSequenceStep,
	state: WelcomeSequenceProductState,
	baseUrl: string
): WelcomeEmailContent {
	const hasProject = state.projectCount > 0;
	const name = projectName(state);
	return buildProjectInvitation(
		state,
		step,
		'connect_agent',
		'Using ChatGPT or Claude? Connect it to BuildOS',
		'Connect your AI',
		connectUrl(baseUrl),
		[
			welcomeLine(
				step,
				hasProject
					? `Welcome to BuildOS. You already started ${name}.`
					: 'Welcome to BuildOS.'
			),
			'If you use any of these, you can connect them to BuildOS:',
			{
				art: agentsArtUrl(baseUrl),
				alt: 'ChatGPT, Claude, Claude Code, Codex, Gemini and any MCP app, all connecting to BuildOS',
				text: AGENTS_TEXT
			},
			hasProject
				? `Then ask it: "What's next on ${name}?" It reads the project and can update it for you.`
				: 'Then tell it: "Set up my project in BuildOS." It does the typing for you.',
			'Takes about two minutes. You choose which projects it can see.'
		]
	);
}

function updateProjectEmail(
	step: WelcomeSequenceStep,
	state: WelcomeSequenceProductState,
	baseUrl: string
): WelcomeEmailContent {
	const name = projectName(state);
	return buildProjectInvitation(
		state,
		step,
		'update_project',
		`What's changed on ${name}?`,
		`Update ${name}`,
		projectUrl(state, baseUrl),
		[
			`Anything move on ${name} since you last opened it? Something finished, a new idea, a deadline that slipped?`,
			'Tell it in one line. BuildOS updates the right tasks and shows you exactly what changed.',
			state.agentConnected
				? 'Or tell your connected AI, right where you are working.'
				: null
		]
	);
}

function invitePeopleEmail(
	step: WelcomeSequenceStep,
	state: WelcomeSequenceProductState,
	baseUrl: string
): WelcomeEmailContent {
	const name = projectName(state);
	const share = state.latestProjectId
		? `${baseUrl}/projects/${state.latestProjectId}?share=1`
		: `${baseUrl}/projects`;
	return buildProjectInvitation(
		state,
		step,
		'invite_people',
		`Working on ${name} with someone?`,
		`Invite someone to ${name}`,
		share,
		[
			`Bring them into ${name}. Three steps:`,
			{
				art: teamArtUrl(baseUrl),
				alt: '1. Invite your friends. 2. Invite your agents. 3. Invite your friends’ agents. Everyone works from one shared project.',
				text: '1. Invite your friends.\n2. Invite your agents.\n3. Your friends invite their agents.'
			},
			'Everyone, and every AI, works from the same project. Anyone can ask "What\'s new?" and get the same answer.'
		]
	);
}

function dailyBriefEmail(
	step: WelcomeSequenceStep,
	state: WelcomeSequenceProductState,
	baseUrl: string
): WelcomeEmailContent {
	return buildProjectInvitation(
		state,
		step,
		'daily_brief',
		"Want one email each morning with what's next?",
		'Turn on my daily brief',
		getWelcomeUrls(baseUrl, state).briefs,
		[
			"Turn on your daily brief: one short email each morning with what's due, what changed, and what to do first.",
			{
				art: dailyBriefArtUrl(baseUrl),
				alt: 'A sample daily brief: the one deadline that matters today, what is due, what got done, and three tasks to start with.',
				text: "Here's what one looks like: today's deadline, what's due, what got done, and where to start."
			},
			state.projectCount === 0 && state.joinedProjectName
				? `It covers ${state.joinedProjectName} too.`
				: null,
			'You can turn it off anytime.'
		]
	);
}

function calendarEmail(
	step: WelcomeSequenceStep,
	state: WelcomeSequenceProductState,
	baseUrl: string
): WelcomeEmailContent {
	return buildProjectInvitation(
		state,
		step,
		'calendar',
		'Plan your project around your real week',
		'Connect your calendar',
		getWelcomeUrls(baseUrl, state).calendar,
		[
			`Connect your Google Calendar so BuildOS can see your week and help you fit ${projectName(state)} around it.`,
			{
				art: calendarArtUrl(baseUrl),
				alt: 'A sample day in the BuildOS calendar: a scheduled work block, a meeting from Google Calendar, more work time, and a task due at 5 PM.',
				text: 'Your meetings and your project work show up in one calendar, so you can see when the work fits.'
			},
			'You can disconnect it anytime.'
		]
	);
}

function checkInEmail(
	step: WelcomeSequenceStep,
	progress: WelcomeSequenceProgress,
	state: WelcomeSequenceProductState,
	baseUrl: string
): WelcomeEmailContent {
	const urls = getWelcomeUrls(baseUrl, state);
	return buildProjectInvitation(
		state,
		step,
		'check_in',
		'What are you building right now?',
		'Open BuildOS',
		state.projectCount > 0 ? urls.project : urls.openApp,
		[
			hasReturnedForSecondSession(progress, state)
				? "You've been back in BuildOS, which is usually when it starts to click."
				: null,
			'Quick question: what are you working on, and is BuildOS helping with it?',
			'Just reply to this email. I read every one, and if something is in your way I will help.'
		]
	);
}

function isWelcomeTopic(value: string | null | undefined): value is WelcomeTopic {
	return Boolean(value && (WELCOME_TOPICS as readonly string[]).includes(value));
}

/**
 * The email for one step of the thread. Send paths pass the topic they decided on; previews
 * leave it out and the topic is picked from the state, falling back to the personal check-in.
 */
export function buildWelcomeEmailContent(
	step: WelcomeSequenceStep,
	progress: WelcomeSequenceProgress,
	state: WelcomeSequenceProductState,
	baseUrl: string,
	topic?: string | null
): WelcomeEmailContent {
	const chosen = isWelcomeTopic(topic) ? topic : (pickWelcomeTopic(step, state) ?? 'check_in');
	switch (chosen) {
		case 'joined_project':
			return step === 'email_1'
				? buildJoinedEmail1(state, baseUrl)
				: buildJoinedEmail2(state, baseUrl);
		case 'start_project':
			return startProjectEmail(step, state, baseUrl);
		case 'connect_agent':
			return connectAgentEmail(step, state, baseUrl);
		case 'update_project':
			return updateProjectEmail(step, state, baseUrl);
		case 'invite_people':
			return invitePeopleEmail(step, state, baseUrl);
		case 'daily_brief':
			return dailyBriefEmail(step, state, baseUrl);
		case 'calendar':
			return calendarEmail(step, state, baseUrl);
		case 'check_in':
			return checkInEmail(step, progress, state, baseUrl);
	}
}
