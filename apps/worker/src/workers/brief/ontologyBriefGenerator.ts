// apps/worker/src/workers/brief/ontologyBriefGenerator.ts
/**
 * Ontology-based Daily Brief Generator
 * Replaces legacy brief generation with goal-centric ontology data.
 *
 * Spec Reference: /docs/specs/DAILY_BRIEF_ONTOLOGY_MIGRATION_SPEC.md
 */

import { supabase } from '../../lib/supabase.js';
import type { BriefJobData } from '../shared/queueUtils.js';
import {
	DEEPSEEK_V4_FLASH_MODEL,
	GPT_6_LUNA_MODEL,
	XIAOMI_MIMO_V26_FLASH_MODEL
} from '@buildos/smart-llm';
import { format, parseISO, subDays } from 'date-fns';
import { toZonedTime } from 'date-fns-tz';
import { getHoliday } from '../../lib/utils/holiday-finder.js';
import { SmartLLMService } from '../../lib/services/smart-llm-service.js';
import { OntologyBriefDataLoader, getWorkMode } from './ontologyBriefDataLoader.js';
import { formatWorkspaceLooseEnds, isWorkspaceProjectRow } from './workspaceBriefSection.js';
import { formatBuilderFollowsSection } from './builderFollowsBriefSection.js';
import { formatOthersActivitySection } from './othersActivityBriefSection.js';
import {
	OntologyAnalysisPrompt,
	OntologyExecutiveSummaryPrompt,
	OntologyProjectBriefPrompt,
	OntologyReengagementPrompt,
	compareProjectsForPromptInclusion
} from './ontologyPrompts.js';
import { formatCalendarSection, formatProjectCalendarItems } from './calendarBriefFormatting.js';
import {
	type BriefPriorityAction,
	buildProjectEntityHref,
	extractPriorityActions,
	formatPriorityActionMarkdown
} from './priorityActionFormatting.js';
import type {
	GoalProgress,
	OntoProjectWithRelations,
	OntoTask,
	OntologyBriefData,
	OntologyBriefMetadata,
	OntologyProjectBriefRow,
	ProjectActivityEntry,
	ProjectBriefData,
	ProjectRecentChange
} from './ontologyBriefTypes.js';
import type { YesterdayPlanItem } from './ontologyPrompts.js';
import {
	type PreviousProjectWriteup,
	type ProjectWriteupGenerationMode,
	type ProjectWriteupReuseDecision,
	computeProjectWriteupInputHash,
	decideProjectWriteupReuse,
	loadPreviousProjectWriteups
} from './projectWriteupReuse.js';
import { refreshTodayWaitingItems } from './todayWaitingItems.js';

// ============================================================================
// TYPES
// ============================================================================

export interface OntologyDailyBriefResult {
	status: 'generated';
	id: string;
	userId: string;
	actorId: string;
	briefDate: string;
	executiveSummary: string;
	llmAnalysis: string | null;
	priorityActions: string[];
	metadata: OntologyBriefMetadata;
	generationStatus: string;
	projectBriefIds: string[];
}

export interface OntologyDailyBriefSkippedResult {
	status: 'skipped_no_projects';
	userId: string;
	actorId: string;
	briefDate: string;
}

export type OntologyDailyBriefGenerationResult =
	| OntologyDailyBriefResult
	| OntologyDailyBriefSkippedResult;

// statusLine, recentChangeSummary and calendarSummary were written by the model and
// stored on every write-up but read nowhere (web, mobile or worker), and nextAction
// was read here but never asked for. All four are gone from the contract.
interface ProjectBriefLLMResponse {
	briefMarkdown?: string;
	nextStepShort?: string;
	nextStepLong?: string;
}

const PROJECT_BRIEF_MODELS = [DEEPSEEK_V4_FLASH_MODEL, XIAOMI_MIMO_V26_FLASH_MODEL] as const;
/**
 * Project write-ups ran with hidden reasoning on and no cap (prod, 30 days to
 * 2026-11-14): reasoning was 78% of output tokens, two calls burned the whole 8,192
 * default and failed, and four held a slot until the 120 s default timeout. A
 * finished write-up is well under 1,000 tokens.
 */
const PROJECT_BRIEF_MAX_TOKENS = 2_000;
const PROJECT_BRIEF_TIMEOUT_MS = 45_000;
/**
 * Executive summary, analysis and re-engagement writers (DJ 2026-09-25, tasker
 * 108 side-by-side on his real brief): GPT-6 Luna wrote the most grounded summary
 * in ~7 s for ~$0.0006, about a tenth of Gemini 3.7 Flash, which is no longer used.
 * DeepSeek V4 Flash is the fallback. Reasoning shares `maxTokens`: at the old
 * 600-token cap 22 of 22 Gemini executive summaries (prod, 2026-09-12..25) stopped
 * mid-sentence. The caps below leave room for reasoning plus a full answer; only
 * generated tokens are billed.
 */
const DAILY_BRIEF_WRITING_MODELS = [GPT_6_LUNA_MODEL, DEEPSEEK_V4_FLASH_MODEL] as const;
const EXECUTIVE_SUMMARY_MAX_TOKENS = 1_500;
const REENGAGEMENT_MAX_TOKENS = 2_500;
const ANALYSIS_MAX_TOKENS = 3_000;
const BRIEF_ENTITY_RECORDING_TIMEOUT_MS = 5_000;
const TODAY_WAITING_ITEMS_TIMEOUT_MS = 45_000;
const PROJECT_BRIEF_GENERATION_CONCURRENCY = 3;
/** How many priority actions the brief prints under "Start Here". */
const START_HERE_ACTION_COUNT = 3;
const ACTIVE_PROJECT_STATES = ['planning', 'active'] as const;

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

function throwIfAborted(signal?: AbortSignal): void {
	if (!signal?.aborted) return;
	throw signal.reason instanceof Error
		? signal.reason
		: new Error('Daily Brief generation was cancelled.');
}

function getDateInTimezone(timestamp: string | Date, timezone: string): string {
	const date = typeof timestamp === 'string' ? parseISO(timestamp) : timestamp;
	const zonedDate = toZonedTime(date, timezone);
	return format(zonedDate, 'yyyy-MM-dd');
}

function formatDate(dateStr: string): string {
	const date = parseISO(dateStr + 'T00:00:00');
	return format(date, 'MMM d, yyyy');
}

function normalizePlanMatchText(value: string): string {
	return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

function findTaskReferencedByAction(
	action: string,
	projectsData: OntoProjectWithRelations[]
): { task: OntoTask; projectName: string } | null {
	const normalizedAction = normalizePlanMatchText(action);
	let bestMatch: { task: OntoTask; projectName: string } | null = null;

	for (const project of projectsData) {
		for (const task of project.tasks) {
			const normalizedTitle = normalizePlanMatchText(task.title);
			if (normalizedTitle.length < 3 || !normalizedAction.includes(normalizedTitle)) {
				continue;
			}
			if (!bestMatch || task.title.length > bestMatch.task.title.length) {
				bestMatch = { task, projectName: project.project.name };
			}
		}
	}

	return bestMatch;
}

export async function loadYesterdayPlanContinuity(
	userId: string,
	briefDate: string,
	projectsData: OntoProjectWithRelations[]
): Promise<YesterdayPlanItem[]> {
	const yesterday = format(subDays(parseISO(`${briefDate}T00:00:00`), 1), 'yyyy-MM-dd');
	const { data, error } = await supabase
		.from('ontology_daily_briefs')
		.select('priority_actions')
		.eq('user_id', userId)
		.eq('brief_date', yesterday)
		.eq('generation_status', 'completed')
		.maybeSingle();

	if (error) {
		console.warn('[OntologyBrief] Failed to load yesterday priority actions:', error);
		return [];
	}

	const actions = Array.isArray(data?.priority_actions)
		? data.priority_actions.filter((action): action is string => typeof action === 'string')
		: [];

	return actions.slice(0, 5).map((action) => {
		const match = findTaskReferencedByAction(action, projectsData);
		if (!match) {
			return {
				action,
				status: 'unknown',
				taskTitle: null,
				projectName: null
			};
		}

		return {
			action,
			status: match.task.state_key === 'done' ? 'done' : 'still_open',
			taskTitle: match.task.title,
			projectName: match.projectName
		};
	});
}

// User-written text (titles, names, requirement text) is escaped as markdown text, including
// angle brackets so no inline HTML reaches the brief or the brief email.
function escapeMarkdownLinkLabel(label: string): string {
	return label.replace(/([\\[\]*<>])/g, '\\$1');
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
	let timeout: NodeJS.Timeout | null = null;
	const timeoutPromise = new Promise<T>((_, reject) => {
		timeout = setTimeout(() => {
			reject(new Error(`${label} timed out after ${timeoutMs}ms`));
		}, timeoutMs);
	});

	return Promise.race([promise, timeoutPromise]).finally(() => {
		if (timeout) clearTimeout(timeout);
	});
}

function formatGoalTargetSummary(goal: GoalProgress): string | null {
	if (!goal.targetDate) return null;

	const formattedDate = formatDate(goal.targetDate);
	if (goal.targetDaysAway === null) {
		return `Target: ${formattedDate}`;
	}
	if (goal.targetDaysAway === 0) {
		return `Target: ${formattedDate} (today)`;
	}
	if (goal.targetDaysAway > 0) {
		const dayLabel = goal.targetDaysAway === 1 ? 'day' : 'days';
		return `Target: ${formattedDate} (in ${goal.targetDaysAway} ${dayLabel})`;
	}

	const overdueDays = Math.abs(goal.targetDaysAway);
	const overdueLabel = overdueDays === 1 ? 'day' : 'days';
	return `Target: ${formattedDate} (${overdueDays} ${overdueLabel} overdue)`;
}

function getTaskStatusIcon(task: OntoTask): string {
	const state = task.state_key;
	if (state === 'done') return '✅';
	if (state === 'in_progress') return '🔄';
	if (state === 'blocked') return '🚫';
	if (task.due_at) return '📅';
	return '📌';
}

function formatActivityEntityType(entityType: string): string {
	const mapping: Record<string, string> = {
		task: 'task',
		goal: 'goal',
		plan: 'plan',
		milestone: 'milestone',
		document: 'document',
		risk: 'risk',
		requirement: 'requirement',
		source: 'source',
		edge: 'relationship',
		project: 'project',
		member: 'member',
		invite: 'invite'
	};

	return mapping[entityType] || entityType.replace(/_/g, ' ');
}

function formatActivityEntry(entry: ProjectActivityEntry): string {
	const actor = entry.actorName || 'Someone';
	const action = entry.action || 'updated';
	const entityType = formatActivityEntityType(entry.entityType || 'item');
	const label = entry.entityLabel ? ` "${entry.entityLabel}"` : '';
	return `${actor} ${action} ${entityType}${label}`;
}

function formatRecentChangeEntry(change: ProjectRecentChange): string {
	const actor = change.actorName ? ` by ${change.actorName}` : '';
	return `- ${change.kind} ${change.action}: ${change.title}${actor}`;
}

function sanitizeNextStepShort(value: string | null | undefined): string | null {
	const text = value?.replace(/\s+/g, ' ').trim();
	return text ? text.slice(0, 120) : null;
}

function sanitizeNextStepLong(value: string | null | undefined): string | null {
	const text = value?.replace(/\s+/g, ' ').trim();
	return text ? text.slice(0, 600) : null;
}

function countGoalsAtRisk(project: ProjectBriefData): number {
	return project.goals.filter((goal) => goal.status === 'at_risk' || goal.status === 'behind')
		.length;
}

function normalizeActivityEntityType(entityType: string): string {
	return entityType.replace(/^onto_/, '').replace(/s$/, '');
}

function countDistinctChangeSignals(project: ProjectBriefData): number {
	const changedEntities = new Set<string>();

	for (const change of project.recentChanges) {
		changedEntities.add(`${change.kind}:${change.id}`);
	}

	for (const task of project.recentlyUpdatedTasks) {
		changedEntities.add(`task:${task.id}`);
	}

	for (const entry of project.activityLogs) {
		changedEntities.add(`${normalizeActivityEntityType(entry.entityType)}:${entry.entityId}`);
	}

	return changedEntities.size;
}

export function getProjectLlmBriefDecision(project: ProjectBriefData): {
	shouldUseLlm: boolean;
	score: number;
	reasons: string[];
	changeCount: number;
	rawChangeSignalCount: number;
	weeklyCommitmentCount: number;
} {
	const changeCount = countDistinctChangeSignals(project);
	const rawChangeSignalCount =
		project.recentChanges.length +
		project.recentlyUpdatedTasks.length +
		project.activityLogs.length;
	const weeklyCommitmentCount =
		project.todaysTasks.length +
		project.upcomingTasks.length +
		project.calendarToday.length +
		project.calendarUpcoming.length;
	const goalsAtRisk = countGoalsAtRisk(project);
	const highAttentionCount =
		project.blockedTasks.length + project.unblockingTasks.length + goalsAtRisk;

	const score =
		project.todaysTasks.length * 4 +
		project.calendarToday.length * 4 +
		project.blockedTasks.length * 3 +
		project.unblockingTasks.length * 3 +
		goalsAtRisk * 3 +
		project.upcomingTasks.length * 2 +
		project.calendarUpcoming.length * 2 +
		changeCount * 2;

	const reasons: string[] = [];
	if (project.todaysTasks.length > 0) reasons.push('tasks_today');
	if (project.calendarToday.length > 0) reasons.push('calendar_today');
	if (project.blockedTasks.length > 0) reasons.push('blocked_tasks');
	if (project.unblockingTasks.length > 0) reasons.push('unblocking_tasks');
	if (goalsAtRisk > 0) reasons.push('goals_at_risk');
	if (highAttentionCount >= 2) reasons.push('multiple_attention_items');
	if (weeklyCommitmentCount >= 2) reasons.push('multiple_weekly_commitments');
	if (weeklyCommitmentCount >= 1 && changeCount >= 1) reasons.push('commitment_with_change');
	if (changeCount >= 3) reasons.push('high_recent_change_volume');

	return {
		shouldUseLlm: reasons.length > 0,
		score,
		reasons,
		changeCount,
		rawChangeSignalCount,
		weeklyCommitmentCount
	};
}

async function mapWithConcurrency<T, R>(
	items: T[],
	concurrency: number,
	mapper: (item: T, index: number) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
	const results = new Array<PromiseSettledResult<R>>(items.length);
	let nextIndex = 0;

	const workerCount = Math.min(Math.max(1, concurrency), items.length);
	const workers = Array.from({ length: workerCount }, async () => {
		while (nextIndex < items.length) {
			const currentIndex = nextIndex;
			nextIndex += 1;
			try {
				results[currentIndex] = {
					status: 'fulfilled',
					value: await mapper(items[currentIndex], currentIndex)
				};
			} catch (reason) {
				results[currentIndex] = { status: 'rejected', reason };
			}
		}
	});

	await Promise.all(workers);
	return results;
}

export function normalizeLLMProjectBriefMarkdown(
	project: ProjectBriefData,
	response: ProjectBriefLLMResponse
): string | null {
	const raw = typeof response.briefMarkdown === 'string' ? response.briefMarkdown.trim() : '';
	if (!raw) return null;

	const expectedHeading = `## [${project.project.name}](/projects/${project.project.id})`;
	if (raw.startsWith('## ')) {
		return raw;
	}

	const withoutTopHeading = raw.replace(/^# .+(\r?\n)+/, '').trim();
	return `${expectedHeading}\n\n${withoutTopHeading}`;
}

// ============================================================================
// PROGRESS TRACKING
// ============================================================================

async function updateProgress(
	briefId: string | null,
	progress: { step: string; progress: number },
	jobId?: string
): Promise<void> {
	// A project-eligibility preflight runs before a brief row exists. Keep queue
	// progress current without creating a placeholder brief that may immediately
	// become a failed empty-state record.
	if (briefId) {
		await supabase
			.from('ontology_daily_briefs')
			.update({
				updated_at: new Date().toISOString()
			})
			.eq('id', briefId);
	}

	// Also update job metadata if job ID is provided
	if (jobId) {
		const { data: currentJob } = await supabase
			.from('queue_jobs')
			.select('metadata')
			.eq('queue_job_id', jobId)
			.single();

		const metaData: Record<string, unknown> = currentJob?.metadata
			? (currentJob.metadata as Record<string, unknown>)
			: {};

		await supabase
			.from('queue_jobs')
			.update({
				metadata: { ...metaData, generation_progress: progress },
				updated_at: new Date().toISOString()
			})
			.eq('queue_job_id', jobId);
	}
}

// ============================================================================
// PROJECT BRIEF GENERATION
// ============================================================================

/** The one-line health read at the top of a template (non-AI) project write-up. */
export function formatProjectStatusLine(project: ProjectBriefData): string {
	const goalsAtRisk = project.goals.filter(
		(g) =>
			g.goal.state_key !== 'achieved' &&
			g.goal.state_key !== 'abandoned' &&
			(g.status === 'at_risk' || g.status === 'behind')
	);
	const todayCount = project.todaysTasks.length;
	const blockedCount = project.blockedTasks.length;
	const openCount = project.openTaskCount ?? 0;

	if (blockedCount > 0 && goalsAtRisk.length > 0) {
		return `🔴 **Needs attention**: ${blockedCount} blocked, ${goalsAtRisk.length} goal${goalsAtRisk.length > 1 ? 's' : ''} at risk`;
	}
	if (blockedCount > 0) {
		return `⚠️ **${blockedCount} blocked task${blockedCount > 1 ? 's' : ''}**: resolve to keep momentum`;
	}
	if (goalsAtRisk.length > 0) {
		return `⚠️ **${goalsAtRisk.length} goal${goalsAtRisk.length > 1 ? 's' : ''} at risk**: check progress`;
	}
	if (todayCount > 0) {
		return `✅ **On track**: ${todayCount} task${todayCount > 1 ? 's' : ''} today`;
	}
	if (project.thisWeekTasks.length > 0) {
		return `📅 **${project.thisWeekTasks.length} tasks this week**: nothing urgent today`;
	}
	// Nothing dated this week is not the same as nothing to do: in prod (7 days to
	// 2026-11-14) 121 of 143 "No active tasks" lines sat on projects with open tasks.
	if (openCount > 0) {
		return `📋 **${openCount} open task${openCount > 1 ? 's' : ''}**: none dated this week`;
	}
	return `📭 **No active tasks**: project may need planning`;
}

function formatOntologyProjectBrief(project: ProjectBriefData, _timezone: string): string {
	const projectId = project.project.id;
	const projectName = project.project.name;
	let brief = `## [${projectName}](/projects/${projectId})\n\n`;

	// Project Status One-Liner - health indicator at a glance
	const activeGoals = project.goals.filter(
		(g) => g.goal.state_key !== 'achieved' && g.goal.state_key !== 'abandoned'
	);
	brief += `${formatProjectStatusLine(project)}\n\n`;

	// Calendar - project-specific commitments
	if (project.calendarToday.length > 0 || project.calendarUpcoming.length > 0) {
		brief += `### Calendar\n`;
		if (project.calendarToday.length > 0) {
			brief += `**Today**\n`;
			brief += `${formatProjectCalendarItems(project.calendarToday, false)}\n`;
		}
		if (project.calendarUpcoming.length > 0) {
			brief += `${project.calendarToday.length > 0 ? '\n' : ''}**Upcoming**\n`;
			brief += `${formatProjectCalendarItems(project.calendarUpcoming, true)}\n`;
		}
		brief += '\n';
	}

	// Recent Changes - documents/goals/plans/events/tasks updated in this project
	if (project.recentChanges.length > 0) {
		brief += `### Recent Changes\n`;
		for (const change of project.recentChanges.slice(0, 5)) {
			brief += `${formatRecentChangeEntry(change)}\n`;
		}
		brief += '\n';
	}

	// Goal Progress Section - only show if there are active goals
	if (activeGoals.length > 0) {
		brief += `### Goal Progress\n`;
		for (const goal of activeGoals) {
			const targetSummary = formatGoalTargetSummary(goal);
			const statusEmoji =
				goal.status === 'on_track'
					? '✅'
					: goal.status === 'at_risk'
						? '⚠️'
						: goal.status === 'behind'
							? '🔴'
							: '';
			const statusPrefix = statusEmoji ? `${statusEmoji} ` : '';
			const targetSuffix = targetSummary ? ` - ${targetSummary}` : '';
			brief += `- ${statusPrefix}**${goal.goal.name}**${targetSuffix}\n`;
		}
		brief += '\n';
	}

	const activePlans = project.plans.filter((p) => p.state_key !== 'completed');
	if (activePlans.length > 0) {
		brief += `### Active Plans\n`;
		for (const plan of activePlans.slice(0, 3)) {
			const description = plan.description ? ` - ${plan.description}` : '';
			brief += `- **${plan.name}** (${plan.state_key})${description}\n`;
		}
		brief += '\n';
	}

	if (project.documents.length > 0) {
		brief += `### Recent Documents\n`;
		for (const document of project.documents.slice(0, 3)) {
			const description = document.description ? ` - ${document.description}` : '';
			brief += `- **${document.title || 'Untitled document'}**${description}\n`;
		}
		brief += '\n';
	}

	// Today's Tasks - only show if there are tasks for today
	if (project.todaysTasks.length > 0) {
		brief += `### Today's Work\n`;
		for (const task of project.todaysTasks) {
			const icon = getTaskStatusIcon(task);
			const workMode = getWorkMode(task.type_key);
			const workModeStr = workMode ? ` [${workMode}]` : '';
			brief += `- ${icon} [${task.title}](/projects/${projectId}/tasks/${task.id})${workModeStr}\n`;
		}
		brief += '\n';
	}

	// Blocked Tasks with context - explain why they matter
	if (project.blockedTasks.length > 0) {
		brief += `### 🚫 Blocked (${project.blockedTasks.length})\n`;
		for (const task of project.blockedTasks.slice(0, 3)) {
			// Check if this blocked task is blocking others
			const isBlockingOthers = project.unblockingTasks.some((ut) => ut.id === task.id);
			const context = isBlockingOthers ? ': *blocking other work*' : '';
			brief += `- [${task.title}](/projects/${projectId}/tasks/${task.id})${context}\n`;
		}
		if (project.blockedTasks.length > 3) {
			brief += `- ... and ${project.blockedTasks.length - 3} more\n`;
		}
		brief += '\n';
	}

	// Unblocking Tasks - high-impact work
	if (project.unblockingTasks.length > 0) {
		const unblockedCount = project.unblockingTasks.length;
		brief += `### ⚡ Unblocking Work (${unblockedCount})\n`;
		brief += `*Completing these unblocks other tasks:*\n`;
		for (const task of project.unblockingTasks.slice(0, 3)) {
			brief += `- [${task.title}](/projects/${projectId}/tasks/${task.id})\n`;
		}
		brief += '\n';
	}

	// Next Milestone - important for deadline awareness
	if (project.nextMilestone) {
		brief += `### 🎯 Next Milestone\n`;
		brief += `${project.nextMilestone}\n\n`;
	}

	// Next Steps - only if there are any
	if (project.nextSteps.length > 0) {
		brief += `### Next Steps\n`;
		for (const step of project.nextSteps) {
			brief += `- ${step}\n`;
		}
		brief += '\n';
	}

	// Recent Activity - condensed, only if meaningful
	if (project.activityLogs.length > 0) {
		brief += `### Recent Activity\n`;
		for (const entry of project.activityLogs.slice(0, 2)) {
			brief += `- ${formatActivityEntry(entry)}\n`;
		}
		brief += '\n';
	}

	return brief;
}

/** The fingerprint is an optimisation; if it cannot be computed the write-up is written fresh. */
function safeProjectWriteupInputHash(
	project: ProjectBriefData,
	briefDate: string,
	timezone: string
): string | null {
	try {
		return computeProjectWriteupInputHash(project, briefDate, timezone);
	} catch (error) {
		console.warn(
			`[OntologyBrief] Could not fingerprint project ${project.project.id}; writing it fresh`,
			error
		);
		return null;
	}
}

/**
 * Writes and saves one project's write-up.
 *
 * `previousWriteup` is the project's most recent stored write-up. When it was written
 * from the same inputs as today's (equal hash) and is less than a week old, it is used
 * again: no model call, and the project's next step is left alone.
 */
export async function generateOntologyProjectBrief(
	dailyBriefId: string,
	project: ProjectBriefData,
	timezone: string,
	userId: string,
	briefDate: string,
	signal?: AbortSignal,
	previousWriteup?: PreviousProjectWriteup | null
): Promise<OntologyProjectBriefRow> {
	throwIfAborted(signal);
	const fallbackBriefContent = formatOntologyProjectBrief(project, timezone);
	let briefContent = fallbackBriefContent;
	let generationMode: ProjectWriteupGenerationMode = 'deterministic_fallback';
	let llmModelUsed: string | null = null;
	let llmCost: number | null = null;
	let llmNextStepShort: string | null = null;
	let llmNextStepLong: string | null = null;
	let llmSkippedReason: string | null = null;
	let nextStepPersisted = false;
	let nextStepKept = false;
	let writeupReusedFromDate: string | null = null;
	const llmDecision = getProjectLlmBriefDecision(project);
	// Template write-ups cost nothing to rebuild, so only model write-ups are hashed.
	let inputHash = llmDecision.shouldUseLlm
		? safeProjectWriteupInputHash(project, briefDate, timezone)
		: null;
	const reuseDecision: ProjectWriteupReuseDecision | null = inputHash
		? decideProjectWriteupReuse({ inputHash, briefDate, previous: previousWriteup })
		: null;
	/** 'reused', or why the write-up was written fresh. Null for template write-ups. */
	const writeupReuse = !reuseDecision
		? null
		: reuseDecision.reuse
			? 'reused'
			: reuseDecision.reason;

	if (!llmDecision.shouldUseLlm) {
		llmSkippedReason = 'low_signal_project';
	} else if (reuseDecision?.reuse) {
		// Nothing the write-up is written from has changed: show the same write-up and
		// leave the project's next step exactly as it is.
		briefContent = reuseDecision.briefContent;
		generationMode = 'reused';
		writeupReusedFromDate = reuseDecision.writtenForDate;
		llmSkippedReason = 'unchanged_since_last_writeup';
	} else {
		try {
			const llmService = new SmartLLMService({
				httpReferer: (process.env.PUBLIC_APP_URL || 'https://build-os.com').trim(),
				appName: 'BuildOS Ontology Brief Worker'
			});

			const response = await llmService.getJSONResponse<ProjectBriefLLMResponse>({
				systemPrompt: OntologyProjectBriefPrompt.getSystemPrompt(),
				userPrompt: OntologyProjectBriefPrompt.buildUserPrompt({
					date: briefDate,
					timezone,
					project
				}),
				userId,
				signal,
				profile: 'custom',
				model: PROJECT_BRIEF_MODELS[0],
				models: [...PROJECT_BRIEF_MODELS],
				temperature: 0.25,
				maxTokens: PROJECT_BRIEF_MAX_TOKENS,
				timeoutMs: PROJECT_BRIEF_TIMEOUT_MS,
				reasoning: { enabled: false },
				requirements: {
					maxCost: 0.04,
					minAccuracy: 4.3
				},
				operationType: 'daily_brief_project_brief',
				validation: {
					retryOnParseError: true,
					maxRetries: 1,
					allowTruncatedJsonRecovery: true
				},
				metadata: {
					ontologyDailyBriefId: dailyBriefId,
					ontologyProjectId: project.project.id,
					briefDate,
					model_policy: 'project_brief_model_order',
					primary_model: PROJECT_BRIEF_MODELS[0],
					fallback_model_count: PROJECT_BRIEF_MODELS.length
				},
				onUsage: (usage) => {
					llmModelUsed = usage.model;
					llmCost = (llmCost ?? 0) + usage.totalCost;
				}
			});
			throwIfAborted(signal);

			const normalized = normalizeLLMProjectBriefMarkdown(project, response);
			if (normalized) {
				briefContent = normalized;
				generationMode = 'llm';
			}
			llmNextStepShort = sanitizeNextStepShort(response.nextStepShort);
			llmNextStepLong = sanitizeNextStepLong(response.nextStepLong) || llmNextStepShort;

			// The model is told to return the current next step unchanged when it is
			// still right. Then there is nothing to save: the project page keeps its
			// text, its "updated" time and who wrote it.
			nextStepKept =
				Boolean(llmNextStepShort) &&
				llmNextStepShort === sanitizeNextStepShort(project.project.next_step_short) &&
				llmNextStepLong === sanitizeNextStepLong(project.project.next_step_long);

			// In a project someone else owns, the write-up sees only the reader's tasks,
			// so it must not rewrite the project's shared next step from that slice.
			if (llmNextStepShort && !nextStepKept && !project.tasksScopedToReader) {
				const now = new Date().toISOString();
				const { data: persistedProject, error: nextStepError } = await supabase
					.from('onto_projects')
					// No updated_at: an AI next step is not project activity, and the
					// onto_projects trigger keeps the old stamp (20260925180000).
					.update({
						next_step_short: llmNextStepShort,
						next_step_long: llmNextStepLong,
						next_step_source: 'ai',
						next_step_updated_at: now
					})
					.eq('id', project.project.id)
					.in('state_key', ACTIVE_PROJECT_STATES)
					.is('deleted_at', null)
					.is('archived_at', null)
					.select('id')
					.maybeSingle();

				if (nextStepError) {
					console.warn(
						`[OntologyBrief] Failed to persist LLM next step for project ${project.project.id}`,
						nextStepError
					);
				}

				nextStepPersisted = Boolean(persistedProject) && !nextStepError;
				project.project.next_step_short = llmNextStepShort;
				project.project.next_step_long = llmNextStepLong;
				project.project.next_step_source = 'ai';
				project.project.next_step_updated_at = now;
				project.nextSteps = [llmNextStepShort, llmNextStepLong].filter(
					(step): step is string => Boolean(step)
				);
				// The next step is one of the hashed inputs. Store the hash of the inputs
				// as tomorrow will load them (with the step just saved), or this write-up
				// would count as "changed" tomorrow because of its own save.
				inputHash = safeProjectWriteupInputHash(project, briefDate, timezone);
			}
		} catch (error) {
			throwIfAborted(signal);
			console.warn(
				`[OntologyBrief] Project brief LLM generation failed for project ${project.project.id}; using deterministic fallback`,
				error
			);
		}
	}

	if (generationMode === 'deterministic_fallback' && llmNextStepShort) {
		briefContent = formatOntologyProjectBrief(project, timezone);
	}

	const metadata = {
		todaysTaskCount: project.todaysTasks.length,
		thisWeekTaskCount: project.thisWeekTasks.length,
		blockedTaskCount: project.blockedTasks.length,
		activeGoalsCount: project.goals.filter(
			(g) => g.goal.state_key !== 'achieved' && g.goal.state_key !== 'abandoned'
		).length,
		requirementsCount: project.requirements.length,
		hasNextMilestone: !!project.nextMilestone,
		activePlanId: project.activePlan?.id || null,
		calendarTodayCount: project.calendarToday.length,
		calendarUpcomingCount: project.calendarUpcoming.length,
		recentChangeCount: project.recentChanges.length,
		documentCount: project.documents.length,
		planCount: project.plans.length,
		generationMode,
		llmModelUsed,
		llmCost,
		llmNextStepShort,
		llmNextStepLong,
		nextStepPersisted,
		nextStepKept,
		llmSkippedReason,
		llmDecision,
		// Reuse bookkeeping (see projectWriteupReuse.ts). `inputHash` is what the next
		// brief compares against; `writeupReusedFromDate` is the brief date the reused
		// text was written for, carried forward so the weekly refresh counts from it.
		inputHash,
		writeupReused: generationMode === 'reused',
		writeupReusedFromDate,
		writeupReuse,
		recentChanges: project.recentChanges.slice(0, 8),
		calendarToday: project.calendarToday.slice(0, 5),
		calendarUpcoming: project.calendarUpcoming.slice(0, 5)
	};

	throwIfAborted(signal);
	const { data: savedBrief, error } = await supabase
		.from('ontology_project_briefs')
		.upsert(
			{
				daily_brief_id: dailyBriefId,
				project_id: project.project.id,
				brief_content: briefContent,
				metadata,
				updated_at: new Date().toISOString()
			},
			{
				onConflict: 'daily_brief_id,project_id'
			}
		)
		.select()
		.single();

	if (error) {
		throw new Error(`Failed to save ontology project brief: ${error.message}`);
	}

	return savedBrief as OntologyProjectBriefRow;
}

// ============================================================================
// MAIN BRIEF GENERATION
// ============================================================================

/**
 * The one-line day read under the Executive Brief.
 *
 * "Clear day" is only for a day with nothing scheduled AND nothing overdue or
 * blocked: the 2026-11-13 brief printed it directly under a summary about overdue
 * work. Overdue work is named without a total (DJ: overdue totals read as shame).
 */
export function formatDayLine(
	briefData: Pick<OntologyBriefData, 'todaysTasks' | 'projects' | 'blockedTasks' | 'overdueTasks'>
): string {
	const taskCount = briefData.todaysTasks.length;
	const projectCount = briefData.projects.length;
	const blockedCount = briefData.blockedTasks.length;
	const overdueCount = briefData.overdueTasks.length;
	const attentionCount = blockedCount + overdueCount;
	const waitingWork =
		overdueCount > 0 && blockedCount > 0
			? 'Overdue and blocked work'
			: overdueCount > 0
				? 'Overdue work'
				: 'Blocked work';

	if (taskCount === 0) {
		if (attentionCount === 0) return '📭 **Clear day**: no tasks scheduled';
		return `📌 **Nothing scheduled today**: ${waitingWork.toLowerCase()} is still open`;
	}
	if (attentionCount >= 3) {
		// A blocked-only total stays; a total that includes overdue work does not.
		const attention =
			overdueCount > 0
				? `${waitingWork} needs attention`
				: `${attentionCount} items need attention`;
		return `🔴 **${attention}**: ${taskCount} tasks across ${projectCount} projects`;
	}
	if (taskCount >= 10) {
		return `📋 **Full day**: ${taskCount} tasks across ${projectCount} projects`;
	}
	if (taskCount >= 5) {
		return `🎯 **Solid workload**: ${taskCount} tasks across ${projectCount} projects`;
	}
	return `✨ **Light day**: ${taskCount} tasks, good for deep work`;
}

/** The summary used when the summary model call fails on every model. */
export function buildFallbackExecutiveSummary(
	briefData: Pick<
		OntologyBriefData,
		'projects' | 'todaysTasks' | 'blockedTasks' | 'overdueTasks' | 'goals'
	>
): string {
	const counted = (count: number, noun: string) =>
		`**${count} ${noun}${count === 1 ? '' : 's'}**`;
	const blockedCount = briefData.blockedTasks.length;
	const overdueCount = briefData.overdueTasks.length;
	const goalsAtRiskCount = briefData.goals.filter(
		(g) => g.status === 'at_risk' || g.status === 'behind'
	).length;

	let summary = `You have ${counted(briefData.projects.length, 'active project')} with ${counted(briefData.todaysTasks.length, 'task')} starting today. `;
	if (blockedCount > 0) {
		summary += `${counted(blockedCount, 'task')} ${blockedCount === 1 ? 'is' : 'are'} blocked. `;
	}
	if (overdueCount > 0) {
		summary += `${counted(overdueCount, 'task')} ${overdueCount === 1 ? 'is' : 'are'} overdue. `;
	}
	if (goalsAtRiskCount > 0) {
		summary += `${counted(goalsAtRiskCount, 'goal')} need${goalsAtRiskCount === 1 ? 's' : ''} attention.`;
	}
	return summary;
}

/** Builds the brief's markdown page. Exported for tests. */
export function generateMainBriefMarkdown(
	briefData: OntologyBriefData,
	projectBriefContents: string[],
	executiveSummary: string,
	holidays: string[] | null,
	priorityActions: BriefPriorityAction[]
): string {
	const recentlyPausedProjects = briefData.recentlyPausedProjects ?? [];

	// Build a map of project_id -> project name for task linking
	const projectNameMap = new Map<string, string>();
	for (const project of briefData.projects) {
		projectNameMap.set(project.project.id, project.project.name);
	}
	const workspace = briefData.workspace ?? null;
	if (workspace) projectNameMap.set(workspace.projectId, 'Workspace');
	// The Workspace has no project page of its own; it lives at /projects.
	const projectHref = (projectId: string) =>
		workspace && projectId === workspace.projectId ? '/projects' : `/projects/${projectId}`;

	// Helper to format task with project link
	const formatTaskWithProject = (task: OntoTask): string => {
		const projectName = projectNameMap.get(task.project_id) || 'Unknown Project';
		const priorityLabel = task.priority !== null ? `P${task.priority}` : null;
		const projectLink = `[${escapeMarkdownLinkLabel(projectName)}](${projectHref(task.project_id)})`;
		const metadata = [priorityLabel, projectLink].filter(Boolean).join(' / ');
		const taskLink = `[${escapeMarkdownLinkLabel(task.title)}](/projects/${task.project_id}/tasks/${task.id})`;
		return `- **${taskLink}**\n  - ${metadata}`;
	};

	let mainBrief = `# ${formatDate(briefData.briefDate)}\n\n`;

	// Holiday notice
	if (holidays && holidays.length > 0) {
		mainBrief += `🎉 **Today is ${holidays.join(' and ')}**\n\n`;
	}

	// Executive Brief - lead with the synthesized readout before status metrics
	if (executiveSummary.trim()) {
		mainBrief += `## Executive Brief\n\n${executiveSummary.trim()}\n\n`;
	}

	// Day Hook - one-liner that sets expectations
	mainBrief += `${formatDayLine(briefData)}\n\n`;

	// Priority Actions - what to do first
	if (priorityActions.length > 0) {
		mainBrief += `## Start Here\n\n`;
		for (const action of priorityActions.slice(0, START_HERE_ACTION_COUNT)) {
			mainBrief += `- **${formatPriorityActionMarkdown(action)}**\n`;
		}
		mainBrief += '\n';
	}

	// Calendar - deterministic, compact, and rendered before LLM summary
	mainBrief += formatCalendarSection(briefData.calendar);

	if (recentlyPausedProjects.length > 0) {
		mainBrief += `## Recently Paused\n\n`;
		for (const project of recentlyPausedProjects.slice(0, 5)) {
			mainBrief += `- [${escapeMarkdownLinkLabel(project.projectName)}](/projects/${project.projectId}) was paused recently and is excluded from active brief sections.\n`;
		}
		if (recentlyPausedProjects.length > 5) {
			mainBrief += `- ... and ${recentlyPausedProjects.length - 5} more\n`;
		}
		mainBrief += '\n';
	}

	// Strategic Alignment Section
	const activeGoals = briefData.goals.filter(
		(g) => g.goal.state_key !== 'achieved' && g.goal.state_key !== 'abandoned'
	);
	if (activeGoals.length > 0) {
		mainBrief += `## Strategic Alignment\n\n`;
		mainBrief += `### Goal Progress\n`;
		for (const goal of activeGoals) {
			const projectName = projectNameMap.get(goal.goal.project_id) || '';
			const projectLink = projectName
				? `[${escapeMarkdownLinkLabel(projectName)}](/projects/${goal.goal.project_id})`
				: '';
			const targetSummary = formatGoalTargetSummary(goal);
			const statusEmoji =
				targetSummary && goal.status === 'on_track'
					? '✅'
					: targetSummary && goal.status === 'at_risk'
						? '⚠️'
						: targetSummary && goal.status === 'behind'
							? '🔴'
							: '';
			const details = [targetSummary, projectLink].filter(Boolean);
			const detailSuffix = details.length > 0 ? ` - ${details.join(' - ')}` : '';
			const statusPrefix = statusEmoji ? `${statusEmoji} ` : '';
			const goalLink = buildProjectEntityHref(goal.goal.project_id, 'goal', goal.goal.id);
			mainBrief += `- ${statusPrefix}**[${escapeMarkdownLinkLabel(goal.goal.name)}](${goalLink})**${detailSuffix}\n`;
		}
		mainBrief += '\n';
	}

	// Attention Required Section
	if (
		briefData.blockedTasks.length > 0 ||
		briefData.overdueTasks.length > 0 ||
		briefData.risks.length > 0 ||
		briefData.requirements.length > 0
	) {
		mainBrief += `## Attention Required\n\n`;

		if (briefData.overdueTasks.length > 0) {
			mainBrief += `### Overdue Tasks (${briefData.overdueTasks.length})\n`;
			for (const task of briefData.overdueTasks.slice(0, 5)) {
				mainBrief += formatTaskWithProject(task) + '\n';
			}
			mainBrief += '\n';
		}

		if (briefData.blockedTasks.length > 0) {
			mainBrief += `### Blocked Tasks (${briefData.blockedTasks.length})\n`;
			for (const task of briefData.blockedTasks.slice(0, 5)) {
				mainBrief += formatTaskWithProject(task) + '\n';
			}
			mainBrief += '\n';
		}

		if (briefData.risks.length > 0) {
			mainBrief += `### Active Risks (${briefData.risks.length})\n`;
			for (const risk of briefData.risks.slice(0, 3)) {
				const projectName = projectNameMap.get(risk.project_id) || '';
				const projectSuffix = projectName
					? `: [${escapeMarkdownLinkLabel(projectName)}](/projects/${risk.project_id})`
					: '';
				const riskLink = buildProjectEntityHref(risk.project_id, 'risk', risk.id);
				mainBrief += `- **[${escapeMarkdownLinkLabel(risk.title)}](${riskLink})** (Impact: ${risk.impact})${projectSuffix}\n`;
			}
			mainBrief += '\n';
		}

		if (briefData.requirements.length > 0) {
			mainBrief += `### Requirements (${briefData.requirements.length})\n`;
			const sortedRequirements = [...briefData.requirements].sort(
				(a, b) => parseISO(b.created_at).getTime() - parseISO(a.created_at).getTime()
			);
			for (const requirement of sortedRequirements.slice(0, 5)) {
				const projectName = projectNameMap.get(requirement.project_id) || '';
				const projectSuffix = projectName
					? `: [${escapeMarkdownLinkLabel(projectName)}](/projects/${requirement.project_id})`
					: '';
				mainBrief += `- ${escapeMarkdownLinkLabel(requirement.text)}${projectSuffix}\n`;
			}
			mainBrief += '\n';
		}
	}

	// Today's Focus by Work Mode (today's tasks only)
	if (briefData.todaysTasks.length > 0) {
		mainBrief += `## Today's Focus by Work Mode\n\n`;

		const modeOrder = [
			'execute',
			'create',
			'refine',
			'research',
			'review',
			'coordinate',
			'admin',
			'plan',
			'other'
		];

		const tasksByModeToday: Record<string, OntoTask[]> = {};
		for (const task of briefData.todaysTasks) {
			const mode = getWorkMode(task.type_key) ?? 'other';
			tasksByModeToday[mode] = tasksByModeToday[mode] ?? [];
			tasksByModeToday[mode].push(task);
		}

		for (const mode of modeOrder) {
			const tasks = tasksByModeToday[mode] ?? [];
			if (tasks.length === 0) continue;

			mainBrief += `### ${mode.charAt(0).toUpperCase() + mode.slice(1)} Tasks (${tasks.length})\n`;
			for (const task of tasks.slice(0, 3)) {
				mainBrief += formatTaskWithProject(task) + '\n';
			}
			if (tasks.length > 3) {
				mainBrief += `- ... and ${tasks.length - 3} more\n`;
			}
			mainBrief += '\n';
		}
	}

	// Recent Wins - Momentum Section. Tasks finished in the last 24 hours, by completion
	// time. Filtering recent updates for "done" also counted long-finished tasks that
	// were merely edited yesterday.
	const completedTasks = briefData.recentlyCompletedTasks ?? [];

	if (completedTasks.length > 0) {
		mainBrief += `## ✅ Recent Wins\n\n`;
		mainBrief += `**${completedTasks.length} task${completedTasks.length > 1 ? 's' : ''} completed** in the last 24h:\n`;
		for (const task of completedTasks.slice(0, 5)) {
			const projectName = projectNameMap.get(task.project_id) || 'Unknown';
			mainBrief += `- ✅ [${escapeMarkdownLinkLabel(task.title)}](/projects/${task.project_id}/tasks/${task.id}): [${escapeMarkdownLinkLabel(projectName)}](${projectHref(task.project_id)})\n`;
		}
		if (completedTasks.length > 5) {
			mainBrief += `- ... and ${completedTasks.length - 5} more\n`;
		}
		mainBrief += '\n';
	}

	// What other people, their agents, and your agents changed. Replaces the old
	// "Recent Activity" list, which mixed in your own edits and never named agents.
	mainBrief += formatOthersActivitySection(briefData.othersActivity);

	mainBrief += formatWorkspaceLooseEnds(workspace, briefData.timezone);
	// Above Project Details on purpose: the email cuts the brief off at that heading.
	mainBrief += formatBuilderFollowsSection(briefData.builderFollows);

	// Detailed Project Briefs
	if (projectBriefContents.length > 0) {
		mainBrief += `## Project Details\n\n`;
		for (const content of projectBriefContents) {
			mainBrief += content + '\n---\n\n';
		}
	}

	return mainBrief;
}

// ============================================================================
// MAIN ENTRY POINT
// ============================================================================

/**
 * The project briefs the executive summary and analysis prompts see: up to
 * five, highest-priority projects first, then any remaining briefs.
 */
export function selectPromptProjectBriefContents(
	projects: ProjectBriefData[],
	projectBriefs: Array<Pick<OntologyProjectBriefRow, 'project_id' | 'brief_content'>>,
	maxPromptProjectBriefs = 5
): string[] {
	const projectBriefContentById = new Map(
		projectBriefs.map((brief) => [brief.project_id, brief.brief_content])
	);
	const sortedProjects = [...projects].sort(compareProjectsForPromptInclusion);
	const promptProjectBriefContents: string[] = [];
	const includedProjectIds = new Set<string>();
	for (const project of sortedProjects) {
		const content = projectBriefContentById.get(project.project.id);
		if (!content) continue;
		promptProjectBriefContents.push(content);
		includedProjectIds.add(project.project.id);
		if (promptProjectBriefContents.length >= maxPromptProjectBriefs) break;
	}
	if (promptProjectBriefContents.length < maxPromptProjectBriefs) {
		for (const brief of projectBriefs) {
			if (includedProjectIds.has(brief.project_id)) continue;
			promptProjectBriefContents.push(brief.brief_content);
			if (promptProjectBriefContents.length >= maxPromptProjectBriefs) break;
		}
	}
	return promptProjectBriefContents;
}

export async function generateOntologyDailyBrief(
	userId: string,
	briefDate: string,
	options: BriefJobData['options'],
	timezone: string,
	jobId?: string,
	signal?: AbortSignal
): Promise<OntologyDailyBriefGenerationResult> {
	throwIfAborted(signal);
	console.log(`[OntologyBrief] Starting generation for user ${userId} on ${briefDate}`);

	// Initialize data loader
	const dataLoader = new OntologyBriefDataLoader(supabase);

	// Get actor ID for user
	const actorId = await dataLoader.getActorIdForUser(userId);
	if (!actorId) {
		throw new Error(
			`No ontology actor found for user ${userId}. User may need ontology setup.`
		);
	}

	// Resolve timezone
	let userTimezone = timezone;
	if (!userTimezone) {
		const { data: user } = await supabase
			.from('users')
			.select('timezone')
			.eq('id', userId)
			.single();
		userTimezone = user?.timezone || 'UTC';
	}

	const briefDateInUserTz = briefDate || getDateInTimezone(new Date(), userTimezone);
	const briefDateObj = parseISO(briefDateInUserTz + 'T00:00:00');

	// Resolve project eligibility before creating a daily brief row. Having no
	// eligible project content is an expected empty state, not a retryable worker
	// failure and not a failed brief artifact.
	await updateProgress(null, { step: 'loading_ontology_data', progress: 10 }, jobId);
	const projectsData = await dataLoader.loadUserOntologyData(
		userId,
		actorId,
		briefDateObj,
		userTimezone
	);
	const recentlyPausedProjects = await dataLoader.loadRecentlyPausedProjects(userId, actorId);

	// A Workspace alone earns a brief only while it holds an open task (the same rule
	// as daily_brief eligibility); loose notes by themselves don't.
	const hasBriefWork = projectsData.some(
		(data) =>
			!isWorkspaceProjectRow(data.project) ||
			data.tasks.some((task) => task.state_key !== 'done')
	);
	if (!hasBriefWork && recentlyPausedProjects.length === 0) {
		console.log(`[OntologyBrief] No eligible ontology projects for user ${userId}; skipping`);
		return {
			status: 'skipped_no_projects',
			userId,
			actorId,
			briefDate: briefDateInUserTz
		};
	}

	// Create or update the ontology daily brief record
	const briefMetadata: Partial<OntologyBriefMetadata> = {
		generatedVia: 'ontology_v1',
		timezone: userTimezone
	};

	const { data: dailyBrief, error: createError } = await supabase
		.from('ontology_daily_briefs')
		.upsert(
			{
				user_id: userId,
				actor_id: actorId,
				brief_date: briefDateInUserTz,
				executive_summary: '',
				generation_status: 'processing',
				generation_started_at: new Date().toISOString(),
				metadata: briefMetadata
			},
			{
				onConflict: 'user_id,brief_date'
			}
		)
		.select()
		.single();

	if (createError) {
		throw new Error(`Failed to create ontology daily brief: ${createError.message}`);
	}

	try {
		throwIfAborted(signal);
		console.log(
			`[OntologyBrief] Loaded ${projectsData.length} active projects and ${recentlyPausedProjects.length} paused notices for user ${userId}`
		);

		// Step 2: Prepare brief data
		await updateProgress(dailyBrief.id, { step: 'preparing_brief_data', progress: 25 }, jobId);

		const [calendar, builderFollows, othersActivity] = await Promise.all([
			dataLoader.loadCalendarBriefData(
				userId,
				actorId,
				projectsData,
				briefDateInUserTz,
				userTimezone
			),
			dataLoader.loadBuilderFollowsBriefSection(userId, briefDateInUserTz),
			dataLoader.loadOthersActivityBriefSection(userId, projectsData, briefDateInUserTz)
		]);

		const briefData = dataLoader.prepareBriefData(
			projectsData,
			briefDateInUserTz,
			userTimezone,
			calendar,
			recentlyPausedProjects,
			builderFollows
		);
		briefData.othersActivity = othersActivity;
		const yesterdayPlan = await loadYesterdayPlanContinuity(
			userId,
			briefDateInUserTz,
			projectsData
		);
		const metadata = dataLoader.calculateMetadata(
			projectsData,
			briefData,
			briefDateInUserTz,
			userTimezone
		);

		// Step 3: Generate project briefs. High-signal projects use LLM; passive projects
		// are saved with deterministic content inside generateOntologyProjectBrief().
		await updateProgress(
			dailyBrief.id,
			{ step: 'generating_project_briefs', progress: 40 },
			jobId
		);

		// Each project's most recent stored write-up, so an unchanged project reuses it
		// instead of being rewritten. A forced regeneration is an explicit ask for a
		// fresh brief, so it skips the lookup and every write-up is written again.
		const previousWriteups =
			options?.forceRegenerate === true
				? new Map<string, PreviousProjectWriteup>()
				: await loadPreviousProjectWriteups(supabase, {
						userId,
						projectIds: briefData.projects.map((project) => project.project.id),
						briefDate: briefDateInUserTz
					});

		const projectBriefResults = await mapWithConcurrency(
			briefData.projects,
			PROJECT_BRIEF_GENERATION_CONCURRENCY,
			(project) =>
				generateOntologyProjectBrief(
					dailyBrief.id,
					project,
					userTimezone,
					userId,
					briefDateInUserTz,
					signal,
					previousWriteups.get(project.project.id)
				)
		);
		throwIfAborted(signal);

		// Log any failed project briefs for debugging
		const failedBriefs = projectBriefResults.filter(
			(r): r is PromiseRejectedResult => r.status === 'rejected'
		);
		if (failedBriefs.length > 0) {
			console.warn(
				`[OntologyBrief] ${failedBriefs.length} project briefs failed to generate`
			);
			for (const failed of failedBriefs) {
				console.error('[OntologyBrief] Project brief error:', failed.reason);
			}
		}

		const projectBriefs = projectBriefResults
			.filter(
				(r): r is PromiseFulfilledResult<OntologyProjectBriefRow> =>
					r.status === 'fulfilled'
			)
			.map((r) => r.value);

		const allProjectBriefContents = projectBriefs.map((b) => b.brief_content);
		const promptProjectBriefContents = selectPromptProjectBriefContents(
			briefData.projects,
			projectBriefs
		);

		const reusedWriteupCount = projectBriefs.filter(
			(brief) => brief.metadata?.writeupReused === true
		).length;
		console.log(
			`[OntologyBrief] Generated ${projectBriefs.length}/${briefData.projects.length} project briefs (${reusedWriteupCount} unchanged and reused)`
		);

		// Steps 5-6: Write the executive summary and the analysis. Neither reads the other's
		// output, so they run side by side (one after the other added 7-11 s). The
		// summary still follows the project briefs so it has full formatted context.
		await updateProgress(
			dailyBrief.id,
			{ step: 'generating_executive_summary', progress: 60 },
			jobId
		);

		const holidays = getHoliday(briefDateObj);
		// The "Start Here" list the brief prints. Built before the summary so the
		// summary's first action comes from it and the two never disagree.
		const linkedPriorityActions = extractPriorityActions(briefData);
		const isReengagement = options?.isReengagement === true;
		const daysSinceLastLogin = options?.daysSinceLastLogin || 0;
		const engagementStage =
			options?.engagementStage === 'dormant'
				? 'dormant'
				: isReengagement
					? 'reengagement'
					: 'standard';

		const writeExecutiveSummary = async (): Promise<string> => {
			try {
				const llmService = new SmartLLMService({
					httpReferer: (process.env.PUBLIC_APP_URL || 'https://build-os.com').trim(),
					appName: 'BuildOS Ontology Brief Worker'
				});

				// Pass project brief contents for full context in executive summary
				const summaryPrompt = OntologyExecutiveSummaryPrompt.buildUserPrompt({
					date: briefDateInUserTz,
					timezone: userTimezone,
					briefData,
					holidays: holidays || undefined,
					projectBriefContents: promptProjectBriefContents,
					yesterdayPlan,
					priorityActions: linkedPriorityActions
						.slice(0, START_HERE_ACTION_COUNT)
						.map((action) => action.text)
				});

				const summary = await llmService.generateText({
					prompt: summaryPrompt,
					userId,
					profile: 'custom',
					models: [...DAILY_BRIEF_WRITING_MODELS],
					temperature: 0.7,
					maxTokens: EXECUTIVE_SUMMARY_MAX_TOKENS,
					signal,
					systemPrompt: OntologyExecutiveSummaryPrompt.getSystemPrompt(),
					operationType: 'daily_brief_executive_summary',
					// llm_usage_logs.brief_id references legacy daily_briefs.
					metadata: { ontologyDailyBriefId: dailyBrief.id }
				});

				console.log(`[OntologyBrief] Generated executive summary`);
				return summary;
			} catch (llmError) {
				throwIfAborted(signal);
				console.error('[OntologyBrief] Failed to generate executive summary:', llmError);
				return buildFallbackExecutiveSummary(briefData);
			}
		};

		const writeLlmAnalysis = async (): Promise<string | null> => {
			try {
				const llmService = new SmartLLMService({
					httpReferer: (process.env.PUBLIC_APP_URL || 'https://build-os.com').trim(),
					appName: 'BuildOS Ontology Brief Worker'
				});
				let analysis: string;

				if (isReengagement && daysSinceLastLogin > 0) {
					// Re-engagement analysis
					const { data: userData } = await supabase
						.from('users')
						.select('last_visit')
						.eq('id', userId)
						.single();
					const reengagementStage =
						engagementStage === 'dormant' ? 'dormant' : 'reengagement';

					const reengagementPrompt = OntologyReengagementPrompt.buildUserPrompt({
						date: briefDateInUserTz,
						timezone: userTimezone,
						daysSinceLastLogin,
						lastLoginDate: userData?.last_visit || 'Unknown',
						engagementStage: reengagementStage,
						briefData
					});

					analysis = await llmService.generateText({
						prompt: reengagementPrompt,
						userId,
						profile: 'custom',
						models: [...DAILY_BRIEF_WRITING_MODELS],
						temperature: 0.7,
						maxTokens: REENGAGEMENT_MAX_TOKENS,
						signal,
						operationType: 'daily_brief_reengagement',
						metadata: { ontologyDailyBriefId: dailyBrief.id },
						systemPrompt: OntologyReengagementPrompt.getSystemPrompt(
							daysSinceLastLogin,
							reengagementStage
						)
					});
				} else {
					// Standard analysis - include project briefs for full context
					const analysisPrompt = OntologyAnalysisPrompt.buildUserPrompt({
						date: briefDateInUserTz,
						timezone: userTimezone,
						briefData,
						holidays: holidays || undefined,
						projectBriefContents: promptProjectBriefContents
					});

					analysis = await llmService.generateText({
						prompt: analysisPrompt,
						userId,
						profile: 'custom',
						models: [...DAILY_BRIEF_WRITING_MODELS],
						temperature: 0.4,
						maxTokens: ANALYSIS_MAX_TOKENS,
						signal,
						operationType: 'daily_brief_analysis',
						metadata: { ontologyDailyBriefId: dailyBrief.id },
						systemPrompt: OntologyAnalysisPrompt.getSystemPrompt()
					});
				}

				console.log(`[OntologyBrief] Generated LLM analysis`);
				return analysis;
			} catch (llmError) {
				throwIfAborted(signal);
				console.error('[OntologyBrief] Failed to generate LLM analysis:', llmError);

				// Fallback LLM analysis with key metrics
				const blockedCount = briefData.blockedTasks.length;
				const overdueCount = briefData.overdueTasks.length;
				const todayCount = briefData.todaysTasks.length;
				const goalsAtRisk = briefData.goals.filter(
					(g) => g.status === 'at_risk' || g.status === 'behind'
				);

				const analysisPoints: string[] = [];

				if (todayCount > 0) {
					analysisPoints.push(`You have **${todayCount} tasks** scheduled for today.`);
				}
				if (overdueCount > 0) {
					analysisPoints.push(
						`⚠️ **${overdueCount} tasks are overdue** and need immediate attention.`
					);
				}
				if (blockedCount > 0) {
					analysisPoints.push(
						`🚫 **${blockedCount} tasks are blocked** - consider addressing blockers first.`
					);
				}
				if (goalsAtRisk.length > 0) {
					analysisPoints.push(
						`🔴 **${goalsAtRisk.length} goals** are at risk or behind schedule.`
					);
				}

				return analysisPoints.length > 0 ? analysisPoints.join('\n\n') : null;
			}
		};

		// The summary starts first; both calls are in flight before either returns.
		const [summaryResult, analysisResult] = await Promise.allSettled([
			writeExecutiveSummary(),
			writeLlmAnalysis()
		]);
		// Each writer falls back by itself, so one only rejects when the job is cancelled.
		if (summaryResult.status === 'rejected') throw summaryResult.reason;
		if (analysisResult.status === 'rejected') throw analysisResult.reason;
		const executiveSummary = summaryResult.value;
		const llmAnalysis = analysisResult.value;

		// Step 7: Generate main brief markdown
		await updateProgress(dailyBrief.id, { step: 'finalizing', progress: 90 }, jobId);

		const mainBriefContent = generateMainBriefMarkdown(
			briefData,
			allProjectBriefContents,
			executiveSummary,
			holidays,
			linkedPriorityActions
		);
		const priorityActions = linkedPriorityActions.map((action) => action.text);

		// Step 8: Update the daily brief with final content
		const finalMetadata = {
			...metadata,
			isReengagement,
			daysSinceLastLogin,
			engagementStage
		} satisfies OntologyBriefMetadata;

		throwIfAborted(signal);
		const { data: finalBrief, error: updateError } = await supabase
			.from('ontology_daily_briefs')
			.update({
				executive_summary: mainBriefContent,
				llm_analysis: llmAnalysis,
				priority_actions: priorityActions,
				metadata: finalMetadata,
				generation_status: 'completed',
				generation_completed_at: new Date().toISOString()
			})
			.eq('id', dailyBrief.id)
			.select()
			.single();

		if (updateError) {
			throw new Error(`Failed to update ontology daily brief: ${updateError.message}`);
		}

		// Step 9: Record entity references for analytics. This should never block
		// the completed brief from being returned to the UI.
		try {
			await withTimeout(
				recordBriefEntities(dailyBrief.id, briefData),
				BRIEF_ENTITY_RECORDING_TIMEOUT_MS,
				'Recording brief entity references'
			);
		} catch (entityError) {
			console.error(
				`[OntologyBrief] Brief entity recording failed for brief ${dailyBrief.id}: ${entityError instanceof Error ? entityError.message : String(entityError)}`,
				entityError
			);
		}

		await updateProgress(dailyBrief.id, { step: 'completed', progress: 100 }, jobId);

		// The Today page's waiting-on refresh used to run here, inside generation. It
		// takes 10-45 s and held back the "brief is ready" notification, so the brief
		// worker now runs it after sending that: see refreshTodayWaitingItemsAfterBrief.

		console.log(`[OntologyBrief] Successfully generated brief for user ${userId}`);

		return {
			status: 'generated',
			id: finalBrief.id,
			userId: finalBrief.user_id,
			actorId: finalBrief.actor_id,
			briefDate: finalBrief.brief_date,
			executiveSummary: finalBrief.executive_summary,
			llmAnalysis: finalBrief.llm_analysis,
			priorityActions: finalBrief.priority_actions || [],
			metadata: finalBrief.metadata as unknown as OntologyBriefMetadata,
			generationStatus: finalBrief.generation_status,
			projectBriefIds: projectBriefs.map((b) => b.id)
		};
	} catch (error) {
		// Mark brief as failed
		await supabase
			.from('ontology_daily_briefs')
			.update({
				generation_status: 'failed',
				generation_error: error instanceof Error ? error.message : 'Unknown error',
				generation_completed_at: new Date().toISOString()
			})
			.eq('id', dailyBrief.id);

		throw error;
	}
}

// ============================================================================
// TODAY WAITING ITEMS
// ============================================================================

/**
 * Refreshes the Today page's "waiting on you / you're waiting on" asks for a brief
 * that is already saved. The brief worker calls this after it has sent the "brief is
 * ready" notification: the refresh takes 10-45 s and, while it ran inside generation,
 * 10 of 30 briefs went out after the time the person asked for (prod, to 2026-11-14).
 *
 * Never throws, so it cannot fail a finished brief. It stops when the job's `signal`
 * aborts or at its own time cap, whichever comes first. The refresh gets its own
 * signal because withTimeout only stops waiting: without it the model call kept
 * running and wrote rows after the job had ended.
 */
export async function refreshTodayWaitingItemsAfterBrief(params: {
	userId: string;
	actorId: string;
	timezone: string;
	briefDate: string;
	signal?: AbortSignal;
}): Promise<void> {
	const { userId, actorId, timezone, briefDate, signal } = params;
	// The job was cancelled before the refresh began: nothing to start.
	if (signal?.aborted) return;
	const waitingAbort = new AbortController();
	const cancelWaitingWithJob = () => waitingAbort.abort(signal?.reason);
	signal?.addEventListener('abort', cancelWaitingWithJob, { once: true });
	try {
		const waiting = await withTimeout(
			refreshTodayWaitingItems({
				supabase,
				userId,
				actorId,
				timezone,
				briefDate,
				signal: waitingAbort.signal
			}),
			TODAY_WAITING_ITEMS_TIMEOUT_MS,
			'Refreshing Today waiting items'
		);
		console.log(`[OntologyBrief] Today waiting items: ${JSON.stringify(waiting)}`);
	} catch (waitingError) {
		console.warn('[OntologyBrief] Today waiting items skipped:', waitingError);
	} finally {
		signal?.removeEventListener('abort', cancelWaitingWithJob);
		// Cancels the model call when the time cap won; does nothing after a finish.
		waitingAbort.abort(new Error('Today waiting items refresh stopped at its time cap'));
	}
}

// ============================================================================
// ENTITY TRACKING
// ============================================================================

/**
 * Kinds the original `ontology_brief_entities_kind_check` allowed. Migration
 * 20261114200000 adds 'event' and 'project', which this file has inserted all along:
 * one such row made the database reject the whole batch, so 25 of 42 briefs saved
 * nothing (prod, 30 days to 2026-11-14). Until that migration is applied the save
 * retries with these kinds only; afterwards the retry never runs and can be deleted.
 */
const LEGACY_BRIEF_ENTITY_KINDS: ReadonlySet<string> = new Set([
	'task',
	'goal',
	'plan',
	'milestone',
	'output',
	'document',
	'risk',
	'requirement',
	'decision'
]);
const POSTGRES_CHECK_VIOLATION = '23514';

/**
 * Saves which tasks, goals, events and so on a brief mentions (chat about a brief
 * reads them). Replaces whatever an earlier run of the same brief saved, and never
 * throws on a database error: the brief is already complete.
 */
export async function recordBriefEntities(
	dailyBriefId: string,
	briefData: OntologyBriefData
): Promise<void> {
	const recentlyPausedProjects = briefData.recentlyPausedProjects ?? [];
	const entities: Array<{
		daily_brief_id: string;
		project_id: string | null;
		entity_kind: string;
		entity_id: string;
		role: string;
	}> = [];

	// Record highlighted tasks (today's tasks)
	for (const task of briefData.todaysTasks.slice(0, 10)) {
		entities.push({
			daily_brief_id: dailyBriefId,
			project_id: task.project_id,
			entity_kind: 'task',
			entity_id: task.id,
			role: 'highlighted'
		});
	}

	// Record blocked tasks
	for (const task of briefData.blockedTasks.slice(0, 10)) {
		entities.push({
			daily_brief_id: dailyBriefId,
			project_id: task.project_id,
			entity_kind: 'task',
			entity_id: task.id,
			role: 'blocked'
		});
	}

	// Record goals
	for (const goalProgress of briefData.goals.slice(0, 10)) {
		const role =
			goalProgress.status === 'at_risk' || goalProgress.status === 'behind'
				? 'at_risk'
				: 'tracked';
		entities.push({
			daily_brief_id: dailyBriefId,
			project_id: goalProgress.goal.project_id,
			entity_kind: 'goal',
			entity_id: goalProgress.goal.id,
			role
		});
	}

	// Record risks
	for (const risk of briefData.risks.slice(0, 5)) {
		entities.push({
			daily_brief_id: dailyBriefId,
			project_id: risk.project_id,
			entity_kind: 'risk',
			entity_id: risk.id,
			role: 'active'
		});
	}

	// Record requirements
	for (const requirement of briefData.requirements.slice(0, 10)) {
		entities.push({
			daily_brief_id: dailyBriefId,
			project_id: requirement.project_id,
			entity_kind: 'requirement',
			entity_id: requirement.id,
			role: 'included'
		});
	}

	// Record recently updated entities
	for (const task of briefData.recentUpdates.tasks.slice(0, 5)) {
		entities.push({
			daily_brief_id: dailyBriefId,
			project_id: task.project_id,
			entity_kind: 'task',
			entity_id: task.id,
			role: 'recently_updated'
		});
	}

	for (const document of briefData.recentUpdates.documents.slice(0, 5)) {
		entities.push({
			daily_brief_id: dailyBriefId,
			project_id: document.project_id,
			entity_kind: 'document',
			entity_id: document.id,
			role: 'recently_updated'
		});
	}

	for (const goal of briefData.recentUpdates.goals.slice(0, 5)) {
		entities.push({
			daily_brief_id: dailyBriefId,
			project_id: goal.project_id,
			entity_kind: 'goal',
			entity_id: goal.id,
			role: 'recently_updated'
		});
	}

	for (const plan of (briefData.recentUpdates.plans ?? []).slice(0, 5)) {
		entities.push({
			daily_brief_id: dailyBriefId,
			project_id: plan.project_id,
			entity_kind: 'plan',
			entity_id: plan.id,
			role: 'recently_updated'
		});
	}

	for (const item of briefData.calendar.today.slice(0, 10)) {
		if (!item.eventId && !item.taskId) continue;
		entities.push({
			daily_brief_id: dailyBriefId,
			project_id: item.projectId,
			entity_kind: item.eventId ? 'event' : 'task',
			entity_id: item.eventId ?? item.taskId!,
			role: 'calendar_today'
		});
	}

	for (const item of briefData.calendar.upcoming.slice(0, 10)) {
		if (!item.eventId && !item.taskId) continue;
		entities.push({
			daily_brief_id: dailyBriefId,
			project_id: item.projectId,
			entity_kind: item.eventId ? 'event' : 'task',
			entity_id: item.eventId ?? item.taskId!,
			role: 'calendar_upcoming'
		});
	}

	for (const project of recentlyPausedProjects.slice(0, 10)) {
		entities.push({
			daily_brief_id: dailyBriefId,
			project_id: project.projectId,
			entity_kind: 'project',
			entity_id: project.projectId,
			role: 'recently_paused'
		});
	}

	for (const project of briefData.projects) {
		for (const change of project.recentChanges.slice(0, 5)) {
			entities.push({
				daily_brief_id: dailyBriefId,
				project_id: project.project.id,
				entity_kind: change.kind,
				entity_id: change.id,
				role: change.action === 'created' ? 'created' : 'recently_updated'
			});
		}
	}

	// A regenerated brief keeps its row id, so clear what the earlier run saved first;
	// otherwise every regeneration adds a second copy of each row.
	const { error: clearError } = await supabase
		.from('ontology_brief_entities')
		.delete()
		.eq('daily_brief_id', dailyBriefId);
	if (clearError) {
		console.error(
			`[OntologyBrief] Failed to clear earlier brief entities for brief ${dailyBriefId}: ${clearError.message}`,
			clearError
		);
		return;
	}
	if (entities.length === 0) return;

	const dedupedEntities = Array.from(
		new Map(
			entities.map((entity) => [
				`${entity.project_id ?? 'global'}:${entity.entity_kind}:${entity.entity_id}:${entity.role}`,
				entity
			])
		).values()
	);
	const { error } = await supabase.from('ontology_brief_entities').insert(dedupedEntities);
	if (!error) return;

	console.error(
		`[OntologyBrief] Failed to record ${dedupedEntities.length} brief entities for brief ${dailyBriefId}: ${error.message}`,
		error
	);
	if (error.code !== POSTGRES_CHECK_VIOLATION) return;

	// The kind check has not been widened yet (see LEGACY_BRIEF_ENTITY_KINDS): save
	// the rows it does allow instead of none.
	const legacyEntities = dedupedEntities.filter((entity) =>
		LEGACY_BRIEF_ENTITY_KINDS.has(entity.entity_kind)
	);
	if (legacyEntities.length === 0 || legacyEntities.length === dedupedEntities.length) return;

	const { error: retryError } = await supabase
		.from('ontology_brief_entities')
		.insert(legacyEntities);
	if (retryError) {
		console.error(
			`[OntologyBrief] Retry without event/project rows also failed for brief ${dailyBriefId}: ${retryError.message}`,
			retryError
		);
		return;
	}
	console.warn(
		`[OntologyBrief] Saved ${legacyEntities.length} of ${dedupedEntities.length} brief entities for brief ${dailyBriefId}; event and project rows wait on migration 20261114200000.`
	);
}
