// packages/agentic-chat-runtime/src/catalog/definitions/proposals.ts
//
// Proposal tools (tasker 122, WP4/WP5). Each one checks the change and returns
// a card; the user's click on the card is the only consent, so these are reads
// (`kind: 'read'`, ops ending in `.propose`, never `.set`/`.move`). The two
// project cards are global surface only: a project chat cannot look up the other
// project. `propose_document_tree` and `propose_document_changes` work inside one project,
// so they are project only. `propose_move_to_project` is on both: it moves items out of
// the chat's project, which only a card (the user's click) may do.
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
			name: 'propose_move_to_project',
			description:
				'Propose moving documents or tasks into a DIFFERENT project. A document brings everything nested inside it: for a folder, pass only the folder. Returns a card; nothing moves until the user clicks it. The only way to move a document to another project.',
			parameters: {
				type: 'object',
				properties: {
					items: {
						type: 'array',
						minItems: 1,
						maxItems: 20,
						items: {
							type: 'object',
							properties: {
								entity: { type: 'string', enum: ['document', 'task'] },
								id: { type: 'string' }
							},
							required: ['entity', 'id']
						}
					},
					destination_project_id: {
						type: 'string',
						description: 'Project UUID to move into, from a read.'
					},
					source_project_id: {
						type: 'string',
						description: 'Project UUID the items are in now; omit in a project chat.'
					},
					reason: NOTE_PROPERTY
				},
				required: ['items', 'destination_project_id']
			}
		}
	},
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
	},
	{
		type: 'function',
		function: {
			name: 'propose_document_changes',
			description:
				'Propose changing the TEXT of 2 or more documents in this project in ONE call (rewrite, create, archive). Do not write the new text or read every document in full: list each document and the documents to check it against. Each is drafted separately from its own sources; the user gets one card with every draft, approves once, and can undo. Use it whenever an ask covers several documents (update, trim, clean up, check against others); never edit them one by one. Ids come from get_document_tree; sources may be in another readable project, such as the parent. If the result lists problems, fix them and call again.',
			parameters: {
				type: 'object',
				properties: {
					project_id: {
						type: 'string',
						description: 'Project UUID holding every changed document.'
					},
					goal: {
						type: 'string',
						maxLength: 600,
						description:
							"What every document should end up as, in the user's terms: what to take out and what to keep. Each draft follows it exactly, so say whether background notes stay."
					},
					changes: {
						type: 'array',
						minItems: 2,
						maxItems: 20,
						description: 'One entry per document, each document once.',
						items: {
							type: 'object',
							properties: {
								action: {
									type: 'string',
									enum: ['rewrite', 'create', 'archive'],
									description:
										'rewrite: redraft an existing document. create: write a new one from the sources. archive: archive an existing one.'
								},
								document_id: {
									type: 'string',
									description: 'rewrite and archive: the document UUID.'
								},
								title: {
									type: 'string',
									maxLength: 200,
									description:
										'create: the new title. rewrite: only to correct the title.'
								},
								parent_id: {
									type: 'string',
									description:
										'create: folder document UUID; omit for the top level.'
								},
								source_document_ids: {
									type: 'array',
									maxItems: 6,
									items: { type: 'string' },
									description:
										'Documents it is checked against or written from, usually 1 to 3.'
								},
								instruction: {
									type: 'string',
									maxLength: 500,
									description: 'Only what is particular to this document.'
								}
							},
							required: ['action']
						}
					},
					note: NOTE_PROPERTY
				},
				required: ['project_id', 'goal', 'changes']
			}
		}
	}
];
