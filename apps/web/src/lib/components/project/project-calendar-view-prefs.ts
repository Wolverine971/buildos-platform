// apps/web/src/lib/components/project/project-calendar-view-prefs.ts
/**
 * One person's view choices for project calendars, kept in this browser: which layers show,
 * whether their own Google calendars sit behind the project's dates, and which of those
 * calendars are hidden. Shared by every project so the overlay looks the same everywhere.
 */
import { browser } from '$app/environment';

export type ProjectCalendarLayer = 'events' | 'range' | 'due' | 'start';

export interface ProjectCalendarViewPrefs {
	layers: Record<ProjectCalendarLayer, boolean>;
	showOwnCalendars: boolean;
	hiddenSourceIds: string[];
}

const STORAGE_KEY = 'buildos:project-calendar-view:v1';

export const DEFAULT_PROJECT_CALENDAR_VIEW_PREFS: ProjectCalendarViewPrefs = {
	layers: { events: true, range: true, due: true, start: false },
	showOwnCalendars: true,
	hiddenSourceIds: []
};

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
			hiddenSourceIds: Array.isArray(parsed.hiddenSourceIds)
				? parsed.hiddenSourceIds.filter((id): id is string => typeof id === 'string')
				: []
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
