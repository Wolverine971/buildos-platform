// apps/web/src/routes/api/agent/v2/saved-texts/+server.ts
/**
 * GET /api/agent/v2/saved-texts?session_id=<uuid>[&include=destination]
 *
 * Tasker 178: the long messages one chat keeps readable, for the "Saved for this chat" line
 * under each. Owner only, through the person's own client. `enabled: false` only when the table
 * read says the table is not there; the browser then stops asking. Otherwise `enabled: true`.
 * `include=destination` adds where "Save to project" would put a copy, once the chat has one.
 */
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import type { ChatSavedTextsResponse } from '$lib/components/agent/chat-saved-texts';
import {
	UUID_PATTERN,
	loadOwnedChatSession,
	loadSavedTextEntries,
	resolveSavedTextDestination
} from './saved-texts.server';

function noStore(response: Response): Response {
	response.headers.set('Cache-Control', 'private, no-store');
	return response;
}

const OFF: ChatSavedTextsResponse = { enabled: false, savedTexts: [] };

export const GET: RequestHandler = async ({ url, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user?.id) return noStore(ApiResponse.unauthorized());

	const sessionId = url.searchParams.get('session_id')?.trim() ?? '';
	if (!UUID_PATTERN.test(sessionId)) {
		return noStore(ApiResponse.badRequest('session_id must be a chat id'));
	}

	try {
		const session = await loadOwnedChatSession(locals.supabase, sessionId, user.id);
		if (!session) return noStore(ApiResponse.notFound('Chat'));

		const { missing, entries } = await loadSavedTextEntries(
			locals.supabase,
			sessionId,
			user.id
		);
		if (missing) return noStore(ApiResponse.success(OFF));

		const destination =
			entries.length > 0 && url.searchParams.get('include') === 'destination'
				? await resolveSavedTextDestination(locals.supabase, session)
				: undefined;
		const body: ChatSavedTextsResponse = {
			enabled: true,
			savedTexts: entries,
			...(destination ? { destination } : {})
		};
		return noStore(ApiResponse.success(body));
	} catch (error) {
		return noStore(ApiResponse.internalError(error, 'Could not load saved texts'));
	}
};
