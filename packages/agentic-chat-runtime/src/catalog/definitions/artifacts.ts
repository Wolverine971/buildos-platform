// packages/agentic-chat-runtime/src/catalog/definitions/artifacts.ts
//
// Artifacts (2026-12-16): interactive pages written for a project. `draft_artifact` asks a
// separate writer model for the page and returns a card that shows it live; the user's click
// saves it, so this is a read (`kind: 'read'`, op ending in `.propose`).
//
// The chat model gives a short brief or a change request. It never writes the page: there is
// no parameter that takes HTML.
//
// Mounted only when the web passes `artifactTools: true` (see `GatewayMountOptions` in
// ../surfaces.ts). Project chats only: a page is saved into the project the chat is on.
import type { ChatToolDefinition } from '@buildos/shared-types';

export const ARTIFACT_TOOL_DEFINITIONS: ChatToolDefinition[] = [
	{
		type: 'function',
		function: {
			name: 'draft_artifact',
			description:
				'Make an artifact: an interactive page saved into this project, such as a status dashboard, a timeline, a chart, a decision helper with sliders, a quiz or a calculator. Use it only when the user asks for one: they say artifact, page, dashboard, chart or visual, or ask for something interactive to look at or click through. Do not use it for questions, status answers, summaries, plans, notes or written updates: answer those in chat, or as a document when they want to keep the text. If an artifact might help but they did not ask for one, answer in chat and offer to make one. You do not write the page: give a title and a brief, and a page writer builds it and shows it on a card. Never put HTML in the brief or in your reply. To change an artifact that already exists, pass based_on and change instead of making a new one. It is a draft until the user clicks Save to project.',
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
							"Required for a new page. In plain sentences: what the user asked for in their words, who will read it, what it must show (each part), and any wording to use or avoid. If it should judge something (on track, at risk), give the exact rule. Do not include the project's numbers: the page gets them itself."
					},
					data: {
						type: 'string',
						enum: ['project', 'none'],
						description:
							"New page only. 'project' (default): the page reads this project's tasks, milestones, goals and plans with totals. 'none': a page about ideas, with no project numbers (an explainer, a decision helper built from what the user said)."
					},
					based_on: {
						type: 'string',
						description:
							'To change an existing page: its draft_id or artifact_id from an earlier draft_artifact result.'
					},
					change: {
						type: 'string',
						maxLength: 2000,
						description:
							'Required with based_on: exactly what to change, in plain sentences. Everything else stays as it is.'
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
