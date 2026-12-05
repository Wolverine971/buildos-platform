// apps/worker/src/workers/agentic-chat/mutations/delegate-task-adapter.ts
import {
	type Database,
	type Json,
	type JsonObject,
	validateAgentRunMetadata
} from '@buildos/shared-types';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AgenticChatMutatingToolPortV1 } from './mutation-executor';
import {
	type MutationInput,
	assertMutationAdapterBoundary,
	assertMutationReceiptSize,
	canonicalMutationReceipt,
	canonicalUuid,
	isRecord,
	knownFailure,
	requestProjectId,
	requiredUuid,
	uncertainFailure
} from './adapter-boundary';
import { AGENTIC_CHAT_REVIEWED_MUTATION_SPECS_V1 } from './tool-catalog';
import {
	type DelegateSchedule,
	describeDelegateSchedule,
	formatLocal,
	parseDelegateSchedule,
	describeRunsIn
} from './delegate-schedule';
import { WorkerAgenticChatToolAccessAdapter } from '../tools/worker-access-adapter';

const TOOL_NAME = 'delegate_task';
const MUTATION_SPEC = AGENTIC_CHAT_REVIEWED_MUTATION_SPECS_V1[TOOL_NAME];
const REVIEWED_ARGUMENT_NAMES = new Set(MUTATION_SPEC.reviewedArgumentNames);
const DEFAULT_MAX_TOOL_CALLS = 30;
const MAX_TOOL_CALLS = 40;
const DEFAULT_MAX_COST_USD = 0.5;
const MAX_COST_USD = 1;

/** Scheduled jobs one person can have switched on at once (chat or editor). */
export const MAX_ENABLED_SCHEDULED_JOBS = 25;

/** The saved-agent row a scheduled hand-off writes. */
export interface ScheduledJobInsert {
	id: string;
	user_id: string;
	label: string;
	goal: string;
	instructions: string | null;
	expected_output: string | null;
	context_type: 'project';
	project_id: string;
	scope_mode: 'read_write';
	allowed_ops: null;
	review_required: boolean;
	budgets: { max_tool_calls: number; max_cost_usd: number };
	schedule_enabled: true;
	schedule_frequency: DelegateSchedule['frequency'];
	schedule_time_of_day: string;
	schedule_day_of_week: number | null;
	schedule_timezone: string;
	next_run_at: string;
	source_session_id: string | null;
}

export interface ScheduledJobStore {
	userTimezone(userId: string): Promise<string>;
	enabledScheduleCount(userId: string): Promise<number>;
	/** Inserts the job; returns false when a row with this id already exists (a retry). */
	insert(row: ScheduledJobInsert): Promise<boolean>;
}

function isValidTimezone(timezone: string): boolean {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
		return true;
	} catch {
		return false;
	}
}

function supabaseScheduledJobStore(client: SupabaseClient<Database>): ScheduledJobStore {
	return {
		async userTimezone(userId) {
			const { data } = await client
				.from('users')
				.select('timezone')
				.eq('id', userId)
				.maybeSingle();
			const timezone = typeof data?.timezone === 'string' ? data.timezone.trim() : '';
			return timezone && isValidTimezone(timezone) ? timezone : 'UTC';
		},
		async enabledScheduleCount(userId) {
			const { count, error } = await client
				.from('agent_operatives')
				.select('id', { count: 'exact', head: true })
				.eq('user_id', userId)
				.eq('schedule_enabled', true);
			if (error) throw new Error(error.message);
			return count ?? 0;
		},
		async insert(row) {
			const { error } = await client.from('agent_operatives').insert(row as never);
			if (!error) return true;
			if (error.code === '23505') return false;
			throw Object.assign(new Error(error.message), { code: error.code });
		}
	};
}

type AtomicDispatch = (args: {
	p_run: Json;
	p_job_metadata: Json;
	p_priority: number;
}) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;

type ScheduledJobBrief = {
	projectId: string;
	label: string;
	goal: string;
	instructions: string | null;
	expectedOutput: string | null;
	budgets: { max_tool_calls: number; max_cost_usd: number };
	/** True: changes wait for the person's approval. False: they apply as the run goes. */
	review: boolean;
};

/**
 * Narrow worker bridge for background project work.
 *
 * It can dispatch only a focused-project, read-write Agent Run. By default the run
 * has review_required=true, so it stages ProposedChanges and ends at proposal_ready;
 * with review: false (the person said to go ahead without asking them) the run
 * applies its changes as it goes. This adapter itself never applies ontology
 * mutations. Atomic DB admission keeps the run row and queue job in one transaction.
 */
export class AgenticChatDelegateTaskMutationAdapter implements AgenticChatMutatingToolPortV1 {
	private readonly dispatch: AtomicDispatch;
	private readonly assertProjectWriteAccess: (userId: string, projectId: string) => Promise<void>;
	private readonly scheduledJobs: ScheduledJobStore;
	private readonly now: () => Date;

	constructor(
		private readonly client: SupabaseClient<Database>,
		options: {
			dispatch?: AtomicDispatch;
			assertProjectWriteAccess?: (userId: string, projectId: string) => Promise<void>;
			scheduledJobs?: ScheduledJobStore;
			now?: () => Date;
		} = {}
	) {
		this.scheduledJobs = options.scheduledJobs ?? supabaseScheduledJobStore(client);
		this.now = options.now ?? (() => new Date());
		this.dispatch =
			options.dispatch ??
			(async (args) => {
				const { data, error } = await this.client.rpc('create_agent_run_with_job', args);
				return { data, error };
			});
		this.assertProjectWriteAccess =
			options.assertProjectWriteAccess ??
			((userId, projectId) =>
				new WorkerAgenticChatToolAccessAdapter({
					client: this.client,
					userId
				}).assertProjectAccess(projectId, 'write'));
	}

	async execute(input: MutationInput): Promise<JsonObject> {
		assertMutationAdapterBoundary(input, {
			toolName: TOOL_NAME,
			operationName: MUTATION_SPEC.operationName,
			downstreamIdempotencySupported: MUTATION_SPEC.downstreamIdempotencySupported,
			reviewedArgumentNames: REVIEWED_ARGUMENT_NAMES
		});

		const contextProjectId = requestProjectId(input);
		const projectId = requiredUuid(input.arguments.project_id, 'project_id');
		if (contextProjectId === null || contextProjectId !== projectId) {
			throw knownFailure(
				'mutation_project_scope_mismatch',
				'delegate_task must target the exact focused project'
			);
		}

		const goal = requiredText(input.arguments.goal, 'goal', 4_000);
		const label = optionalText(input.arguments.label, 'label', 80) ?? goal.slice(0, 80);
		const instructions = optionalText(input.arguments.instructions, 'instructions', 20_000);
		const expectedOutput = optionalText(
			input.arguments.expected_output,
			'expected_output',
			4_000
		);
		const maxToolCalls = boundedInteger(
			input.arguments.max_tool_calls,
			'max_tool_calls',
			DEFAULT_MAX_TOOL_CALLS,
			MAX_TOOL_CALLS
		);
		const maxCostUsd = boundedCost(input.arguments.max_cost_usd);
		const budgets = {
			max_tool_calls: maxToolCalls,
			max_cost_usd: maxCostUsd
		};
		const review = reviewChoice(input.arguments.review);

		try {
			await this.assertProjectWriteAccess(input.executionInput.claim.userId, projectId);
		} catch (error) {
			throw knownFailure(
				'delegate_task_access_denied',
				error instanceof Error ? error.message : 'Project write access is required'
			);
		}

		if (input.arguments.schedule !== undefined && input.arguments.schedule !== null) {
			return this.saveScheduledJob(input, {
				projectId,
				label,
				goal,
				instructions,
				expectedOutput,
				budgets,
				review
			});
		}

		const metadata = {
			run_id: input.effectId,
			trigger: 'chat' as const,
			context_type: 'project' as const,
			project_id: projectId,
			parent_run_id: null,
			depth: 0,
			scope_mode: 'read_write' as const,
			effort: 'standard' as const,
			run_template: 'agent' as const,
			allowed_ops: null,
			review_required: review,
			budgets
		};
		try {
			validateAgentRunMetadata(metadata);
		} catch (error) {
			throw knownFailure(
				'delegate_task_metadata_invalid',
				error instanceof Error ? error.message : 'Invalid Agent Run metadata'
			);
		}

		let dispatchResult: Awaited<ReturnType<AtomicDispatch>>;
		try {
			dispatchResult = await this.dispatch({
				p_run: {
					user_id: input.executionInput.claim.userId,
					trigger: 'chat',
					label,
					goal,
					instructions,
					expected_output: expectedOutput,
					context_type: 'project',
					project_id: projectId,
					scope_mode: 'read_write',
					effort: 'standard',
					run_template: 'agent',
					allowed_ops: null,
					review_required: review,
					budgets,
					parent_run_id: null,
					parent_session_id: input.executionInput.claim.sessionId,
					parent_message_id: null,
					depth: 0,
					source_suggestion_id: null,
					source_decision: null,
					// A chat hand-off that starts now belongs to no saved job.
					operative_id: null
				} as Json,
				p_job_metadata: {
					...metadata,
					// The atomic RPC replaces run_id with the real row id. A stable
					// correlation id still ties this control-plane effect to the chat effect.
					correlationId: input.effectId
				} as Json,
				p_priority: 7
			});
		} catch (error) {
			throw uncertainFailure(
				'delegate_task_dispatch_uncertain',
				error instanceof Error ? error.message : 'Agent Run dispatch outcome is unknown'
			);
		}

		if (dispatchResult.error) throw classifyDispatchError(dispatchResult.error);

		const { runId, jobId } = requireDispatchReceipt(
			dispatchResult.data,
			input.executionInput.claim.userId,
			projectId,
			review
		);
		const receipt = canonicalMutationReceipt(
			{
				ok: true,
				run_ids: [runId],
				queue_job_id: jobId,
				label,
				status: 'queued',
				context_type: 'project',
				project_id: projectId,
				scope_mode: 'read_write',
				effort: 'standard',
				run_template: 'agent',
				max_cost_usd: maxCostUsd,
				review,
				requires_user_action: false,
				message: review
					? `Dispatched background proposal agent "${label}". It can only stage changes; ` +
						'nothing will be applied until the user approves the resulting change set.'
					: `Dispatched background agent "${label}". It applies its changes to the project ` +
						'as it works, without asking first, and reports back here when done.'
			},
			TOOL_NAME
		);
		assertMutationReceiptSize(receipt, TOOL_NAME);
		return receipt;
	}

	/**
	 * A hand-off with a schedule: save it as a job the worker timer starts at each run
	 * time, instead of starting it now. Same narrow shape as the immediate path
	 * (project-scoped, read-write, review as the person chose), plus the chat
	 * it came from so each run reports back there. The job id is the effect id, so even
	 * if this effect were ever retried it could not save a second job (the executor
	 * makes one attempt today: delegate_task has no downstream idempotency).
	 */
	private async saveScheduledJob(
		input: MutationInput,
		brief: ScheduledJobBrief
	): Promise<JsonObject> {
		const userId = input.executionInput.claim.userId;
		let timezone: string;
		try {
			timezone = await this.scheduledJobs.userTimezone(userId);
		} catch {
			timezone = 'UTC';
		}
		const now = this.now();
		const schedule = parseDelegateSchedule(input.arguments.schedule, timezone, now);
		if (!schedule)
			throw knownFailure('mutation_arguments_not_admitted', 'schedule is required');

		let enabled: number;
		try {
			enabled = await this.scheduledJobs.enabledScheduleCount(userId);
		} catch (error) {
			throw knownFailure(
				'delegate_task_schedule_failed',
				error instanceof Error ? error.message : 'Could not check scheduled jobs'
			);
		}
		if (enabled >= MAX_ENABLED_SCHEDULED_JOBS) {
			throw knownFailure(
				'delegate_task_schedule_limit',
				`The user already has ${enabled} scheduled jobs switched on (the limit is ${MAX_ENABLED_SCHEDULED_JOBS}). Tell them to turn one off in Inbox, Automations before adding another.`
			);
		}

		const row: ScheduledJobInsert = {
			id: input.effectId,
			user_id: userId,
			label: brief.label,
			goal: brief.goal,
			instructions: brief.instructions,
			expected_output: brief.expectedOutput,
			context_type: 'project',
			project_id: brief.projectId,
			scope_mode: 'read_write',
			allowed_ops: null,
			review_required: brief.review,
			budgets: brief.budgets,
			schedule_enabled: true,
			schedule_frequency: schedule.frequency,
			schedule_time_of_day: schedule.timeOfDay,
			schedule_day_of_week: schedule.dayOfWeek,
			schedule_timezone: schedule.timezone,
			next_run_at: schedule.nextRunAt.toISOString(),
			source_session_id: canonicalUuid(input.executionInput.claim.sessionId)
				? input.executionInput.claim.sessionId
				: null
		};
		try {
			await this.scheduledJobs.insert(row);
		} catch (error) {
			throw uncertainFailure(
				'delegate_task_schedule_uncertain',
				error instanceof Error
					? error.message
					: 'Saving the scheduled job had an unknown outcome'
			);
		}

		const when = describeDelegateSchedule(schedule);
		const firstRun = formatLocal(schedule.nextRunAt, schedule.timezone);
		const runsIn = describeRunsIn(schedule.nextRunAt, now);
		const receipt = canonicalMutationReceipt(
			{
				ok: true,
				scheduled: true,
				scheduled_job_id: row.id,
				run_ids: [],
				label: brief.label,
				status: 'scheduled',
				frequency: schedule.frequency,
				when,
				next_run_at: row.next_run_at,
				next_run_local: firstRun,
				runs_in: runsIn,
				timezone: schedule.timezone,
				context_type: 'project',
				project_id: brief.projectId,
				scope_mode: 'read_write',
				max_cost_usd: brief.budgets.max_cost_usd,
				review: brief.review,
				requires_user_action: false,
				message:
					`Saved scheduled job "${brief.label}", ${when} (${schedule.timezone}). ` +
					`${schedule.frequency === 'once' ? 'It runs' : 'First run'} ${firstRun}, ${runsIn} from now. ` +
					(brief.review
						? 'Each run stages its changes for the user to approve and reports back in this chat. '
						: 'Each run applies its changes without asking first and reports back in this chat. ') +
					'The user can change or stop it in Inbox, Automations.'
			},
			TOOL_NAME
		);
		assertMutationReceiptSize(receipt, TOOL_NAME);
		return receipt;
	}
}

/**
 * Postgres SQLSTATE class 42 (syntax error or access-rule violation) and the
 * PostgREST schema-cache codes mean the deployed `create_agent_run_with_job`
 * does not match this worker: a missing function, an undefined column, or a
 * text-into-enum insert such as the 2026-08-30 `agent_run_trigger` cast
 * defect (42804). Nothing about the model's arguments caused it, so the
 * failure must tell the model not to retry with different arguments; the
 * production turn that surfaced the cast defect retried six times in under a
 * minute because the raw database message looked like a bad-argument error.
 */
const BACKEND_CONTRACT_SQLSTATE_CLASS = '42';
const BACKEND_CONTRACT_POSTGREST_CODES = new Set(['PGRST202', 'PGRST203', 'PGRST204']);

export function classifyDispatchError(error: {
	code?: string;
	message?: string;
}): ReturnType<typeof knownFailure> {
	const message = error.message ?? 'Agent Run dispatch failed';
	const code = typeof error.code === 'string' ? error.code.trim().toUpperCase() : '';
	if (message.includes('agent_run_limit_exceeded') || message.includes('slots')) {
		return knownFailure('delegate_task_capacity_exhausted', message);
	}
	if (
		code.startsWith(BACKEND_CONTRACT_SQLSTATE_CLASS) ||
		BACKEND_CONTRACT_POSTGREST_CODES.has(code)
	) {
		return knownFailure(
			'delegate_task_backend_contract_mismatch',
			`Background delegation is unavailable: the server-side Agent Run dispatch function ` +
				`does not match this worker (${code}: ${message}). The arguments were valid and ` +
				`retrying with different arguments will not help. Do not call delegate_task again ` +
				`this turn; tell the user background delegation is temporarily unavailable.`
		);
	}
	return knownFailure('delegate_task_dispatch_failed', message);
}

function requireDispatchReceipt(
	value: unknown,
	userId: string,
	projectId: string,
	review: boolean
): { runId: string; jobId: string } {
	if (!isRecord(value) || !isRecord(value.run)) {
		throw uncertainFailure(
			'delegate_task_receipt_invalid',
			'delegate_task returned no Agent Run receipt'
		);
	}
	const run = value.run;
	if (
		!canonicalUuid(run.id) ||
		run.user_id !== userId ||
		run.project_id !== projectId ||
		run.context_type !== 'project' ||
		run.scope_mode !== 'read_write' ||
		run.review_required !== review ||
		run.status !== 'queued'
	) {
		throw uncertainFailure(
			'delegate_task_receipt_invalid',
			'delegate_task returned a mismatched Agent Run receipt'
		);
	}
	if (!canonicalUuid(value.job_id)) {
		throw uncertainFailure(
			'delegate_task_receipt_invalid',
			'delegate_task returned no queue-job receipt'
		);
	}
	return { runId: run.id, jobId: value.job_id };
}

/** Changes wait for approval unless the call says review: false. */
function reviewChoice(value: unknown): boolean {
	if (value === undefined || value === null) return true;
	if (typeof value !== 'boolean') {
		throw knownFailure('mutation_arguments_not_admitted', 'review must be true or false');
	}
	return value;
}

function requiredText(value: unknown, label: string, maxLength: number): string {
	const text = optionalText(value, label, maxLength);
	if (!text) throw knownFailure('mutation_arguments_not_admitted', `${label} is required`);
	return text;
}

function optionalText(value: unknown, label: string, maxLength: number): string | null {
	if (value === undefined || value === null || value === '') return null;
	if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
		throw knownFailure(
			'mutation_arguments_not_admitted',
			`${label} must be non-empty text of at most ${maxLength} characters`
		);
	}
	return value.trim();
}

function boundedInteger(value: unknown, label: string, fallback: number, maximum: number): number {
	if (value === undefined || value === null) return fallback;
	if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > maximum) {
		throw knownFailure(
			'mutation_arguments_not_admitted',
			`${label} must be an integer from 1 to ${maximum}`
		);
	}
	return Number(value);
}

function boundedCost(value: unknown): number {
	if (value === undefined || value === null) return DEFAULT_MAX_COST_USD;
	if (
		typeof value !== 'number' ||
		!Number.isFinite(value) ||
		value <= 0 ||
		value > MAX_COST_USD
	) {
		throw knownFailure(
			'mutation_arguments_not_admitted',
			`max_cost_usd must be greater than 0 and no more than $${MAX_COST_USD}`
		);
	}
	return value;
}
