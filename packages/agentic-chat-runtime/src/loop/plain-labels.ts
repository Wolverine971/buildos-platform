// packages/agentic-chat-runtime/src/loop/plain-labels.ts
//
// What the app calls a task's status, priority and estimate. One wording for the
// receipt that code writes and for the save result the model reads, so a reply
// says "High priority, 2 hr" and not "priority 2, props.duration_minutes 120"
// (production battery 2026-12-14: 14 of 42 replies quoted a stored field name).

import { ONTO_TASK_PRIORITY_LABELS } from '@buildos/shared-types';

const TASK_STATE_LABELS: Readonly<Record<string, string>> = {
	todo: 'To do',
	in_progress: 'In progress',
	blocked: 'Blocked',
	done: 'Done'
};

/** "In progress" for `in_progress`. An unlisted state reads as its own words, capitalized. */
export function plainTaskState(stateKey: unknown): string | null {
	if (typeof stateKey !== 'string' || !stateKey.trim()) return null;
	const key = stateKey.trim();
	const words = key.replace(/_/g, ' ');
	return TASK_STATE_LABELS[key] ?? `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** "High" for 2 (or "2"). Null off the 1 to 5 scale. */
export function plainTaskPriority(priority: unknown): string | null {
	const rung = typeof priority === 'string' && priority.trim() ? Number(priority) : priority;
	return (
		ONTO_TASK_PRIORITY_LABELS[rung as keyof typeof ONTO_TASK_PRIORITY_LABELS] ?? null
	);
}

/** "1 hr 30 min" for 90 (or "90"). Null unless it is a whole number of minutes above zero. */
export function plainDuration(minutes: unknown): string | null {
	const total = typeof minutes === 'string' && minutes.trim() ? Number(minutes) : minutes;
	if (typeof total !== 'number' || !Number.isInteger(total) || total <= 0) return null;
	const hours = Math.floor(total / 60);
	const rest = total % 60;
	return [hours ? `${hours} hr` : '', rest ? `${rest} min` : ''].filter(Boolean).join(' ');
}
