// apps/web/src/lib/utils/project-task-board.test.ts
import { describe, expect, it } from 'vitest';
import { getProjectTaskBoardBucket } from './project-task-board';

const base = {
	id: 'task-1',
	state_key: 'todo' as const,
	deleted_at: null,
	start_at: null,
	start_date: null,
	completed_at: null,
	priority: 3,
	updated_at: '2026-12-01T00:00:00.000Z'
};

describe('getProjectTaskBoardBucket plain dates', () => {
	// Phil in Denver set "Dec 2": stored as 23:59:59 Mountain (06:59:59Z Dec 3).
	const philsDec2 = { ...base, due_at: '2026-12-03T06:59:59.000Z', due_date: '2026-12-02' };

	it('keeps a plain due date scheduled until that day ends on the viewer clock', () => {
		const lateDec2InNewYork = Date.parse('2026-12-03T04:30:00Z');
		expect(getProjectTaskBoardBucket(philsDec2, lateDec2InNewYork, 'America/New_York')).toBe(
			'scheduled'
		);
		const earlyDec3InNewYork = Date.parse('2026-12-03T05:30:00Z');
		// Dec 2 is over in New York, though it is still Dec 2 in Denver.
		expect(getProjectTaskBoardBucket(philsDec2, earlyDec3InNewYork, 'America/New_York')).toBe(
			'overdue'
		);
		expect(getProjectTaskBoardBucket(philsDec2, earlyDec3InNewYork, 'America/Denver')).toBe(
			'scheduled'
		);
	});

	it('still treats a clock-time due date as due at that instant', () => {
		const timed = { ...base, due_at: '2026-12-02T15:00:00.000Z', due_date: null };
		expect(getProjectTaskBoardBucket(timed, Date.parse('2026-12-02T14:59:00Z'))).toBe(
			'scheduled'
		);
		expect(getProjectTaskBoardBucket(timed, Date.parse('2026-12-02T15:01:00Z'))).toBe(
			'overdue'
		);
	});

	it('schedules a task whose plain start day has not begun for the viewer', () => {
		const startsDec5 = {
			...base,
			due_at: null,
			due_date: null,
			start_at: '2026-12-05T07:00:00.000Z',
			start_date: '2026-12-05'
		};
		expect(
			getProjectTaskBoardBucket(
				startsDec5,
				Date.parse('2026-12-05T04:00:00Z'),
				'America/New_York'
			)
		).toBe('scheduled');
		expect(
			getProjectTaskBoardBucket(
				startsDec5,
				Date.parse('2026-12-05T06:00:00Z'),
				'America/New_York'
			)
		).toBe('backlog');
	});
});
