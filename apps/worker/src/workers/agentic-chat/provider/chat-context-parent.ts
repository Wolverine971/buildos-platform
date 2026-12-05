// apps/worker/src/workers/agentic-chat/provider/chat-context-parent.ts
//
// The parent project a sub-project chat may draw background from, when the user can open it.
//
// Measured 2026-12-04 on the parent and sub-project ladder (apps/web/.../nested-project):
// asked to write an instructor page "from what we already know", chat read the sub-project's
// two-line note and wrote a thin page, while the parent held the instructor's dossier. The
// project picker (chat-context-finder.ts) now also ranks the parent's records, so the right
// ones are in the opening request before the chat decides whether to look.
//
// Authority: the worker reads with its service client, so nothing here trusts the child's
// `parent_project_id` alone. The family RPC answers for this actor: it returns a parent only
// when the actor can open both the project and the parent, and never an archived or deleted
// one. Fails open: any error means no parent.
import { parseProjectFamilyV1 } from '@buildos/shared-types';

type RpcClient = {
	from(table: string): {
		select(columns: string): {
			eq(
				column: string,
				value: string
			): {
				maybeSingle(): PromiseLike<{ data: unknown; error: unknown }>;
			};
		};
	};
	rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
};

export type ChatContextParent = { id: string; name: string };

export type ChatContextParentLoader = (input: {
	projectId: string;
	userId: string;
}) => Promise<ChatContextParent | null>;

export function createChatContextParentLoader(client: RpcClient): ChatContextParentLoader {
	return async ({ projectId, userId }) => {
		try {
			const actor = await client
				.from('onto_actors')
				.select('id')
				.eq('user_id', userId)
				.maybeSingle();
			const actorId = (actor.data as { id?: unknown } | null)?.id;
			if (actor.error || typeof actorId !== 'string') return null;
			const { data, error } = await client.rpc('onto_project_family_v1', {
				p_project_id: projectId,
				p_actor_id: actorId
			});
			if (error) return null;
			const family = parseProjectFamilyV1(data);
			const parent = family?.project_id === projectId ? family.parent : null;
			if (!parent?.id || parent.id === projectId) return null;
			return { id: parent.id, name: parent.name || 'the parent project' };
		} catch {
			return null;
		}
	};
}
