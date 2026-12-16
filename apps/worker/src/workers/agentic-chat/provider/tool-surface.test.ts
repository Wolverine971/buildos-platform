// apps/worker/src/workers/agentic-chat/provider/tool-surface.test.ts
import { describe, expect, it } from 'vitest';
import {
	SAVED_TEXT_TOOL_DEFINITIONS,
	TOOL_OPERATIONS,
	UTILITY_TOOL_DEFINITIONS
} from '@buildos/agentic-chat-runtime/catalog';
import { getAgenticChatLoopToolCatalog } from '@buildos/agentic-chat-runtime/loop';
import { reviewedWorkerProviderToolDefinitionV1, workerReadOpForToolName } from './tool-surface';

describe('worker provider tool surface', () => {
	it('advertises only web_visit arguments implemented by the worker executor', () => {
		const canonical = UTILITY_TOOL_DEFINITIONS.find(
			(definition) => definition.function.name === 'web_visit'
		);
		expect(canonical).toBeDefined();
		const reviewed = reviewedWorkerProviderToolDefinitionV1(canonical as never);
		const parameters = reviewed?.function.parameters as {
			properties?: Record<string, unknown>;
			additionalProperties?: boolean;
		};
		expect(Object.keys(parameters.properties ?? {}).sort()).toEqual([
			'allow_redirects',
			'max_chars',
			'prefer_language',
			'url'
		]);
		expect(parameters.additionalProperties).toBe(false);
		expect(reviewed?.function.description).toContain('plain text');
	});

	it('never lets the chat model pick the parked deep_research template', () => {
		const canonical = UTILITY_TOOL_DEFINITIONS.find(
			(definition) => definition.function.name === 'delegate_task'
		);
		expect(canonical).toBeDefined();
		const reviewed = reviewedWorkerProviderToolDefinitionV1(canonical as never);
		const parameters = reviewed?.function.parameters as {
			properties?: Record<string, unknown>;
			additionalProperties?: boolean;
		};
		expect(parameters.properties?.run_template).toBeUndefined();
		expect(parameters.additionalProperties).toBe(false);
		expect(JSON.stringify(reviewed).toLowerCase()).not.toMatch(/deep[ _-]research/);
	});

	// Tasker 178: without its own row the name rule would invent x.misc.read_saved_text.
	it('binds read_saved_text to its catalog op and keeps it as a read', () => {
		expect(workerReadOpForToolName('read_saved_text')).toBe('chat.saved_text.read');
		expect(TOOL_OPERATIONS.read_saved_text).toEqual({
			op: 'chat.saved_text.read',
			kind: 'read'
		});
		expect(getAgenticChatLoopToolCatalog().byToolName.read_saved_text).toMatchObject({
			op: 'chat.saved_text.read',
			kind: 'read'
		});
		const reviewed = reviewedWorkerProviderToolDefinitionV1(
			SAVED_TEXT_TOOL_DEFINITIONS[0] as never
		);
		expect(reviewed?.function.name).toBe('read_saved_text');
		expect((reviewed?.function.parameters as { required?: unknown }).required).toEqual(['ref']);
	});
});
