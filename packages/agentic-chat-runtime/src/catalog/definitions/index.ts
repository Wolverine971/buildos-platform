// packages/agentic-chat-runtime/src/catalog/definitions/index.ts
import type { ChatToolDefinition } from '@buildos/shared-types';
import { CALENDAR_TOOL_DEFINITIONS } from './calendar';
import {
	CANCEL_TURN_CONTRACT_TOOL_DEFINITION,
	DECLARE_READ_ONLY_TURN_TOOL_DEFINITION,
	REQUEST_TURN_CLARIFICATION_TOOL_DEFINITION,
	TURN_CONTRACT_TOOL_DEFINITION
} from './controls';
import { GATEWAY_TOOL_DEFINITIONS } from './discovery';
import { EMAIL_TOOL_DEFINITIONS } from './email';
import { KNOWLEDGE_TOOL_DEFINITIONS } from './knowledge';
import { ONTOLOGY_READ_TOOLS } from './ontology-read';
import { ONTOLOGY_WRITE_TOOLS } from './ontology-write';
import { PROPOSAL_TOOL_DEFINITIONS } from './proposals';
import { ARTIFACT_TOOL_DEFINITIONS } from './artifacts';
import { REACH_TOOL_DEFINITIONS } from './reach';
import { SAVED_TEXT_TOOL_DEFINITIONS } from './saved-text';
import { TABLE_TOOL_DEFINITIONS } from './tables';
import { UTILITY_TOOL_DEFINITIONS } from './utility';
import { WORKSPACE_TOOL_DEFINITIONS } from './workspace';

export * from './calendar';
export * from './controls';
export * from './discovery';
export * from './email';
export * from './knowledge';
export * from './ontology-read';
export * from './ontology-write';
export * from './proposals';
export * from './reach';
export * from './saved-text';
export * from './tables';
export * from './utility';
export * from './workspace';

/**
 * Canonical direct tools, preserving the legacy provider order exactly.
 * Discovery tools and semantic controls remain deliberately separate.
 */
export const CHAT_TOOL_DEFINITIONS: ChatToolDefinition[] = [
	...ONTOLOGY_READ_TOOLS,
	...ONTOLOGY_WRITE_TOOLS,
	...UTILITY_TOOL_DEFINITIONS,
	...CALENDAR_TOOL_DEFINITIONS,
	...EMAIL_TOOL_DEFINITIONS,
	// BuildOS Tables (2026-10-04). Appended so the existing definitions keep
	// their order.
	...TABLE_TOOL_DEFINITIONS,
	// Proposal cards (2026-10-17, tasker 122): nest and combine. Appended too.
	...PROPOSAL_TOOL_DEFINITIONS,
	// Workspace (2026-10-23, tasker 146): suggestions, filing and graduate cards.
	...WORKSPACE_TOOL_DEFINITIONS,
	// Personal knowledge graph (2026-11-16, tasker 160): people, orgs, websites,
	// channels, videos; the user's own graph, not a project.
	...KNOWLEDGE_TOOL_DEFINITIONS,
	// Reach reads (2026-12-05): open any id, list under any place. Appended; mounted only
	// when the web's AGENTIC_CHAT_REACH_TOOLS_ENABLED flag is on.
	...REACH_TOOL_DEFINITIONS,
	...ARTIFACT_TOOL_DEFINITIONS,
	// Saved texts (2026-12-15, tasker 178): read back a long paste of this chat. Appended;
	// mounted only in a chat that has one.
	...SAVED_TEXT_TOOL_DEFINITIONS
];

export const AGENTIC_CHAT_TOOL_DEFINITIONS = CHAT_TOOL_DEFINITIONS;

/** Integrity-test vocabulary only; this is not an admitted provider surface. */
export const AGENTIC_CHAT_TOTAL_TOOL_VOCABULARY: ChatToolDefinition[] = [
	...CHAT_TOOL_DEFINITIONS,
	...GATEWAY_TOOL_DEFINITIONS,
	TURN_CONTRACT_TOOL_DEFINITION,
	DECLARE_READ_ONLY_TURN_TOOL_DEFINITION,
	REQUEST_TURN_CLARIFICATION_TOOL_DEFINITION,
	CANCEL_TURN_CONTRACT_TOOL_DEFINITION
];
