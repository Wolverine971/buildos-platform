// packages/agentic-chat-runtime/src/catalog/definitions/proposals.ts
//
// Proposal tools (tasker 122, WP4/WP5). Each one checks the change and returns
// a card; the user's click on the card is the only consent, so these are reads
// (`kind: 'read'`, ops ending in `.propose`, never `.set`/`.move`). The two
// project cards are global surface only: a project chat cannot look up the other
// project. `propose_document_tree` works inside one project, so it is project only.
import type { ChatToolDefinition } from '@buildos/shared-types';

const NOTE_PROPERTY = {
	type: 'string',
	maxLength: 200,
	description: 'Optional one-line reason, shown on the card.'
} as const;

export const PROPOSAL_TOOL_DEFINITIONS: ChatToolDefinition[] = [
	{
		type: 'function',
		function: {
			name: 'propose_project_parent',
			description:
				'Propose putting a project inside a parent project, or taking it out of its parent (parent_project_id null). Returns a card: nothing changes until the user clicks it, and it starts a quick duplicate check. Call it once per change.',
			parameters: {
				type: 'object',
				properties: {
					project_id: { type: 'string', description: 'Project UUID to move.' },
					parent_project_id: {
						type: ['string', 'null'],
						description:
							'New parent project UUID, or null to take it out of its parent.'
					},
					note: NOTE_PROPERTY
				},
				required: ['project_id', 'parent_project_id']
			}
		}
	},
	{
		type: 'function',
		function: {
			name: 'propose_project_combine',
			description:
				'Propose combining a whole project into another: everything in the source moves into the destination and the source is archived. Returns a card naming what moves, who loses access and any blockers: nothing changes until the user clicks it, and it starts a quick duplicate check. Call it once per change.',
			parameters: {
				type: 'object',
				properties: {
					source_project_id: {
						type: 'string',
						description: 'Project UUID that is folded in and archived.'
					},
					destination_project_id: {
						type: 'string',
						description: 'Project UUID that keeps everything.'
					},
					note: NOTE_PROPERTY
				},
				required: ['source_project_id', 'destination_project_id']
			}
		}
	},
	{
		type: 'function',
		function: {
			name: 'propose_document_tree',
			description:
				"Propose reorganizing this project's documents in ONE call: new folders plus where each document goes. Returns a card with a preview; nothing moves until the user approves, and they can undo. Use it for 3 or more documents or a new folder, with ids from get_document_tree. List only what changes: unlisted documents stay put, and a moved folder takes its contents along. If the result lists problems, fix them and call again.",
			parameters: {
				type: 'object',
				properties: {
					project_id: { type: 'string', description: 'Project UUID.' },
					folders: {
						type: 'array',
						maxItems: 30,
						description:
							'New folders (empty documents that hold others), each for 2 or more related documents. Each needs exactly one of parent_id, parent_ref, top_level.',
						items: {
							type: 'object',
							properties: {
								ref: {
									type: 'string',
									description:
										'Handle you choose, e.g. "sops". parent_ref points at it.'
								},
								title: { type: 'string', maxLength: 120 },
								description: { type: 'string', maxLength: 300 },
								parent_id: {
									type: 'string',
									description: 'Existing document UUID to nest under.'
								},
								parent_ref: {
									type: 'string',
									description: 'ref of another new folder.'
								},
								top_level: { type: 'boolean' }
							},
							required: ['ref', 'title']
						}
					},
					placements: {
						type: 'array',
						maxItems: 150,
						description:
							'One entry per document to move, each document once. Each needs exactly one of parent_id, parent_ref, top_level.',
						items: {
							type: 'object',
							properties: {
								document_id: {
									type: 'string',
									description: 'Document or folder UUID.'
								},
								parent_id: { type: 'string' },
								parent_ref: { type: 'string' },
								top_level: { type: 'boolean' },
								position: {
									type: 'integer',
									minimum: 0,
									description: '0-based slot; omit to add at the end.'
								}
							},
							required: ['document_id']
						}
					},
					note: NOTE_PROPERTY
				},
				required: ['project_id']
			}
		}
	}
];
