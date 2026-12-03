// apps/web/src/routes/api/onto/shared/input-normalization.ts
import {
	CivilDateError,
	hasCivilTimezoneSensitiveValue,
	isDateOnlyValue,
	normalizeDateOnlyInput,
	resolveUserCivilTimezone
} from '@buildos/shared-agent-ops';
import { ONTO_TASK_PRIORITY_WORDS } from '@buildos/shared-types';
import { isValidTypeKey } from '$lib/types/onto';

type Normalized<T> = { ok: true; value: T } | { ok: false; error: string };

type DateBoundary = 'start' | 'end';

function ok<T>(value: T): Normalized<T> {
	return { ok: true, value };
}

function err<T = never>(error: string): Normalized<T> {
	return { ok: false, error };
}

function clampPriority(value: number): number {
	return Math.min(5, Math.max(1, Math.round(value)));
}

/**
 * True when a value needs a user timezone to be interpreted: a bare calendar
 * date, or an offset-less wall-clock datetime (`2026-09-23T17:00:00`), which
 * Postgres would otherwise read as UTC. Same rule as the agent gateway. Routes
 * call it before paying for the `users.timezone` read.
 */
export function needsCivilTimezone(...values: unknown[]): boolean {
	return hasCivilTimezoneSensitiveValue(values);
}

/** Re-exported so routes resolve the same timezone source as the gateway. */
export { resolveUserCivilTimezone };

export type CalendarSyncMode = 'auto' | 'none';

/**
 * Explicit switch for task calendar side effects on create/update. Default
 * 'auto' preserves today's behavior; 'none' means the caller asked for no
 * calendar events or time blocks, so nothing is created or enqueued.
 */
export function normalizeCalendarSyncInput(value: unknown): Normalized<CalendarSyncMode> {
	if (value === undefined || value === null || value === '') return ok('auto');
	if (typeof value === 'string') {
		const normalized = value.trim().toLowerCase();
		if (normalized === 'auto' || normalized === 'none') return ok(normalized);
	}
	return err('calendar_sync must be one of: auto, none');
}

export type TaskCalendarEventReceipt = {
	id: string;
	title: string;
	start_at: string;
	end_at: string;
};

/**
 * What the calendar side of a task write actually did. Included in the API
 * response so a tool receipt states real side effects instead of inferring
 * them from the task row alone.
 */
export type TaskCalendarSyncReceipt = {
	calendar_sync: 'synced' | 'skipped' | 'unchanged' | 'failed';
	calendar_events?: TaskCalendarEventReceipt[];
	removed_calendar_event_count?: number;
};

export function toTaskCalendarSyncReceipt(result: unknown): TaskCalendarSyncReceipt {
	if (!result || typeof result !== 'object' || !Array.isArray((result as any).events)) {
		return { calendar_sync: 'synced', calendar_events: [] };
	}
	const summary = result as {
		events: TaskCalendarEventReceipt[];
		removed_event_count?: number;
	};
	return {
		calendar_sync: 'synced',
		calendar_events: summary.events,
		...(typeof summary.removed_event_count === 'number' && summary.removed_event_count > 0
			? { removed_calendar_event_count: summary.removed_event_count }
			: {})
	};
}

export function normalizeRequiredString(value: unknown, field: string): Normalized<string> {
	if (typeof value !== 'string') {
		return err(`${field} is required`);
	}

	const trimmed = value.trim();
	if (!trimmed) {
		return err(`${field} is required`);
	}

	return ok(trimmed);
}

export function normalizeOptionalString(value: unknown): string | null | undefined {
	if (value === undefined) return undefined;
	if (value === null) return null;
	if (typeof value !== 'string') return undefined;

	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

export function normalizeTypeKeyInput(value: unknown, scope: string, fallback: string): string {
	if (typeof value !== 'string') {
		return fallback;
	}

	const trimmed = value.trim();
	if (!trimmed) {
		return fallback;
	}

	return isValidTypeKey(trimmed, scope) ? trimmed : fallback;
}

export function normalizePriorityInput(
	value: unknown,
	options: { defaultValue?: number; allowNull?: boolean } = {}
): Normalized<number | null | undefined> {
	if (value === undefined) {
		return ok(options.defaultValue);
	}

	if (value === null || value === '') {
		return ok(options.allowNull ? null : options.defaultValue);
	}

	if (typeof value === 'number') {
		return Number.isFinite(value) ? ok(clampPriority(value)) : err('priority must be a number');
	}

	if (typeof value === 'string') {
		const trimmed = value.trim().toLowerCase();
		if (!trimmed) {
			return ok(options.allowNull ? null : options.defaultValue);
		}

		// Word priorities resolve through the canonical five-rung scale
		// (ONTO_TASK_PRIORITY_LABELS). The local map this replaced collapsed the
		// scale to three rungs — "high" landed on 1 (Critical) and "low" on 5
		// (Nice to have), so every word priority the API accepted was one or two
		// rungs off what the task detail UI then displayed.
		const labelValue = ONTO_TASK_PRIORITY_WORDS[trimmed];
		if (labelValue !== undefined) {
			return ok(labelValue);
		}

		const numericValue = Number(trimmed);
		if (Number.isFinite(numericValue)) {
			return ok(clampPriority(numericValue));
		}
	}

	return err('priority must be a number from 1 to 5');
}

/**
 * A bare `YYYY-MM-DD` is a civil day in the user's timezone: `start` opens it,
 * `end` closes it at 23:59:59 local. An offset-less wall-clock datetime is that
 * time on the user's clock. Passing no timezone falls back to UTC,
 * which is what this route did for every user before timezones were threaded in.
 */
/**
 * The plain date (no time) a date input names: the day for a bare YYYY-MM-DD,
 * null for a clock time or a cleared date. Sent next to the instant as
 * `due_date` / `start_date`, so every teammate sees the same day.
 */
export function plainDateInput(value: unknown): string | null {
	return typeof value === 'string' && isDateOnlyValue(value) ? value.trim() : null;
}

export function normalizeDateTimeInput(
	value: unknown,
	field: string,
	boundary: DateBoundary,
	timezone?: string | null
): Normalized<string | null | undefined> {
	if (value === undefined) {
		return ok(undefined);
	}

	if (value === null) {
		return ok(null);
	}

	if (value instanceof Date) {
		return Number.isNaN(value.getTime())
			? err(`${field} must be a valid date`)
			: ok(value.toISOString());
	}

	if (typeof value !== 'string') {
		return err(`${field} must be a valid date`);
	}

	const trimmed = value.trim();
	if (!trimmed) {
		return ok(null);
	}

	try {
		return ok(
			normalizeDateOnlyInput(trimmed, {
				boundary,
				timezone,
				datetimeOutput: 'iso'
			})
		);
	} catch (error) {
		if (error instanceof CivilDateError) {
			return err(`${field} must be a valid date`);
		}
		throw error;
	}
}
