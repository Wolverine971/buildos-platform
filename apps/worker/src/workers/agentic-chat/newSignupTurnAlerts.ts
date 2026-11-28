// apps/worker/src/workers/agentic-chat/newSignupTurnAlerts.ts
//
// Every 5 minutes: did someone who signed up in the last two weeks send a chat message
// that ended without a reply? Each such person alerts every admin once per UTC day,
// in-app, through the admin-only `billing_ops_anomaly` event, with a link to the chat.
// Free: database reads only.
//
// Why: in a read of the 30 signups from May to November 2026, seven of the seventeen who
// typed anything hit a first-session failure (a provider key outage that ate one person's
// only message, a first turn that died after two minutes, a 285-second timeout) and
// nobody knew until months later. A new person's first failed message is the one moment
// a same-hour note from the founder can still save.
//
// A turn counts when it ended `failed`, or `cancelled` because it timed out. Turns the
// person stopped themselves, or replaced by sending another message, do not.

import { createTrackedInAppNotification } from '@buildos/shared-agent-ops/ops/tracked-in-app-notification.service';

const ALERT_EVENT = 'billing_ops_anomaly';
const ALERT_KIND = 'new_signup_turn_failed';
export const NEW_SIGNUP_WINDOW_DAYS = 14;
/** Wider than the 5-minute schedule, so a missed run is caught by the next one. */
const LOOKBACK_MINUTES = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

type TurnRow = {
	id: string;
	user_id: string;
	session_id: string;
	status: string;
	finished_reason: string | null;
	failure_code: string | null;
	request_message: string | null;
	finished_at: string | null;
};

type UserRow = {
	id: string;
	name: string | null;
	email: string | null;
	created_at: string;
	is_admin: boolean | null;
};

/** The slice of the Supabase client this sweep uses. */
export type NewSignupTurnAlertsDb = { from(table: string): any };

export type NewSignupTurnAlertResult = { people: number; sent: number; skipped: number };

function endedWithoutReply(turn: TurnRow): boolean {
	return (
		turn.status === 'failed' ||
		(turn.status === 'cancelled' && turn.finished_reason === 'timeout')
	);
}

function signedUpAgo(createdAt: string, now: Date): string {
	const minutes = Math.max(0, Math.round((now.getTime() - Date.parse(createdAt)) / 60_000));
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 48) return `${hours} h ago`;
	return `${Math.round(hours / 24)} days ago`;
}

function excerpt(message: string | null): string {
	const text = (message ?? '').replace(/\s+/g, ' ').trim();
	if (!text) return 'a message';
	return `"${text.length > 140 ? `${text.slice(0, 137)}...` : text}"`;
}

export async function runNewSignupTurnAlerts(deps: {
	db: NewSignupTurnAlertsDb;
	now?: Date;
	notify?: typeof createTrackedInAppNotification;
}): Promise<NewSignupTurnAlertResult> {
	const { db } = deps;
	const now = deps.now ?? new Date();
	const notify = deps.notify ?? createTrackedInAppNotification;
	const since = new Date(now.getTime() - LOOKBACK_MINUTES * 60_000).toISOString();

	const { data: turnRows, error: turnError } = await db
		.from('chat_turn_runs')
		.select(
			'id, user_id, session_id, status, finished_reason, failure_code, request_message, finished_at'
		)
		.in('status', ['failed', 'cancelled'])
		.gte('finished_at', since)
		.order('finished_at', { ascending: true });
	if (turnError) throw new Error(`Load ended turns: ${turnError.message}`);
	const turns = ((turnRows ?? []) as TurnRow[]).filter(endedWithoutReply);
	if (!turns.length) return { people: 0, sent: 0, skipped: 0 };

	const { data: userRows, error: userError } = await db
		.from('users')
		.select('id, name, email, created_at, is_admin')
		.in('id', [...new Set(turns.map((turn) => turn.user_id))]);
	if (userError) throw new Error(`Load people: ${userError.message}`);
	const newSignups = new Map(
		((userRows ?? []) as UserRow[])
			.filter(
				(user) =>
					!user.is_admin &&
					now.getTime() - Date.parse(user.created_at) <= NEW_SIGNUP_WINDOW_DAYS * DAY_MS
			)
			.map((user) => [user.id, user])
	);

	// One alert per person per day, about their earliest failed turn in this window.
	const dayStart = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
	const firstByUser = new Map<string, TurnRow>();
	for (const turn of turns) {
		if (newSignups.has(turn.user_id) && !firstByUser.has(turn.user_id))
			firstByUser.set(turn.user_id, turn);
	}
	if (!firstByUser.size) return { people: 0, sent: 0, skipped: 0 };
	const keyFor = (userId: string) => `${ALERT_KIND}:${userId}:${dayStart.slice(0, 10)}`;

	const { data: sentRows, error: sentError } = await db
		.from('notification_events')
		.select('metadata')
		.eq('event_type', ALERT_EVENT)
		.gte('created_at', dayStart)
		.in('metadata->>alert_key', [...firstByUser.keys()].map(keyFor));
	if (sentError) throw new Error(`Load sent alerts: ${sentError.message}`);
	const already = new Set(
		((sentRows ?? []) as Array<{ metadata: Record<string, unknown> | null }>).map(
			(row) => row.metadata?.alert_key
		)
	);
	const fresh = [...firstByUser.values()].filter((turn) => !already.has(keyFor(turn.user_id)));
	if (!fresh.length) return { people: firstByUser.size, sent: 0, skipped: firstByUser.size };

	const { data: admins, error: adminError } = await db
		.from('users')
		.select('id')
		.eq('is_admin', true);
	if (adminError) throw new Error(`Load admins: ${adminError.message}`);

	let sent = 0;
	for (const turn of fresh) {
		const person = newSignups.get(turn.user_id)!;
		const who = person.name?.trim() || person.email?.split('@')[0] || 'Someone';
		const key = keyFor(turn.user_id);
		const why =
			turn.status === 'cancelled' ? 'timed out' : (turn.failure_code ?? 'failed').trim();
		for (const admin of (admins ?? []) as Array<{ id: string }>) {
			const result = await notify({
				supabase: db as never,
				recipientUserId: admin.id,
				eventType: ALERT_EVENT,
				eventSource: 'cron_scheduler',
				type: 'billing_ops_alert',
				title: `${who} got no reply in chat`,
				message: `${who}${person.email ? ` (${person.email})` : ''} signed up ${signedUpAgo(person.created_at, now)} and sent ${excerpt(turn.request_message)}. The turn ended without a reply (${why}). A quick personal note may save them.`,
				priority: 'high',
				actionUrl: `/admin/chat/sessions?chat_session_id=${turn.session_id}`,
				expiresAt: new Date(now.getTime() + 7 * DAY_MS).toISOString(),
				payload: { kind: ALERT_KIND, alert_key: key },
				data: {
					kind: ALERT_KIND,
					alert_key: key,
					user_id: turn.user_id,
					session_id: turn.session_id,
					turn_id: turn.id
				},
				metadata: { alert_key: key }
			});
			if (result.success) sent++;
			else console.warn('[new signup turn] alert not sent:', result.error);
		}
	}
	return { people: firstByUser.size, sent, skipped: firstByUser.size - fresh.length };
}
