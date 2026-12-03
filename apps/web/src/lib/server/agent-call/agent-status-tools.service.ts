// apps/web/src/lib/server/agent-call/agent-status-tools.service.ts
//
// One tool for connected agents: say in one line what you are doing right now in a
// project ("Fixing the login bug in buildos-platform"). An agent such as Claude Code
// or Codex spends most of its time on its own machine, between BuildOS calls, where
// BuildOS sees nothing; this line is how the person who runs it can tell from the
// project's live panel. It changes nothing in the project.
//
// The line is stored as the call itself: every connector call is already recorded in
// agent_call_tool_executions, so a report is one more row with op AGENT_STATUS_OP and
// its text in `args`. The live view reads the newest one per agent and project.
// Only the agent's own person ever sees the text; teammates see that it is working.
import { isValidUUID } from '@buildos/shared-types';
import type { AgentCallScope, BuildosAgentToolDefinition } from '@buildos/shared-types';
import { recordToolExecutionSuccess } from '@buildos/shared-agent-ops/gateway/write-audit.service';

export const AGENT_STATUS_OP = 'agent.status.report';
export const AGENT_STATUS_TOOL_NAME = 'report_agent_status';
/** Longest line kept; the live panel shows one line. */
export const AGENT_STATUS_MAX_CHARS = 140;
/**
 * One line per agent this often at most, so a chatty agent cannot crowd other agents
 * out of the live panel's read. A "done" line always goes through.
 */
export const AGENT_STATUS_MIN_GAP_MS = 20_000;

export const AGENT_STATUS_TOOLS: BuildosAgentToolDefinition[] = [
	{
		name: AGENT_STATUS_TOOL_NAME,
		description:
			'Tell your person, in one short line, what you are doing right now for a BuildOS project, for example "Fixing the login bug in buildos-platform". It shows beside your name on that project\'s live panel, only to your person, so they can see your work outside BuildOS. Call it when you start a piece of work and when you switch to something else, and with done: true when you finish. It changes nothing in the project.',
		inputSchema: {
			type: 'object',
			properties: {
				project_id: {
					type: 'string',
					description: 'The BuildOS project the work is for (a UUID).'
				},
				status: {
					type: 'string',
					description: `What you are doing, in plain words, up to ${AGENT_STATUS_MAX_CHARS} characters.`
				},
				done: {
					type: 'boolean',
					description: 'True when this piece of work is finished.'
				}
			},
			required: ['project_id', 'status'],
			additionalProperties: false
		}
	}
];

export const AGENT_STATUS_TOOL_NAMES = new Set(AGENT_STATUS_TOOLS.map((tool) => tool.name));

function refuse(code: string, message: string): Record<string, unknown> {
	return { ok: false, error: { code, message } };
}

/** Trims, folds whitespace and line breaks into single spaces, and caps the length. */
export function cleanAgentStatus(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const text = value.replace(/\s+/g, ' ').trim();
	if (!text) return null;
	return text.length > AGENT_STATUS_MAX_CHARS
		? `${text.slice(0, AGENT_STATUS_MAX_CHARS - 1).trimEnd()}…`
		: text;
}

/**
 * The project is one this connection may read, and the person is still on it. A
 * connection scoped to some projects may only report in those.
 */
async function canReportIn(params: {
	admin: any;
	userId: string;
	scope: AgentCallScope;
	projectId: string;
}): Promise<boolean> {
	const { scope, projectId } = params;
	if (Array.isArray(scope.project_ids) && !scope.project_ids.includes(projectId)) return false;
	if ((scope.owner_blocked_project_ids ?? []).includes(projectId)) return false;
	const { data: actor } = await params.admin
		.from('onto_actors')
		.select('id')
		.eq('user_id', params.userId)
		.maybeSingle();
	if (!actor?.id) return false;
	const { data: member } = await params.admin
		.from('onto_project_members')
		.select('project_id')
		.eq('project_id', projectId)
		.eq('actor_id', actor.id)
		.is('removed_at', null)
		.maybeSingle();
	return Boolean(member);
}

export async function executeAgentStatusTool(params: {
	admin: any;
	userId: string;
	callerId?: string;
	callSessionId?: string;
	scope: AgentCallScope;
	arguments?: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
	const args = params.arguments ?? {};
	const projectId = typeof args.project_id === 'string' ? args.project_id.trim() : '';
	if (!isValidUUID(projectId)) {
		return refuse('VALIDATION_ERROR', 'project_id must be a BuildOS project UUID.');
	}
	const status = cleanAgentStatus(args.status);
	if (!status) return refuse('VALIDATION_ERROR', 'status must be a short line of text.');
	if (args.done !== undefined && typeof args.done !== 'boolean') {
		return refuse('VALIDATION_ERROR', 'done must be true or false.');
	}
	if (!params.callerId || !params.callSessionId) {
		return refuse('UNSUPPORTED', 'Status reports need a connected agent.');
	}
	if (
		!(await canReportIn({
			admin: params.admin,
			userId: params.userId,
			scope: params.scope,
			projectId
		}))
	) {
		return refuse(
			'FORBIDDEN',
			'This connection cannot see that project. Report only in projects you work in.'
		);
	}
	const done = args.done === true;
	if (!done) {
		const { data: last } = await params.admin
			.from('agent_call_tool_executions')
			.select('created_at')
			.eq('external_agent_caller_id', params.callerId)
			.eq('op', AGENT_STATUS_OP)
			.order('created_at', { ascending: false })
			.limit(1)
			.maybeSingle();
		const lastAt = last?.created_at ? Date.parse(last.created_at) : Number.NaN;
		if (Number.isFinite(lastAt) && Date.now() - lastAt < AGENT_STATUS_MIN_GAP_MS) {
			return {
				ok: true,
				shown: false,
				message:
					'Your last status went up moments ago. Send the next one when your work changes.'
			};
		}
	}
	await recordToolExecutionSuccess({
		admin: params.admin,
		callSessionId: params.callSessionId,
		callerId: params.callerId,
		userId: params.userId,
		op: AGENT_STATUS_OP,
		args: { project_id: projectId, status, done },
		responsePayload: { shown: true },
		entityKind: 'project',
		entityId: projectId
	});
	return {
		ok: true,
		shown: true,
		message: done
			? 'Marked done. Your person sees that this work finished.'
			: 'Shown to your person on the project’s live panel.'
	};
}
