// apps/web/src/lib/components/dashboard/dashboard-presentation.ts
import type { DashboardChatSessionActivity } from '$lib/types/dashboard-analytics';
import { stripEntityReferences } from '$lib/utils/entity-reference-parser';
import { stripMarkdown } from '$lib/utils/markdown-text';

export function formatActivityDay(value: string, now = new Date()): string {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return 'Recent';
	const yesterday = new Date(now);
	yesterday.setDate(now.getDate() - 1);
	if (date.toDateString() === now.toDateString()) return 'Today';
	if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
	return date.toLocaleDateString(undefined, {
		month: 'short',
		day: 'numeric',
		year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric'
	});
}

/** Where a chat happened, in product words. The server's context label is internal phrasing
 * ("Chat session in global context") and is never shown. */
function chatPlace(
	session: Pick<DashboardChatSessionActivity, 'project_name' | 'context_type'>
): string {
	const project = session.project_name?.trim();
	if (project) return project;
	switch (session.context_type) {
		case 'calendar':
			return 'Calendar';
		case 'daily_brief':
		case 'daily_brief_update':
			return 'Daily brief';
		case 'project_create':
			return 'New project';
		default:
			return 'Workspace';
	}
}

/** One line of readable text, cut at a word near `max` characters. */
function previewLine(text: string | null | undefined, max = 60): string {
	const line = stripMarkdown(stripEntityReferences(text ?? ''))
		.replace(/\s+/g, ' ')
		.trim();
	if (line.length <= max) return line;
	const cut = line.slice(0, max);
	const space = cut.lastIndexOf(' ');
	return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export function getDashboardChatPresentation(
	session: Pick<
		DashboardChatSessionActivity,
		'title' | 'summary' | 'project_name' | 'last_activity_at'
	> &
		Partial<
			Pick<DashboardChatSessionActivity, 'context_type' | 'context_label' | 'first_message'>
		>
): { title: string; subtitle: string } {
	const place = chatPlace({
		project_name: session.project_name,
		context_type: session.context_type ?? null
	});
	const title = session.title.trim();
	// Exact compatibility sentinel emitted by both the dashboard RPC and its
	// service fallback, not a heuristic for interpreting user-written language.
	// A manually chosen identical title only gets a different preview label.
	if (title && title !== 'Untitled chat session') return { title, subtitle: place };

	// No title yet: the summary, else the first thing the person asked.
	const preview = previewLine(session.summary, 80) || previewLine(session.first_message);
	const date = new Date(session.last_activity_at);
	const timestamp = Number.isNaN(date.getTime())
		? ''
		: date.toLocaleString(undefined, {
				month: 'short',
				day: 'numeric',
				hour: 'numeric',
				minute: '2-digit'
			});
	return {
		title: preview || `${place} chat`,
		subtitle: [preview ? place : '', timestamp].filter(Boolean).join(' · ')
	};
}
