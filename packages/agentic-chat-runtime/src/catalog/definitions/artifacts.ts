// packages/agentic-chat-runtime/src/catalog/definitions/artifacts.ts
//
// Artifacts (2026-12-16): interactive pages written for a project. `draft_artifact` asks a
// separate writer model for the page and returns a card that shows it live; the user's click
// saves it, so this is a read (`kind: 'read'`, op ending in `.propose`).
//
// The chat model gives a short brief or a change request. It never writes the page: there is
// no parameter that takes HTML.
//
// Always on the project surface, and only there (see GATEWAY_ARTIFACT_SURFACE_TOOL_NAMES in
// ../surfaces.ts): an artifact is saved into the project the chat is on.
import type { ChatToolDefinition } from '@buildos/shared-types';

export const ARTIFACT_TOOL_DEFINITIONS: ChatToolDefinition[] = [
	{
		type: 'function',
		function: {
			name: 'draft_artifact',
			description:
				'Make an artifact: an interactive page saved into this project (status dashboard, timeline, chart, decision helper, quiz, calculator). Only when the user asks for one: they say artifact, page, dashboard, chart or visual, or want something interactive. Not for questions, summaries, plans, notes or written updates: answer in chat, or use a document to keep text. If one might help, offer it instead. You give a title and a brief; a page writer builds it on a card. Never write HTML. To change one, pass based_on and change. It is a draft until the user clicks Save.',
			parameters: {
				type: 'object',
				properties: {
					title: {
						type: 'string',
						maxLength: 120,
						description: 'Short page title. Required for a new page.'
					},
					brief: {
						type: 'string',
						maxLength: 2000,
						description:
							'Required for a new page: what the user asked for in their words, who reads it, each part it must show, wording to use or avoid, and the exact rule for any judgment (on track, at risk). No project numbers: the page gets them.'
					},
					data: {
						type: 'string',
						enum: ['project', 'none'],
						description:
							"New page only. 'project' (default): this project's tasks, milestones, goals and plans with totals. 'none': no project numbers (an explainer, a decision helper from what the user said)."
					},
					based_on: {
						type: 'string',
						description:
							'To change one: its draft_id or artifact_id from an earlier result.'
					},
					change: {
						type: 'string',
						maxLength: 2000,
						description: 'With based_on: exactly what to change. Everything else stays.'
					},
					project_id: {
						type: 'string',
						description: 'Project UUID; omit in a project chat.'
					}
				},
				required: []
			}
		}
	}
];
