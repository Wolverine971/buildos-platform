// apps/web/src/routes/api/onto/comments/project-update-notify.ts
// A top-level comment on the project itself is an update posted to the team (the
// overview's Team section). Tell the other members in-app, honoring the same
// per-member switch as shared project activity notifications. People @mentioned
// in it already got a mention notification, so they are skipped.

import { createTrackedInAppNotification } from '$lib/server/tracked-in-app-notification.service';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { commentPlainText } from '$lib/utils/comment-plain-text';

const PREVIEW_CHARS = 140;

function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

/** Mirrors queue_project_activity_notification_batch's opt-in rule. */
export function memberWantsProjectActivity(
	projectProps: unknown,
	actorId: string,
	isShared: boolean
): boolean {
	const shared = asRecord(asRecord(asRecord(projectProps).notifications).shared_project_activity);
	const fallback =
		typeof shared.enabled_by_default === 'boolean' ? shared.enabled_by_default : isShared;
	const overrides = asRecord(shared.member_overrides);
	const override = overrides[actorId];
	return typeof override === 'boolean' ? override : fallback;
}

export function updatePreview(body: string): string {
	const flat = commentPlainText(body).replace(/\s+/g, ' ').trim();
	return flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS - 1).trimEnd()}…` : flat;
}

export async function notifyProjectUpdatePosted(params: {
	projectId: string;
	commentId: string;
	body: string;
	authorUserId: string;
	authorActorId: string;
	authorName: string;
	skipUserIds?: string[];
}): Promise<void> {
	try {
		const admin = createAdminSupabaseClient();
		const [{ data: project }, { data: members }] = await Promise.all([
			admin
				.from('onto_projects')
				.select('id, name, props')
				.eq('id', params.projectId)
				.is('deleted_at', null)
				.maybeSingle(),
			admin
				.from('onto_project_members')
				.select('actor_id, actor:onto_actors!onto_project_members_actor_id_fkey(user_id)')
				.eq('project_id', params.projectId)
				.is('removed_at', null)
		]);
		if (!project || !members) return;

		const rows = members as Array<{
			actor_id: string;
			actor: { user_id: string | null } | null;
		}>;
		const isShared = rows.length > 1;
		const skip = new Set([params.authorUserId, ...(params.skipUserIds ?? [])]);
		const recipients = rows.filter(
			(row) =>
				row.actor_id !== params.authorActorId &&
				row.actor?.user_id &&
				!skip.has(row.actor.user_id) &&
				memberWantsProjectActivity(project.props, row.actor_id, isShared)
		);
		if (recipients.length === 0) return;

		// Same global switch as batched project activity: an inactive subscription is a
		// deliberate opt-out; no row means the default (on).
		const { data: optedOut } = await admin
			.from('notification_subscriptions')
			.select('user_id')
			.eq('event_type', 'project.activity.batched')
			.eq('is_active', false)
			.in(
				'user_id',
				recipients.map((row) => row.actor!.user_id!)
			);
		const mutedUserIds = new Set(
			((optedOut ?? []) as Array<{ user_id: string }>).map((row) => row.user_id)
		);
		const reachable = recipients.filter((row) => !mutedUserIds.has(row.actor!.user_id!));
		if (reachable.length === 0) return;

		const projectName = project.name || 'your project';
		const preview = updatePreview(params.body);
		const results = await Promise.all(
			reachable.map((row) =>
				createTrackedInAppNotification({
					supabase: admin,
					recipientUserId: row.actor!.user_id!,
					eventType: 'project.update.posted',
					actorUserId: params.authorUserId,
					eventSource: 'api_action',
					title: `${params.authorName} posted in ${projectName}`,
					message: preview,
					actionUrl: `/projects/${params.projectId}`,
					payload: {
						project_id: params.projectId,
						project_name: project.name ?? null,
						comment_id: params.commentId,
						actor_user_id: params.authorUserId,
						actor_name: params.authorName
					},
					data: {
						comment_id: params.commentId,
						project_id: params.projectId,
						entity_type: 'project',
						entity_id: params.projectId
					}
				})
			)
		);
		for (const result of results) {
			if (!result.success) {
				console.error('[Comments API] Failed to notify project update', result.error);
			}
		}
	} catch (error) {
		console.error('[Comments API] Project update notification failed:', error);
	}
}
