// apps/worker/tests/dailySmsReplay.test.ts
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { workerMemoryTables } from './helpers/workerMemoryTables';
import { processDailySMS } from '../src/workers/dailySmsWorker';

const io = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), add: vi.fn(), generate: vi.fn() }));
vi.mock('../src/lib/supabase', () => ({ supabase: { from: io.from, rpc: io.rpc } }));
vi.mock('../src/lib/queue', () => ({ queue: { add: io.add } }));
vi.mock('../src/lib/services/smsMessageGenerator', () => ({
	SMSMessageGenerator: class {
		generateEventReminder = io.generate;
	}
}));
vi.mock('../src/config/sms', () => ({ SMS_SENDING_ENABLED: true }));
vi.mock('@buildos/shared-utils', () => ({
	smsMetricsService: Object.fromEntries(
		[
			'recordScheduled',
			'recordLLMGeneration',
			'recordDailyLimitHit',
			'recordQuietHoursSkip'
		].map((key) => [key, async () => {}])
	)
}));

const day = '2026-11-28';
const job = {
	data: { userId: 'owner', timezone: 'UTC', date: day, leadTimeMinutes: 5 },
	updateProgress: vi.fn()
} as any;
function fixture() {
	const db = workerMemoryTables({
		users: [{ id: 'owner', timezone: 'UTC' }],
		user_sms_preferences: [
			{
				user_id: 'owner',
				phone_number: '+12025550111',
				phone_verified: true,
				event_reminders_enabled: true,
				daily_sms_count: 0
			}
		],
		task_calendar_events: ['A', 'B'].map((id, i) => ({
			id,
			calendar_event_id: id,
			user_id: 'owner',
			sync_status: 'synced',
			event_start: day + 'T1' + i + ':00:00.000Z'
		})),
		scheduled_sms_messages: [],
		sms_messages: []
	});
	io.from.mockImplementation(db.from);
	return db;
}
beforeEach(() => {
	vi.resetAllMocks();
	vi.useFakeTimers();
	vi.setSystemTime(new Date(day + 'T08:00:00Z'));
	io.generate.mockImplementation(async (event) => ({
		content: event.eventId,
		generatedVia: 'template'
	}));
});
afterEach(() => vi.useRealTimers());

// Failure: an acknowledged reminder is generated and submitted again.
// Trigger: the first enqueue commits, its response is lost, and the scheduler restarts.
// Expected: two occurrences generate two bodies and enqueue exactly one send each.
it('resumes the remaining occurrence after a committed response is lost', async () => {
	const db = fixture();
	const sends: string[] = [];
	function accepted(event: string) {
		sends.push(event);
		if (sends.length === 1) throw new Error('lost response');
	}
	io.add.mockImplementation(async (_kind, _owner, payload) => accepted(payload.message));
	// Model the committed response boundary. The SQL contract independently
	// exercises the real RPC, including the queue row and quota writes.
	io.rpc.mockImplementation(async (_name, args) => {
		const row = args.p_reminder;
		db.rows.scheduled_sms_messages!.push({
			user_id: args.p_user_id,
			calendar_event_id: args.p_event_id,
			message_type: 'event_reminder',
			...row,
			sms_message_id: 'transport',
			status: 'queued'
		});
		accepted(row.message_content);
		return { data: true, error: null };
	});
	await expect(processDailySMS(job)).rejects.toThrow('lost response');
	await processDailySMS(job);
	expect(sends).toEqual(['A', 'B']);
	expect(io.generate.mock.calls.map(([event]) => event.eventId)).toEqual(['A', 'B']);
});

// Failure: a stale account or a revoked preference still incurs model spend.
// Trigger: a queued schedule starts after account deletion or opt-out.
// Expected: no generation, send, or reminder reservation.
it.each(['deleted', 'deleting', 'opted_out'])('ignores a schedule after %s', async (change) => {
	const db = fixture();
	if (change === 'deleted') db.rows.users = [];
	else if (change === 'deleting') db.rows.users![0]!.deletion_status = 'pending';
	else db.rows.user_sms_preferences![0]!.opted_out = true;
	await processDailySMS(job);
	expect(io.generate).not.toHaveBeenCalled();
	expect(io.rpc).not.toHaveBeenCalled();
	expect(db.rows.scheduled_sms_messages).toHaveLength(0);
});

// Failure: malformed scheduling data reaches generation or schedules after the event.
// Trigger: a negative lead time, a non-calendar date, or an invalid effective timezone.
// Expected: the processor rejects before generation or reservation.
it.each(['lead', 'date', 'timezone'])('rejects an invalid %s', async (change) => {
	const db = fixture();
	const data = { ...job.data };
	if (change === 'lead') data.leadTimeMinutes = -15;
	if (change === 'date') data.date = '2026-11-31';
	if (change === 'timezone') db.rows.users![0]!.timezone = 'Bad/Timezone';
	await expect(processDailySMS({ ...job, data })).rejects.toMatchObject({
		code: 'invalid_job_payload'
	});
	expect(io.generate).not.toHaveBeenCalled();
	expect(io.rpc).not.toHaveBeenCalled();
});

// Failure: a user's local-day schedule generates text for the wrong day, owner, or quiet hours.
// Trigger: a Los Angeles schedule straddles UTC midnight with events from two recipients.
// Expected: only the owner's 18:00 local reminder is generated and reserved.
it('selects the local calendar day and skips foreign and quiet occurrences', async () => {
	const db = fixture();
	db.rows.users![0]!.timezone = 'America/Los_Angeles';
	Object.assign(db.rows.user_sms_preferences![0]!, {
		quiet_hours_start: '21:00',
		quiet_hours_end: '08:00'
	});
	db.rows.task_calendar_events = [
		['owner', 'B', '2026-11-29T02:00:00.000Z'],
		['owner', 'quiet', '2026-11-29T06:00:00.000Z'],
		['other', 'foreign', '2026-11-29T02:00:00.000Z'],
		['owner', 'next-day', '2026-11-30T02:00:00.000Z']
	].map(([owner, id, start]) => ({
		id,
		user_id: owner,
		event_start: start,
		calendar_event_id: id,
		sync_status: 'synced'
	}));
	io.rpc.mockResolvedValue({ data: true, error: null });
	await processDailySMS(job);
	expect(io.generate.mock.calls.map(([event]) => event.eventId)).toEqual(['B']);
	expect(io.rpc).toHaveBeenCalledTimes(1);
	expect(io.rpc).toHaveBeenCalledWith(
		'schedule_calendar_sms_once',
		expect.objectContaining({ p_user_id: 'owner', p_event_id: 'B' })
	);
});
