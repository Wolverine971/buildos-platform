// apps/web/src/lib/server/people/people-emails.ts
//
// Emails for the people layer, in the plain BuildOS style:
//  - buildProjectInviteEmail: the invite a project owner sends by email or @handle
//    (used by the invite create and resend routes).
//  - sendPeopleRequestReceivedEmail: tells the owner someone (or their agent) asked to
//    see their projects. Call it once, right after create_people_request returns a new
//    request (a request_id and no already_pending).
//  - sendPeopleRequestApprovedEmail: tells the requester what was shared. Call it once,
//    right after decide_people_request approves.
//
// The two send functions never throw: a failed email never fails the request. They are
// transactional (someone acted on your account), like invite and handoff emails, so
// they go out regardless of the opt-in "email notifications" setting; addresses that
// hard-bounced or complained, and deleted or restricted accounts, are skipped.
// Free text from the requester's side (their note, what they asked about, their agent's
// label) is never put in an email: the owner reads it in BuildOS, so a request can't be
// used to mail someone arbitrary words from a BuildOS address. Only their name is used.

import { EmailService } from '$lib/services/email-service';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { escapeHtmlText, generateMinimalEmailHTML } from '$lib/utils/emailTemplate';
import {
	inviteeAgentSentence,
	inviteeRoleSentence,
	roleWithArticle
} from '$lib/components/people/people-copy';
import { appBaseUrl } from './invite-links';

export type PeopleEmailOutcome = 'sent' | 'skipped' | 'failed';

type EmailParts = { subject: string; html: string; text: string };

const INK = '#1A1A1D';
const MUTED = '#6F6E75';
const FAINT = '#9A9A9A';
const PAPER = '#FAF9F7';
const RULE = '#DCD9D1';
const ACCENT = '#D96C1E';

export function longDate(value: string | null | undefined): string {
	if (!value) return '';
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return '';
	return date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
}

export function paragraph(text: string, options: { muted?: boolean; size?: number } = {}): string {
	const color = options.muted ? MUTED : INK;
	const size = options.size ?? 15;
	return `<p style="margin: 0 0 14px 0; font-size: ${size}px; color: ${color}; line-height: 1.6;">${escapeHtmlText(text)}</p>`;
}

export function button(label: string, url: string): string {
	return `<div style="margin: 24px 0;">
	<a href="${escapeHtmlText(url)}" style="display: inline-block; background-color: ${ACCENT}; color: ${PAPER}; font-size: 16px; font-weight: 600; text-decoration: none; padding: 13px 28px; border-radius: 8px;">${escapeHtmlText(label)}</a>
</div>`;
}

export function fallbackLink(url: string): string {
	return `<p style="margin: 0 0 14px 0; font-size: 13px; color: ${MUTED}; line-height: 1.6;">Button not working? Paste this link into your browser:<br /><a href="${escapeHtmlText(url)}" style="color: ${ACCENT}; word-break: break-all;">${escapeHtmlText(url)}</a></p>`;
}

function quote(label: string, text: string): string {
	return `<div style="background-color: ${PAPER}; border: 1px solid ${RULE}; border-radius: 8px; padding: 12px 16px; margin: 0 0 16px 0;">
	<p style="margin: 0 0 4px 0; font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; color: ${FAINT}; font-weight: 600;">${escapeHtmlText(label)}</p>
	<p style="margin: 0; font-size: 14px; color: ${INK}; line-height: 1.5;">${escapeHtmlText(text)}</p>
</div>`;
}

export function heading(text: string): string {
	return `<h1 style="margin: 0 0 16px 0; font-size: 22px; color: ${INK}; font-weight: 700; line-height: 1.3;">${escapeHtmlText(text)}</h1>`;
}

export function render(subject: string, blocks: string[]): string {
	return generateMinimalEmailHTML({
		subject: escapeHtmlText(subject),
		content: blocks.join('\n')
	});
}

// ---------------------------------------------------------------------------
// The project invite
// ---------------------------------------------------------------------------

export type ProjectInviteEmailInput = {
	inviterName: string;
	projectName: string;
	projectDescription?: string | null;
	roleKey: string;
	agentAccess: string;
	inviteUrl: string;
	expiresAt: string;
	/** A resend: same invite, a reminder subject. */
	reminder?: boolean;
};

const DESCRIPTION_MAX = 280;

export function buildProjectInviteEmail(input: ProjectInviteEmailInput): EmailParts {
	const inviter = input.inviterName.trim() || 'Someone';
	const project = input.projectName.trim() || 'a project';
	const subject = `${input.reminder ? 'Reminder: ' : ''}${inviter} invited you to ${project} on BuildOS`;
	const role = `Join as ${roleWithArticle(input.roleKey)}. ${inviteeRoleSentence(input.roleKey)}`;
	const agents = inviteeAgentSentence(input.agentAccess);
	const until = longDate(input.expiresAt);
	const expiry = until
		? `This invite works until ${until}. If you weren’t expecting it, you can ignore this email.`
		: 'If you weren’t expecting this invite, you can ignore this email.';
	const rawDescription = input.projectDescription?.trim() ?? '';
	const description =
		rawDescription.length > DESCRIPTION_MAX
			? `${rawDescription.slice(0, DESCRIPTION_MAX - 1).trimEnd()}…`
			: rawDescription;

	const html = render(subject, [
		heading(`${inviter} invited you to ${project}`),
		description ? quote('About this project', description) : '',
		paragraph(role),
		// The button comes right after the role; the AI note is for later (2026-12-09).
		button(`Join ${project}`, input.inviteUrl),
		paragraph(
			'New to BuildOS? You can make an account from the invite page, then you land right in the project.',
			{ muted: true, size: 13 }
		),
		paragraph(agents, { muted: true, size: 13 }),
		fallbackLink(input.inviteUrl),
		paragraph(expiry, { muted: true, size: 12 })
	]);

	const text = [
		`${inviter} invited you to ${project} on BuildOS.`,
		description ? `About this project: ${description}` : null,
		role,
		`Join ${project}: ${input.inviteUrl}`,
		'New to BuildOS? You can make an account from the invite page, then you land right in the project.',
		agents,
		expiry
	]
		.filter(Boolean)
		.join('\n\n');

	return { subject, html, text };
}

// ---------------------------------------------------------------------------
// Access requests
// ---------------------------------------------------------------------------

export type AdminClient = ReturnType<typeof createAdminSupabaseClient>;
export type Mailer = Pick<EmailService, 'sendEmail'>;

export type PeopleEmailDeps = {
	admin?: AdminClient;
	mailer?: Mailer;
	baseUrl?: string;
};

export type PersonRow = {
	id: string;
	name: string | null;
	username: string | null;
	email: string | null;
	deletion_status: string | null;
	access_restricted: boolean | null;
};

export function displayName(person: Pick<PersonRow, 'name' | 'username'>): string {
	return person.name?.trim() || (person.username ? `@${person.username}` : '') || 'Someone';
}

function withHandle(person: Pick<PersonRow, 'name' | 'username'>): string {
	const name = person.name?.trim();
	if (name && person.username) return `${name} (@${person.username})`;
	return displayName(person);
}

export function redact(error: unknown): string {
	return error instanceof Error ? error.message.replace(/\S+@\S+/g, '[redacted]') : 'unknown';
}

export async function loadPeople(
	admin: AdminClient,
	ids: string[]
): Promise<Map<string, PersonRow>> {
	const { data, error } = await (admin as any)
		.from('users')
		.select('id, name, username, email, deletion_status, access_restricted')
		.in('id', ids);
	if (error) throw error;
	return new Map(((data ?? []) as PersonRow[]).map((row) => [row.id, row]));
}

/** An address we may mail: a live account, not hard-bounced or complained. */
export async function emailableAddress(admin: AdminClient, person: PersonRow | undefined) {
	const email = person?.email?.trim().toLowerCase();
	if (!person || !email || person.deletion_status || person.access_restricted === true) {
		return null;
	}
	const { data, error } = await (admin as any)
		.from('email_suppressions')
		.select('reason')
		.eq('email', email)
		.maybeSingle();
	if (error) throw error;
	if (data && (data.reason === 'hard_bounce' || data.reason === 'complaint')) return null;
	return email;
}

async function send(
	mailer: Mailer,
	to: string,
	parts: EmailParts,
	meta: { recipientUserId: string; createdBy: string; type: string; requestId: string }
): Promise<PeopleEmailOutcome> {
	const result = await mailer.sendEmail({
		to,
		subject: parts.subject,
		body: parts.text,
		html: parts.html,
		userId: meta.recipientUserId,
		createdBy: meta.createdBy,
		metadata: { type: meta.type, request_id: meta.requestId }
	});
	if (!result?.success) {
		console.error(`[People Email] ${meta.type} send failed`);
		return 'failed';
	}
	return 'sent';
}

type RequestRow = {
	id: string;
	from_user_id: string;
	to_user_id: string;
	role_requested: string | null;
	note: string | null;
	via: string | null;
	status: string;
	decision: unknown;
	expires_at: string | null;
	kind?: string | null;
	project_id?: string | null;
	requested_items?: unknown;
	via_agent_label?: string | null;
};

async function loadRequest(admin: AdminClient, requestId: string): Promise<RequestRow | null> {
	const { data, error } = await (admin as any)
		.from('people_requests')
		.select(
			'id, from_user_id, to_user_id, role_requested, note, via, status, decision, expires_at, kind, project_id, requested_items, via_agent_label'
		)
		.eq('id', requestId)
		.maybeSingle();
	if (error) throw error;
	return (data as RequestRow | null) ?? null;
}

/** A former member asked to come back to one project (they used its invite link). */
export function buildRejoinRequestEmail(input: {
	requester: Pick<PersonRow, 'name' | 'username'>;
	projectName: string;
	roleRequested: string | null;
	reviewUrl: string;
	expiresAt: string | null;
}): EmailParts {
	const name = displayName(input.requester);
	const subject = `${name} wants to rejoin ${input.projectName}`;
	const asked = `${withHandle(input.requester)} left ${input.projectName} or was removed, then opened your invite link. They’d come back as ${roleWithArticle(input.roleRequested)}.`;
	const choice =
		'They stay out until you decide. If you deny it, they can’t ask to rejoin this project again.';
	const until = longDate(input.expiresAt);
	const footer = `${until ? `The request expires on ${until} if you don’t answer. ` : ''}You get this email because you shared an invite link for ${input.projectName}.`;

	const html = render(subject, [
		heading(subject),
		paragraph(asked),
		paragraph(choice, { muted: true, size: 14 }),
		button('Review request', input.reviewUrl),
		fallbackLink(input.reviewUrl),
		paragraph(footer, { muted: true, size: 12 })
	]);
	const text = [asked, choice, `Review request: ${input.reviewUrl}`, footer].join('\n\n');
	return { subject, html, text };
}

/**
 * A member of a parent project asked to join one of its nested projects (tasker 177).
 * The note is not copied into the email; the owner reads it in BuildOS.
 */
export function buildJoinChildRequestEmail(input: {
	requester: Pick<PersonRow, 'name' | 'username'>;
	projectName: string;
	parentName: string | null;
	roleInParent: string | null;
	hasNote: boolean;
	reviewUrl: string;
	expiresAt: string | null;
}): EmailParts {
	const name = displayName(input.requester);
	const subject = `${name} asked to join ${input.projectName}`;
	const asked = input.parentName
		? `${withHandle(input.requester)} is ${roleWithArticle(input.roleInParent)} in ${input.parentName} and asked to join ${input.projectName}, which is nested inside it.`
		: `${withHandle(input.requester)} asked to join ${input.projectName}.`;
	const choice = `They stay out until you decide. You choose whether they view or edit, and what their agents may do.${input.hasNote ? ' They added a note.' : ''}`;
	const until = longDate(input.expiresAt);
	const footer = `${until ? `The request expires on ${until} if you don’t answer. ` : ''}You get this email because you own ${input.projectName}.`;

	const html = render(subject, [
		heading(subject),
		paragraph(asked),
		paragraph(choice, { muted: true, size: 14 }),
		button('Review request', input.reviewUrl),
		fallbackLink(input.reviewUrl),
		paragraph(footer, { muted: true, size: 12 })
	]);
	const text = [asked, choice, `Review request: ${input.reviewUrl}`, footer].join('\n\n');
	return { subject, html, text };
}

export type UpgradeNeed = 'agents_read' | 'agents_write' | 'edit';

function upgradeAsk(need: string | null | undefined, project: string): string {
	return need === 'edit'
		? `wants to edit ${project}, with their agents able to make changes`
		: need === 'agents_write'
			? `wants their agents to make changes in ${project}`
			: `wants their agents to see ${project}`;
}

/** A member asked the owner for more in projects they're already in (tasker 140). */
export function buildUpgradeRequestEmail(input: {
	requester: Pick<PersonRow, 'name' | 'username'>;
	projectNames: string[];
	need: string | null;
	agentLabel: string | null;
	hasNote: boolean;
	reviewUrl: string;
	expiresAt: string | null;
}): EmailParts {
	const name = displayName(input.requester);
	const what =
		input.projectNames.length === 1
			? (input.projectNames[0] ?? 'your project')
			: `${input.projectNames.length} of your projects`;
	const subject = `${name} ${upgradeAsk(input.need, what)}`;
	const asked = `${withHandle(input.requester)} ${upgradeAsk(input.need, what)}.${
		input.projectNames.length > 1 ? ` (${input.projectNames.join(', ')})` : ''
	}`;
	const viaAgent = input.agentLabel
		? `${input.agentLabel} asked for them while working in your project, after they said yes.`
		: null;
	const note = input.hasNote ? 'They added a note. You can read it with the request.' : null;
	const choice =
		input.need === 'agents_read'
			? 'Nothing changes until you choose.'
			: `Nothing changes until you choose. Even then, their agents only add tasks and documents and change what ${name} created or is assigned to.`;
	const until = longDate(input.expiresAt);
	const footer = `${until ? `The request expires on ${until} if you don’t answer. ` : ''}You get this email because you shared ${what} with them.`;

	const html = render(subject, [
		heading(subject),
		paragraph(asked),
		viaAgent ? paragraph(viaAgent) : '',
		note ? paragraph(note) : '',
		paragraph(choice, { muted: true, size: 14 }),
		button('Review request', input.reviewUrl),
		fallbackLink(input.reviewUrl),
		paragraph(footer, { muted: true, size: 12 })
	]);
	const text = [asked, viaAgent, note, choice, `Review request: ${input.reviewUrl}`, footer]
		.filter(Boolean)
		.join('\n\n');
	return { subject, html, text };
}

export function buildRequestReceivedEmail(input: {
	requester: Pick<PersonRow, 'name' | 'username'>;
	roleRequested: string | null;
	viaAgent: boolean;
	hasNote: boolean;
	reviewUrl: string;
	expiresAt: string | null;
}): EmailParts {
	const name = displayName(input.requester);
	const subject = `${name} wants to see your projects`;
	const asked = `${withHandle(input.requester)} asked to see your projects as ${roleWithArticle(input.roleRequested)}.`;
	const viaAgent = input.viaAgent ? 'Their AI agent sent the request for them.' : null;
	const note = input.hasNote ? 'They added a note. You can read it with the request.' : null;
	const choice =
		'Nothing is shared until you choose. You pick which projects, if any, and what their agents can do.';
	const until = longDate(input.expiresAt);
	const footer = `${until ? `The request expires on ${until} if you don’t answer. ` : ''}You get these emails because people can find you by your @handle. You can change that in your profile.`;

	const html = render(subject, [
		heading(subject),
		paragraph(asked),
		viaAgent ? paragraph(viaAgent) : '',
		note ? paragraph(note) : '',
		paragraph(choice, { muted: true, size: 14 }),
		button('Review request', input.reviewUrl),
		fallbackLink(input.reviewUrl),
		paragraph(footer, { muted: true, size: 12 })
	]);
	const text = [asked, viaAgent, note, choice, `Review request: ${input.reviewUrl}`, footer]
		.filter(Boolean)
		.join('\n\n');
	return { subject, html, text };
}

/**
 * Emails the owner that someone asked to see their projects. Safe to call from any
 * path (web or agent) once the request exists; never throws.
 */
export async function sendPeopleRequestReceivedEmail(
	requestId: string,
	deps: PeopleEmailDeps = {}
): Promise<PeopleEmailOutcome> {
	try {
		const admin = deps.admin ?? createAdminSupabaseClient();
		const request = await loadRequest(admin, requestId);
		if (!request || request.status !== 'pending') return 'skipped';

		const people = await loadPeople(admin, [request.from_user_id, request.to_user_id]);
		const requester = people.get(request.from_user_id);
		const owner = people.get(request.to_user_id);
		const to = await emailableAddress(admin, owner);
		if (!requester || !owner || !to) return 'skipped';

		const baseUrl = deps.baseUrl ?? appBaseUrl();
		if (request.kind === 'upgrade') {
			const items = (Array.isArray(request.requested_items) ? request.requested_items : [])
				.map((item) =>
					item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
				)
				.filter((item) => typeof item.project_id === 'string');
			const { data: projectRows, error: projectError } = await (admin as any)
				.from('onto_projects')
				.select('id, name')
				.in(
					'id',
					items.map((item) => String(item.project_id))
				);
			if (projectError) throw projectError;
			const names = new Map(
				((projectRows ?? []) as Array<{ id: string; name: string | null }>).map((row) => [
					row.id,
					row.name?.trim() || 'your project'
				])
			);
			const parts = buildUpgradeRequestEmail({
				requester,
				projectNames: items.map(
					(item) => names.get(String(item.project_id)) ?? 'your project'
				),
				need: typeof items[0]?.need === 'string' ? items[0].need : null,
				agentLabel:
					request.via === 'agent' ? (request.via_agent_label ?? 'Their agent') : null,
				hasNote: Boolean(request.note?.trim()),
				reviewUrl: `${baseUrl}/profile?tab=people#requests`,
				expiresAt: request.expires_at
			});
			return await send(deps.mailer ?? new EmailService(admin as any), to, parts, {
				recipientUserId: owner.id,
				createdBy: requester.id,
				type: 'people_request_received',
				requestId
			});
		}
		if (request.kind === 'join_child' && request.project_id) {
			const { data: project, error: projectError } = await (admin as any)
				.from('onto_projects')
				.select('name, parent_project_id')
				.eq('id', request.project_id)
				.maybeSingle();
			if (projectError) throw projectError;
			let parentName: string | null = null;
			if (typeof project?.parent_project_id === 'string') {
				const { data: parent } = await (admin as any)
					.from('onto_projects')
					.select('name')
					.eq('id', project.parent_project_id)
					.maybeSingle();
				parentName = parent?.name?.trim() || null;
			}
			const parts = buildJoinChildRequestEmail({
				requester,
				projectName: project?.name?.trim() || 'your project',
				parentName,
				// Set from their standing in the parent when they asked.
				roleInParent: request.role_requested,
				hasNote: Boolean(request.note?.trim()),
				reviewUrl: `${baseUrl}/profile?tab=people#requests`,
				expiresAt: request.expires_at
			});
			return await send(deps.mailer ?? new EmailService(admin as any), to, parts, {
				recipientUserId: owner.id,
				createdBy: requester.id,
				type: 'people_request_received',
				requestId
			});
		}
		let rejoinProjectName: string | null = null;
		if (request.kind === 'rejoin' && request.project_id) {
			const { data: project, error: projectError } = await (admin as any)
				.from('onto_projects')
				.select('name')
				.eq('id', request.project_id)
				.maybeSingle();
			if (projectError) throw projectError;
			rejoinProjectName = project?.name?.trim() || 'your project';
		}
		const parts = rejoinProjectName
			? buildRejoinRequestEmail({
					requester,
					projectName: rejoinProjectName,
					roleRequested: request.role_requested,
					reviewUrl: `${baseUrl}/profile?tab=people#requests`,
					expiresAt: request.expires_at
				})
			: buildRequestReceivedEmail({
					requester,
					roleRequested: request.role_requested,
					viaAgent: request.via === 'agent',
					hasNote: Boolean(request.note?.trim()),
					reviewUrl: `${baseUrl}/profile?tab=people#requests`,
					expiresAt: request.expires_at
				});
		return await send(deps.mailer ?? new EmailService(admin as any), to, parts, {
			recipientUserId: owner.id,
			createdBy: requester.id,
			type: 'people_request_received',
			requestId
		});
	} catch (error) {
		console.error('[People Email] request received email failed', redact(error));
		return 'failed';
	}
}

type SharedProject = {
	id: string;
	name: string;
	role: string;
	agent_access: string;
	status?: string;
};

/** The owner said yes to an upgrade: what changed, and that the agent can carry on. */
export function buildUpgradeApprovedEmail(input: {
	owner: Pick<PersonRow, 'name' | 'username'>;
	projects: Array<SharedProject & { need?: string | null }>;
	baseUrl: string;
}): EmailParts {
	const owner = displayName(input.owner);
	const single = input.projects.length === 1 ? input.projects[0] : null;
	const what = single ? single.name : `${input.projects.length} projects`;
	const need = input.projects[0]?.need ?? null;
	const subject = !single
		? `${owner} updated your access to ${what}`
		: need === 'edit'
			? `${owner} made you an editor of ${what}`
			: need === 'agents_write'
				? `${owner} let your agents make changes in ${what}`
				: `${owner} let your agents see ${what}`;
	const lines = [
		...(single
			? [
					need === 'agents_read'
						? 'Your connected agents can open it now.'
						: 'Your connected agents can now add tasks and documents there, and change the ones you created or are assigned to.'
				]
			: input.projects.map(
					(project) =>
						`${project.name}: You’re ${roleWithArticle(project.role)}. ${inviteeAgentSentence(project.agent_access)}`
				)),
		'If your agent was waiting on this, tell it to pick up where it left off.'
	];
	const url = single
		? `${input.baseUrl}/projects/${single.id}`
		: `${input.baseUrl}/profile?tab=people#requests`;
	const label = single ? `Open ${single.name}` : 'Choose a project';
	const html = render(subject, [
		heading(subject),
		...lines.map((line, index) =>
			paragraph(line, index === lines.length - 1 ? { muted: true, size: 14 } : {})
		),
		button(label, url),
		fallbackLink(url)
	]);
	const text = [`${subject}.`, ...lines, `${label}: ${url}`].join('\n\n');
	return { subject, html, text };
}

export function buildRequestApprovedEmail(input: {
	owner: Pick<PersonRow, 'name' | 'username'>;
	projects: SharedProject[];
	baseUrl: string;
}): EmailParts {
	const owner = displayName(input.owner);
	const single = input.projects.length === 1 ? input.projects[0] : null;
	const what = single ? single.name : `${input.projects.length} projects`;
	const subject = `${owner} shared ${what} with you`;
	const url = single
		? `${input.baseUrl}/projects/${single.id}${single.status === 'already_member' ? '' : '?joined=1'}`
		: `${input.baseUrl}/profile?tab=people#requests`;
	const label = single ? `Open ${single.name}` : 'Choose a project';

	const lines = single
		? [
				`You’re ${roleWithArticle(single.role)}. ${inviteeRoleSentence(single.role)}`,
				inviteeAgentSentence(single.agent_access)
			]
		: [
				...input.projects.map(
					(project) =>
						`${project.name}: You’re ${roleWithArticle(project.role)}. ${inviteeRoleSentence(project.role)} ${inviteeAgentSentence(project.agent_access)}`
				)
			];

	const html = render(subject, [
		heading(subject),
		...lines.map((line, index) =>
			paragraph(line, index === lines.length - 1 ? { muted: true, size: 14 } : {})
		),
		button(label, url),
		fallbackLink(url)
	]);
	const text = [`${subject}.`, ...lines, `${label}: ${url}`].join('\n\n');
	return { subject, html, text };
}

/**
 * Emails the requester what the owner shared. Call after decide_people_request
 * approves; never throws.
 */
export async function sendPeopleRequestApprovedEmail(
	requestId: string,
	deps: PeopleEmailDeps = {}
): Promise<PeopleEmailOutcome> {
	try {
		const admin = deps.admin ?? createAdminSupabaseClient();
		const request = await loadRequest(admin, requestId);
		if (!request || request.status !== 'approved' || !Array.isArray(request.decision)) {
			return 'skipped';
		}

		const grants = (request.decision as Array<Record<string, unknown>>)
			// History also retains projects satisfied through another entrance. The
			// approval email describes only this owner's newly approved items.
			.filter(
				(grant) =>
					typeof grant?.project_id === 'string' && grant.status !== 'joined_elsewhere'
			)
			.map((grant) => ({
				project_id: String(grant.project_id),
				role: grant.role === 'editor' ? 'editor' : 'viewer',
				agent_access:
					grant.agent_access === 'off' || grant.agent_access === 'write'
						? String(grant.agent_access)
						: 'read',
				need: typeof grant.need === 'string' ? grant.need : null,
				status: typeof grant.status === 'string' ? grant.status : undefined
			}));
		if (grants.length === 0) return 'skipped';

		const { data: projectRows, error: projectError } = await (admin as any)
			.from('onto_projects')
			.select('id, name')
			.in(
				'id',
				grants.map((grant) => grant.project_id)
			)
			.is('deleted_at', null)
			.is('archived_at', null);
		if (projectError) throw projectError;
		const names = new Map(
			((projectRows ?? []) as Array<{ id: string; name: string | null }>).map((row) => [
				row.id,
				row.name?.trim() || 'Untitled project'
			])
		);
		const projects: SharedProject[] = grants
			.filter((grant) => names.has(grant.project_id))
			.map((grant) => ({
				id: grant.project_id,
				name: names.get(grant.project_id) ?? 'Untitled project',
				role: grant.role,
				agent_access: grant.agent_access,
				need: grant.need,
				status: grant.status
			}));
		if (projects.length === 0) return 'skipped';

		const people = await loadPeople(admin, [request.from_user_id, request.to_user_id]);
		const requester = people.get(request.from_user_id);
		const owner = people.get(request.to_user_id);
		const to = await emailableAddress(admin, requester);
		if (!requester || !owner || !to) return 'skipped';

		const parts =
			request.kind === 'upgrade'
				? buildUpgradeApprovedEmail({
						owner,
						projects,
						baseUrl: deps.baseUrl ?? appBaseUrl()
					})
				: buildRequestApprovedEmail({
						owner,
						projects,
						baseUrl: deps.baseUrl ?? appBaseUrl()
					});
		return await send(deps.mailer ?? new EmailService(admin as any), to, parts, {
			recipientUserId: requester.id,
			createdBy: owner.id,
			type: 'people_request_approved',
			requestId
		});
	} catch (error) {
		console.error('[People Email] request approved email failed', redact(error));
		return 'failed';
	}
}
