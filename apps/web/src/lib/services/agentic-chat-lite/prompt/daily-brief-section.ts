// apps/web/src/lib/services/agentic-chat-lite/prompt/daily-brief-section.ts
//
// The brief itself, for a chat opened from it ("Chat about brief"). The context loader
// reads the brief for a `daily_brief` chat (executive_summary, priority_actions,
// project_briefs; context-loader.ts loadDailyBriefContextData), but from stage S7
// (2026-09-04) until 2026-12-04 nothing rendered it: the model got a "you are in a
// daily-brief turn" line and none of the brief, so "why is this first?" or "plan my
// day from this" were answered from scratch.
//
// Briefs are long (measured 2026-12-04 over 200 briefs: ~37k chars, p90 ~44k), and
// most of that is one write-up per project. So this renders the brief's top half (the
// Executive Brief, Start Here, Calendar, Attention Required and the other workspace
// sections) in full up to a cap, the priority actions, and one line per project part
// with its id, which the project tools read in depth. The brief's markdown links stay:
// they carry the task and project ids (/projects/<project_id>/tasks/<task_id>) that
// "mark these done" needs.
import type { ChatContextType } from '@buildos/shared-types';
import { estimateTokensFromText } from '$lib/services/agentic-chat-v2/context-usage';
import type { LitePromptSection } from './types';

/** The brief's top half rides whole up to here (p50 3.7k, p90 8.8k, max 14.5k measured). */
export const DAILY_BRIEF_TOP_MAX_CHARS = 9000;
const PRIORITY_ACTION_LIMIT = 8;
const PRIORITY_ACTION_MAX_CHARS = 200;
const PROJECT_LINE_LIMIT = 40;
const PROJECT_NAME_MAX_CHARS = 60;
/** Where the per-project write-ups start inside executive_summary (ontologyBriefGenerator.ts). */
const PROJECT_DETAILS_HEADING = /\n## Project Details\b/;

type BriefProjectPart = { project_id: string; project_name: string | null };

export type DailyBriefPromptData = {
	briefId: string;
	briefDate: string | null;
	summary: string;
	priorityActions: string[];
	projects: BriefProjectPart[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string | null {
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function oneLine(value: string, maxChars: number): string {
	const collapsed = value.replace(/\s+/g, ' ').trim();
	return collapsed.length > maxChars
		? `${collapsed.slice(0, maxChars - 1).trimEnd()}…`
		: collapsed;
}

/**
 * The brief from loaded context, or null. The loader is the only writer, but the
 * context can come back from a session cache, so the shape is read defensively.
 */
export function readDailyBrief(data: unknown): DailyBriefPromptData | null {
	if (!isRecord(data)) return null;
	const briefId = text(data.brief_id);
	if (!briefId) return null;
	const projects = Array.isArray(data.project_briefs)
		? data.project_briefs.filter(isRecord).flatMap((part) => {
				const projectId = text(part.project_id);
				return projectId
					? [{ project_id: projectId, project_name: text(part.project_name) }]
					: [];
			})
		: [];
	return {
		briefId,
		briefDate: text(data.brief_date),
		summary: typeof data.executive_summary === 'string' ? data.executive_summary : '',
		priorityActions: Array.isArray(data.priority_actions)
			? data.priority_actions.flatMap((action) => {
					const value = text(action);
					return value ? [value] : [];
				})
			: [],
		projects
	};
}

/**
 * The brief's top half, before the per-project write-ups, cut at a section
 * boundary when it runs past the cap.
 */
export function briefTopHalf(
	summary: string,
	maxChars = DAILY_BRIEF_TOP_MAX_CHARS
): {
	text: string;
	trimmed: boolean;
} {
	const top = summary.split(PROJECT_DETAILS_HEADING)[0]?.trim() ?? '';
	if (top.length <= maxChars) return { text: top, trimmed: false };
	const sections = top.split(/\n(?=## )/);
	let kept = '';
	for (const section of sections) {
		const next = kept ? `${kept}\n${section}` : section;
		if (next.length > maxChars) break;
		kept = next;
	}
	// One section alone past the cap: keep its first part, cut on a line.
	if (!kept) {
		const cut = top.slice(0, maxChars);
		kept = cut.slice(0, Math.max(cut.lastIndexOf('\n'), 0)) || cut;
	}
	return { text: kept.trim(), trimmed: true };
}

export function buildDailyBriefSection(
	contextType: ChatContextType,
	data: unknown
): LitePromptSection | null {
	if (contextType !== 'daily_brief') return null;
	const brief = readDailyBrief(data);
	if (!brief) return null;

	const top = briefTopHalf(brief.summary);
	const blocks: string[] = [
		[
			`The user opened this chat from their daily brief${brief.briefDate ? ` for ${brief.briefDate}` : ''} [${brief.briefId}]. It is on their screen beside this chat: treat it as what you are both looking at.`,
			'Answer from it first: what it says, why something is at the top (its Attention Required, overdue and blocked items, goals and calendar), and turning it into a plan for today. Links in it carry ids: /projects/<project_id>/tasks/<task_id> is a task, /projects/<project_id> a project. Act on those ids directly instead of searching again. If the brief and a fresh read disagree, say the brief is out of date and use the fresh read.'
		].join('\n')
	];

	const actions = brief.priorityActions.slice(0, PRIORITY_ACTION_LIMIT);
	if (actions.length > 0) {
		blocks.push(
			[
				'Priority actions in the brief:',
				...actions.map(
					(action, index) => `${index + 1}. ${oneLine(action, PRIORITY_ACTION_MAX_CHARS)}`
				),
				...(brief.priorityActions.length > actions.length
					? [`+${brief.priorityActions.length - actions.length} more`]
					: [])
			].join('\n')
		);
	}

	if (top.text) {
		blocks.push(
			[
				'The brief:',
				'````markdown',
				top.text,
				'````',
				...(top.trimmed
					? [
							'(Trimmed here for length; the user sees the rest. Read a project in depth by its id.)'
						]
					: [])
			].join('\n')
		);
	}

	if (brief.projects.length > 0) {
		const shown = brief.projects.slice(0, PROJECT_LINE_LIMIT);
		blocks.push(
			[
				`The brief also has a write-up for each of ${brief.projects.length} project${brief.projects.length === 1 ? '' : 's'} (status, recent changes, goals, blockers, next step), not repeated here. For "tell me more" about one, read that project by id:`,
				...shown.map(
					(part) =>
						`- ${oneLine(part.project_name ?? 'Untitled project', PROJECT_NAME_MAX_CHARS)} [${part.project_id}]`
				),
				...(brief.projects.length > shown.length
					? [`+${brief.projects.length - shown.length} more`]
					: [])
			].join('\n')
		);
	}

	const content = blocks.join('\n\n');
	return {
		id: 'daily_brief',
		title: 'Daily Brief',
		kind: 'dynamic',
		source: 'lite.daily_brief',
		slots: {
			contextType,
			briefId: brief.briefId,
			briefDate: brief.briefDate,
			priorityActions: actions.length,
			projectParts: brief.projects.length,
			topChars: top.text.length,
			topTrimmed: top.trimmed
		},
		content,
		chars: content.length,
		estimatedTokens: estimateTokensFromText(content)
	};
}
