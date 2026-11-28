// apps/worker/src/workers/agentic-chat/newSignupTurnAlerts.test.ts
import { describe, expect, it, vi } from 'vitest';
import type { createTrackedInAppNotification } from '@buildos/shared-agent-ops/ops/tracked-in-app-notification.service';
import { runNewSignupTurnAlerts, type NewSignupAlertEmail } from './newSignupTurnAlerts';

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

function run(
	turns: Row[],
	events: Row[] = [],
	options: { emailOk?: boolean; handedToWebApp?: Set<string>; now?: Date } = {}
) {
	const notify = vi.fn(async () => sent) as unknown as typeof createTrackedInAppNotification;
	const email = vi.fn(async (_alert: NewSignupAlertEmail) => options.emailOk ?? true);
	return {
		notify: notify as unknown as ReturnType<typeof vi.fn>,
		email,
		result: runNewSignupTurnAlerts({
			db: fakeDb(tables(turns, events)),
			now: options.now ?? NOW,
			notify,
			email,
			handedToWebApp: options.handedToWebApp ?? new Set()
		})
	};
}

describe('runNewSignupTurnAlerts', () => {
	it('alerts the admin when a new signup gets no reply, with who, what and where', async () => {
		const { notify, result } = run([turn({})]);
		await expect(result).resolves.toEqual({ people: 1, sent: 1, skipped: 0, emailed: 1 });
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
		await expect(result).resolves.toEqual({ people: 1, sent: 1, skipped: 0, emailed: 1 });
		expect(notify.mock.calls[0]![0]).toMatchObject({
			title: 'juan got no reply in chat',
			actionUrl: '/admin/chat/sessions?chat_session_id=s-week2'
		});
		expect(notify.mock.calls[0]![0].message).toContain('signed up 13 days ago');
		expect(notify.mock.calls[0]![0].message).toContain('(timed out)');
	});

	it('stays quiet for long-time accounts, admins, and failures outside the lookback', async () => {
		const { notify, email, result } = run([
			turn({ id: 't-old', user_id: 'u-old' }),
			turn({ id: 't-admin', user_id: 'u-dj' }),
			turn({ id: 't-earlier', finished_at: TWO_HOURS_AGO })
		]);
		await expect(result).resolves.toEqual({ people: 0, sent: 0, skipped: 0, emailed: 0 });
		expect(notify).not.toHaveBeenCalled();
		expect(email).not.toHaveBeenCalled();
	});

	it('sends one alert per person per day, about their first failed turn', async () => {
		const first = run([
			turn({ id: 't-1', request_message: 'first try' }),
			turn({ id: 't-2', request_message: 'second try', finished_at: FIVE_MIN_AGO })
		]);
		await expect(first.result).resolves.toEqual({ people: 1, sent: 1, skipped: 0, emailed: 1 });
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
		await expect(second.result).resolves.toEqual({
			people: 1,
			sent: 0,
			skipped: 1,
			emailed: 1
		});
		expect(second.notify).not.toHaveBeenCalled();
	});

	it('hands the founder email everything needed to write back, the whole message included', async () => {
		const long = 'I manage outages for a utility. '.repeat(20).trim();
		const { email, result } = run([turn({ request_message: long })]);
		await result;
		expect(email).toHaveBeenCalledTimes(1);
		expect(email.mock.calls[0]![0]).toEqual({
			alertKey: 'new_signup_turn_failed:u-new:2026-11-25',
			who: 'Jiseop',
			email: 'jiseop@x.test',
			signedUp: '40 min ago',
			// Not the 140-character excerpt the in-app alert shows.
			message: long,
			reason: 'provider_stream_error',
			sessionId: 's-new'
		});
	});

	it('retries a failed email on the next sweep, and stops once it is handed over', async () => {
		const handedToWebApp = new Set<string>();
		const alreadyAlertedInApp = [
			{
				event_type: 'billing_ops_anomaly',
				created_at: TEN_MIN_AGO,
				metadata: { alert_key: 'new_signup_turn_failed:u-new:2026-11-25' }
			}
		];

		// The web app is down: nothing is recorded as handed over.
		const down = run([turn({})], [], { emailOk: false, handedToWebApp });
		await expect(down.result).resolves.toEqual({ people: 1, sent: 1, skipped: 0, emailed: 0 });
		expect(handedToWebApp.size).toBe(0);

		// Next sweep: the in-app alert exists, the email is still owed and goes out.
		const retry = run([turn({})], alreadyAlertedInApp, { handedToWebApp });
		await expect(retry.result).resolves.toEqual({ people: 1, sent: 0, skipped: 1, emailed: 1 });
		expect(retry.email).toHaveBeenCalledTimes(1);

		// The sweep after that asks for nothing more.
		const quiet = run([turn({})], alreadyAlertedInApp, { handedToWebApp });
		await expect(quiet.result).resolves.toEqual({ people: 1, sent: 0, skipped: 1, emailed: 0 });
		expect(quiet.email).not.toHaveBeenCalled();
	});

	it('emails again on a new day and forgets the day before', async () => {
		const handedToWebApp = new Set(['new_signup_turn_failed:u-new:2026-11-25']);
		const nextDay = run([turn({ finished_at: '2026-11-26T00:05:00Z' })], [], {
			handedToWebApp,
			now: new Date('2026-11-26T00:10:00Z')
		});
		await nextDay.result;
		expect(nextDay.email.mock.calls[0]![0].alertKey).toBe(
			'new_signup_turn_failed:u-new:2026-11-26'
		);
		expect([...handedToWebApp]).toEqual(['new_signup_turn_failed:u-new:2026-11-26']);
	});
});
