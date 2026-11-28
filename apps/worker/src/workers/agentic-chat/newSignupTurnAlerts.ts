// apps/worker/src/workers/agentic-chat/newSignupTurnAlerts.ts
//
// Every 5 minutes: did someone who signed up in the last two weeks send a chat message
// that ended without a reply? Each such person alerts every admin once per UTC day,
// in-app, through the admin-only `billing_ops_anomaly` event, with a link to the chat,
// and emails the founder once per UTC day through the web app's
// /api/webhooks/new-signup-alert. Free: database reads and one plain email.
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

export type NewSignupTurnAlertResult = {
	people: number;
	/** In-app alerts written. */
	sent: number;
	/** People whose in-app alert was already written today. */
	skipped: number;
	/** People handed to the web app for the email on this run. */
	emailed: number;
};

/** The body of POST /api/webhooks/new-signup-alert. */
export type NewSignupAlertEmail = {
	alertKey: string;
	who: string;
	email: string | null;
	signedUp: string;
	message: string | null;
	reason: string;
	sessionId: string;
};

/**
 * Alert keys this process has already handed to the web app. The web app is what
 * guarantees one email per key; this only saves repeat calls while a failed turn is
 * still inside the lookback. A failed hand-off is left out, so the next run retries it.
 */
const handedToWebApp = new Set<string>();

async function postAlertEmail(alert: NewSignupAlertEmail): Promise<boolean> {
	const secret = process.env.PRIVATE_BUILDOS_WEBHOOK_SECRET?.trim();
	if (!secret) {
		console.error('[new signup turn] email skipped: PRIVATE_BUILDOS_WEBHOOK_SECRET is missing');
		return false;
	}
	const baseUrl = (process.env.PUBLIC_APP_URL || 'https://build-os.com')
		.trim()
		.replace(/\/$/, '');
	try {
		const response = await fetch(`${baseUrl}/api/webhooks/new-signup-alert`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
			body: JSON.stringify(alert),
			signal: AbortSignal.timeout(30_000)
		});
		if (response.ok) return true;
		console.error(`[new signup turn] email webhook returned ${response.status}`);
		return false;
	} catch (error) {
		console.error(
			'[new signup turn] email delivery failed:',
			error instanceof Error ? error.message : error
		);
		return false;
	}
}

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
	/** Hands one alert to the web app, which emails it once. Resolves false when it could not. */
	email?: (alert: NewSignupAlertEmail) => Promise<boolean>;
	handedToWebApp?: Set<string>;
}): Promise<NewSignupTurnAlertResult> {
	const { db } = deps;
	const now = deps.now ?? new Date();
	const notify = deps.notify ?? createTrackedInAppNotification;
	const email = deps.email ?? postAlertEmail;
	const handed = deps.handedToWebApp ?? handedToWebApp;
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
	if (!turns.length) return { people: 0, sent: 0, skipped: 0, emailed: 0 };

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
	if (!firstByUser.size) return { people: 0, sent: 0, skipped: 0, emailed: 0 };
	const today = dayStart.slice(0, 10);
	const keyFor = (userId: string) => `${ALERT_KIND}:${userId}:${today}`;
	const describe = (turn: TurnRow) => {
		const person = newSignups.get(turn.user_id)!;
		return {
			person,
			who: person.name?.trim() || person.email?.split('@')[0] || 'Someone',
			why: turn.status === 'cancelled' ? 'timed out' : (turn.failure_code ?? 'failed').trim()
		};
	};

	// The email goes first and does not depend on the in-app alert: either can fail and
	// be retried on the next run without holding the other back.
	for (const key of handed) if (!key.endsWith(today)) handed.delete(key);
	let emailed = 0;
	for (const turn of firstByUser.values()) {
		const key = keyFor(turn.user_id);
		if (handed.has(key)) continue;
		const { person, who, why } = describe(turn);
		const ok = await email({
			alertKey: key,
			who: who.slice(0, 200),
			email: person.email?.trim() || null,
			signedUp: signedUpAgo(person.created_at, now),
			message: turn.request_message?.trim().slice(0, 4000) || null,
			reason: why.slice(0, 200) || 'failed',
			sessionId: turn.session_id
		});
		if (ok) {
			handed.add(key);
			emailed++;
		}
	}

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
	if (!fresh.length)
		return { people: firstByUser.size, sent: 0, skipped: firstByUser.size, emailed };

	const { data: admins, error: adminError } = await db
		.from('users')
		.select('id')
		.eq('is_admin', true);
	if (adminError) throw new Error(`Load admins: ${adminError.message}`);

	let sent = 0;
	for (const turn of fresh) {
		const { person, who, why } = describe(turn);
		const key = keyFor(turn.user_id);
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
	return { people: firstByUser.size, sent, skipped: firstByUser.size - fresh.length, emailed };
}
