// packages/agentic-chat-runtime/src/tools/shared-read-dispatch.test.ts
import { describe, expect, it } from 'vitest';
import { TOOL_METADATA } from '../catalog/metadata';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import { AGENTIC_CHAT_TOOL_STORAGE_CLASSES_V1 } from './tool-storage-projection';
import {
	AGENTIC_CHAT_SHARED_READ_TOOL_NAMES_V1,
	executeAgenticChatSharedReadToolV1,
	isAgenticChatSharedReadToolNameV1
} from './shared-read-dispatch';

const unusedContext = {} as AgenticChatSharedReadContextV1;

describe('shared read dispatch', () => {
	it('exports one unique, metadata-backed catalog', () => {
		expect(new Set(AGENTIC_CHAT_SHARED_READ_TOOL_NAMES_V1).size).toBe(
			AGENTIC_CHAT_SHARED_READ_TOOL_NAMES_V1.length
		);
		// 35 ontology/overview reads + the three calendar reads the worker gained
		// on 2026-09-03 (list_calendar_events, get_calendar_event_details,
		// get_project_calendar) + the five email tools it gained on 2026-09-04
		// (get_external_account_status, request_email_account_connection,
		// list_email_accounts, search_email_messages, get_email_message) + the two
		// project image reads added 2026-09-22 (search_onto_assets, get_onto_asset) + the
		// Project cleanup read added 2026-09-29 (get_project_cleanup, tasker 112) +
		// the two table reads added 2026-10-04 (Tables tool suite:
		// get_onto_table_details, read_table_rows) + the two proposal-card tools
		// added 2026-10-17 (tasker 122: propose_project_parent, propose_project_combine)
		// + the Workspace read and two cards added 2026-10-23 (tasker 146:
		// list_workspace_suggestions, propose_workspace_filing, propose_workspace_project)
		// + the three knowledge graph reads added 2026-11-16 (tasker 160: search_knowledge,
		// get_knowledge_entity, query_knowledge) + the shared-project knowledge lens added
		// 2026-11-18 (tasker 168: get_project_knowledge_lens) + the PDF page read added
		// 2026-11-29 (read_onto_asset_pages) + the rearrange-documents card added 2026-12-03
		// (propose_document_tree) + the document changes card (propose_document_changes)
		// + the two reach reads added 2026-12-05 (open_item, list_items) + the saved text read
		// added 2026-12-15 (tasker 178: read_saved_text) + the artifact card added 2026-12-16
		// (draft_artifact).
		expect(AGENTIC_CHAT_SHARED_READ_TOOL_NAMES_V1).toHaveLength(66);
		for (const toolName of AGENTIC_CHAT_SHARED_READ_TOOL_NAMES_V1) {
			expect(TOOL_METADATA[toolName], `${toolName} is missing TOOL_METADATA`).toBeDefined();
			expect(isAgenticChatSharedReadToolNameV1(toolName)).toBe(true);
		}
		expect(isAgenticChatSharedReadToolNameV1('update_onto_task')).toBe(false);
	});

	it('lists the reach reads as worker reads with a stored-as-is result', () => {
		for (const toolName of ['open_item', 'list_items']) {
			expect(isAgenticChatSharedReadToolNameV1(toolName), toolName).toBe(true);
			expect(TOOL_METADATA[toolName]?.category, toolName).not.toBe('write');
			expect(AGENTIC_CHAT_TOOL_STORAGE_CLASSES_V1[toolName], toolName).toBe('workspace');
		}
	});

	it('lists the saved text read as a worker read whose text is never stored', () => {
		expect(isAgenticChatSharedReadToolNameV1('read_saved_text')).toBe(true);
		expect(TOOL_METADATA.read_saved_text?.category).toBe('read');
		expect(AGENTIC_CHAT_TOOL_STORAGE_CLASSES_V1.read_saved_text).toBe('pass_through');
	});

	it('refuses a name where the reach reads need an id, before any read runs', async () => {
		await expect(
			executeAgenticChatSharedReadToolV1({
				toolName: 'open_item',
				context: unusedContext,
				arguments: { id: 'the launch plan' }
			})
		).rejects.toThrow(/a UUID copied from the context or from a tool result/);
		await expect(
			executeAgenticChatSharedReadToolV1({
				toolName: 'list_items',
				context: unusedContext,
				arguments: { under: 'my project', kind: 'task' }
			})
		).rejects.toThrow(/or the word "everything"/);
	});

	it('dispatches a typed context-free utility through the shared envelope', async () => {
		await expect(
			executeAgenticChatSharedReadToolV1({
				toolName: 'get_field_info',
				context: unusedContext,
				arguments: { entity_type: 'ontology_task', field_name: 'title' }
			})
		).resolves.toMatchObject({
			entity_type: 'ontology_task',
			message: 'Field information for ontology_task.title'
		});
	});
});
