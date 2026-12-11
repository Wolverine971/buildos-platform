// apps/worker/src/workers/brief/ontologyPrompts.ts
/**
 * LLM Prompts for ontology-based daily brief generation.
 * Goal-centric analysis with strategic alignment focus.
 *
 * Spec Reference: /docs/specs/DAILY_BRIEF_ONTOLOGY_MIGRATION_SPEC.md
 */

import type {
	CalendarBriefCounts,
	CalendarBriefItem,
	GoalProgress,
	OntoRisk,
	OntoTask,
	OntologyBriefData,
	ProjectBriefData,
	ProjectRecentChange
} from './ontologyBriefTypes.js';
import { differenceInDays, format, parseISO } from 'date-fns';
import { formatInTimeZone } from 'date-fns-tz';
import { endOfDayCalendarDate } from '@buildos/shared-agent-ops/dates/civil-date';
import { getWorkMode } from './ontologyBriefDataLoader.js';
import { formatOthersActivityForPrompt } from './othersActivityBriefSection.js';

interface TaskPromptContext {
	briefDate: string;
	timezone: string;
	/**
	 * Fingerprint rendering only. Wording that moves every day with nothing having
	 * changed ("3 days overdue" becomes "4 days overdue") is replaced by the state it
	 * describes (today / overdue), so the text differs only when that state does.
	 */
	stableDates?: boolean;
}

/** `stableDates`: see `TaskPromptContext.stableDates`. */
function formatGoalTarget(goal: GoalProgress, stableDates = false): string | null {
	if (!goal.targetDate) return null;

	const formattedDate = format(parseISO(`${goal.targetDate}T00:00:00`), 'MMM d, yyyy');
	if (goal.targetDaysAway === null) {
		return `Target: ${formattedDate}`;
	}

	if (stableDates) {
		// `status` (on_track / at_risk / behind) is derived from the days left, so it
		// carries the within-a-week and overdue transitions; "today" is the one it misses.
		const today = goal.targetDaysAway === 0 ? ' (today)' : '';
		return `Target: ${formattedDate}${today} [${goal.status}]`;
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

function formatGoalProgress(goal: GoalProgress, stableDates = false): string {
	const targetSummary = formatGoalTarget(goal, stableDates);
	const taskProgress =
		goal.totalTasks > 0 ? `${goal.completedTasks}/${goal.totalTasks} tasks done` : null;
	const details = [targetSummary, taskProgress].filter(Boolean).join('; ');

	if (!details) {
		return `- **${goal.goal.name}**`;
	}

	return `- **${goal.goal.name}**: ${details}`;
}

function formatTaskDateForPrompt(
	label: 'due' | 'starts',
	timestamp: string | null,
	context?: TaskPromptContext,
	/** The stored plain date (no time), when the task has one. */
	plainDate?: string | null
): string | null {
	if (!timestamp || !context) return null;

	const parsed = parseISO(timestamp);
	if (Number.isNaN(parsed.getTime())) return null;

	// A plain due date keeps the day it was set for, even from another timezone.
	const plainDay = plainDate ?? (label === 'due' ? endOfDayCalendarDate(timestamp) : null);
	const localDate = plainDay ?? formatInTimeZone(parsed, context.timezone, 'yyyy-MM-dd');
	const displayDate = plainDay
		? format(parseISO(`${plainDay}T12:00:00`), 'MMM d')
		: formatInTimeZone(parsed, context.timezone, 'MMM d');

	if (context.stableDates) {
		if (localDate === context.briefDate) return `${label} ${displayDate} — today`;
		if (label === 'due' && localDate < context.briefDate) {
			return `due ${displayDate} — overdue`;
		}
		return `${label} ${displayDate}`;
	}

	if (label === 'due' && localDate < context.briefDate) {
		const overdueDays = differenceInDays(
			parseISO(`${context.briefDate}T12:00:00`),
			parseISO(`${localDate}T12:00:00`)
		);
		const dayLabel = overdueDays === 1 ? 'day' : 'days';
		return `due ${displayDate} — ${overdueDays} ${dayLabel} overdue`;
	}

	return `${label} ${displayDate}`;
}

function formatTaskDescriptionSnippet(task: OntoTask): string | null {
	const text = task.description?.replace(/\s+/g, ' ').trim();
	if (!text) return null;
	return text.length > 140 ? `${text.slice(0, 137)}...` : text;
}

function formatTaskForPrompt(
	task: OntoTask,
	projectName?: string,
	context?: TaskPromptContext
): string {
	const priority = task.priority !== null && task.priority <= 2 ? ` [P${task.priority}]` : '';
	const workMode = getWorkMode(task.type_key);
	const workModeStr = workMode ? ` (${workMode})` : '';
	const projectStr = projectName ? ` | ${projectName}` : '';
	const timing = [
		formatTaskDateForPrompt('due', task.due_at, context, task.due_date),
		formatTaskDateForPrompt('starts', task.start_at, context, task.start_date)
	]
		.filter(Boolean)
		.join('; ');
	const timingStr = timing ? ` (${timing})` : '';
	const description = formatTaskDescriptionSnippet(task);
	const descriptionStr = description ? ` — ${description}` : '';
	return `- ${task.title}${priority}${workModeStr}${projectStr}${timingStr}${descriptionStr}`;
}

function formatRisk(risk: OntoRisk): string {
	const impact = risk.impact || 'medium';
	return `- **${risk.title}** (Impact: ${impact})`;
}

function formatCalendarItemForPrompt(item: CalendarBriefItem, includeDate: boolean): string {
	const when = includeDate ? `${item.displayDate} ${item.displayTime}` : item.displayTime;
	const project = item.projectName ? ` | ${item.projectName}` : '';
	return `- ${when}: ${item.title} (${item.sourceLabel}${project})`;
}

function formatCalendarPromptSourceCounts(counts: CalendarBriefCounts): string {
	const syncIssueLabel = `sync issue${counts.syncIssue === 1 ? '' : 's'}`;
	const staleLabel = counts.staleGoogle > 0 ? `, ${counts.staleGoogle} stale Google` : '';
	const unconfirmedLabel =
		counts.unconfirmedGoogle > 0 ? `, ${counts.unconfirmedGoogle} unconfirmed Google` : '';
	return `${counts.google} Google${unconfirmedLabel}, ${counts.internal} internal, ${counts.syncIssue} ${syncIssueLabel}${staleLabel}`;
}

function buildCalendarSummaryForPrompt(briefData: OntologyBriefData): string {
	const calendar = briefData.calendar;
	const lines: string[] = [
		`- Today: ${calendar.todayTotal} item${calendar.todayTotal === 1 ? '' : 's'} (${formatCalendarPromptSourceCounts(calendar.counts.today)})`,
		`- Upcoming next 7 days: ${calendar.upcomingTotal} item${calendar.upcomingTotal === 1 ? '' : 's'} (${formatCalendarPromptSourceCounts(calendar.counts.upcoming)})`
	];

	const promptToday = calendar.today;
	const promptUpcoming = calendar.upcoming.slice(0, 5);
	const commitments = [
		...promptToday.map((item) => formatCalendarItemForPrompt(item, false)),
		...promptUpcoming.map((item) => formatCalendarItemForPrompt(item, true))
	];

	if (commitments.length > 0) {
		lines.push('- Next commitments:');
		lines.push(...commitments.map((item) => `  ${item}`));
	}

	const hiddenFromPrompt =
		Math.max(0, calendar.todayTotal - promptToday.length) +
		Math.max(0, calendar.upcomingTotal - promptUpcoming.length);
	if (hiddenFromPrompt > 0) {
		lines.push(
			`- Hidden from prompt: ${hiddenFromPrompt} additional calendar item${hiddenFromPrompt === 1 ? '' : 's'}`
		);
	}

	return lines.join('\n');
}

function formatRecentChangeForPrompt(change: ProjectRecentChange): string {
	const actor = change.actorName ? ` by ${change.actorName}` : '';
	return `- ${change.kind} ${change.action}: ${change.title}${actor}`;
}

function formatPlanForPrompt(plan: ProjectBriefData['plans'][number]): string {
	const description = plan.description ? ` - ${plan.description}` : '';
	const facets = [plan.facet_context, plan.facet_scale, plan.facet_stage].filter(Boolean);
	const facetText = facets.length > 0 ? ` (${facets.join(' / ')})` : '';
	return `- ${plan.name} [${plan.state_key}${facetText}]${description}`;
}

function formatDocumentForPrompt(document: ProjectBriefData['documents'][number]): string {
	const description = document.description ? ` - ${document.description}` : '';
	return `- ${document.title || 'Untitled document'} [${document.state_key}]${description}`;
}

function countGoalsAtRisk(project: ProjectBriefData): number {
	return project.goals.filter((goal) => goal.status === 'at_risk' || goal.status === 'behind')
		.length;
}

export function getProjectPromptInclusionScore(project: ProjectBriefData): number {
	return (
		project.todaysTasks.length * 3 +
		project.overdueTasks.length * 3 +
		countGoalsAtRisk(project) * 3 +
		project.calendarToday.length * 2 +
		project.blockedTasks.length * 2 +
		project.upcomingTasks.length +
		project.recentlyUpdatedTasks.length
	);
}

export function compareProjectsForPromptInclusion(
	a: ProjectBriefData,
	b: ProjectBriefData
): number {
	const scoreA = getProjectPromptInclusionScore(a);
	const scoreB = getProjectPromptInclusionScore(b);
	if (scoreA !== scoreB) return scoreB - scoreA;
	return a.project.name.localeCompare(b.project.name);
}

// ============================================================================
// MAIN ANALYSIS PROMPT
// ============================================================================

export interface OntologyAnalysisPromptInput {
	date: string;
	timezone: string;
	briefData: OntologyBriefData;
	holidays?: string[];
	projectBriefContents?: string[];
	yesterdayPlan?: YesterdayPlanItem[];
	/**
	 * Executive summary only: the "Start Here" actions the brief prints right under
	 * the summary, in order. The summary's first action must be one of them.
	 */
	priorityActions?: string[];
}

export interface YesterdayPlanItem {
	action: string;
	status: 'done' | 'still_open' | 'unknown';
	taskTitle: string | null;
	projectName: string | null;
}

/** How many of today's tasks the analysis prompt lists before "... and N more". */
const ANALYSIS_TODAY_TASK_LIMIT = 15;

export class OntologyAnalysisPrompt {
	static getSystemPrompt(): string {
		return `You are a productivity analyst. Your job: provide INSIGHT, not summary. The user already has the brief. You're adding perspective they might miss.

**Your Mindset:**
- Editorial: Not everything deserves mention. Focus on the meaningful 20%.
- Diagnostic: What's the real bottleneck? What's hiding in plain sight?
- Actionable: Every insight should lead to a decision or action.

**Structure (3 sections, 250 words max):**

1. **The Real Picture** (2-3 sentences)
   - What's actually going on today? (Not stats: interpretation)
   - Is the user set up for a productive day, or fighting fires?
   - Any patterns they should notice? (e.g., "3 projects waiting on the same blocker")

2. **What Matters Most** (3-5 bullets)
   - The ONE bottleneck that, if solved, unblocks the most
   - Any hidden wins: small tasks with outsized impact
   - Cross-project dependencies or context-switching risks
   - Goals at risk and what would fix them

3. **One Clear Recommendation** (1-2 sentences)
   - If the user can only do ONE thing today, what should it be?
   - Be specific: name the task/goal and explain why

**Rules:**
- Lead with insight, not data
- Reference specific projects and tasks by name
- No filler paragraphs: every sentence earns its place
- Skip sections if you have nothing meaningful to say

Never output JSON.`;
	}

	static buildUserPrompt(input: OntologyAnalysisPromptInput): string {
		const { date, timezone, briefData, holidays, projectBriefContents } = input;
		const recentlyPausedProjects = briefData.recentlyPausedProjects ?? [];
		// Every task line names its project: the model is told to reference projects
		// and tasks by name, and without the name it had to guess which project a task
		// belonged to.
		const projectNames = new Map<string, string>();
		for (const project of briefData.projects) {
			projectNames.set(project.project.id, project.project.name);
		}
		if (briefData.workspace) projectNames.set(briefData.workspace.projectId, 'Workspace');
		const taskContext: TaskPromptContext = { briefDate: date, timezone };
		const formatTaskLine = (task: OntoTask): string =>
			formatTaskForPrompt(task, projectNames.get(task.project_id), taskContext);

		let prompt = `Generate a goal-oriented daily brief analysis.

Date: ${date}
Timezone: ${timezone}
${holidays && holidays.length > 0 ? `Holidays: ${holidays.join(', ')}\n` : ''}

## Overview Stats
- Active Projects: ${briefData.projects.length}
- Recently Paused Projects: ${recentlyPausedProjects.length}
- Tasks Today: ${briefData.todaysTasks.length}
- Recently Updated Tasks (7d): ${briefData.recentlyUpdatedTasks?.length ?? 0}
- Upcoming Tasks (next 7d): ${briefData.upcomingTasks?.length ?? 0}
- Blocked Tasks: ${briefData.blockedTasks.length}
- Overdue Tasks: ${briefData.overdueTasks.length}
- High Priority Tasks: ${briefData.highPriorityCount}
- Active Risks: ${briefData.risks.length}
- Requirements: ${briefData.requirements.length}
- Calendar Today: ${briefData.calendar.todayTotal}
- Calendar Upcoming: ${briefData.calendar.upcomingTotal}

`;

		if (recentlyPausedProjects.length > 0) {
			prompt += `## Recently Paused Projects\n`;
			prompt += `These projects are informational only. Do not infer tasks, risks, or next actions from them because paused project data is intentionally excluded.\n`;
			for (const project of recentlyPausedProjects.slice(0, 5)) {
				prompt += `- ${project.projectName} paused at ${project.pausedAt}\n`;
			}
			prompt += '\n';
		}

		if (briefData.calendar.todayTotal > 0 || briefData.calendar.upcomingTotal > 0) {
			prompt += `## Calendar Summary\n`;
			prompt += `${buildCalendarSummaryForPrompt(briefData)}\n\n`;
		}

		// Goal Progress Section
		if (briefData.goals.length > 0) {
			prompt += `## Goal Progress\n`;
			const activeGoals = briefData.goals.filter(
				(g) => g.goal.state_key !== 'achieved' && g.goal.state_key !== 'abandoned'
			);

			if (activeGoals.length > 0) {
				for (const goal of activeGoals) {
					prompt += formatGoalProgress(goal) + '\n';
				}
			} else {
				prompt += `No active goals defined.\n`;
			}
			prompt += '\n';
		}

		// Today's tasks, listed directly. Grouping by work mode dropped every task
		// without a work type (about half of all open tasks in prod), so the prompt said
		// "Tasks Today: N" and listed fewer. The work mode still shows on each line.
		prompt += `## Today's Tasks\n`;
		if (briefData.todaysTasks.length === 0) {
			prompt += `No tasks scheduled for today.\n`;
		} else {
			for (const task of briefData.todaysTasks.slice(0, ANALYSIS_TODAY_TASK_LIMIT)) {
				prompt += formatTaskLine(task) + '\n';
			}
			if (briefData.todaysTasks.length > ANALYSIS_TODAY_TASK_LIMIT) {
				prompt += `... and ${briefData.todaysTasks.length - ANALYSIS_TODAY_TASK_LIMIT} more\n`;
			}
		}
		prompt += '\n';

		// Recently Updated Tasks (per PROJECT_CONTEXT_ENRICHMENT_SPEC.md)
		if (briefData.recentlyUpdatedTasks && briefData.recentlyUpdatedTasks.length > 0) {
			prompt += `## Recently Updated Tasks (Last 7 Days)\n`;
			prompt += `*Tasks with recent activity - ordered by update time*\n\n`;
			for (const task of briefData.recentlyUpdatedTasks.slice(0, 10)) {
				prompt += formatTaskLine(task) + '\n';
			}
			if (briefData.recentlyUpdatedTasks.length > 10) {
				prompt += `... and ${briefData.recentlyUpdatedTasks.length - 10} more\n`;
			}
			prompt += '\n';
		}

		// Upcoming Tasks (per PROJECT_CONTEXT_ENRICHMENT_SPEC.md)
		if (briefData.upcomingTasks && briefData.upcomingTasks.length > 0) {
			prompt += `## Upcoming Tasks (Next 7 Days)\n`;
			prompt += `*Tasks with due dates or start dates coming up - deduplicated from recent updates*\n\n`;
			for (const task of briefData.upcomingTasks.slice(0, 5)) {
				prompt += formatTaskLine(task) + '\n';
			}
			if (briefData.upcomingTasks.length > 5) {
				prompt += `... and ${briefData.upcomingTasks.length - 5} more\n`;
			}
			prompt += '\n';
		}

		// Blocked Tasks
		if (briefData.blockedTasks.length > 0) {
			prompt += `## Blocked Tasks\n`;
			for (const task of briefData.blockedTasks.slice(0, 5)) {
				prompt += formatTaskLine(task) + '\n';
			}
			prompt += '\n';
		}

		// Overdue Tasks
		if (briefData.overdueTasks.length > 0) {
			prompt += `## Overdue Tasks\n`;
			for (const task of briefData.overdueTasks.slice(0, 5)) {
				prompt += formatTaskLine(task) + '\n';
			}
			prompt += '\n';
		}

		// Risks
		if (briefData.risks.length > 0) {
			prompt += `## Active Risks\n`;
			for (const risk of briefData.risks.slice(0, 3)) {
				prompt += formatRisk(risk) + '\n';
			}
			prompt += '\n';
		}

		// Requirements
		if (briefData.requirements.length > 0) {
			prompt += `## Requirements\n`;
			for (const req of briefData.requirements.slice(0, 5)) {
				prompt += `- ${req.text}\n`;
			}
			prompt += '\n';
		}

		// Recent Updates
		const totalUpdates =
			briefData.recentUpdates.tasks.length +
			briefData.recentUpdates.goals.length +
			briefData.recentUpdates.documents.length;

		if (totalUpdates > 0) {
			prompt += `## Recent Activity (Last 24h)\n`;
			prompt += `- ${briefData.recentUpdates.tasks.length} tasks updated\n`;
			prompt += `- ${briefData.recentUpdates.goals.length} goals with activity\n`;
			prompt += `- ${briefData.recentUpdates.documents.length} documents updated\n`;
			prompt += '\n';
		}

		// Project Summaries
		prompt += `## Project Details\n`;
		const maxProjectDetails = 5;
		const sortedProjects = [...briefData.projects].sort(compareProjectsForPromptInclusion);
		for (const project of sortedProjects.slice(0, maxProjectDetails)) {
			prompt += `\n### ${project.project.name}\n`;
			prompt += `- State: ${project.project.state_key}\n`;
			prompt += `- Today's Tasks: ${project.todaysTasks.length}\n`;
			prompt += `- This Week: ${project.thisWeekTasks.length}\n`;
			prompt += `- Blocked: ${project.blockedTasks.length}\n`;

			if (project.nextSteps.length > 0) {
				prompt += `- Next Steps: ${project.nextSteps[0]}\n`;
			}
			if (project.nextMilestone) {
				prompt += `- Next Milestone: ${project.nextMilestone}\n`;
			}
			if (project.goals.length > 0) {
				const activeGoals = project.goals.filter(
					(g) => g.goal.state_key !== 'achieved' && g.goal.state_key !== 'abandoned'
				);
				if (activeGoals.length > 0) {
					prompt += `- Goal Progress:\n`;
					for (const goal of activeGoals.slice(0, 2)) {
						prompt += `  ${formatGoalProgress(goal)}\n`;
					}
				}
			}
		}
		if (briefData.projects.length > maxProjectDetails) {
			prompt += `\n... and ${briefData.projects.length - maxProjectDetails} more projects\n`;
		}

		// Include formatted project briefs for detailed context (if available)
		if (projectBriefContents && projectBriefContents.length > 0) {
			prompt += `\n## Formatted Project Briefs\n`;
			prompt += `*Use these finalized briefs for accurate, specific analysis:*\n\n`;
			const maxBriefs = 5;
			const truncatedBriefs = projectBriefContents.slice(0, maxBriefs).map((content) => {
				if (content.length > 3000) {
					return content.slice(0, 3000) + '\n...(truncated)';
				}
				return content;
			});
			prompt += truncatedBriefs.join('\n---\n');
			prompt += '\n';
		}

		prompt += `
Write the analysis (250 words max). Lead with insight, not data.
Focus on: (1) What's really going on, (2) What matters most, (3) One clear recommendation.
Reference specific projects and tasks. Skip sections if you have nothing meaningful to add.`;

		return prompt;
	}
}

// ============================================================================
// EXECUTIVE SUMMARY PROMPT
// ============================================================================

export class OntologyExecutiveSummaryPrompt {
	static getSystemPrompt(): string {
		return `You are a confident productivity coach writing a daily brief summary. Your job: help the user understand what matters today and what to do about it, in 30 seconds or less.

**Your Voice:**
- Confident: The user CAN handle today
- Direct: Lead with the verdict, not the data
- Action-focused: Every sentence points to something to do
- Honest: If something's at risk, say it plainly

**Format (150 words max):**

Do NOT include a heading. Start directly with content.

1. **Day Verdict** (1 sentence)
   - What kind of day is this? "Loaded but manageable" / "Light day, good for deep work" / "3 blockers need attention first"

2. **Start Here** (1-2 sentences)
   - The ONE thing to do first and why it matters
   - Pattern: "Start with [Task]: it unblocks [impact]"

3. **Key Items** (3-4 bullets max)
   - Use 🔴 for urgent/blocked, ✅ for momentum, ⚠️ for at-risk
   - Reference actual task/goal names (never generic)
   - Each bullet = one actionable insight

4. **Momentum** (1 sentence, optional)
   - Only if there's recent progress worth noting
   - Skip if nothing meaningful to say

**Rules:**
- Scannable in 30 seconds (busy person glancing at phone)
- Bold the most important items
- No corporate language ("optimize", "leverage", "synergize")
- No filler ("It's important to note that...")
- If data is missing, skip that section. Don't pad`;
	}

	static buildUserPrompt(input: OntologyAnalysisPromptInput): string {
		const {
			date,
			timezone,
			briefData,
			holidays,
			projectBriefContents,
			yesterdayPlan,
			priorityActions
		} = input;
		const recentlyPausedProjects = briefData.recentlyPausedProjects ?? [];
		const startHereActions = (priorityActions ?? [])
			.map((action) => action.trim())
			.filter((action) => action.length > 0);

		// Calculate aggregate stats
		const activeGoals = briefData.goals.filter(
			(g) => g.goal.state_key !== 'achieved' && g.goal.state_key !== 'abandoned'
		);
		const goalsOnTrack = activeGoals.filter((g) => g.status === 'on_track').length;
		const goalsAtRisk = activeGoals.filter(
			(g) => g.status === 'at_risk' || g.status === 'behind'
		).length;

		let prompt = `Generate an executive summary for this ontology-based daily brief.

Date: ${date}
Timezone: ${timezone}
${holidays && holidays.length > 0 ? `Holidays: ${holidays.join(', ')}\n` : ''}

## Quick Stats
- Projects: ${briefData.projects.length}
- Recently Paused Projects: ${recentlyPausedProjects.length}
- Tasks Today: ${briefData.todaysTasks.length}
- Recently Updated (7d): ${briefData.recentlyUpdatedTasks?.length ?? 0}
- Upcoming (next 7d): ${briefData.upcomingTasks?.length ?? 0}
- High Priority: ${briefData.highPriorityCount}
- Blocked: ${briefData.blockedTasks.length}
- Overdue: ${briefData.overdueTasks.length}
- Requirements: ${briefData.requirements.length}
- Calendar Today: ${briefData.calendar.todayTotal}
- Calendar Upcoming: ${briefData.calendar.upcomingTotal}

## Goal Status
- Active Goals: ${activeGoals.length}
- On Track: ${goalsOnTrack}
- At Risk: ${goalsAtRisk}

## Risks
- Active Risks: ${briefData.risks.length}

`;

		if (recentlyPausedProjects.length > 0) {
			prompt += `## Recently Paused Projects\n`;
			prompt += `Mention these only as paused context. They are excluded from active project, task, goal, and calendar analysis.\n`;
			for (const project of recentlyPausedProjects.slice(0, 5)) {
				prompt += `- ${project.projectName} paused at ${project.pausedAt}\n`;
			}
			prompt += '\n';
		}

		if (briefData.calendar.todayTotal > 0 || briefData.calendar.upcomingTotal > 0) {
			prompt += `## Calendar Summary\n`;
			prompt += `${buildCalendarSummaryForPrompt(briefData)}\n\n`;
		}

		// Requirements (brief)
		if (briefData.requirements.length > 0) {
			prompt += `## Requirements\n`;
			prompt += `- Requirements: ${briefData.requirements
				.slice(0, 3)
				.map((r) => r.text)
				.join('; ')}\n`;
			prompt += '\n';
		}

		// Add goal details
		if (activeGoals.length > 0) {
			prompt += `## Goal Details\n`;
			for (const goal of activeGoals) {
				prompt += formatGoalProgress(goal) + '\n';
			}
			prompt += '\n';
		}

		if (yesterdayPlan && yesterdayPlan.length > 0) {
			prompt += `## Yesterday's Plan\n`;
			prompt += `Use this for continuity. If an item is still open, mention it only when it remains one of the best first actions today.\n`;
			for (const item of yesterdayPlan.slice(0, 5)) {
				const task = item.taskTitle ? ` | task: ${item.taskTitle}` : '';
				const project = item.projectName ? ` | project: ${item.projectName}` : '';
				prompt += `- ${item.action} [${item.status}${task}${project}]\n`;
			}
			prompt += '\n';
		}

		const othersActivity = formatOthersActivityForPrompt(briefData.othersActivity);
		if (othersActivity) {
			prompt += `## Changes by Other People and Agents (${briefData.othersActivity?.windowLabel})\n`;
			prompt += `The brief lists these in full under "While you were away". Mention one only when it changes what the user should do today: a teammate finished or added something the user depends on, or an agent made changes worth reviewing. One short mention at most; do not list them.\n`;
			prompt += `${othersActivity}\n\n`;
		}

		// Add project context with strategic task splits
		prompt += `## Project Context\n`;
		for (const project of [...briefData.projects]
			.sort(compareProjectsForPromptInclusion)
			.slice(0, 5)) {
			const scope = project.tasksScopedToReader
				? " (owned by someone else; today, overdue, upcoming and blocked count only the user's own tasks)"
				: '';
			prompt += `- **${project.project.name}**${scope}: ${project.todaysTasks.length} today`;
			if (project.overdueTasks.length > 0) {
				prompt += `, ${project.overdueTasks.length} overdue`;
			}
			if (project.recentlyUpdatedTasks && project.recentlyUpdatedTasks.length > 0) {
				prompt += `, ${project.recentlyUpdatedTasks.length} recently updated`;
			}
			if (project.upcomingTasks && project.upcomingTasks.length > 0) {
				prompt += `, ${project.upcomingTasks.length} upcoming`;
			}
			if (project.blockedTasks.length > 0) {
				prompt += `, ${project.blockedTasks.length} blocked`;
			}
			if (project.nextMilestone) {
				prompt += ` | Next: ${project.nextMilestone}`;
			}
			prompt += '\n';
		}

		// Include formatted project briefs for full context (if available)
		if (projectBriefContents && projectBriefContents.length > 0) {
			prompt += `\n## Detailed Project Briefs\n`;
			prompt += `*These are the finalized project briefs - use them to provide accurate, specific context:*\n\n`;
			const truncatedBriefs = projectBriefContents.slice(0, 5).map((content) => {
				if (content.length > 3000) {
					return content.slice(0, 3000) + '\n...(truncated)';
				}
				return content;
			});
			prompt += truncatedBriefs.join('\n---\n');
			prompt += '\n';
		}

		// The brief prints this same list under "Start Here", directly below the
		// summary. Without it the summary picked its own first action and the two
		// disagreed.
		if (startHereActions.length > 0) {
			prompt += `\n## Start Here List\n`;
			prompt += `The brief prints this list under "Start Here", right below your summary. The first thing you tell the user to do must be one of these items, named the way it is written here. Do not open with an action that is not on this list.\n`;
			startHereActions.forEach((action, index) => {
				prompt += `${index + 1}. ${action}\n`;
			});
		}

		const startHereRule =
			startHereActions.length > 0
				? ' That ONE thing must come from the Start Here List above.'
				: '';
		prompt += `
Write a 150-word executive summary following the system prompt structure.
Lead with the verdict ("Loaded day" / "Light day" / "Blockers first"), then the ONE thing to start with.${startHereRule}
Use actual project/task names from the briefs above. Be scannable: busy person, 30 seconds.`;

		return prompt;
	}
}

// ============================================================================
// PROJECT BRIEF PROMPT
// ============================================================================

export interface ProjectBriefPromptInput {
	date: string;
	timezone: string;
	project: ProjectBriefData;
}

/**
 * The project write-up's user prompt. `fingerprint` renders the same inputs so the
 * text reads the same on two different days unless something really changed:
 * - the date line is left out;
 * - day counts ("3 days overdue", "12d") become the state they describe (today /
 *   overdue / upcoming), so a task or goal that turns due or late still changes it;
 * - the rolling "Recent Changes" and "Recently Updated" lists, which shrink as items
 *   age out, are replaced by the project's last-change stamp and open-task count;
 * - "Upcoming" lists every task due this week, because the prompt's own list leaves
 *   out whatever "Recently Updated" already shows.
 * Everything else is shared with the real prompt, so a section added here is covered
 * by the fingerprint without further work.
 */
function renderProjectBriefUserPrompt(
	input: ProjectBriefPromptInput,
	fingerprint: boolean
): string {
	const { date, timezone, project } = input;
	const taskContext: TaskPromptContext = { briefDate: date, timezone, stableDates: fingerprint };
	const taskLine = (task: OntoTask): string => formatTaskForPrompt(task, undefined, taskContext);
	// Hand-built project data (tests, scripts) may carry no stamp; the rolling lists
	// are then the only record of recent change, so the fingerprint keeps them.
	const useChangeStamp = fingerprint && project.lastChangedAt !== undefined;

	let prompt = `Generate a project brief for: ${project.project.name}

${fingerprint ? '' : `Date: ${date}\n`}Timezone: ${timezone}

## Project Info
- Project ID: ${project.project.id}
- State: ${project.project.state_key}
- Type: ${project.project.type_key}
${project.project.description ? `- Description: ${project.project.description}` : ''}
`;

	if (project.tasksScopedToReader) {
		prompt += `\n## Whose Tasks\n`;
		prompt += `Someone else owns this project and the reader is a member. Today's Tasks, Overdue, This Week, Upcoming and Blocked list only the reader's own tasks (assigned to them, or added by them with no one assigned). Every other task belongs to the owner or a teammate: mention it only as project context, never as something the reader should do.\n`;
	}

	if (project.startHere) {
		prompt += `\n## Project Start Here\n`;
		prompt += `Document: ${project.startHere.title} [id: ${project.startHere.documentId}]\n`;
		if (project.startHere.updatedAt) {
			prompt += `Updated: ${project.startHere.updatedAt}\n`;
		}
		if (project.startHere.truncated) {
			prompt += `Trimmed to fit; use it for orientation only.\n`;
		}
		if (project.startHere.orientation) {
			prompt += `\nWhat this is: ${project.startHere.orientation}\n`;
		}
		if (project.startHere.currentState) {
			prompt += `\nCurrent state:\n${project.startHere.currentState}\n`;
		}
		if (project.startHere.status) {
			prompt += `\nStatus: ${project.startHere.status}\n`;
		}
	}

	prompt += `\n## Calendar Today (${project.calendarToday.length})\n`;

	if (project.calendarToday.length > 0) {
		for (const item of project.calendarToday.slice(0, 5)) {
			prompt += formatCalendarItemForPrompt(item, false) + '\n';
		}
	} else {
		prompt += `No project calendar items today.\n`;
	}

	if (project.calendarUpcoming.length > 0) {
		prompt += `\n## Upcoming Calendar (${project.calendarUpcoming.length})\n`;
		for (const item of project.calendarUpcoming.slice(0, 5)) {
			prompt += formatCalendarItemForPrompt(item, true) + '\n';
		}
	}

	if (useChangeStamp) {
		prompt += `\n## Change Stamp\n`;
		prompt += `- Last change: ${project.lastChangedAt ?? 'none'}\n`;
		prompt += `- Open tasks: ${project.openTaskCount ?? 0}\n`;
	} else if (project.recentChanges.length > 0) {
		prompt += `\n## Recent Changes\n`;
		for (const change of project.recentChanges.slice(0, 8)) {
			prompt += formatRecentChangeForPrompt(change) + '\n';
		}
	}

	if (project.documents.length > 0) {
		prompt += `\n## Recent Documents\n`;
		for (const document of project.documents.slice(0, 5)) {
			prompt += formatDocumentForPrompt(document) + '\n';
		}
	}

	if (project.plans.length > 0) {
		prompt += `\n## Plans\n`;
		const planLines = project.plans.slice(0, 5).map(formatPlanForPrompt);
		// Plans and goals arrive in database order, which is not guaranteed.
		if (fingerprint) planLines.sort();
		prompt += planLines.join('\n') + '\n';
	}

	prompt += `
## Today's Tasks (${project.todaysTasks.length})
`;

	if (project.todaysTasks.length > 0) {
		for (const task of project.todaysTasks.slice(0, 5)) {
			prompt += taskLine(task) + '\n';
		}
	} else {
		prompt += `No tasks scheduled for today.\n`;
	}

	if (project.overdueTasks.length > 0) {
		prompt += `\n## Overdue Tasks (${project.overdueTasks.length})\n`;
		for (const task of project.overdueTasks.slice(0, 5)) {
			prompt += taskLine(task) + '\n';
		}
	}

	prompt += `\n## This Week (${project.thisWeekTasks.length} tasks)\n`;

	// Recently Updated Tasks (per PROJECT_CONTEXT_ENRICHMENT_SPEC.md)
	if (
		!useChangeStamp &&
		project.recentlyUpdatedTasks &&
		project.recentlyUpdatedTasks.length > 0
	) {
		prompt += `\n## Recently Updated (Last 7 Days)\n`;
		for (const task of project.recentlyUpdatedTasks.slice(0, 5)) {
			prompt += taskLine(task) + '\n';
		}
		if (project.recentlyUpdatedTasks.length > 5) {
			prompt += `... and ${project.recentlyUpdatedTasks.length - 5} more\n`;
		}
	}

	// Upcoming Tasks (per PROJECT_CONTEXT_ENRICHMENT_SPEC.md)
	let upcomingTasks = (project.upcomingTasks ?? []).slice(0, 5);
	if (useChangeStamp) {
		const todaysTaskIds = new Set(project.todaysTasks.map((task) => task.id));
		upcomingTasks = project.thisWeekTasks.filter((task) => !todaysTaskIds.has(task.id));
	}
	if (upcomingTasks.length > 0) {
		prompt += `\n## Upcoming (Next 7 Days)\n`;
		for (const task of upcomingTasks) {
			prompt += taskLine(task) + '\n';
		}
	}

	// Goals
	if (project.goals.length > 0) {
		prompt += `\n## Goal Progress\n`;
		const goalLines = project.goals.map((goal) => formatGoalProgress(goal, fingerprint));
		if (fingerprint) goalLines.sort();
		prompt += goalLines.join('\n') + '\n';
	}

	// Blocked
	if (project.blockedTasks.length > 0) {
		prompt += `\n## Blocked Tasks (${project.blockedTasks.length})\n`;
		for (const task of project.blockedTasks.slice(0, 3)) {
			prompt += taskLine(task) + '\n';
		}
	}

	// The next step the project page shows now: the short line, then the longer version.
	if (project.nextSteps.length > 0) {
		prompt += `\n## Current Next Step\n`;
		for (const step of project.nextSteps) {
			prompt += `- ${step}\n`;
		}
	}

	// Milestone
	const nextMilestone = fingerprint
		? (project.nextMilestoneStable ?? project.nextMilestone)
		: project.nextMilestone;
	if (nextMilestone) {
		prompt += `\n## Next Milestone\n- ${nextMilestone}\n`;
	}

	if (project.requirements.length > 0) {
		prompt += `\n## Requirements\n`;
		for (const requirement of project.requirements.slice(0, 5)) {
			prompt += `- ${requirement.text}\n`;
		}
	}

	prompt += `
Write the JSON response now. The briefMarkdown should use this structure when data exists:
## [${project.project.name}](/projects/${project.project.id})

### Status
### Calendar
### Recent Changes
### Goal Progress
### Today's Work
### Blockers
### Next Steps

Omit empty sections.

Also return nextStepShort and nextStepLong as the persisted project next step. If the Current Next Step above is still right, return it unchanged. Otherwise anchor a new one in goals, plans, milestones, active tasks, recent changes, and calendar commitments.`;

	return prompt;
}

export class OntologyProjectBriefPrompt {
	static getSystemPrompt(): string {
		return `You are a BuildOS productivity strategist writing a concise project-specific daily brief.

Prioritize:
- Calendar commitments for this project today and over the next 7 days
- Recently created or updated documents, goals, plans, tasks, and events
- Active goals, active plans, blockers, milestones, and the next best action

Rules:
- Use only the provided calendar event information for scheduling context.
- Do not invent events, documents, goals, plans, or task status.
- Be concrete and name the work that changed.
- Keep the briefMarkdown under 220 words.
- This write-up is shown again on later days while the project stays unchanged. Give dates as calendar dates ("Nov 20"). You may say a task is due today or overdue, but do not write "yesterday", "tomorrow", "in 3 days", or a count of days overdue.
- Return the project-level next step in nextStepShort/nextStepLong. If the current next step is still right, return it unchanged, word for word; if it is stale, replace it.
- Return JSON only with this shape:
{
  "briefMarkdown": "Markdown brief beginning with the project heading",
  "nextStepShort": "<=120 chars, one concrete next action, or empty string",
  "nextStepLong": "2-4 sentences, <=600 chars with reasoning and useful entity references, or empty string"
}`;
	}

	static buildUserPrompt(input: ProjectBriefPromptInput): string {
		return renderProjectBriefUserPrompt(input, false);
	}

	/**
	 * The text the write-up's input hash is taken over: the system prompt plus the
	 * user prompt in its day-stable rendering (see `renderProjectBriefUserPrompt`).
	 * Two days with the same text have nothing new to write about; a changed prompt
	 * template changes the text too, so a prompt edit refreshes every write-up once.
	 */
	static buildFingerprintSource(input: ProjectBriefPromptInput): string {
		return `${OntologyProjectBriefPrompt.getSystemPrompt()}\n\n${renderProjectBriefUserPrompt(input, true)}`;
	}
}

// ============================================================================
// RE-ENGAGEMENT PROMPT (Ontology version)
// ============================================================================

export interface OntologyReengagementPromptInput {
	date: string;
	timezone: string;
	daysSinceLastLogin: number;
	lastLoginDate: string;
	engagementStage: 'reengagement' | 'dormant';
	briefData: OntologyBriefData;
}

export class OntologyReengagementPrompt {
	static getSystemPrompt(
		daysSinceLastLogin: number,
		engagementStage: 'reengagement' | 'dormant' = 'reengagement'
	): string {
		const tone = this.getToneForInactivityLevel(daysSinceLastLogin, engagementStage);

		if (engagementStage === 'dormant') {
			return `You are writing a dormant-account daily brief email for a BuildOS user who has not logged in for ${daysSinceLastLogin} days.

Your tone should be ${tone}. Focus on:
1. Being direct that BuildOS has not seen them since their last visit date
2. Reminding them what projects they created and when those projects started
3. Avoiding a fake "today's work" framing if there is no recent activity
4. Offering two clear choices: return to BuildOS or turn off daily briefs
5. Keeping the message useful even if they no longer want the product

Structure:
- Start with one plain sentence acknowledging the long gap
- Mention the oldest or most important projects by name with created dates when available
- Summarize any unresolved tasks, goals, or blockers as "left open" context
- End by telling them they can return to BuildOS or turn off daily briefs from the email/footer

Keep it under 175 words. Use Markdown formatting.
Be specific about their actual work - no placeholders. Do not guilt-trip the user.`;
		}

		return `You are a BuildOS productivity coach writing a re-engagement message for a user who hasn't logged in for ${daysSinceLastLogin} days.

Your tone should be ${tone}. Focus on:
1. Acknowledging their absence without guilt
2. Leading with goal targets (if set) - show upcoming or overdue dates
3. Highlighting requirements in progress that may need attention
4. Surfacing any active risks or blockers
5. Making it easy to jump back in with clear next actions

Structure:
- Start with a warm, brief greeting
- Show goal status (what's on track, what needs attention)
- Mention key requirements in progress
- Highlight any urgent items (overdue, blocked, risks)
- End with an encouraging call-to-action

Keep it under 200 words. Use Markdown formatting.
Be specific about their actual work - no placeholders.`;
	}

	static getToneForInactivityLevel(
		daysSinceLastLogin: number,
		engagementStage: 'reengagement' | 'dormant' = 'reengagement'
	): string {
		if (engagementStage === 'dormant') {
			return 'plain, respectful, and low-pressure';
		}
		if (daysSinceLastLogin <= 4) {
			return 'gentle and encouraging';
		} else if (daysSinceLastLogin <= 14) {
			return 'motivating and goal-focused';
		} else {
			return 'warm but direct with strategic value proposition';
		}
	}

	static buildUserPrompt(input: OntologyReengagementPromptInput): string {
		const { date, timezone, daysSinceLastLogin, lastLoginDate, engagementStage, briefData } =
			input;
		const recentlyPausedProjects = briefData.recentlyPausedProjects ?? [];

		const activeGoals = briefData.goals.filter(
			(g) => g.goal.state_key !== 'achieved' && g.goal.state_key !== 'abandoned'
		);
		const goalsAtRisk = activeGoals.filter(
			(g) => g.status === 'at_risk' || g.status === 'behind'
		);

		let prompt = `Generate a re-engagement message.

Date: ${date}
Timezone: ${timezone}
Days since last login: ${daysSinceLastLogin}
Last login: ${lastLoginDate}
Engagement stage: ${engagementStage}

## Quick Stats
- Active Projects: ${briefData.projects.length}
- Recently Paused Projects: ${recentlyPausedProjects.length}
- Pending Tasks: ${briefData.todaysTasks.length + briefData.overdueTasks.length}
- Overdue: ${briefData.overdueTasks.length}
- Blocked: ${briefData.blockedTasks.length}
- Calendar Today: ${briefData.calendar.todayTotal}
- Calendar Upcoming: ${briefData.calendar.upcomingTotal}

## Goal Status
- Active Goals: ${activeGoals.length}
- Goals at Risk: ${goalsAtRisk.length}

`;

		if (engagementStage === 'dormant') {
			const projectTimeline = briefData.projects
				.slice()
				.sort(
					(a, b) =>
						new Date(a.project.created_at).getTime() -
						new Date(b.project.created_at).getTime()
				)
				.slice(0, 8);

			if (projectTimeline.length > 0) {
				prompt += `## Project Timeline\n`;
				prompt += `Use this to remind the user what they started. Include dates when they help the message feel concrete.\n`;
				for (const project of projectTimeline) {
					prompt += `- ${project.project.name}: created ${project.project.created_at}, last updated ${project.project.updated_at}, state ${project.project.state_key}\n`;
				}
				prompt += '\n';
			}

			prompt += `## Dormant Account CTA\n`;
			prompt += `The email footer includes links to open BuildOS, manage preferences, and turn off daily briefs. End with those choices, not with a generic productivity pep talk.\n\n`;
		}

		if (recentlyPausedProjects.length > 0) {
			prompt += `## Recently Paused Projects\n`;
			prompt += `Mention these only as paused context. They are excluded from active work analysis.\n`;
			for (const project of recentlyPausedProjects.slice(0, 5)) {
				prompt += `- ${project.projectName} paused at ${project.pausedAt}\n`;
			}
			prompt += '\n';
		}

		if (briefData.calendar.todayTotal > 0 || briefData.calendar.upcomingTotal > 0) {
			prompt += `## Calendar Summary\n`;
			prompt += `${buildCalendarSummaryForPrompt(briefData)}\n\n`;
		}

		// Goal details
		if (activeGoals.length > 0) {
			prompt += `## Goal Progress\n`;
			for (const goal of activeGoals) {
				prompt += formatGoalProgress(goal) + '\n';
			}
			prompt += '\n';
		}

		// Risks
		if (briefData.risks.length > 0) {
			prompt += `## Active Risks\n`;
			for (const risk of briefData.risks.slice(0, 2)) {
				prompt += formatRisk(risk) + '\n';
			}
			prompt += '\n';
		}

		// Overdue tasks
		if (briefData.overdueTasks.length > 0) {
			prompt += `## Overdue Tasks\n`;
			for (const task of briefData.overdueTasks.slice(0, 3)) {
				prompt +=
					formatTaskForPrompt(task, undefined, { briefDate: date, timezone }) + '\n';
			}
			prompt += '\n';
		}

		prompt +=
			engagementStage === 'dormant'
				? `
Write a dormant-account check-in following the system instructions.
Lead with the last-visit date and project timeline. Make the choices clear: return to BuildOS or turn off daily briefs.`
				: `
Write a re-engagement message following the system instructions.
Lead with goal targets (if set) and make it easy to jump back in.`;

		return prompt;
	}
}
