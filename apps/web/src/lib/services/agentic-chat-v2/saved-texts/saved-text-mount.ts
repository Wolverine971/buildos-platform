// apps/web/src/lib/services/agentic-chat-v2/saved-texts/saved-text-mount.ts
//
// Tasker 178: read_saved_text is offered only in a chat that has a saved text, the way the
// Gmail reads are offered only to people with a connected mailbox (email-surface-mount).
// Admission and prewarm make the same decision from the same one read, so a prepared prompt
// matches the live turn's tool list. On the message that brings the first long paste there is
// no row yet, so the tool list changes once, on the next message.
import type { ChatToolDefinition } from '@buildos/shared-types';
import { READ_SAVED_TEXT_TOOL_NAME } from '@buildos/shared-types';
import { materializeGatewayTools } from '@buildos/agentic-chat-runtime/catalog';

/** True when the chat has at least one saved text. */
export function shouldMountSavedTextTool(savedTextCount: number): boolean {
	return savedTextCount > 0;
}

/** Appends read_saved_text to an already-resolved surface. */
export function applySavedTextSurfaceMount(
	tools: ChatToolDefinition[],
	mounted: boolean
): ChatToolDefinition[] {
	if (!mounted) return tools;
	return materializeGatewayTools(tools, [READ_SAVED_TEXT_TOOL_NAME]).tools;
}
