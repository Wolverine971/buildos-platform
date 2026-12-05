// apps/web/src/lib/components/agent/open-context-chat.ts
//
// The chat button lives on each page now (Workspace header, a project's card, "Plan my
// day", each History tile), not in the top bar. A page's button sends this event and the
// app shell (Navigation) opens the chat. A chat parked for the same thing comes back
// instead of a new one.
//
// With no address the chat is about what the page shows: the project or task open in the
// reader, otherwise the whole Workspace.
//
// With an address the button says what the chat is about, in one line:
//
//   openContextChat({ id: goal.id, kind: 'goal' })   one record (the kind is optional)
//   openContextChat({ view: 'calendar' })            a whole view: 'calendar' or 'everything'
//
// The shell looks the id up (what it is, which project it sits in) and opens the right
// chat. If the id is unknown or the lookup fails, it opens the page's own chat instead.

import { readChatAddress, type ChatAddress } from './chat-address';

export const OPEN_CONTEXT_CHAT_EVENT = 'buildos:open-context-chat';

export function openContextChat(address?: ChatAddress): void {
	if (typeof window === 'undefined') return;
	// Read, not trusted: a button wired as `onclick={openContextChat}` hands over its click.
	const detail = readChatAddress(address);
	window.dispatchEvent(
		detail
			? new CustomEvent<ChatAddress>(OPEN_CONTEXT_CHAT_EVENT, { detail })
			: new CustomEvent(OPEN_CONTEXT_CHAT_EVENT)
	);
}
