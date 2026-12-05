// apps/worker/src/workers/agentic-chat/provider/chat-carry-access.ts
//
// Who may see a carried record of another project (chat-carry.ts). Kept apart from the carry
// itself so the finders do not pull the tools' access adapter into every module that reads them.
import { AgenticChatToolAccessDeniedError } from '@buildos/agentic-chat-runtime/tools';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@buildos/shared-types';
import { WorkerAgenticChatToolAccessAdapter } from '../tools/worker-access-adapter';
import type { ChatCarryProjectAccess } from './chat-carry';

/**
 * The tools' own project check, for carried records: `actor_has_project_member_access` for
 * this user's actor, through the worker access adapter (worker-access-adapter.ts).
 */
export function createChatCarryProjectAccess(
	client: SupabaseClient<Database>
): ChatCarryProjectAccess {
	return (userId) => {
		// One adapter per turn: it resolves the user's actor once for every project asked about.
		const access = new WorkerAgenticChatToolAccessAdapter({ client, userId });
		return async (projectId) => {
			try {
				await access.assertProjectAccess(projectId, 'read');
				return true;
			} catch (error) {
				if (error instanceof AgenticChatToolAccessDeniedError) return false;
				throw error;
			}
		};
	};
}
