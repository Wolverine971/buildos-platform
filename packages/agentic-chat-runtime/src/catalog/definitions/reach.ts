// packages/agentic-chat-runtime/src/catalog/definitions/reach.ts
//
// The two "reach" reads (2026-12-05, docs/research/chat-hierarchy-bench-2026-12-05). The paid
// check on the production chat model showed most lookups were spent walking the hierarchy with
// the per-kind reads: no tool took "an id, whatever kind it is", none returned an item's
// parents, and none listed "my overdue tasks under this goal" in one call.
//
// Mounted only when the web turns on AGENTIC_CHAT_REACH_TOOLS_ENABLED (see
// `GatewayReachOptions` in ../surfaces.ts). Chat only: the outside connector does not offer
// them. Every byte here ships on every turn once mounted, so the descriptions stay tight and
// say what comes back, so the model does not follow with a per-kind read.
//
// The catalog stays import-free, so the tool names and enums are literals here; the reach
// test pins them to `tools/reach-reads.ts`.
import type { ChatToolDefinition } from '@buildos/shared-types';

export const REACH_TOOL_NAMES = ['open_item', 'list_items'] as const;

export const REACH_TOOL_DEFINITIONS: ChatToolDefinition[] = [
	{
		type: 'function',
		function: {
			name: 'open_item',
			description:
				'Open any one thing by its id, whatever kind it is: project, goal, plan, milestone, task, document, risk, calendar event or knowledge entry. Returns the item, where it sits (its chain of parents) and, for a goal, plan or milestone, what is inside it. No per-kind detail read is needed after it.',
			parameters: {
				type: 'object',
				properties: {
					id: { type: 'string', description: 'A UUID from the context or a tool result.' }
				},
				required: ['id']
			}
		}
	},
	{
		type: 'function',
		function: {
			name: 'list_items',
			description:
				'List one kind of thing under a project (sub-projects included), goal, plan, milestone or folder id, or "everything". Returns an exact total and rows with where each sits and task assignees. state, assigned_to_me: tasks only.',
			parameters: {
				type: 'object',
				properties: {
					under: { type: 'string' },
					kind: {
						type: 'string',
						enum: ['task', 'document', 'goal', 'plan', 'milestone']
					},
					state: {
						type: 'string',
						enum: ['open', 'done', 'overdue', 'any'],
						default: 'open'
					},
					assigned_to_me: { type: 'boolean' },
					due_from: { type: 'string' },
					due_to: { type: 'string' },
					limit: { type: 'integer', minimum: 1, maximum: 50 }
				},
				required: ['under', 'kind']
			}
		}
	}
];
