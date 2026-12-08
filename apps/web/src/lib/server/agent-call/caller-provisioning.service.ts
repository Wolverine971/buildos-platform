// apps/web/src/lib/server/agent-call/caller-provisioning.service.ts
import { randomBytes } from 'crypto';
import { isValidUUID } from '@buildos/shared-types';
import type {
	AgentCallSessionRecord,
	AgentOAuthClientRecord,
	BuildosAgentAllowedOp,
	BuildosAgentCallerListResponse,
	BuildosAgentCallerProvisionRequest,
	BuildosAgentCallerProvisionResponse,
	BuildosAgentCallerRevokeResponse,
	BuildosAgentCallerSummary,
	BuildosAgentCallerUsageDetailResponse,
	BuildosAgentCallerUsageSummary,
	BuildosAgentOperationBreakdown,
	BuildosAgentProjectBreakdown,
	BuildosAgentSecurityEventSummary,
	BuildosAgentUsageRangeKey,
	BuildosAgentUsageSession,
	BuildosAgentUsageTimeBucket,
	BuildosAgentUsageTotals,
	BuildosAgentUsageAction,
	BuildosAgentUsageEvent,
	BuildosAgentUsagePeriod,
	BuildosAgentUsageTrend,
	BuildosAgentProjectScopeMode,
	ExternalAgentCallerRecord
} from '@buildos/shared-types';
import { BUILDOS_AGENT_READ_OPS, OPENCLAW_DEFAULT_WRITE_OPS } from '@buildos/shared-types';
import {
	ensureActorId,
	fetchProjectSummaries
} from '$lib/services/ontology/ontology-projects.service';
import {
	loadMemberAgentAccess,
	loadProjectOwnerName
} from '@buildos/shared-agent-ops/gateway/access-wall';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import {
	buildCallerPolicy,
	defaultAllowedOpsForMode,
	extractAllowedOpsFromPolicy,
	extractProjectScopeModeFromPolicy,
	extractScopeModeFromPolicy,
	isWriteOp,
	normalizeAllowedOps,
	normalizeProjectScopeMode,
	normalizeScopeMode
} from './agent-call-policy';
import { AgentCallBootstrapLinkService } from './bootstrap-link.service';
import { ensureUserBuildosAgent } from './callee-resolution';
import { hashAgentCallerToken } from './caller-auth';
import { hasVerifiedOAuthClientName } from './oauth-connector.service';
import { logSecurityEvent, type SecurityEventLogOptions } from '$lib/server/security-event-logger';
import {
	replaceExplicitProjectPermissions,
	resolveEffectiveAgentProjectScope
} from './project-access.service';

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateStringField(value: unknown, fieldName: string, maxLength: number): string {
	if (typeof value !== 'string') {
		throw new CallerProvisioningError(`${fieldName} must be a string`, 400);
	}

	const normalized = value.trim();
	if (!normalized) {
		throw new CallerProvisioningError(`${fieldName} is required`, 400);
	}

	if (normalized.length > maxLength) {
		throw new CallerProvisioningError(
			`${fieldName} must be ${maxLength} characters or fewer`,
			400
		);
	}

	return normalized;
}

function normalizeProviderField(value: unknown): string {
	const normalized = validateStringField(value, 'provider', 64).toLowerCase();

	if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(normalized)) {
		throw new CallerProvisioningError(
			'provider must use lowercase letters, numbers, hyphens, or underscores',
			400
		);
	}

	return normalized;
}

function normalizeMetadata(value: unknown): Record<string, unknown> {
	if (value === undefined) {
		return {};
	}

	if (!isRecord(value)) {
		throw new CallerProvisioningError('metadata must be an object', 400);
	}

	return value;
}

function normalizeAllowedProjectIds(value: unknown): string[] | undefined {
	if (value === undefined) {
		return undefined;
	}

	if (!Array.isArray(value)) {
		throw new CallerProvisioningError('allowed_project_ids must be an array of UUIDs', 400);
	}

	const ids: string[] = [];
	const seen = new Set<string>();

	for (const item of value) {
		if (typeof item !== 'string' || !isValidUUID(item)) {
			throw new CallerProvisioningError('allowed_project_ids must contain valid UUIDs', 400);
		}

		if (seen.has(item)) {
			continue;
		}

		seen.add(item);
		ids.push(item);
	}

	return ids;
}

function normalizeRequestedProjectScopeMode(
	value: unknown,
	fallback: BuildosAgentProjectScopeMode
): BuildosAgentProjectScopeMode {
	if (value === undefined || value === null) return fallback;
	if (value !== 'all_unrestricted' && value !== 'selected') {
		throw new CallerProvisioningError(
			'project_scope_mode must be all_unrestricted or selected',
			400
		);
	}
	return value;
}

function parseProvisionRequest(body: unknown): BuildosAgentCallerProvisionRequest {
	if (!isRecord(body)) {
		throw new CallerProvisioningError('Request body must be an object', 400);
	}

	let scopeMode: BuildosAgentCallerProvisionRequest['scope_mode'];
	let allowedOps: BuildosAgentCallerProvisionRequest['allowed_ops'];

	try {
		scopeMode = normalizeScopeMode(body.scope_mode, 'scope_mode');
		allowedOps = normalizeAllowedOps(body.allowed_ops, 'allowed_ops', scopeMode);
	} catch (error) {
		throw new CallerProvisioningError(
			error instanceof Error ? error.message : 'Invalid caller permissions',
			400
		);
	}

	const allowedProjectIds = normalizeAllowedProjectIds(body.allowed_project_ids);
	const projectScopeMode = normalizeRequestedProjectScopeMode(
		body.project_scope_mode,
		allowedProjectIds === undefined ? 'all_unrestricted' : 'selected'
	);
	const callerKey = validateStringField(body.caller_key, 'caller_key', 255);
	const metadata = normalizeMetadata(body.metadata);
	if (callerKey.startsWith('oauth:') || metadata?.auth_scheme === 'oauth') {
		throw new CallerProvisioningError(
			'OAuth connections must be created or reconnected through sign-in.',
			400
		);
	}

	return {
		provider: normalizeProviderField(body.provider),
		caller_key: callerKey,
		scope_mode: scopeMode,
		allowed_ops: allowedOps,
		allowed_project_ids: allowedProjectIds,
		project_scope_mode: projectScopeMode,
		metadata
	};
}

function generateBearerToken(): { token: string; tokenPrefix: string } {
	const tokenBody = randomBytes(24).toString('base64url');
	const token = `boca_${tokenBody}`;
	return {
		token,
		tokenPrefix: token.slice(0, 12)
	};
}

function mapCallerSummary(
	record: ExternalAgentCallerRecord,
	visibleProjectIds?: Set<string>,
	usage?: BuildosAgentCallerUsageSummary
): BuildosAgentCallerSummary {
	const scopeMode = extractScopeModeFromPolicy(record.policy);
	const projectScopeMode = normalizeProjectScopeMode(
		record.project_scope_mode,
		extractProjectScopeModeFromPolicy(record.policy)
	);
	const allowedOps = extractAllowedOpsFromPolicy(record.policy, scopeMode);
	const storedAllowedProjectIds = Array.isArray(record.policy?.allowed_project_ids)
		? record.policy.allowed_project_ids.filter(
				(value): value is string => typeof value === 'string'
			)
		: undefined;
	const allowedProjectIds =
		storedAllowedProjectIds && visibleProjectIds
			? storedAllowedProjectIds.filter((projectId) => visibleProjectIds.has(projectId))
			: storedAllowedProjectIds;
	const unavailableProjectCount =
		storedAllowedProjectIds && visibleProjectIds
			? storedAllowedProjectIds.length - (allowedProjectIds?.length ?? 0)
			: 0;

	return {
		id: record.id,
		provider: record.provider,
		caller_key: record.caller_key,
		status: record.status,
		token_prefix: record.token_prefix,
		scope_mode: scopeMode,
		project_scope_mode: projectScopeMode,
		allowed_ops: allowedOps,
		allowed_project_ids: allowedProjectIds,
		...(unavailableProjectCount > 0
			? { unavailable_project_count: unavailableProjectCount }
			: {}),
		metadata: record.metadata ?? {},
		include_shared_projects:
			(record as { include_shared_projects?: unknown }).include_shared_projects === true,
		last_used_at: record.last_used_at,
		created_at: record.created_at,
		updated_at: record.updated_at,
		...(usage ? { usage } : {})
	};
}

type AgentCallToolExecutionUsageRow = {
	id: string;
	agent_call_session_id: string;
	external_agent_caller_id: string;
	user_id: string;
	op: string;
	status: 'pending' | 'succeeded' | 'failed';
	args: Record<string, unknown>;
	response_payload: Record<string, unknown> | null;
	error_payload: Record<string, unknown> | null;
	entity_kind: string | null;
	entity_id: string | null;
	started_at: string;
	completed_at: string | null;
	created_at: string;
	updated_at: string;
};

type UsageAccumulator = {
	callerId: string;
	lastActivityAt: string | null;
	lastWriteAt: string | null;
	totalSessionCount: number;
	totalToolCallCount: number;
	totalWriteCount: number;
	successfulToolCallCount: number;
	failedToolCallCount: number;
	successfulWriteCount: number;
	failedWriteCount: number;
	projectIds: Set<string>;
	recentActivity: BuildosAgentUsageEvent[];
	trends: Map<BuildosAgentUsagePeriod, BuildosAgentUsageTrend & { projectIds: Set<string> }>;
};

const USAGE_PERIODS: Array<{ period: BuildosAgentUsagePeriod; ms: number }> = [
	{ period: 'day', ms: 24 * 60 * 60 * 1000 },
	{ period: 'week', ms: 7 * 24 * 60 * 60 * 1000 },
	{ period: 'month', ms: 30 * 24 * 60 * 60 * 1000 }
];

function createUsageAccumulator(caller: ExternalAgentCallerRecord): UsageAccumulator {
	return {
		callerId: caller.id,
		lastActivityAt: caller.last_used_at,
		lastWriteAt: null,
		totalSessionCount: 0,
		totalToolCallCount: 0,
		totalWriteCount: 0,
		successfulToolCallCount: 0,
		failedToolCallCount: 0,
		successfulWriteCount: 0,
		failedWriteCount: 0,
		projectIds: new Set<string>(),
		recentActivity: [],
		trends: new Map(
			USAGE_PERIODS.map(({ period }) => [
				period,
				{
					period,
					session_count: 0,
					tool_call_count: 0,
					write_count: 0,
					successful_tool_call_count: 0,
					failed_tool_call_count: 0,
					successful_write_count: 0,
					failed_write_count: 0,
					project_count: 0,
					projectIds: new Set<string>()
				}
			])
		)
	};
}

function finalizeUsageAccumulator(accumulator: UsageAccumulator): BuildosAgentCallerUsageSummary {
	return {
		last_activity_at: accumulator.lastActivityAt,
		last_write_at: accumulator.lastWriteAt,
		total_session_count: accumulator.totalSessionCount,
		total_tool_call_count: accumulator.totalToolCallCount,
		total_write_count: accumulator.totalWriteCount,
		successful_tool_call_count: accumulator.successfulToolCallCount,
		failed_tool_call_count: accumulator.failedToolCallCount,
		successful_write_count: accumulator.successfulWriteCount,
		failed_write_count: accumulator.failedWriteCount,
		project_count: accumulator.projectIds.size,
		trends: USAGE_PERIODS.map(({ period }) => {
			const trend = accumulator.trends.get(period);
			return {
				period,
				session_count: trend?.session_count ?? 0,
				tool_call_count: trend?.tool_call_count ?? 0,
				write_count: trend?.write_count ?? 0,
				successful_tool_call_count: trend?.successful_tool_call_count ?? 0,
				failed_tool_call_count: trend?.failed_tool_call_count ?? 0,
				successful_write_count: trend?.successful_write_count ?? 0,
				failed_write_count: trend?.failed_write_count ?? 0,
				project_count: trend?.projectIds.size ?? 0
			};
		}),
		recent_activity: accumulator.recentActivity
			.sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at))
			.slice(0, 5)
	};
}

function touchTimestamp(
	current: string | null,
	candidate: string | null | undefined
): string | null {
	if (!candidate) return current;
	if (!current) return candidate;
	return Date.parse(candidate) > Date.parse(current) ? candidate : current;
}

function asRecord(value: unknown): Record<string, unknown> | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return null;
	}
	return value as Record<string, unknown>;
}

function asText(value: unknown): string | null {
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function truncateSummaryText(value: string, maxLength = 80): string {
	return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}...`;
}

function entityKindFromOp(op: string): string | null {
	const parts = op.split('.');
	if (parts[0] === 'onto' && parts[1]) return parts[1];
	if (parts[0] === 'cal' && parts[1] === 'event') return 'event';
	if (parts[0] === 'cal' && parts[1] === 'project') return 'calendar';
	return null;
}

function actionFromExecution(execution: AgentCallToolExecutionUsageRow): BuildosAgentUsageAction {
	if (execution.status !== 'succeeded') return 'attempted';
	if (execution.op.endsWith('.create')) return 'created';
	if (execution.op.endsWith('.update') || execution.op.endsWith('.set')) return 'updated';
	if (execution.op.endsWith('.delete')) return 'deleted';
	return 'used';
}

function actionVerbForAttempt(op: string): string {
	if (op.endsWith('.create')) return 'create';
	if (op.endsWith('.update') || op.endsWith('.set')) return 'update';
	if (op.endsWith('.delete')) return 'delete';
	return 'use';
}

function displayEntityKind(kind: string | null): string {
	if (!kind) return 'item';
	if (kind === 'calendar') return 'project calendar';
	return kind.replace(/_/g, ' ');
}

function extractExecutionResult(
	execution: AgentCallToolExecutionUsageRow
): Record<string, unknown> {
	const responsePayload = asRecord(execution.response_payload);
	const result = asRecord(responsePayload?.result);
	return result ?? {};
}

function extractEntityRecord(params: {
	execution: AgentCallToolExecutionUsageRow;
	entityKind: string | null;
	result: Record<string, unknown>;
}): Record<string, unknown> | null {
	const candidates = [
		params.entityKind,
		'task',
		'document',
		'project',
		'goal',
		'plan',
		'milestone',
		'risk',
		'event',
		'calendar'
	].filter((value): value is string => Boolean(value));

	for (const key of candidates) {
		const record = asRecord(params.result[key]);
		if (record) return record;
	}

	return null;
}

function extractErrorMessage(execution: AgentCallToolExecutionUsageRow): string | null {
	const errorPayload = asRecord(execution.error_payload);
	const responseError = asRecord(asRecord(execution.response_payload)?.error);
	return (
		asText(errorPayload?.message) ??
		asText(errorPayload?.error) ??
		asText(errorPayload?.code) ??
		asText(responseError?.message) ??
		null
	);
}

function extractProjectMeta(params: {
	args: Record<string, unknown>;
	result: Record<string, unknown>;
	entity: Record<string, unknown> | null;
	projectNameById: Map<string, string>;
}): { projectId: string | null; projectName: string | null } {
	const projectRecord = asRecord(params.result.project);
	const projectId =
		asText(params.entity?.project_id) ??
		asText(projectRecord?.id) ??
		asText(params.result.project_id) ??
		asText(params.args.project_id) ??
		asText(params.args.projectId) ??
		null;
	const projectName =
		asText(params.entity?.project_name) ??
		asText(projectRecord?.name) ??
		asText(params.result.project_name) ??
		(projectId ? (params.projectNameById.get(projectId) ?? null) : null);

	return { projectId, projectName };
}

function buildUsageEvent(
	execution: AgentCallToolExecutionUsageRow,
	projectNameById: Map<string, string>
): BuildosAgentUsageEvent {
	const result = extractExecutionResult(execution);
	const entityKind = execution.entity_kind ?? entityKindFromOp(execution.op);
	const entity = extractEntityRecord({ execution, entityKind, result });
	const entityTitle =
		asText(entity?.title) ??
		asText(entity?.name) ??
		asText(result.title) ??
		asText(execution.args?.title) ??
		asText(execution.args?.name) ??
		null;
	const entityId = execution.entity_id ?? asText(entity?.id);
	const { projectId, projectName } = extractProjectMeta({
		args: execution.args ?? {},
		result,
		entity,
		projectNameById
	});
	const action = actionFromExecution(execution);
	const kindLabel = displayEntityKind(entityKind);
	const titleSuffix = entityTitle ? ` "${truncateSummaryText(entityTitle, 72)}"` : '';
	const projectSuffix = projectName ? ` in ${projectName}` : '';
	const errorMessage = extractErrorMessage(execution);
	const summary =
		action === 'attempted'
			? `Tried to ${actionVerbForAttempt(execution.op)} ${kindLabel}${titleSuffix}${projectSuffix}${errorMessage ? `: ${errorMessage}` : ''}`
			: `${action.charAt(0).toUpperCase()}${action.slice(1)} ${kindLabel}${titleSuffix}${projectSuffix}`;

	return {
		id: execution.id,
		occurred_at: execution.completed_at ?? execution.created_at,
		op: execution.op,
		action,
		status: execution.status,
		summary,
		project_id: projectId,
		project_name: projectName,
		entity_kind: entityKind,
		entity_id: entityId,
		entity_title: entityTitle,
		error_message: errorMessage
	};
}

function addSessionToUsage(
	accumulator: UsageAccumulator,
	session: Pick<AgentCallSessionRecord, 'started_at' | 'updated_at'>
): void {
	const timestamp = session.started_at;
	const timestampMs = Date.parse(timestamp);
	const now = Date.now();
	accumulator.totalSessionCount += 1;
	accumulator.lastActivityAt = touchTimestamp(
		accumulator.lastActivityAt,
		session.updated_at ?? timestamp
	);

	for (const { period, ms } of USAGE_PERIODS) {
		if (Number.isNaN(timestampMs) || now - timestampMs > ms) continue;
		const trend = accumulator.trends.get(period);
		if (trend) {
			trend.session_count += 1;
		}
	}
}

function addExecutionToUsage(
	accumulator: UsageAccumulator,
	execution: AgentCallToolExecutionUsageRow,
	projectNameById: Map<string, string>
): void {
	const event = buildUsageEvent(execution, projectNameById);
	const timestampMs = Date.parse(event.occurred_at);
	const now = Date.now();
	const isWriteExecution = isWriteOp(execution.op);

	accumulator.totalToolCallCount += 1;
	accumulator.lastActivityAt = touchTimestamp(accumulator.lastActivityAt, event.occurred_at);

	if (event.status === 'succeeded') {
		accumulator.successfulToolCallCount += 1;
	} else if (event.status === 'failed') {
		accumulator.failedToolCallCount += 1;
	}

	if (isWriteExecution) {
		accumulator.totalWriteCount += 1;
		accumulator.lastWriteAt = touchTimestamp(accumulator.lastWriteAt, event.occurred_at);

		if (event.status === 'succeeded') {
			accumulator.successfulWriteCount += 1;
		} else if (event.status === 'failed') {
			accumulator.failedWriteCount += 1;
		}
	}

	if (event.project_id) {
		accumulator.projectIds.add(event.project_id);
	}

	accumulator.recentActivity.push(event);

	for (const { period, ms } of USAGE_PERIODS) {
		if (Number.isNaN(timestampMs) || now - timestampMs > ms) continue;
		const trend = accumulator.trends.get(period);
		if (!trend) continue;
		trend.tool_call_count = (trend.tool_call_count ?? 0) + 1;
		if (event.status === 'succeeded') {
			trend.successful_tool_call_count = (trend.successful_tool_call_count ?? 0) + 1;
		} else if (event.status === 'failed') {
			trend.failed_tool_call_count = (trend.failed_tool_call_count ?? 0) + 1;
		}

		if (isWriteExecution) {
			trend.write_count += 1;
			if (event.status === 'succeeded') {
				trend.successful_write_count += 1;
			} else if (event.status === 'failed') {
				trend.failed_write_count += 1;
			}
		}
		if (event.project_id) {
			trend.projectIds.add(event.project_id);
		}
	}
}

type AgentCallSessionUsageRow = Pick<
	AgentCallSessionRecord,
	| 'id'
	| 'external_agent_caller_id'
	| 'status'
	| 'requested_scope'
	| 'granted_scope'
	| 'rejection_reason'
	| 'started_at'
	| 'ended_at'
	| 'updated_at'
>;

type SecurityEventUsageRow = {
	id: string;
	created_at: string;
	event_type: string;
	outcome: 'success' | 'failure' | 'blocked' | 'allowed' | 'denied' | 'info';
	severity: 'info' | 'low' | 'medium' | 'high' | 'critical';
	reason: string | null;
	session_id: string | null;
	target_type: string | null;
	target_id: string | null;
	metadata: Record<string, unknown>;
};

const USAGE_RANGE_DAYS: Record<BuildosAgentUsageRangeKey, number> = {
	'7d': 7,
	'30d': 30,
	'90d': 90
};

function normalizeUsageRangeKey(value: unknown): BuildosAgentUsageRangeKey {
	return value === '7d' || value === '90d' ? value : '30d';
}

function dateKeyFor(value: string): string {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) {
		return new Date().toISOString().slice(0, 10);
	}
	return date.toISOString().slice(0, 10);
}

function createUsageTimeBuckets(params: {
	startAt: Date;
	days: number;
}): Map<string, BuildosAgentUsageTimeBucket> {
	const buckets = new Map<string, BuildosAgentUsageTimeBucket>();

	for (let index = 0; index < params.days; index += 1) {
		const date = new Date(params.startAt.getTime() + index * 24 * 60 * 60 * 1000);
		const key = date.toISOString().slice(0, 10);
		buckets.set(key, {
			date: key,
			session_count: 0,
			tool_call_count: 0,
			write_count: 0,
			successful_tool_call_count: 0,
			failed_tool_call_count: 0,
			successful_write_count: 0,
			failed_write_count: 0,
			error_count: 0,
			denied_count: 0
		});
	}

	return buckets;
}

function bucketForTimestamp(
	buckets: Map<string, BuildosAgentUsageTimeBucket>,
	timestamp: string
): BuildosAgentUsageTimeBucket | null {
	return buckets.get(dateKeyFor(timestamp)) ?? null;
}

function durationMs(
	start: string | null | undefined,
	end: string | null | undefined
): number | null {
	if (!start || !end) return null;
	const startMs = Date.parse(start);
	const endMs = Date.parse(end);
	if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return null;
	return endMs - startMs;
}

function latencyMs(execution: AgentCallToolExecutionUsageRow): number | null {
	return durationMs(execution.started_at, execution.completed_at);
}

function scopeModeFromScope(value: unknown): BuildosAgentUsageSession['requested_scope_mode'] {
	const record = asRecord(value);
	const mode = record?.mode;
	if (mode === 'read_only' || mode === 'read_write') {
		return mode;
	}
	return null;
}

function isSecurityProblem(event: SecurityEventUsageRow): boolean {
	return (
		event.outcome === 'failure' ||
		event.outcome === 'blocked' ||
		event.outcome === 'denied' ||
		event.severity === 'high' ||
		event.severity === 'critical'
	);
}

function securityEventOp(event: SecurityEventUsageRow): string | null {
	const metadata = asRecord(event.metadata);
	return (
		asText(metadata?.op) ??
		asText(metadata?.canonicalOp) ??
		asText(metadata?.requestedOp) ??
		null
	);
}

function summarizeSecurityEvent(event: SecurityEventUsageRow): BuildosAgentSecurityEventSummary {
	const op = securityEventOp(event);
	const label = event.event_type
		.replace(/^agent\./, '')
		.replace(/\./g, ' ')
		.replace(/_/g, ' ');
	const reason = asText(event.reason);
	const message = [label, op, reason].filter(Boolean).join(' - ');

	return {
		id: event.id,
		created_at: event.created_at,
		event_type: event.event_type,
		outcome: event.outcome,
		severity: event.severity,
		reason: reason ?? null,
		session_id: event.session_id,
		target_type: event.target_type,
		target_id: event.target_id,
		op,
		message
	};
}

function incrementOperationBreakdown(
	breakdown: Map<string, BuildosAgentOperationBreakdown>,
	execution: AgentCallToolExecutionUsageRow
): void {
	const isWriteExecution = isWriteOp(execution.op);
	const current =
		breakdown.get(execution.op) ??
		({
			op: execution.op,
			tool_call_count: 0,
			write_count: 0,
			successful_count: 0,
			failed_count: 0,
			failure_rate: 0,
			last_used_at: null
		} satisfies BuildosAgentOperationBreakdown);

	current.tool_call_count += 1;
	if (isWriteExecution) current.write_count += 1;
	if (execution.status === 'succeeded') current.successful_count += 1;
	if (execution.status === 'failed') current.failed_count += 1;
	current.last_used_at = touchTimestamp(
		current.last_used_at,
		execution.completed_at ?? execution.created_at
	);
	breakdown.set(execution.op, current);
}

function finalizeOperationBreakdown(
	breakdown: Map<string, BuildosAgentOperationBreakdown>
): BuildosAgentOperationBreakdown[] {
	return Array.from(breakdown.values())
		.map((entry) => ({
			...entry,
			failure_rate:
				entry.tool_call_count > 0
					? Math.round((entry.failed_count / entry.tool_call_count) * 1000) / 10
					: 0
		}))
		.sort((a, b) => {
			if (b.tool_call_count !== a.tool_call_count) {
				return b.tool_call_count - a.tool_call_count;
			}
			return Date.parse(b.last_used_at ?? '') - Date.parse(a.last_used_at ?? '');
		});
}

function incrementProjectBreakdown(
	breakdown: Map<string, BuildosAgentProjectBreakdown>,
	event: BuildosAgentUsageEvent
): void {
	const key = event.project_id ?? '__workspace__';
	const current =
		breakdown.get(key) ??
		({
			project_id: event.project_id ?? null,
			project_name: event.project_name ?? (event.project_id ? event.project_id : 'Workspace'),
			tool_call_count: 0,
			write_count: 0,
			successful_count: 0,
			failed_count: 0,
			last_activity_at: null
		} satisfies BuildosAgentProjectBreakdown);

	current.tool_call_count += 1;
	if (isWriteOp(event.op)) current.write_count += 1;
	if (event.status === 'succeeded') current.successful_count += 1;
	if (event.status === 'failed') current.failed_count += 1;
	current.last_activity_at = touchTimestamp(current.last_activity_at, event.occurred_at);
	breakdown.set(key, current);
}

export class CallerProvisioningError extends Error {
	constructor(
		message: string,
		public readonly status = 400,
		public readonly data?: unknown
	) {
		super(message);
		this.name = 'CallerProvisioningError';
	}
}

export type ConnectorGrantProject = {
	id: string;
	name: string;
	description: string | null;
	/** Someone else's project shared with the person: the owner's display name. */
	shared_by?: string | null;
};

/**
 * What stands between this connection and making changes in the linked project
 * (`?need=write`, tasker 140 wall 2):
 *   allowed    it can already make changes
 *   allow_here one tap here (a read-only key switches in place; a read-only grant upgrades)
 *   reconnect  an OAuth connection approved without changes; reconnect to widen it
 *   owner      the owner's setting is in the way (the person is a viewer, or agents read-only)
 */
export type ConnectorWriteAccess = {
	status: 'allowed' | 'allow_here' | 'reconnect' | 'owner';
	owner_reason?: 'viewer' | 'agents_read';
	owner_name?: string | null;
};

export type ConnectorProjectGrantContext = {
	caller: {
		id: string;
		provider: string;
		caller_key: string;
		metadata: Record<string, unknown>;
		scope_mode: 'read_only' | 'read_write';
		project_scope_mode: BuildosAgentProjectScopeMode;
		is_oauth: boolean;
		/** "Let this agent into projects shared with me" (off by default). */
		include_shared_projects: boolean;
	};
	/** The project named in the grant link, when it is visible to the user. */
	project: ConnectorGrantProject | null;
	project_already_granted: boolean;
	/** The owner turned the person's agents off in the linked project. */
	project_blocked: { owner_name: string | null } | null;
	/**
	 * Only for `?need=write`: on a visible, unblocked project, or for the whole connection
	 * when the link names no project (a read-only connection calling a write tool).
	 */
	write: ConnectorWriteAccess | null;
	/** User-visible projects this connector cannot use yet (never owner-blocked ones). */
	ungranted_projects: ConnectorGrantProject[];
	/** Projects others share with the person, and how many owners turned agents off. */
	shared_projects: { count: number; owner_blocked: number };
};

/** The bundle a read-only key gets when its person allows changes from a wall. */
const ALLOW_CHANGES_OPS: BuildosAgentAllowedOp[] = [
	...BUILDOS_AGENT_READ_OPS,
	...OPENCLAW_DEFAULT_WRITE_OPS,
	// Personal knowledge graph (tasker 160): user-private saves. Paid research
	// (knowledge.enrich) is user-only: no connection may hold it (policy.ts USER_ONLY_OPS).
	'knowledge.record'
];

const MAX_PROJECTS_PER_GRANT = 100;

function isOAuthCallerRecord(caller: ExternalAgentCallerRecord): boolean {
	return caller.metadata?.auth_scheme === 'oauth' || caller.caller_key.startsWith('oauth:');
}

function stringArray(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((entry): entry is string => typeof entry === 'string')
		: [];
}

type ActiveOAuthGrant = {
	id: string;
	scope_mode: string;
	allowed_ops: unknown;
	allowed_project_ids: unknown;
	project_scope_mode: unknown;
};

export class CallerProvisioningService {
	constructor(
		private readonly admin: any = createAdminSupabaseClient(),
		private readonly securityEventOptions: SecurityEventLogOptions = {}
	) {}

	async provisionForUser(
		userId: string,
		body: unknown,
		options?: {
			baseUrl?: string;
		}
	): Promise<BuildosAgentCallerProvisionResponse> {
		const request = parseProvisionRequest(body);
		const buildosAgent = await ensureUserBuildosAgent(this.admin, userId);
		const allowedProjectIds = await this.resolveAllowedProjectIds(
			userId,
			request.allowed_project_ids
		);
		const scopeMode = request.scope_mode ?? 'read_only';
		const projectScopeMode: BuildosAgentProjectScopeMode =
			request.project_scope_mode ??
			(allowedProjectIds === undefined ? 'all_unrestricted' : 'selected');
		const allowedOps = request.allowed_ops ?? defaultAllowedOpsForMode(scopeMode);
		const { token, tokenPrefix } = generateBearerToken();
		const tokenHash = hashAgentCallerToken(token);
		const policy = buildCallerPolicy({
			scopeMode,
			allowedProjectIds,
			allowedOps,
			projectScopeMode
		});

		const { data, error } = await this.admin
			.from('external_agent_callers')
			.upsert(
				{
					user_id: userId,
					provider: request.provider,
					caller_key: request.caller_key,
					token_prefix: tokenPrefix,
					token_hash: tokenHash,
					status: 'trusted',
					project_scope_mode: projectScopeMode,
					policy,
					metadata: request.metadata ?? {}
				},
				{
					onConflict: 'user_id,provider,caller_key'
				}
			)
			.select('*')
			.single();

		if (error || !data) {
			throw new CallerProvisioningError(
				'Failed to provision external caller',
				500,
				error?.message
			);
		}

		const caller = data as ExternalAgentCallerRecord;
		await replaceExplicitProjectPermissions({
			admin: this.admin,
			userId,
			callerId: caller.id,
			projectIds: allowedProjectIds ?? [],
			accessMode: scopeMode,
			source: 'selected'
		});
		const bootstrap =
			typeof options?.baseUrl === 'string' && options.baseUrl.trim()
				? await new AgentCallBootstrapLinkService(this.admin).createBootstrap({
						userId,
						baseUrl: options.baseUrl,
						caller,
						bearerToken: token
					})
				: undefined;

		await logSecurityEvent(
			{
				eventType: 'agent.caller.provisioned',
				category: 'agent',
				outcome: 'success',
				severity: 'medium',
				actorType: 'user',
				actorUserId: userId,
				externalAgentCallerId: caller.id,
				targetType: 'external_agent_caller',
				targetId: caller.id,
				metadata: {
					provider: caller.provider,
					callerKey: caller.caller_key,
					scopeMode,
					allowedOpsCount: allowedOps.length,
					projectCount: Array.isArray(allowedProjectIds) ? allowedProjectIds.length : 0,
					bootstrapLinkCreated: Boolean(bootstrap)
				}
			},
			{ ...this.securityEventOptions, supabase: this.admin }
		);

		return {
			buildos_agent: {
				id: buildosAgent.id,
				handle: buildosAgent.agent_handle,
				status: buildosAgent.status
			},
			caller: mapCallerSummary(caller),
			credentials: {
				auth_scheme: 'Bearer',
				bearer_token: token
			},
			bootstrap
		};
	}

	/** The setup guide polls this while someone connects an app. */
	async connectionStatusForUser(userId: string) {
		type StatusRow = Pick<
			ExternalAgentCallerRecord,
			'id' | 'provider' | 'created_at' | 'last_used_at' | 'token_prefix'
		> & {
			installation_name: string | null;
			grants: Array<{
				id: string;
				created_at: string;
				last_used_at: string | null;
				client: Pick<
					AgentOAuthClientRecord,
					'client_id' | 'registration_source' | 'client_name'
				>;
			}>;
		};
		const { data, error } = await this.admin
			.from('external_agent_callers')
			.select(
				'id, provider, token_prefix, created_at, last_used_at, installation_name:metadata->>installation_name, grants:agent_oauth_grants(id, created_at, last_used_at, client:agent_oauth_clients!inner(client_id, registration_source, client_name))'
			)
			.eq('user_id', userId)
			.eq('status', 'trusted')
			.eq('grants.status', 'active')
			.eq('grants.client.status', 'active')
			.order('created_at', { ascending: false });
		if (error) throw new CallerProvisioningError('Failed to check agent connections', 500);
		return {
			callers: ((data ?? []) as StatusRow[]).flatMap((row) => {
				const base = { provider: row.provider, installation_name: row.installation_name };
				if (row.token_prefix !== 'oauth') {
					return [
						{
							...base,
							id: row.id,
							created_at: row.created_at,
							last_used_at: row.last_used_at,
							client_name: null as string | null,
							name_verified: false,
							method: 'key'
						}
					];
				}
				return row.grants.map((grant) => ({
					...base,
					id: grant.id,
					created_at: grant.created_at,
					last_used_at: grant.last_used_at,
					client_name: grant.client.client_name,
					name_verified: hasVerifiedOAuthClientName(grant.client),
					method: 'signin'
				}));
			})
		};
	}

	async listForUser(userId: string): Promise<BuildosAgentCallerListResponse> {
		const buildosAgent = await ensureUserBuildosAgent(this.admin, userId);
		const visibleProjects = await this.loadVisibleProjects(userId);
		const visibleProjectIds = new Set(visibleProjects.map((project) => project.id));
		const { data: projectAccessRows, error: projectAccessError } =
			visibleProjects.length > 0
				? await this.admin
						.from('onto_projects')
						.select('id, external_agent_access')
						.in(
							'id',
							visibleProjects.map((project) => project.id)
						)
				: { data: [], error: null };
		if (projectAccessError) {
			throw new CallerProvisioningError(
				'Failed to load project connector settings',
				500,
				projectAccessError.message
			);
		}
		const externalAccessByProjectId = new Map<string, 'standard' | 'restricted'>(
			(projectAccessRows ?? []).flatMap(
				(row: { id?: unknown; external_agent_access?: unknown }) =>
					typeof row.id === 'string'
						? [
								[
									row.id,
									row.external_agent_access === 'standard'
										? 'standard'
										: 'restricted'
								] as const
							]
						: []
			)
		);
		const visibleProjectNames = new Map(
			visibleProjects.map((project) => [project.id, project.name])
		);
		const { data, error } = await this.admin
			.from('external_agent_callers')
			.select('*')
			.eq('user_id', userId)
			.order('updated_at', { ascending: false });

		if (error) {
			throw new CallerProvisioningError(
				'Failed to list external callers',
				500,
				error.message
			);
		}

		const callerRecords = (data ?? []) as ExternalAgentCallerRecord[];
		const hasOAuthCallers = callerRecords.some(
			(caller) =>
				caller.metadata?.auth_scheme === 'oauth' || caller.caller_key.startsWith('oauth:')
		);
		const { data: oauthGrantRows, error: oauthGrantError } = hasOAuthCallers
			? await this.admin
					.from('agent_oauth_grants')
					.select(
						'external_agent_caller_id, scope_mode, allowed_ops, allowed_project_ids, project_scope_mode'
					)
					.eq('user_id', userId)
					.eq('status', 'active')
			: { data: [], error: null };
		if (oauthGrantError) {
			throw new CallerProvisioningError(
				'Failed to list OAuth connector grants',
				500,
				oauthGrantError.message
			);
		}
		type OAuthGrantSummary = {
			external_agent_caller_id: string;
			scope_mode: unknown;
			allowed_ops: unknown;
			allowed_project_ids: unknown;
			project_scope_mode: unknown;
		};
		const oauthGrantByCaller = new Map<string, OAuthGrantSummary>(
			(oauthGrantRows ?? []).map((grant: OAuthGrantSummary) => [
				String(grant.external_agent_caller_id),
				grant
			])
		);
		const usageByCallerId = await this.loadUsageForCallers(
			userId,
			callerRecords,
			visibleProjectNames
		);

		return {
			buildos_agent: {
				id: buildosAgent.id,
				handle: buildosAgent.agent_handle,
				status: buildosAgent.status
			},
			callers: callerRecords.map((caller) => {
				const grant = oauthGrantByCaller.get(caller.id);
				if (!grant) {
					return mapCallerSummary(
						caller,
						visibleProjectIds,
						usageByCallerId.get(caller.id)
					);
				}
				const scopeMode = grant.scope_mode === 'read_write' ? 'read_write' : 'read_only';
				const grantProjectIds = Array.isArray(grant.allowed_project_ids)
					? grant.allowed_project_ids.filter(
							(value: unknown): value is string => typeof value === 'string'
						)
					: undefined;
				return mapCallerSummary(
					{
						...caller,
						project_scope_mode: normalizeProjectScopeMode(
							grant.project_scope_mode,
							grantProjectIds ? 'selected' : 'all_unrestricted'
						),
						policy: buildCallerPolicy({
							scopeMode,
							allowedProjectIds: grantProjectIds,
							allowedOps: Array.isArray(grant.allowed_ops)
								? (grant.allowed_ops as BuildosAgentCallerProvisionRequest['allowed_ops'])
								: [],
							projectScopeMode: normalizeProjectScopeMode(grant.project_scope_mode)
						})
					},
					visibleProjectIds,
					usageByCallerId.get(caller.id)
				);
			}),
			available_projects: visibleProjects.map((project) => ({
				id: project.id,
				name: project.name,
				description: project.description ?? null,
				is_shared: project.is_shared,
				external_agent_access: externalAccessByProjectId.get(project.id) ?? 'restricted'
			}))
		};
	}

	async setTableCreatePermissionForUser(userId: string, callerId: string, enabled: boolean) {
		if (!isValidUUID(callerId)) throw new CallerProvisioningError('Invalid connection id', 400);
		const { data, error } = await this.admin.rpc('set_connector_table_create_permission', {
			p_user_id: userId,
			p_caller_id: callerId,
			p_enabled: enabled,
			p_default_key_ops: defaultAllowedOpsForMode('read_write')
		});
		if (error)
			throw new CallerProvisioningError('Failed to save table access', 500, error.message);
		switch (data) {
			case 'saved':
				break;
			case 'not_found':
				throw new CallerProvisioningError('Connector not found', 404);
			case 'inactive':
				throw new CallerProvisioningError('This connection is inactive.', 409);
			case 'reconnect':
				throw new CallerProvisioningError(
					'Reconnect this OAuth connection and approve write access to grant table creation.',
					409
				);
			case 'write_required':
				throw new CallerProvisioningError(
					'Enable write access on this key to grant table creation.',
					409
				);
			default:
				throw new CallerProvisioningError(
					'Could not update this connection’s permission list.',
					500
				);
		}
		await logSecurityEvent(
			{
				eventType: 'agent.caller.permissions_updated',
				category: 'agent',
				outcome: 'success',
				severity: 'medium',
				actorType: 'user',
				actorUserId: userId,
				externalAgentCallerId: callerId,
				targetType: 'external_agent_caller',
				targetId: callerId,
				metadata: { op: 'onto.table.create', enabled }
			},
			{ ...this.securityEventOptions, supabase: this.admin }
		);
		return { enabled };
	}

	async updatePermissionsForUser(
		userId: string,
		callerId: string,
		body: unknown
	): Promise<{ caller: BuildosAgentCallerSummary }> {
		if (!isValidUUID(callerId)) {
			throw new CallerProvisioningError('caller_id must be a valid UUID', 400);
		}
		if (!isRecord(body))
			throw new CallerProvisioningError('Request body must be an object', 400);

		const { data: callerData, error: callerError } = await this.admin
			.from('external_agent_callers')
			.select('*')
			.eq('id', callerId)
			.eq('user_id', userId)
			.maybeSingle();
		if (callerError) throw new CallerProvisioningError('Failed to load connector', 500);
		if (!callerData) throw new CallerProvisioningError('Connector not found', 404);
		const caller = callerData as ExternalAgentCallerRecord;

		let scopeMode;
		let allowedOps;
		try {
			scopeMode = normalizeScopeMode(body.scope_mode, 'scope_mode');
			allowedOps = normalizeAllowedOps(body.allowed_ops, 'allowed_ops', scopeMode);
		} catch (error) {
			throw new CallerProvisioningError(
				error instanceof Error ? error.message : 'Invalid connector permissions',
				400
			);
		}
		const requestedProjectIds = normalizeAllowedProjectIds(body.allowed_project_ids) ?? [];
		const projectScopeMode = normalizeRequestedProjectScopeMode(
			body.project_scope_mode,
			extractProjectScopeModeFromPolicy(caller.policy)
		);
		const resolvedProjectIds =
			(await this.resolveAllowedProjectIds(userId, requestedProjectIds)) ?? [];
		// Under "all standard projects", explicit rows for owned standard projects
		// are redundant, and they would keep access if the project is later
		// restricted. Only shared/restricted exceptions stay explicit.
		const allowedProjectIds =
			projectScopeMode === 'all_unrestricted'
				? await this.dropInheritedProjectIds(userId, resolvedProjectIds)
				: resolvedProjectIds;
		const effectiveAllowedOps = allowedOps ?? defaultAllowedOpsForMode(scopeMode);
		return this.saveConnectorPermissions(
			userId,
			caller,
			buildCallerPolicy({
				scopeMode,
				allowedOps: effectiveAllowedOps,
				allowedProjectIds,
				projectScopeMode
			})
		);
	}

	private async saveConnectorPermissions(
		userId: string,
		caller: ExternalAgentCallerRecord,
		policy: Record<string, unknown> | null
	): Promise<{ caller: BuildosAgentCallerSummary }> {
		const { data, error } = await this.admin.rpc('update_agent_connector_permissions', {
			p_user_id: userId,
			p_caller_id: caller.id,
			p_policy: policy
		});
		if (error) throw new CallerProvisioningError('Failed to update connector permissions', 500);
		switch (data?.status) {
			case 'not_found':
				throw new CallerProvisioningError('Connector not found', 404);
			case 'inactive':
				throw new CallerProvisioningError(
					'This connection is inactive. Reconnect it to change access.',
					409
				);
			case 'no_active_grant':
				throw new CallerProvisioningError(
					'This OAuth connector has no active grant. Reconnect it to change access.',
					409
				);
			case 'write_consent_required':
				throw new CallerProvisioningError(
					'Reconnect this OAuth connector to approve write access.',
					409
				);
			case 'read_consent_required':
				throw new CallerProvisioningError(
					'Reconnect this app with BuildOS read access to use it read-only.',
					409
				);
			case 'saved':
				break;
			default:
				throw new CallerProvisioningError('Failed to update connector permissions', 500);
		}
		const updatedCaller = data.caller as ExternalAgentCallerRecord;
		const summary = mapCallerSummary(updatedCaller);

		await logSecurityEvent(
			{
				eventType: 'agent.caller.permissions_updated',
				category: 'agent',
				outcome: 'success',
				severity: 'medium',
				actorType: 'user',
				actorUserId: userId,
				externalAgentCallerId: caller.id,
				targetType: 'external_agent_caller',
				targetId: caller.id,
				metadata: {
					provider: caller.provider,
					callerKey: caller.caller_key,
					previousScopeMode: extractScopeModeFromPolicy(caller.policy),
					scopeMode: summary.scope_mode,
					previousProjectScopeMode: normalizeProjectScopeMode(
						caller.project_scope_mode,
						extractProjectScopeModeFromPolicy(caller.policy)
					),
					projectScopeMode: summary.project_scope_mode,
					explicitProjectCount: summary.allowed_project_ids?.length ?? 0,
					isOAuth: isOAuthCallerRecord(caller)
				}
			},
			{ ...this.securityEventOptions, supabase: this.admin }
		);

		return { caller: summary };
	}

	/**
	 * Everything the one-click grant page needs: who the connector is, the
	 * project named in the agent's grant link, what it still cannot see, and (for
	 * `need=write`) what stands between it and making changes.
	 */
	async getProjectGrantContextForUser(
		userId: string,
		callerId: string,
		projectId?: string | null,
		options: { need?: 'write' | null } = {}
	): Promise<ConnectorProjectGrantContext> {
		const caller = await this.loadGrantableCaller(userId, callerId);
		const isOAuth = isOAuthCallerRecord(caller);
		const oauthGrants = isOAuth ? await this.loadActiveOAuthGrants(userId, callerId) : [];
		const actorId = await ensureActorId(this.admin, userId);
		const visibleProjects = await fetchProjectSummaries(this.admin, actorId);

		const scopes = isOAuth
			? await Promise.all(
					oauthGrants.map(async (grant) =>
						this.resolveGrantedScope({
							userId,
							callerId,
							oauthGrantId: grant.id,
							projectScopeMode: normalizeProjectScopeMode(grant.project_scope_mode),
							scopeMode:
								grant.scope_mode === 'read_write' ? 'read_write' : 'read_only'
						})
					)
				)
			: [
					await this.resolveGrantedScope({
						userId,
						callerId,
						projectScopeMode: normalizeProjectScopeMode(
							caller.project_scope_mode,
							extractProjectScopeModeFromPolicy(caller.policy)
						),
						scopeMode: extractScopeModeFromPolicy(caller.policy)
					})
				];
		// A project counts as granted only when every live authorization has it.
		const isGranted = (id: string) => scopes.every((scope) => scope.project_ids.has(id));
		const isWritable = (id: string) => scopes.every((scope) => scope.write_project_ids.has(id));

		const shared = visibleProjects.filter((project) => project.is_shared);
		const memberAccess = await loadMemberAgentAccess(
			this.admin,
			actorId,
			shared.map((project) => project.id)
		);
		const isOwnerBlocked = (project: { id: string; is_shared: boolean }) =>
			project.is_shared && (memberAccess.get(project.id)?.effective ?? 'off') === 'off';
		const ownerNames = new Map<string, string | null>();
		for (const ownerActorId of new Set(shared.map((project) => project.owner_actor_id))) {
			ownerNames.set(ownerActorId, await loadProjectOwnerName(this.admin, ownerActorId));
		}

		const toGrantProject = (project: {
			id: string;
			name: string;
			description?: string | null;
			is_shared: boolean;
			owner_actor_id: string;
		}): ConnectorGrantProject => ({
			id: project.id,
			name: project.name,
			description: project.description ?? null,
			...(project.is_shared
				? { shared_by: ownerNames.get(project.owner_actor_id) ?? null }
				: {})
		});
		const requested =
			projectId && isValidUUID(projectId)
				? (visibleProjects.find((project) => project.id === projectId) ?? null)
				: null;

		const scopeMode = isOAuth
			? oauthGrants.every((grant) => grant.scope_mode === 'read_write')
				? 'read_write'
				: 'read_only'
			: extractScopeModeFromPolicy(caller.policy);
		const projectScopeMode = isOAuth
			? oauthGrants.every(
					(grant) =>
						normalizeProjectScopeMode(grant.project_scope_mode) === 'all_unrestricted'
				)
				? 'all_unrestricted'
				: 'selected'
			: normalizeProjectScopeMode(
					caller.project_scope_mode,
					extractProjectScopeModeFromPolicy(caller.policy)
				);

		const requestedBlocked = requested ? isOwnerBlocked(requested) : false;
		let write: ConnectorWriteAccess | null = null;
		if (requested && !requestedBlocked && options.need === 'write') {
			const personCanEdit =
				requested.access_level === 'write' || requested.access_level === 'admin';
			const agentsWrite = !requested.is_shared
				? true
				: memberAccess.get(requested.id)?.effective === 'write';
			if (isWritable(requested.id)) {
				write = { status: 'allowed' };
			} else if (requested.is_shared && (!personCanEdit || !agentsWrite)) {
				write = {
					status: 'owner',
					owner_reason: personCanEdit ? 'agents_read' : 'viewer',
					owner_name: ownerNames.get(requested.owner_actor_id) ?? null
				};
			} else if (isOAuth && scopeMode !== 'read_write') {
				write = { status: 'reconnect' };
			} else {
				write = { status: 'allow_here' };
			}
		} else if (!projectId && options.need === 'write') {
			// Connection-wide: only the connection's own setting can be in the way.
			write =
				scopeMode === 'read_write'
					? { status: 'allowed' }
					: isOAuth
						? { status: 'reconnect' }
						: { status: 'allow_here' };
		}

		return {
			caller: {
				id: caller.id,
				provider: caller.provider,
				caller_key: caller.caller_key,
				metadata: caller.metadata ?? {},
				scope_mode: scopeMode,
				project_scope_mode: projectScopeMode,
				is_oauth: isOAuth,
				include_shared_projects: caller.include_shared_projects === true
			},
			project: requested ? toGrantProject(requested) : null,
			project_already_granted: requested ? isGranted(requested.id) : false,
			project_blocked:
				requested && requestedBlocked
					? { owner_name: ownerNames.get(requested.owner_actor_id) ?? null }
					: null,
			write,
			ungranted_projects: visibleProjects
				.filter((project) => !isGranted(project.id) && !isOwnerBlocked(project))
				.map(toGrantProject),
			shared_projects: {
				count: shared.length,
				owner_blocked: shared.filter((project) => isOwnerBlocked(project)).length
			}
		};
	}

	/**
	 * Lets this connection make changes, from a wall link (tasker 140 wall 2), without
	 * rotating anything. A read-only key switches to "Author docs + tasks"; read-only
	 * project grants on a read+write connection are upgraded. An OAuth connection that
	 * was approved read-only must reconnect: its tokens never widen in place.
	 */
	async allowWritesForUser(
		userId: string,
		callerId: string,
		projectId?: string | null
	): Promise<{ status: 'allowed' }> {
		const caller = await this.loadGrantableCaller(userId, callerId);
		const isOAuth = isOAuthCallerRecord(caller);
		if (projectId != null && !isValidUUID(projectId)) {
			throw new CallerProvisioningError('project_id must be a valid UUID', 400);
		}
		const targetProjectId = projectId ?? null;
		if (targetProjectId) {
			await this.resolveAllowedProjectIds(userId, [targetProjectId]);
		}

		if (isOAuth) {
			const oauthGrants = await this.loadActiveOAuthGrants(userId, callerId);
			if (oauthGrants.some((grant) => grant.scope_mode !== 'read_write')) {
				throw new CallerProvisioningError(
					'This connection was approved to read only. Reconnect BuildOS in your AI app and allow changes.',
					409,
					{ reason: 'reconnect_to_allow_changes' }
				);
			}
			for (const grant of oauthGrants) {
				await this.upgradeProjectGrants({
					callerId,
					oauthGrantId: grant.id,
					projectId: targetProjectId
				});
			}
		} else if (extractScopeModeFromPolicy(caller.policy) !== 'read_write') {
			const projectScopeMode = normalizeProjectScopeMode(
				caller.project_scope_mode,
				extractProjectScopeModeFromPolicy(caller.policy)
			);
			const visibleIds = new Set(
				(await this.loadVisibleProjects(userId)).map((project) => project.id)
			);
			await this.updatePermissionsForUser(userId, callerId, {
				scope_mode: 'read_write',
				allowed_ops: ALLOW_CHANGES_OPS,
				project_scope_mode: projectScopeMode,
				allowed_project_ids: stringArray(caller.policy?.allowed_project_ids).filter((id) =>
					visibleIds.has(id)
				)
			});
		} else {
			await this.upgradeProjectGrants({ callerId, projectId: targetProjectId });
		}

		await logSecurityEvent(
			{
				eventType: 'agent.caller.write_access_allowed',
				category: 'agent',
				outcome: 'success',
				severity: 'medium',
				actorType: 'user',
				actorUserId: userId,
				externalAgentCallerId: callerId,
				targetType: 'external_agent_caller',
				targetId: callerId,
				metadata: { provider: caller.provider, projectId: targetProjectId, isOAuth }
			},
			{ ...this.securityEventOptions, supabase: this.admin }
		);
		return { status: 'allowed' };
	}

	/** "Let this agent into projects shared with me" for one connection. Never rotates. */
	async setIncludeSharedProjectsForUser(
		userId: string,
		callerId: string,
		enabled: boolean
	): Promise<{ include_shared_projects: boolean }> {
		const caller = await this.loadGrantableCaller(userId, callerId);
		const { error } = await this.admin
			.from('external_agent_callers')
			.update({ include_shared_projects: enabled })
			.eq('id', callerId)
			.eq('user_id', userId);
		if (error) throw new CallerProvisioningError('Failed to update connector access', 500);

		await logSecurityEvent(
			{
				eventType: 'agent.caller.shared_projects_updated',
				category: 'agent',
				outcome: 'success',
				severity: enabled ? 'medium' : 'low',
				actorType: 'user',
				actorUserId: userId,
				externalAgentCallerId: callerId,
				targetType: 'external_agent_caller',
				targetId: callerId,
				metadata: { provider: caller.provider, includeSharedProjects: enabled }
			},
			{ ...this.securityEventOptions, supabase: this.admin }
		);
		return { include_shared_projects: enabled };
	}

	/** Read-only project grants in one authorization become read+write. */
	private async upgradeProjectGrants(params: {
		callerId: string;
		oauthGrantId?: string;
		projectId: string | null;
	}): Promise<void> {
		let query = this.admin
			.from('external_agent_project_permissions')
			.update({ access_mode: 'read_write' })
			.eq('external_agent_caller_id', params.callerId)
			.eq('access_mode', 'read_only')
			.is('revoked_at', null);
		query = params.oauthGrantId
			? query.eq('agent_oauth_grant_id', params.oauthGrantId)
			: query.is('agent_oauth_grant_id', null);
		if (params.projectId) query = query.eq('project_id', params.projectId);
		const { error } = await query;
		if (error) throw new CallerProvisioningError('Failed to update project permissions', 500);
	}

	/**
	 * Adds explicit grants without touching the connector's other grants or
	 * its project scope mode. Access level follows the connector: a read-only
	 * connector gets read-only project access.
	 */
	async grantProjectsForUser(
		userId: string,
		callerId: string,
		projectIds: unknown
	): Promise<{ granted_project_ids: string[] }> {
		const requestedIds = normalizeAllowedProjectIds(projectIds) ?? [];
		if (requestedIds.length === 0) {
			throw new CallerProvisioningError('Choose at least one project to grant', 400);
		}
		if (requestedIds.length > MAX_PROJECTS_PER_GRANT) {
			throw new CallerProvisioningError(
				`Grant at most ${MAX_PROJECTS_PER_GRANT} projects at a time`,
				400
			);
		}

		const caller = await this.loadGrantableCaller(userId, callerId);
		const grantIds = (await this.resolveAllowedProjectIds(userId, requestedIds)) ?? [];
		const isOAuth = isOAuthCallerRecord(caller);

		const addToAuthorization = async (params: {
			oauthGrantId?: string;
			accessMode: 'read_only' | 'read_write';
		}): Promise<string[]> => {
			let existingQuery = this.admin
				.from('external_agent_project_permissions')
				.select('project_id, access_mode')
				.eq('external_agent_caller_id', callerId)
				.is('revoked_at', null);
			existingQuery = params.oauthGrantId
				? existingQuery.eq('agent_oauth_grant_id', params.oauthGrantId)
				: existingQuery.is('agent_oauth_grant_id', null);
			const { data: existingRows, error: existingError } = await existingQuery;
			if (existingError) {
				throw new CallerProvisioningError('Failed to load project permissions', 500);
			}
			const rows = (existingRows ?? []) as Array<{
				project_id?: unknown;
				access_mode?: unknown;
			}>;
			const existing = new Set(rows.map((row) => String(row.project_id)));
			// Access follows the connector: a grant made while it was read-only catches up.
			if (params.accessMode === 'read_write') {
				const grantSet = new Set(grantIds);
				const stale = rows
					.filter(
						(row) =>
							row.access_mode === 'read_only' && grantSet.has(String(row.project_id))
					)
					.map((row) => String(row.project_id));
				if (stale.length > 0) {
					let upgrade = this.admin
						.from('external_agent_project_permissions')
						.update({ access_mode: 'read_write' })
						.eq('external_agent_caller_id', callerId)
						.is('revoked_at', null)
						.in('project_id', stale);
					upgrade = params.oauthGrantId
						? upgrade.eq('agent_oauth_grant_id', params.oauthGrantId)
						: upgrade.is('agent_oauth_grant_id', null);
					const { error: upgradeError } = await upgrade;
					if (upgradeError) {
						throw new CallerProvisioningError(
							'Failed to update project permissions',
							500
						);
					}
				}
			}
			const missing = grantIds.filter((projectId) => !existing.has(projectId));
			if (missing.length === 0) return [];

			const { error } = await this.admin.from('external_agent_project_permissions').insert(
				missing.map((projectId) => ({
					user_id: userId,
					external_agent_caller_id: callerId,
					agent_oauth_grant_id: params.oauthGrantId ?? null,
					project_id: projectId,
					access_mode: params.accessMode,
					source: 'selected',
					granted_by: userId
				}))
			);
			if (error) {
				throw new CallerProvisioningError('Failed to save project permissions', 500);
			}
			return missing;
		};

		const added = new Set<string>();
		if (isOAuth) {
			const oauthGrants = await this.loadActiveOAuthGrants(userId, callerId);
			for (const grant of oauthGrants) {
				const accessMode = grant.scope_mode === 'read_write' ? 'read_write' : 'read_only';
				for (const projectId of await addToAuthorization({
					oauthGrantId: grant.id,
					accessMode
				})) {
					added.add(projectId);
				}
				const { error } = await this.admin
					.from('agent_oauth_grants')
					.update({
						allowed_project_ids: Array.from(
							new Set([...stringArray(grant.allowed_project_ids), ...grantIds])
						)
					})
					.eq('id', grant.id);
				if (error) throw new CallerProvisioningError('Failed to update OAuth grant', 500);
			}
		} else {
			for (const projectId of await addToAuthorization({
				accessMode: extractScopeModeFromPolicy(caller.policy)
			})) {
				added.add(projectId);
			}
		}

		// Keep the legacy policy list in sync: the agent-call dial path still
		// negotiates selected-mode scope from it.
		const policy = isRecord(caller.policy) ? caller.policy : {};
		const { error: policyError } = await this.admin
			.from('external_agent_callers')
			.update({
				policy: {
					...policy,
					allowed_project_ids: Array.from(
						new Set([...stringArray(policy.allowed_project_ids), ...grantIds])
					)
				}
			})
			.eq('id', callerId)
			.eq('user_id', userId);
		if (policyError) {
			throw new CallerProvisioningError('Failed to update connector permissions', 500);
		}

		await logSecurityEvent(
			{
				eventType: 'agent.caller.project_access_granted',
				category: 'agent',
				outcome: 'success',
				severity: 'medium',
				actorType: 'user',
				actorUserId: userId,
				externalAgentCallerId: callerId,
				targetType: 'external_agent_caller',
				targetId: callerId,
				metadata: {
					provider: caller.provider,
					callerKey: caller.caller_key,
					projectIds: grantIds,
					newlyGrantedCount: added.size,
					isOAuth
				}
			},
			{ ...this.securityEventOptions, supabase: this.admin }
		);

		return { granted_project_ids: grantIds };
	}

	/**
	 * Switches a connector to "all standard projects" in place, keeping its
	 * read/write level and any shared/restricted exceptions.
	 */
	async switchToAllProjectsForUser(
		userId: string,
		callerId: string
	): Promise<{ caller: BuildosAgentCallerSummary }> {
		const caller = await this.loadGrantableCaller(userId, callerId);
		return this.saveConnectorPermissions(userId, caller, null);
	}

	async getUsageDetailForUser(
		userId: string,
		callerId: string,
		options?: {
			range?: unknown;
		}
	): Promise<BuildosAgentCallerUsageDetailResponse> {
		if (!isValidUUID(callerId)) {
			throw new CallerProvisioningError('caller_id must be a valid UUID', 400);
		}

		const rangeKey = normalizeUsageRangeKey(options?.range);
		const days = USAGE_RANGE_DAYS[rangeKey];
		const endAt = new Date();
		const startAt = new Date(endAt.getTime() - (days - 1) * 24 * 60 * 60 * 1000);
		startAt.setUTCHours(0, 0, 0, 0);
		const startIso = startAt.toISOString();
		const endIso = endAt.toISOString();

		const visibleProjects = await this.loadVisibleProjects(userId);
		const visibleProjectIds = new Set(visibleProjects.map((project) => project.id));
		const visibleProjectNames = new Map(
			visibleProjects.map((project) => [project.id, project.name])
		);

		const { data: callerData, error: callerError } = await this.admin
			.from('external_agent_callers')
			.select('*')
			.eq('id', callerId)
			.eq('user_id', userId)
			.maybeSingle();

		if (callerError) {
			throw new CallerProvisioningError(
				'Failed to load external caller',
				500,
				callerError.message
			);
		}

		if (!callerData) {
			throw new CallerProvisioningError('External caller not found', 404);
		}

		const caller = callerData as ExternalAgentCallerRecord;
		const [sessionsResult, executionsResult, securityEventsResult, usageByCallerId] =
			await Promise.all([
				this.admin
					.from('agent_call_sessions')
					.select(
						'id, external_agent_caller_id, status, requested_scope, granted_scope, rejection_reason, started_at, ended_at, updated_at'
					)
					.eq('user_id', userId)
					.eq('external_agent_caller_id', callerId)
					.gte('started_at', startIso)
					.order('started_at', { ascending: false })
					.limit(1000),
				this.admin
					.from('agent_call_tool_executions')
					.select(
						'id, agent_call_session_id, external_agent_caller_id, user_id, op, status, args, response_payload, error_payload, entity_kind, entity_id, started_at, completed_at, created_at, updated_at'
					)
					.eq('user_id', userId)
					.eq('external_agent_caller_id', callerId)
					.gte('created_at', startIso)
					.order('created_at', { ascending: false })
					.limit(2000),
				this.admin
					.from('security_events')
					.select(
						'id, created_at, event_type, outcome, severity, reason, session_id, target_type, target_id, metadata'
					)
					.eq('external_agent_caller_id', callerId)
					.gte('created_at', startIso)
					.order('created_at', { ascending: false })
					.limit(500),
				this.loadUsageForCallers(userId, [caller], visibleProjectNames)
			]);

		if (sessionsResult.error) {
			throw new CallerProvisioningError(
				'Failed to load agent call sessions',
				500,
				sessionsResult.error.message
			);
		}

		if (executionsResult.error) {
			throw new CallerProvisioningError(
				'Failed to load agent tool executions',
				500,
				executionsResult.error.message
			);
		}

		if (securityEventsResult.error) {
			throw new CallerProvisioningError(
				'Failed to load agent security events',
				500,
				securityEventsResult.error.message
			);
		}

		const sessions = (sessionsResult.data ?? []) as AgentCallSessionUsageRow[];
		const executions = (executionsResult.data ?? []) as AgentCallToolExecutionUsageRow[];
		const securityEvents = (securityEventsResult.data ?? []) as SecurityEventUsageRow[];
		const buckets = createUsageTimeBuckets({ startAt, days });
		const operationBreakdown = new Map<string, BuildosAgentOperationBreakdown>();
		const projectBreakdown = new Map<string, BuildosAgentProjectBreakdown>();
		const executionEvents = executions.map((execution) =>
			buildUsageEvent(execution, visibleProjectNames)
		);
		const sessionMetrics = new Map<
			string,
			{ toolCallCount: number; writeCount: number; failedToolCallCount: number }
		>();
		const touchedProjectIds = new Set<string>();
		const sessionDurations: number[] = [];
		const toolLatencies: number[] = [];

		for (const session of sessions) {
			const bucket = bucketForTimestamp(buckets, session.started_at);
			if (bucket) {
				bucket.session_count += 1;
			}

			const sessionDuration = durationMs(session.started_at, session.ended_at);
			if (sessionDuration !== null) {
				sessionDurations.push(sessionDuration);
			}
		}

		for (const execution of executions) {
			const event = buildUsageEvent(execution, visibleProjectNames);
			const isWriteExecution = isWriteOp(execution.op);
			const bucket = bucketForTimestamp(buckets, event.occurred_at);
			const currentSessionMetrics = sessionMetrics.get(execution.agent_call_session_id) ?? {
				toolCallCount: 0,
				writeCount: 0,
				failedToolCallCount: 0
			};
			currentSessionMetrics.toolCallCount += 1;
			if (isWriteExecution) currentSessionMetrics.writeCount += 1;
			if (execution.status === 'failed') currentSessionMetrics.failedToolCallCount += 1;
			sessionMetrics.set(execution.agent_call_session_id, currentSessionMetrics);

			incrementOperationBreakdown(operationBreakdown, execution);
			incrementProjectBreakdown(projectBreakdown, event);
			if (event.project_id) {
				touchedProjectIds.add(event.project_id);
			}

			const executionLatency = latencyMs(execution);
			if (executionLatency !== null) {
				toolLatencies.push(executionLatency);
			}

			if (!bucket) continue;
			bucket.tool_call_count += 1;
			if (isWriteExecution) bucket.write_count += 1;
			if (execution.status === 'succeeded') {
				bucket.successful_tool_call_count += 1;
				if (isWriteExecution) bucket.successful_write_count += 1;
			} else if (execution.status === 'failed') {
				bucket.failed_tool_call_count += 1;
				bucket.error_count += 1;
				if (isWriteExecution) bucket.failed_write_count += 1;
			}
		}

		for (const event of securityEvents) {
			const bucket = bucketForTimestamp(buckets, event.created_at);
			if (!bucket || !isSecurityProblem(event)) continue;
			if (event.outcome === 'denied' || event.outcome === 'blocked') {
				bucket.denied_count += 1;
			}
			if (event.event_type !== 'agent.write.failed') {
				bucket.error_count += 1;
			}
		}

		const activeSessionCount = sessions.filter((session) => session.status === 'active').length;
		const endedSessionCount = sessions.filter((session) => session.status === 'ended').length;
		const rejectedSessionCount = sessions.filter(
			(session) => session.status === 'rejected'
		).length;
		const successfulToolCallCount = executions.filter(
			(execution) => execution.status === 'succeeded'
		).length;
		const failedToolCallCount = executions.filter(
			(execution) => execution.status === 'failed'
		).length;
		const writeExecutions = executions.filter((execution) => isWriteOp(execution.op));
		const successfulWriteCount = writeExecutions.filter(
			(execution) => execution.status === 'succeeded'
		).length;
		const failedWriteCount = writeExecutions.filter(
			(execution) => execution.status === 'failed'
		).length;
		const deniedCount = securityEvents.filter(
			(event) => event.outcome === 'denied' || event.outcome === 'blocked'
		).length;
		const authFailureCount = securityEvents.filter(
			(event) => event.event_type === 'agent.auth.failed'
		).length;
		const extraSecurityProblemCount = securityEvents.filter(
			(event) => isSecurityProblem(event) && event.event_type !== 'agent.write.failed'
		).length;
		const latestExecutionActivity = executionEvents.reduce<string | null>(
			(current, event) => touchTimestamp(current, event.occurred_at),
			null
		);
		const latestSecurityProblem = securityEvents.reduce<string | null>(
			(current, event) =>
				isSecurityProblem(event) ? touchTimestamp(current, event.created_at) : current,
			null
		);
		const latestSessionActivity = sessions.reduce<string | null>(
			(current, session) => touchTimestamp(current, session.updated_at ?? session.started_at),
			null
		);

		const totals: BuildosAgentUsageTotals = {
			session_count: sessions.length,
			active_session_count: activeSessionCount,
			ended_session_count: endedSessionCount,
			rejected_session_count: rejectedSessionCount,
			tool_call_count: executions.length,
			successful_tool_call_count: successfulToolCallCount,
			failed_tool_call_count: failedToolCallCount,
			write_count: writeExecutions.length,
			successful_write_count: successfulWriteCount,
			failed_write_count: failedWriteCount,
			error_count: failedToolCallCount + extraSecurityProblemCount,
			denied_count: deniedCount,
			auth_failure_count: authFailureCount,
			project_count: touchedProjectIds.size,
			avg_session_duration_ms:
				sessionDurations.length > 0
					? Math.round(
							sessionDurations.reduce((sum, value) => sum + value, 0) /
								sessionDurations.length
						)
					: null,
			avg_tool_latency_ms:
				toolLatencies.length > 0
					? Math.round(
							toolLatencies.reduce((sum, value) => sum + value, 0) /
								toolLatencies.length
						)
					: null,
			last_activity_at: [
				caller.last_used_at,
				latestSessionActivity,
				latestExecutionActivity
			].reduce<string | null>((current, value) => touchTimestamp(current, value), null),
			last_error_at: latestSecurityProblem
		};

		const usageSessions: BuildosAgentUsageSession[] = sessions.map((session) => {
			const metrics = sessionMetrics.get(session.id) ?? {
				toolCallCount: 0,
				writeCount: 0,
				failedToolCallCount: 0
			};

			return {
				id: session.id,
				status: session.status,
				started_at: session.started_at,
				ended_at: session.ended_at,
				updated_at: session.updated_at,
				duration_ms: durationMs(session.started_at, session.ended_at),
				requested_scope_mode: scopeModeFromScope(session.requested_scope),
				granted_scope_mode: scopeModeFromScope(session.granted_scope),
				write_count: metrics.writeCount,
				tool_call_count: metrics.toolCallCount,
				failed_tool_call_count: metrics.failedToolCallCount,
				rejection_reason: session.rejection_reason
			};
		});

		return {
			caller: mapCallerSummary(caller, visibleProjectIds, usageByCallerId.get(caller.id)),
			range: {
				key: rangeKey,
				days,
				start_at: startIso,
				end_at: endIso
			},
			totals,
			time_series: Array.from(buckets.values()),
			operation_breakdown: finalizeOperationBreakdown(operationBreakdown).slice(0, 20),
			project_breakdown: Array.from(projectBreakdown.values())
				.sort((a, b) => b.tool_call_count - a.tool_call_count)
				.slice(0, 20),
			sessions: usageSessions.slice(0, 50),
			events: executionEvents
				.sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at))
				.slice(0, 75),
			security_events: securityEvents.map(summarizeSecurityEvent).slice(0, 50)
		};
	}

	async revokeForUser(
		userId: string,
		callerId: string
	): Promise<BuildosAgentCallerRevokeResponse> {
		if (!isValidUUID(callerId)) {
			throw new CallerProvisioningError('caller_id must be a valid UUID', 400);
		}

		const { data, error } = await this.admin
			.from('external_agent_callers')
			.update({ status: 'revoked' })
			.eq('id', callerId)
			.eq('user_id', userId)
			.select('*')
			.maybeSingle();

		if (error) {
			throw new CallerProvisioningError(
				'Failed to revoke external caller',
				500,
				error.message
			);
		}

		if (!data) {
			throw new CallerProvisioningError('External caller not found', 404);
		}

		await this.revokeOAuthArtifactsForCaller(userId, callerId);

		await logSecurityEvent(
			{
				eventType: 'agent.caller.revoked',
				category: 'agent',
				outcome: 'success',
				severity: 'medium',
				actorType: 'user',
				actorUserId: userId,
				externalAgentCallerId: callerId,
				targetType: 'external_agent_caller',
				targetId: callerId,
				metadata: {
					provider: (data as ExternalAgentCallerRecord).provider,
					callerKey: (data as ExternalAgentCallerRecord).caller_key
				}
			},
			{ ...this.securityEventOptions, supabase: this.admin }
		);

		return {
			caller: mapCallerSummary(data as ExternalAgentCallerRecord)
		};
	}

	private async revokeOAuthArtifactsForCaller(userId: string, callerId: string): Promise<void> {
		const now = new Date().toISOString();

		try {
			await Promise.all([
				this.admin
					.from('agent_oauth_grants')
					.update({ status: 'revoked' })
					.eq('user_id', userId)
					.eq('external_agent_caller_id', callerId),
				this.admin
					.from('agent_oauth_access_tokens')
					.update({ revoked_at: now })
					.eq('user_id', userId)
					.eq('external_agent_caller_id', callerId),
				this.admin
					.from('agent_oauth_refresh_tokens')
					.update({ revoked_at: now })
					.eq('user_id', userId)
					.eq('external_agent_caller_id', callerId)
			]);
		} catch (error) {
			console.error('[Agent Callers] Failed to revoke OAuth artifacts for caller:', {
				userId,
				callerId,
				error
			});
		}
	}

	private async resolveAllowedProjectIds(
		userId: string,
		requestedProjectIds: string[] | undefined
	): Promise<string[] | undefined> {
		if (requestedProjectIds === undefined) {
			return undefined;
		}

		const visibleProjects = await this.loadVisibleProjects(userId);
		const visibleProjectIds = new Set(visibleProjects.map((project) => project.id));

		for (const projectId of requestedProjectIds) {
			if (!visibleProjectIds.has(projectId)) {
				throw new CallerProvisioningError(
					'allowed_project_ids contains a project outside the user workspace',
					403,
					{ project_id: projectId }
				);
			}
		}

		return requestedProjectIds;
	}

	private async loadVisibleProjects(userId: string) {
		const actorId = await ensureActorId(this.admin, userId);
		return fetchProjectSummaries(this.admin, actorId);
	}

	private async loadGrantableCaller(
		userId: string,
		callerId: string
	): Promise<ExternalAgentCallerRecord> {
		if (!isValidUUID(callerId)) {
			throw new CallerProvisioningError('caller_id must be a valid UUID', 400);
		}
		const { data, error } = await this.admin
			.from('external_agent_callers')
			.select('*')
			.eq('id', callerId)
			.eq('user_id', userId)
			.maybeSingle();
		if (error) throw new CallerProvisioningError('Failed to load connector', 500);
		if (!data) throw new CallerProvisioningError('Connector not found', 404);
		const caller = data as ExternalAgentCallerRecord;
		if (caller.status === 'revoked') {
			throw new CallerProvisioningError(
				'This connector was revoked. Create a new key or reconnect instead.',
				409
			);
		}
		return caller;
	}

	private async loadActiveOAuthGrants(
		userId: string,
		callerId: string
	): Promise<ActiveOAuthGrant[]> {
		const { data, error } = await this.admin
			.from('agent_oauth_grants')
			.select('id, scope_mode, allowed_ops, allowed_project_ids, project_scope_mode')
			.eq('user_id', userId)
			.eq('external_agent_caller_id', callerId)
			.eq('status', 'active');
		if (error) throw new CallerProvisioningError('Failed to load OAuth grants', 500);
		const grants = (data ?? []) as ActiveOAuthGrant[];
		if (grants.length === 0) {
			throw new CallerProvisioningError(
				'This OAuth connector has no active grant. Reconnect it to change access.',
				409
			);
		}
		return grants;
	}

	private async resolveGrantedScope(params: {
		userId: string;
		callerId: string;
		oauthGrantId?: string;
		projectScopeMode: BuildosAgentProjectScopeMode;
		scopeMode: 'read_only' | 'read_write';
	}): Promise<{ project_ids: Set<string>; write_project_ids: Set<string> }> {
		const scope = await resolveEffectiveAgentProjectScope({
			admin: this.admin,
			userId: params.userId,
			callerId: params.callerId,
			oauthGrantId: params.oauthGrantId,
			projectScopeMode: params.projectScopeMode,
			scope: { mode: params.scopeMode }
		});
		return {
			project_ids: new Set(scope.project_ids),
			write_project_ids: new Set(scope.write_project_ids)
		};
	}

	/** Drops ids that "all standard projects" already includes. */
	private async dropInheritedProjectIds(userId: string, projectIds: string[]): Promise<string[]> {
		if (projectIds.length === 0) return projectIds;
		const visibleProjects = await this.loadVisibleProjects(userId);
		const sharedIds = new Set(
			visibleProjects.filter((project) => project.is_shared).map((project) => project.id)
		);
		const { data, error } = await this.admin
			.from('onto_projects')
			.select('id, external_agent_access')
			.in('id', projectIds);
		if (error) {
			throw new CallerProvisioningError('Failed to load project connector settings', 500);
		}
		const standardIds = new Set(
			((data ?? []) as Array<{ id?: unknown; external_agent_access?: unknown }>)
				.filter((row) => row.external_agent_access === 'standard')
				.map((row) => String(row.id))
		);
		return projectIds.filter((id) => sharedIds.has(id) || !standardIds.has(id));
	}

	private async loadUsageForCallers(
		userId: string,
		callers: ExternalAgentCallerRecord[],
		projectNameById: Map<string, string>
	): Promise<Map<string, BuildosAgentCallerUsageSummary>> {
		const usageByCallerId = new Map<string, UsageAccumulator>(
			callers.map((caller) => [caller.id, createUsageAccumulator(caller)])
		);
		const callerIds = callers.map((caller) => caller.id);

		if (callerIds.length === 0) {
			return new Map();
		}

		const [sessionsResult, executionsResult] = await Promise.all([
			this.admin
				.from('agent_call_sessions')
				.select('id, external_agent_caller_id, status, started_at, ended_at, updated_at')
				.eq('user_id', userId)
				.in('external_agent_caller_id', callerIds)
				.order('started_at', { ascending: false })
				.limit(500),
			this.admin
				.from('agent_call_tool_executions')
				.select(
					'id, agent_call_session_id, external_agent_caller_id, user_id, op, status, args, response_payload, error_payload, entity_kind, entity_id, started_at, completed_at, created_at, updated_at'
				)
				.eq('user_id', userId)
				.in('external_agent_caller_id', callerIds)
				.order('created_at', { ascending: false })
				.limit(500)
		]);

		if (sessionsResult.error) {
			console.warn('[CallerProvisioningService] Failed to load agent call sessions usage', {
				userId,
				error: sessionsResult.error
			});
		} else {
			for (const session of (sessionsResult.data ?? []) as Array<
				Pick<
					AgentCallSessionRecord,
					'external_agent_caller_id' | 'started_at' | 'updated_at'
				>
			>) {
				const accumulator = usageByCallerId.get(session.external_agent_caller_id);
				if (!accumulator) continue;
				addSessionToUsage(accumulator, session);
			}
		}

		if (executionsResult.error) {
			console.warn('[CallerProvisioningService] Failed to load agent tool usage', {
				userId,
				error: executionsResult.error
			});
		} else {
			for (const execution of (executionsResult.data ??
				[]) as AgentCallToolExecutionUsageRow[]) {
				const accumulator = usageByCallerId.get(execution.external_agent_caller_id);
				if (!accumulator) continue;
				addExecutionToUsage(accumulator, execution, projectNameById);
			}
		}

		return new Map(
			Array.from(usageByCallerId.entries()).map(([callerId, accumulator]) => [
				callerId,
				finalizeUsageAccumulator(accumulator)
			])
		);
	}
}
