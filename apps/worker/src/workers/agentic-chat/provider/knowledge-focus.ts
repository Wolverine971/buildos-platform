// apps/worker/src/workers/agentic-chat/provider/knowledge-focus.ts
//
// A chat about one knowledge entry (a person, an organization…). Web admission loaded
// everything BuildOS holds on the entry with the user's own access and appended it to the turn
// artifact as one prompt section (`knowledge_focus`, see focus-brief.ts in shared-agent-ops).
// Here the worker places that block after the user's message; request-builders.ts keeps the
// knowledge and web tools mounted, so "find out more about him" can search with its leads.
//
// Structured only: the section exists because the user picked an entry; nothing reads the message.

import {
	type KnowledgeFocusRef,
	readKnowledgeFocusSection,
	readKnowledgeSelectionSection
} from '@buildos/shared-agent-ops/knowledge';
import type { AgenticChatTurnProviderRequestV1 } from './contracts';
import { appendIndexedContext } from './review/grounded-ids';
import type { AgenticChatWorkerExecutionInputV1 } from '../turn/execution-input';

const recordRef = ({ entity_id, kind, name }: KnowledgeFocusRef) => ({
	id: entity_id,
	kind,
	title: name
});

/** The entry this turn is about, from the artifact's appended section; null on ordinary turns. */
export function knowledgeFocusOf(promptSections: unknown): KnowledgeFocusRef | null {
	return readKnowledgeFocusSection(promptSections)?.focus ?? null;
}

/**
 * Append the focus brief after the user message (opening pass). Continuations inherit the
 * message list, so the brief holds for the whole turn; the next turn gets a fresh one.
 */
export function appendKnowledgeFocus(
	request: AgenticChatTurnProviderRequestV1,
	executionInput: Pick<AgenticChatWorkerExecutionInputV1, 'artifact'>
): AgenticChatTurnProviderRequestV1 {
	const section = readKnowledgeFocusSection(executionInput.artifact.prepared.promptSections);
	return section
		? appendIndexedContext(request, section.content, 'user_focused_knowledge_entry', [
				recordRef(section.focus)
			])
		: request;
}

/**
 * Guided search (2026-11-22): the entries the user ticked in the Entities tray before sending
 * this message. Web admission loaded each with the user's own access and appended one section
 * (`knowledge_selection`, see guided-search.ts in shared-agent-ops); here it goes after the
 * user's message, so "find the people at these" has something to point at.
 */
export function appendKnowledgeSelection(
	request: AgenticChatTurnProviderRequestV1,
	executionInput: Pick<AgenticChatWorkerExecutionInputV1, 'artifact'>
): AgenticChatTurnProviderRequestV1 {
	const section = readKnowledgeSelectionSection(executionInput.artifact.prepared.promptSections);
	return section
		? appendIndexedContext(
				request,
				section.content,
				'user_selected_knowledge_entries',
				section.entities.map(recordRef)
			)
		: request;
}
