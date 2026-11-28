// apps/worker/src/workers/agentic-chat/newSignupTurnAlerts.test.ts
import { describe, expect, it, vi } from 'vitest';
import type { createTrackedInAppNotification } from '@buildos/shared-agent-ops/ops/tracked-in-app-notification.service';
import { runNewSignupTurnAlerts } from './newSignupTurnAlerts';

type Row = Record<string, any>;

/** Enough of the query builder for the turn, people, admin and sent-alert reads. */
function fakeDb(tables: Record<string, Row[]>) {
	return {
		from(table: string) {
			const filters: Array<(row: Row) => boolean> = [];
			const value = (row: Row, col: string) =>
				col.includes('->>') ? row[col.split('->>')[0]!]?.[col.split('->>')[1]!] : row[col];
			const query: any = {
				select: () => query,
				eq: (col: string, v: unknown) => (filters.push((r) => value(r, col) === v), query),
				in: (col: string, vs: unknown[]) => (
					filters.push((r) => vs.includes(value(r, col))),
					query
				),
				gte: (col: string, v: string) => (filters.push((r) => String(r[col]) >= v), query),
				order: () => query,
				then(ok: (v: unknown) => unknown) {
					const rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
					return Promise.resolve({ data: rows, error: null }).then(ok);
				}
			};
			return query;
		}
	};
}

const NOW = new Date('2026-11-25T20:00:00Z');
const TEN_MIN_AGO = '2026-11-25T19:50:00Z';
const FIVE_MIN_AGO = '2026-11-25T19:55:00Z';
const TWO_HOURS_AGO = '2026-11-25T18:00:00Z';
const sent = {
	success: true,
	eventId: 'event',
	deliveryId: 'delivery',
	userNotificationId: 'notification',
	correlationId: 'correlation'
};

function turn(overrides: Row): Row {
	return {
		id: 'turn',
		user_id: 'u-new',
		session_id: 's-new',
		status: 'failed',
		finished_reason: 'error',
		failure_code: 'provider_stream_error',
		request_message: 'I want to turn 3D drawing files into an assembly manual',
		finished_at: TEN_MIN_AGO,
		...overrides
	};
}

function tables(turns: Row[], events: Row[] = []): Record<string, Row[]> {
	return {
		users: [
			// Signed up 40 minutes ago.
			{
				id: 'u-new',
				name: 'Jiseop',
				email: 'jiseop@x.test',
				created_at: '2026-11-25T19:20:00Z',
				is_admin: false
			},
			// Signed up 13 days ago: still inside the window.
			{
				id: 'u-week2',
				name: null,
				email: 'juan@x.test',
				created_at: '2026-11-12T21:00:00Z',
				is_admin: false
			},
			// Signed up 15 days ago: outside it.
			{
				id: 'u-old',
				name: 'Old Hand',
				email: 'old@x.test',
				created_at: '2026-11-10T19:00:00Z',
				is_admin: false
			},
			{
				id: 'u-dj',
				name: 'DJ',
				email: 'dj@x.test',
				created_at: '2026-11-25T19:00:00Z',
				is_admin: true
			}
		],
		chat_turn_runs: turns,
		notification_events: events
	};
}

function run(turns: Row[], events: Row[] = []) {
	const notify = vi.fn(async () => sent) as unknown as typeof createTrackedInAppNotification;
	return {
		notify: notify as unknown as ReturnType<typeof vi.fn>,
		result: runNewSignupTurnAlerts({ db: fakeDb(tables(turns, events)), now: NOW, notify })
	};
}

describe('runNewSignupTurnAlerts', () => {
	it('alerts the admin when a new signup gets no reply, with who, what and where', async () => {
		const { notify, result } = run([turn({})]);
		await expect(result).resolves.toEqual({ people: 1, sent: 1, skipped: 0 });
		expect(notify).toHaveBeenCalledTimes(1);
		expect(notify.mock.calls[0]![0]).toMatchObject({
			recipientUserId: 'u-dj',
			eventType: 'billing_ops_anomaly',
			priority: 'high',
			title: 'Jiseop got no reply in chat',
			message:
				'Jiseop (jiseop@x.test) signed up 40 min ago and sent "I want to turn 3D drawing files into an assembly manual". The turn ended without a reply (provider_stream_error). A quick personal note may save them.',
			actionUrl: '/admin/chat/sessions?chat_session_id=s-new',
			metadata: { alert_key: 'new_signup_turn_failed:u-new:2026-11-25' }
		});
	});

	it('counts a timeout, but not a turn the person stopped or replaced', async () => {
		const { notify, result } = run([
			turn({
				id: 't-timeout',
				user_id: 'u-week2',
				session_id: 's-week2',
				status: 'cancelled',
				finished_reason: 'timeout',
				failure_code: null
			}),
			turn({ id: 't-stopped', status: 'cancelled', finished_reason: 'user_cancelled' }),
			turn({ id: 't-replaced', status: 'cancelled', finished_reason: 'superseded' })
		]);
		await expect(result).resolves.toEqual({ people: 1, sent: 1, skipped: 0 });
		expect(notify.mock.calls[0]![0]).toMatchObject({
			title: 'juan got no reply in chat',
			actionUrl: '/admin/chat/sessions?chat_session_id=s-week2'
		});
		expect(notify.mock.calls[0]![0].message).toContain('signed up 13 days ago');
		expect(notify.mock.calls[0]![0].message).toContain('(timed out)');
	});

	it('stays quiet for long-time accounts, admins, and failures outside the lookback', async () => {
		const { notify, result } = run([
			turn({ id: 't-old', user_id: 'u-old' }),
			turn({ id: 't-admin', user_id: 'u-dj' }),
			turn({ id: 't-earlier', finished_at: TWO_HOURS_AGO })
		]);
		await expect(result).resolves.toEqual({ people: 0, sent: 0, skipped: 0 });
		expect(notify).not.toHaveBeenCalled();
	});

	it('sends one alert per person per day, about their first failed turn', async () => {
		const first = run([
			turn({ id: 't-1', request_message: 'first try' }),
			turn({ id: 't-2', request_message: 'second try', finished_at: FIVE_MIN_AGO })
		]);
		await expect(first.result).resolves.toEqual({ people: 1, sent: 1, skipped: 0 });
		expect(first.notify.mock.calls[0]![0].message).toContain('"first try"');

		// The next sweep sees the alert already recorded today.
		const second = run(
			[turn({ id: 't-2', request_message: 'second try', finished_at: FIVE_MIN_AGO })],
			[
				{
					event_type: 'billing_ops_anomaly',
					created_at: TEN_MIN_AGO,
					metadata: { alert_key: 'new_signup_turn_failed:u-new:2026-11-25' }
				}
			]
		);
		await expect(second.result).resolves.toEqual({ people: 1, sent: 0, skipped: 1 });
		expect(second.notify).not.toHaveBeenCalled();
	});
});
