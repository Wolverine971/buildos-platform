// apps/web/src/lib/components/project/project-calendar-view-prefs.ts
/**
 * One person's view choices for project calendars, kept in this browser: which layers show,
 * whether their own Google calendars sit behind the project's dates, which of those are
 * hidden (same on every project), and which other projects' calendars they turned on for
 * a given project (those start off, so a project shows only you plus itself).
 */
import { browser } from '$app/environment';

export type ProjectCalendarLayer = 'events' | 'range' | 'due' | 'start';

export interface ProjectCalendarViewPrefs {
	layers: Record<ProjectCalendarLayer, boolean>;
	showOwnCalendars: boolean;
	/** Your own calendars you hid; the same on every project. */
	hiddenSourceIds: string[];
	/** Other projects' calendars you turned on, per project (they start off). */
	shownProjectSourceIds: Record<string, string[]>;
}

const STORAGE_KEY = 'buildos:project-calendar-view:v1';

export const DEFAULT_PROJECT_CALENDAR_VIEW_PREFS: ProjectCalendarViewPrefs = {
	layers: { events: true, range: true, due: true, start: false },
	showOwnCalendars: true,
	hiddenSourceIds: [],
	shownProjectSourceIds: {}
};

function stringList(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}

export function loadProjectCalendarViewPrefs(): ProjectCalendarViewPrefs {
	const defaults = structuredClone(DEFAULT_PROJECT_CALENDAR_VIEW_PREFS);
	if (!browser) return defaults;
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return defaults;
		const parsed = JSON.parse(raw) as Partial<ProjectCalendarViewPrefs>;
		const layers = { ...defaults.layers };
		for (const key of Object.keys(layers) as ProjectCalendarLayer[]) {
			const value = parsed.layers?.[key];
			if (typeof value === 'boolean') layers[key] = value;
		}
		return {
			layers,
			showOwnCalendars:
				typeof parsed.showOwnCalendars === 'boolean'
					? parsed.showOwnCalendars
					: defaults.showOwnCalendars,
			hiddenSourceIds: stringList(parsed.hiddenSourceIds),
			shownProjectSourceIds:
				parsed.shownProjectSourceIds && typeof parsed.shownProjectSourceIds === 'object'
					? Object.fromEntries(
							Object.entries(parsed.shownProjectSourceIds).map(([key, value]) => [
								key,
								stringList(value)
							])
						)
					: {}
		};
	} catch {
		return defaults;
	}
}

export function saveProjectCalendarViewPrefs(prefs: ProjectCalendarViewPrefs): void {
	if (!browser) return;
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
	} catch {
		// Private mode or a full quota: the choice just lasts for this visit.
	}
}
