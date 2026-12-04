// apps/web/src/lib/components/agent/open-context-chat.ts
//
// The chat button lives on each page now (Workspace header, a project's card, "Plan my
// day", each History tile), not in the top bar. A page's button sends this event and the
// app shell (Navigation) opens the chat about what the page shows: the project or task
// open in the reader, otherwise the whole Workspace. A chat parked for the same thing
// comes back instead of a new one.

export const OPEN_CONTEXT_CHAT_EVENT = 'buildos:open-context-chat';

export function openContextChat(): void {
	if (typeof window === 'undefined') return;
	window.dispatchEvent(new CustomEvent(OPEN_CONTEXT_CHAT_EVENT));
}
