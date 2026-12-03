// apps/web/src/lib/components/project/project-calendar-summary.ts
/** The bits of a project's linked calendar the header shortcut needs, or null when none. */
export interface ProjectCalendarSummary {
	name: string;
	color: string | null;
}

export async function fetchProjectCalendarSummary(
	projectId: string
): Promise<ProjectCalendarSummary | null> {
	const response = await fetch(`/api/onto/projects/${projectId}/calendar`);
	if (!response.ok) return null;
	const body = await response.json().catch(() => null);
	const data = body?.data;
	if (!data || typeof data !== 'object' || !data.calendar_id) return null;
	return {
		name: String(data.calendar_name || 'Project calendar'),
		color: typeof data.hex_color === 'string' ? data.hex_color : null
	};
}
