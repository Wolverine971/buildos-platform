// apps/web/src/lib/server/first-project-brief.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { savePreferences } = vi.hoisted(() => ({ savePreferences: vi.fn() }));
vi.mock('$lib/server/notification-preferences', () => ({
	saveNotificationPreferences: savePreferences
}));

import { enableFirstProjectBriefEmail } from './first-project-brief';

type Row = Record<string, unknown>;
type Write = { table: string; op: 'insert' | 'update'; values: Row; filters: Row };

/** A client that answers reads from `rows` and records every write. */
function client(rows: Record<string, Row[]>, writes: Write[]) {
	return {
		from(table: string) {
			const filters: Row = {};
			let pending: Write | null = null;
			const matching = () =>
				(rows[table] ?? []).filter((row) =>
					Object.entries(filters).every(([column, value]) => row[column] === value)
				);
			const query: any = {
				select: () => query,
				eq: (column: string, value: unknown) => ((filters[column] = value), query),
				limit: () => query,
				maybeSingle: async () => ({ data: matching()[0] ?? null, error: null }),
				insert: (values: Row) => {
					writes.push({ table, op: 'insert', values, filters: {} });
					return Promise.resolve({ error: null });
				},
				update: (values: Row) => {
					pending = { table, op: 'update', values, filters };
					writes.push(pending);
					return query;
				},
				then: (resolve: (value: unknown) => unknown) =>
					Promise.resolve({ data: pending ? null : matching(), error: null }).then(
						resolve
					)
			};
			return query;
		}
	} as any;
}

const USER = { id: 'user-1', email: 'Juan@Example.test', timezone: 'UTC' };

function run(
	rows: { own?: Record<string, Row[]>; admin?: Record<string, Row[]> },
	overrides: { user?: Row; browserTimezone?: unknown } = {}
) {
	const writes: Write[] = [];
	const adminWrites: Write[] = [];
	return {
		writes,
		adminWrites,
		result: enableFirstProjectBriefEmail({
			supabase: client(rows.own ?? {}, writes),
			admin: client(rows.admin ?? {}, adminWrites),
			user: { ...USER, ...(overrides.user ?? {}) } as typeof USER,
			browserTimezone:
				'browserTimezone' in overrides
					? overrides.browserTimezone
					: 'America/Argentina/Buenos_Aires'
		})
	};
}

describe('enableFirstProjectBriefEmail', () => {
	beforeEach(() => {
		savePreferences.mockReset().mockResolvedValue({ should_email_daily_brief: true });
	});

	it('schedules an 8:00 brief in the person’s own timezone and turns the email on', async () => {
		const { writes, adminWrites, result } = run({});
		await expect(result).resolves.toEqual({
			emailOn: true,
			turnedOn: true,
			timeOfDay: '08:00:00',
			timezone: 'America/Argentina/Buenos_Aires'
		});
		expect(writes).toEqual([
			{
				table: 'users',
				op: 'update',
				values: { timezone: 'America/Argentina/Buenos_Aires' },
				filters: { id: 'user-1' }
			},
			{
				table: 'user_brief_preferences',
				op: 'insert',
				values: {
					user_id: 'user-1',
					frequency: 'daily',
					day_of_week: null,
					time_of_day: '08:00:00',
					is_active: true
				},
				filters: {}
			}
		]);
		// Delivery reads the subscription rows that this call keeps in step.
		expect(savePreferences).toHaveBeenCalledWith(expect.anything(), 'user-1', {
			should_email_daily_brief: true
		});
		expect(adminWrites).toEqual([]);
	});

	it('keeps a timezone the account already has, and falls back to UTC on a bad one', async () => {
		const kept = run({}, { user: { timezone: 'Europe/Vilnius' } });
		await expect(kept.result).resolves.toMatchObject({ timezone: 'Europe/Vilnius' });
		expect(kept.writes.filter((write) => write.table === 'users')).toEqual([]);

		const bad = run({}, { browserTimezone: 'Not/AZone' });
		await expect(bad.result).resolves.toMatchObject({ timezone: 'UTC', turnedOn: true });
		expect(bad.writes.filter((write) => write.table === 'users')).toEqual([]);
	});

	it('leaves an account alone once it has a brief schedule, on or off', async () => {
		const off = run({
			own: {
				user_brief_preferences: [
					{ user_id: 'user-1', is_active: false, time_of_day: '09:00:00' }
				]
			}
		});
		await expect(off.result).resolves.toEqual({
			emailOn: false,
			turnedOn: false,
			timeOfDay: '09:00:00',
			timezone: 'America/Argentina/Buenos_Aires'
		});
		expect(off.writes).toEqual([]);

		// Brief on in the app, email declined at setup: still their choice.
		const declined = run({
			own: {
				user_brief_preferences: [
					{ user_id: 'user-1', is_active: true, time_of_day: '07:30:00' }
				],
				user_notification_preferences: [
					{ user_id: 'user-1', should_email_daily_brief: false }
				]
			}
		});
		await expect(declined.result).resolves.toMatchObject({ emailOn: false, turnedOn: false });
		expect(declined.writes).toEqual([]);
		expect(savePreferences).not.toHaveBeenCalled();
	});

	it('reports an email that is already on without writing again', async () => {
		const { writes, result } = run({
			own: {
				user_brief_preferences: [
					{ user_id: 'user-1', is_active: true, time_of_day: '08:00:00' }
				],
				user_notification_preferences: [
					{ user_id: 'user-1', should_email_daily_brief: true }
				]
			}
		});
		await expect(result).resolves.toMatchObject({ emailOn: true, turnedOn: false });
		expect(writes).toEqual([]);
	});

	it('never turns the email on for an address on the suppression list', async () => {
		const { writes, result } = run({
			admin: { email_suppressions: [{ id: 's-1', email: 'juan@example.test' }] }
		});
		await expect(result).resolves.toMatchObject({ emailOn: false, turnedOn: false });
		expect(writes).toEqual([]);
		expect(savePreferences).not.toHaveBeenCalled();
	});
});
