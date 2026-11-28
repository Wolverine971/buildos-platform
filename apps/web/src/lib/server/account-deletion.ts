// apps/web/src/lib/server/account-deletion.ts
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { StripeService } from '$lib/services/stripe-service';
import { GmailOAuthError, GmailReadOAuthService } from '$lib/server/gmail-read-oauth.service';
import {
	GoogleCalendarConnectionError,
	GoogleCalendarConnectionService
} from '$lib/server/google-calendar-connection.service';
import { CalendarWebhookService } from '$lib/services/calendar-webhook-service';
import { chunkArray } from '$lib/utils/chunk-array';
import {
	deletePostHogPerson,
	type PostHogPersonDeletionStatus
} from '$lib/server/posthog-person-deletion';
import { logSecurityEventBlocking } from '$lib/server/security-event-logger';

type DeletionRequestRow = {
	id: string;
	user_id: string;
	status: 'pending' | 'processing' | 'completed' | 'failed';
	requested_at: string;
	scheduled_for: string;
	attempt_count: number;
	billing_cancellation_status: 'pending' | 'completed' | 'not_applicable';
	billing_subscription_ids: string[];
};

type StorageObjectRef = {
	bucket_id: string;
	object_name: string;
};

// From libri.account_deletion_storage_scope(): libraries the purge deletes, and
// the person's own upload paths in libraries that survive.
type LibriDeletionScope = {
	library_ids: string[];
	object_paths: string[];
};

const LIBRI_ASSETS_BUCKET = 'libri-assets';

type GmailDeletionCleanupResult = {
	connectionsFound: number;
	connectionsDeleted: number;
	remoteRevocationsSucceeded: number;
	remoteRevocationsUnconfirmed: number;
};

type CalendarDeletionCleanupResult = GmailDeletionCleanupResult & {
	legacyTokenDeleted: boolean;
};

const EMPTY_GMAIL_CLEANUP: GmailDeletionCleanupResult = {
	connectionsFound: 0,
	connectionsDeleted: 0,
	remoteRevocationsSucceeded: 0,
	remoteRevocationsUnconfirmed: 0
};

const EMPTY_CALENDAR_CLEANUP: CalendarDeletionCleanupResult = {
	connectionsFound: 0,
	connectionsDeleted: 0,
	remoteRevocationsSucceeded: 0,
	remoteRevocationsUnconfirmed: 0,
	legacyTokenDeleted: false
};

const ACTIVE_SUBSCRIPTION_STATUSES = [
	'active',
	'trialing',
	'past_due',
	'unpaid',
	'incomplete',
	'paused'
];

function isMissingStripeResource(error: unknown): boolean {
	return (
		typeof error === 'object' &&
		error !== null &&
		'code' in error &&
		(error as { code?: unknown }).code === 'resource_missing'
	);
}

function isMissingAuthUser(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false;
	const value = error as { status?: number; message?: string };
	return value.status === 404 || value.message?.toLowerCase().includes('user not found') === true;
}

async function removeGmailConnectionsForAccountDeletion(
	userId: string
): Promise<GmailDeletionCleanupResult> {
	const admin = createAdminSupabaseClient();
	try {
		return await new GmailReadOAuthService(admin).disconnectAllConnectionsForAccountDeletion(
			userId
		);
	} catch (error) {
		// Account deletion must proceed even if Google or the integration tables are unavailable.
		// The database purge remains the final local credential deletion boundary.
		console.error(
			'Account deletion Gmail cleanup could not be completed:',
			error instanceof GmailOAuthError ? error.code : 'unknown_error'
		);
		return EMPTY_GMAIL_CLEANUP;
	}
}

async function removeCalendarConnectionsForAccountDeletion(
	userId: string
): Promise<CalendarDeletionCleanupResult> {
	const admin = createAdminSupabaseClient();
	try {
		await new CalendarWebhookService(admin).unregisterUserWebhooks(userId);
	} catch (error) {
		// Channel cleanup is best effort; credential revocation and local deletion must continue.
		console.error(
			'Account deletion Google Calendar webhook cleanup could not be completed:',
			error instanceof Error ? error.message : 'unknown_error'
		);
	}
	try {
		return await new GoogleCalendarConnectionService(
			admin
		).disconnectAllConnectionsForAccountDeletion(userId);
	} catch (error) {
		// As with Gmail, the final database purge is the local credential-deletion boundary. A
		// provider outage must not postpone account deletion indefinitely.
		console.error(
			'Account deletion Google Calendar cleanup could not be completed:',
			error instanceof GoogleCalendarConnectionError ? error.code : 'unknown_error'
		);
		return EMPTY_CALENDAR_CLEANUP;
	}
}

export async function scheduleAccountDeletion(userId: string): Promise<{
	requestId: string;
	requestedAt: string;
	scheduledFor: string;
}> {
	const admin = createAdminSupabaseClient();
	const { data, error } = await (admin as any).rpc('request_account_deletion', {
		p_user_id: userId
	});
	if (error) throw error;

	const row = (Array.isArray(data) ? data[0] : data) as
		| { request_id?: string; requested_at?: string; scheduled_for?: string }
		| undefined;
	if (!row?.request_id || !row.requested_at || !row.scheduled_for) {
		throw new Error('Account deletion request was not created');
	}

	// Revoke and remove integrations immediately when access to BuildOS is disabled, rather than
	// retaining usable Gmail credentials during the 30-day deletion window.
	await Promise.all([
		removeGmailConnectionsForAccountDeletion(userId),
		removeCalendarConnectionsForAccountDeletion(userId)
	]);

	return {
		requestId: row.request_id,
		requestedAt: row.requested_at,
		scheduledFor: row.scheduled_for
	};
}

export async function cancelDeletionSubscriptions(
	request: Pick<DeletionRequestRow, 'id' | 'user_id' | 'billing_subscription_ids'>,
	options: { immediately: boolean }
): Promise<{ completed: boolean; subscriptionCount: number }> {
	const admin = createAdminSupabaseClient();
	let subscriptionIds = Array.from(new Set(request.billing_subscription_ids ?? []));

	if (subscriptionIds.length === 0) {
		const { data, error } = await admin
			.from('customer_subscriptions')
			.select('stripe_subscription_id, status')
			.eq('user_id', request.user_id)
			.in('status', ACTIVE_SUBSCRIPTION_STATUSES);
		if (error) throw error;

		subscriptionIds = Array.from(
			new Set(
				(data ?? [])
					.map((row) => row.stripe_subscription_id)
					.filter((id): id is string => typeof id === 'string' && id.length > 0)
			)
		);

		await (admin as any)
			.from('account_deletion_requests')
			.update({
				billing_subscription_ids: subscriptionIds,
				updated_at: new Date().toISOString()
			})
			.eq('id', request.id);
	}

	if (subscriptionIds.length === 0 || !StripeService.isEnabled()) {
		const status = subscriptionIds.length === 0 ? 'not_applicable' : 'pending';
		await (admin as any)
			.from('account_deletion_requests')
			.update({
				billing_cancellation_status: status,
				billing_cancellation_error:
					status === 'pending' ? 'Stripe is not configured in this runtime' : null,
				updated_at: new Date().toISOString()
			})
			.eq('id', request.id);
		return { completed: status !== 'pending', subscriptionCount: subscriptionIds.length };
	}

	const stripe = new StripeService(admin as any);
	const failures: string[] = [];
	for (const subscriptionId of subscriptionIds) {
		try {
			await stripe.cancelSubscription(subscriptionId, options.immediately);
		} catch (error) {
			if (!isMissingStripeResource(error)) {
				failures.push(error instanceof Error ? error.message : String(error));
			}
		}
	}

	await (admin as any)
		.from('account_deletion_requests')
		.update({
			billing_cancellation_status: failures.length === 0 ? 'completed' : 'pending',
			billing_cancellation_error:
				failures.length === 0 ? null : failures.join('; ').slice(0, 4000),
			updated_at: new Date().toISOString()
		})
		.eq('id', request.id);

	return { completed: failures.length === 0, subscriptionCount: subscriptionIds.length };
}

const STORAGE_LIST_PAGE_SIZE = 1000;

/**
 * PostgREST caps every response (1000 rows by default), so page through the
 * RPC with a stable order. Advancing by the rows actually returned keeps this
 * correct even if the server cap is lower than the requested page.
 */
export async function listAccountDeletionStorageObjects(
	admin: { rpc: (...args: any[]) => any },
	userId: string,
	libriLibraryIds: string[] = []
): Promise<StorageObjectRef[]> {
	const rows: StorageObjectRef[] = [];
	let from = 0;
	while (true) {
		const { data, error } = await admin
			.rpc('list_account_deletion_storage_objects', {
				p_user_id: userId,
				p_libri_library_ids: libriLibraryIds
			})
			.order('bucket_id', { ascending: true })
			.order('object_name', { ascending: true })
			.range(from, from + STORAGE_LIST_PAGE_SIZE - 1);
		if (error) throw error;
		const page = (data ?? []) as StorageObjectRef[];
		if (page.length === 0) break;
		rows.push(...page);
		from += page.length;
	}
	return rows;
}

async function loadLibriDeletionScope(admin: any, userId: string): Promise<LibriDeletionScope> {
	const { data, error } = await admin
		.schema('libri')
		.rpc('account_deletion_storage_scope', { p_user_id: userId });
	if (error) throw error;
	const scope = (data ?? {}) as Partial<LibriDeletionScope>;
	return {
		library_ids: Array.isArray(scope.library_ids) ? scope.library_ids : [],
		object_paths: Array.isArray(scope.object_paths) ? scope.object_paths : []
	};
}

async function removeAccountStorage(userId: string, libri: LibriDeletionScope): Promise<number> {
	const admin = createAdminSupabaseClient();
	const objects = await listAccountDeletionStorageObjects(
		admin as any,
		userId,
		libri.library_ids
	);

	const byBucket = new Map<string, Set<string>>();
	const add = (bucket: string, path: string) => {
		if (!bucket || !path) return;
		const paths = byBucket.get(bucket) ?? new Set<string>();
		paths.add(path);
		byBucket.set(bucket, paths);
	};
	for (const row of objects) add(row.bucket_id, row.object_name);
	for (const path of libri.object_paths) add(LIBRI_ASSETS_BUCKET, path);

	let removed = 0;
	for (const [bucket, paths] of byBucket) {
		for (const pathBatch of chunkArray([...paths], 1000)) {
			const { error: removeError } = await admin.storage.from(bucket).remove(pathBatch);
			if (removeError) throw removeError;
			removed += pathBatch.length;
		}
	}

	return removed;
}

async function purgeAccount(request: DeletionRequestRow): Promise<{
	storageObjects: number;
	gmailCleanup: GmailDeletionCleanupResult;
	calendarCleanup: CalendarDeletionCleanupResult;
	posthog: PostHogPersonDeletionStatus;
}> {
	const admin = createAdminSupabaseClient();
	await (admin as any)
		.from('users')
		.update({ deletion_status: 'processing', updated_at: new Date().toISOString() })
		.eq('id', request.user_id);

	// Subscription cancellation is retried independently and must never postpone
	// the promised active-system data purge beyond the scheduled date.
	try {
		await cancelDeletionSubscriptions(request, { immediately: true });
	} catch (error) {
		console.error('Account deletion billing cancellation retry failed:', error);
	}

	// Defense in depth for older requests or an integration outage at scheduling time.
	const gmailCleanup = await removeGmailConnectionsForAccountDeletion(request.user_id);
	const calendarCleanup = await removeCalendarConnectionsForAccountDeletion(request.user_id);

	// Files first: the listing needs the rows the database purge removes.
	const libriScope = await loadLibriDeletionScope(admin, request.user_id);
	const storageObjects = await removeAccountStorage(request.user_id, libriScope);

	// Libri rows RESTRICT the auth user delete, so they go before the public purge.
	const { error: libriError } = await (admin as any)
		.schema('libri')
		.rpc('purge_account_deletion', { p_user_id: request.user_id });
	if (libriError) throw libriError;

	const { error: databaseError } = await (admin as any).rpc(
		'finalize_account_deletion_database',
		{ p_user_id: request.user_id }
	);
	if (databaseError) throw databaseError;

	const { error: authError } = await admin.auth.admin.deleteUser(request.user_id);
	if (authError && !isMissingAuthUser(authError)) throw authError;

	// Analytics is outside the database; its outcome is recorded, never blocking.
	const posthog = await deletePostHogPerson(request.user_id);

	const completedAt = new Date().toISOString();
	const { error: completionError } = await (admin as any)
		.from('account_deletion_requests')
		.update({
			status: 'completed',
			completed_at: completedAt,
			lease_expires_at: null,
			next_attempt_at: null,
			last_error: null,
			posthog_deletion_status: posthog,
			updated_at: completedAt
		})
		.eq('id', request.id);
	if (completionError) throw completionError;

	return { storageObjects, gmailCleanup, calendarCleanup, posthog };
}

export async function retryPendingDeletionSubscriptionCancellations(limit = 25): Promise<{
	processed: number;
	completed: number;
}> {
	const admin = createAdminSupabaseClient();
	const { data, error } = await (admin as any)
		.from('account_deletion_requests')
		.select('id, user_id, billing_subscription_ids')
		.eq('billing_cancellation_status', 'pending')
		.order('requested_at', { ascending: true })
		.limit(limit);
	if (error) throw error;

	let completed = 0;
	for (const request of (data ?? []) as DeletionRequestRow[]) {
		const result = await cancelDeletionSubscriptions(request, { immediately: false });
		if (result.completed) completed += 1;
	}

	return { processed: data?.length ?? 0, completed };
}

/**
 * What to keep about a failed purge. Database errors from Supabase are plain objects, not
 * Error instances, so String() of one is "[object Object]". Their `details` can quote a row's
 * values (an address in a unique-key error), and this record outlives the account, so only the
 * message and the code are kept.
 */
function failureMessage(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (error && typeof error === 'object') {
		const { message, code } = error as { message?: unknown; code?: unknown };
		if (typeof message === 'string' && message) {
			return typeof code === 'string' && code ? `${message} (${code})` : message;
		}
	}
	return String(error);
}

export async function processDueAccountDeletions(limit = 5): Promise<{
	claimed: number;
	completed: number;
	failed: number;
	storageObjectsRemoved: number;
	gmailConnectionsDeleted: number;
	gmailRemoteRevocationsSucceeded: number;
	gmailRemoteRevocationsUnconfirmed: number;
	calendarConnectionsDeleted: number;
	calendarLegacyTokensDeleted: number;
	calendarRemoteRevocationsSucceeded: number;
	calendarRemoteRevocationsUnconfirmed: number;
	posthogPersonsDeleted: number;
	posthogDeletionsSkipped: number;
	posthogDeletionsFailed: number;
}> {
	const admin = createAdminSupabaseClient();
	const { data, error } = await (admin as any).rpc('claim_due_account_deletions', {
		p_limit: limit,
		p_lease_minutes: 15
	});
	if (error) throw error;

	const requests = (data ?? []) as DeletionRequestRow[];
	let completed = 0;
	let failed = 0;
	let storageObjectsRemoved = 0;
	let gmailConnectionsDeleted = 0;
	let gmailRemoteRevocationsSucceeded = 0;
	let gmailRemoteRevocationsUnconfirmed = 0;
	let calendarConnectionsDeleted = 0;
	let calendarLegacyTokensDeleted = 0;
	let calendarRemoteRevocationsSucceeded = 0;
	let calendarRemoteRevocationsUnconfirmed = 0;
	let posthogPersonsDeleted = 0;
	let posthogDeletionsSkipped = 0;
	let posthogDeletionsFailed = 0;

	for (const request of requests) {
		try {
			const result = await purgeAccount(request);
			completed += 1;
			storageObjectsRemoved += result.storageObjects;
			gmailConnectionsDeleted += result.gmailCleanup.connectionsDeleted;
			gmailRemoteRevocationsSucceeded += result.gmailCleanup.remoteRevocationsSucceeded;
			gmailRemoteRevocationsUnconfirmed += result.gmailCleanup.remoteRevocationsUnconfirmed;
			calendarConnectionsDeleted += result.calendarCleanup.connectionsDeleted;
			calendarLegacyTokensDeleted += result.calendarCleanup.legacyTokenDeleted ? 1 : 0;
			calendarRemoteRevocationsSucceeded += result.calendarCleanup.remoteRevocationsSucceeded;
			calendarRemoteRevocationsUnconfirmed +=
				result.calendarCleanup.remoteRevocationsUnconfirmed;
			if (result.posthog === 'deleted') posthogPersonsDeleted += 1;
			if (result.posthog === 'skipped') posthogDeletionsSkipped += 1;
			if (result.posthog === 'failed') posthogDeletionsFailed += 1;
		} catch (requestError) {
			failed += 1;
			const message = failureMessage(requestError);
			const nextAttemptAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
			await (admin as any)
				.from('account_deletion_requests')
				.update({
					status: 'failed',
					lease_expires_at: null,
					next_attempt_at: nextAttemptAt,
					last_error: message.slice(0, 4000),
					updated_at: new Date().toISOString()
				})
				.eq('id', request.id);
			console.error(`Account deletion ${request.id} failed:`, requestError);
		}
	}

	return {
		claimed: requests.length,
		completed,
		failed,
		storageObjectsRemoved,
		gmailConnectionsDeleted,
		gmailRemoteRevocationsSucceeded,
		gmailRemoteRevocationsUnconfirmed,
		calendarConnectionsDeleted,
		calendarLegacyTokensDeleted,
		calendarRemoteRevocationsSucceeded,
		calendarRemoteRevocationsUnconfirmed,
		posthogPersonsDeleted,
		posthogDeletionsSkipped,
		posthogDeletionsFailed
	};
}

const DELETION_DEADLINE_GRACE_MS = 24 * 60 * 60 * 1000;

/**
 * The privacy page promises deletion within 30 days. Every request still open a
 * day past its scheduled time writes a critical security event on each run
 * until it completes. The event names the request, never the person.
 */
export async function alertOverdueAccountDeletions(now = new Date()): Promise<number> {
	const admin = createAdminSupabaseClient();
	const cutoff = new Date(now.getTime() - DELETION_DEADLINE_GRACE_MS).toISOString();
	const { data, error } = await (admin as any)
		.from('account_deletion_requests')
		.select('id, status, scheduled_for, attempt_count')
		.neq('status', 'completed')
		.lt('scheduled_for', cutoff)
		.order('scheduled_for', { ascending: true })
		.limit(50);
	if (error) throw error;

	const overdue = (data ?? []) as Array<
		Pick<DeletionRequestRow, 'id' | 'status' | 'scheduled_for' | 'attempt_count'>
	>;
	for (const request of overdue) {
		await logSecurityEventBlocking(
			{
				eventType: 'account_deletion.deadline_missed',
				category: 'system',
				outcome: 'failure',
				severity: 'critical',
				actorType: 'system',
				targetType: 'account_deletion_request',
				targetId: request.id,
				reason: 'Account deletion is more than 24 hours past its scheduled time',
				metadata: {
					status: request.status,
					scheduledFor: request.scheduled_for,
					attemptCount: request.attempt_count
				}
			},
			{ supabase: admin as any }
		);
	}
	return overdue.length;
}
