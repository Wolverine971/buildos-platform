// packages/shared-agent-ops/src/gateway/op-execution-gateway.config.ts
//
// Static gateway catalogs, table mappings, and schema fragments shared by the
// execution core, worker adapter, and staging adapter.
import {
	ONTO_TASK_PRIORITY_DESCRIPTION,
	type BuildosAgentAllowedOp,
	type RegistryOp,
	type ToolJsonObjectSchema
} from '@buildos/shared-types';
import { DOCUMENT_STATES } from '../ontology/onto';
import {
	TABLE_EXTERNAL_CUSTOM_OPS,
	TABLE_EXTERNAL_WRITE_OP_SCHEMAS
} from './op-execution-gateway.tables.schemas';

export type ExternalEntityKind =
	| 'project'
	| 'task'
	| 'document'
	| 'goal'
	| 'plan'
	| 'milestone'
	| 'risk';

export type ExternalLinkEntityKind =
	| ExternalEntityKind
	| 'event'
	| 'requirement'
	| 'metric'
	| 'source';

export type CoreEntityConfig = {
	table: string;
	idArg: string;
	resultKey: string;
	displayField: 'name' | 'title';
	select: string;
};

export const ONTO_PROJECT_SELECT =
	'id, name, description, type_key, state_key, props, start_at, end_at, created_by, created_at, updated_at, archived_at, deleted_at';
export const ONTO_PROJECT_MUTATION_SELECT =
	'archived_at, created_at, created_by, deleted_at, description, doc_structure, end_at, external_agent_access, facet_context, facet_scale, facet_stage, icon_concept, icon_generated_at, icon_generation_prompt, icon_generation_source, icon_svg, id, is_public, name, next_step_long, next_step_short, next_step_source, next_step_updated_at, org_id, props, start_at, state_key, type_key, updated_at';
export const ONTO_TASK_SELECT =
	'id, project_id, title, description, type_key, state_key, priority, start_at, due_at, completed_at, props, created_at, updated_at, archived_at, deleted_at';
export const ONTO_DOCUMENT_SELECT =
	'id, project_id, title, description, type_key, state_key, content, props, children, created_by, created_at, updated_at, archived_at, deleted_at';
export const ONTO_GOAL_SELECT =
	'id, project_id, name, goal, description, type_key, state_key, target_date, completed_at, props, created_by, created_at, updated_at, archived_at, deleted_at';
export const ONTO_PLAN_SELECT =
	'id, project_id, name, description, plan, type_key, state_key, props, created_by, created_at, updated_at, archived_at, deleted_at';
export const ONTO_MILESTONE_SELECT =
	'id, project_id, title, milestone, description, type_key, state_key, due_at, completed_at, props, created_by, created_at, updated_at, archived_at, deleted_at';
export const ONTO_RISK_SELECT =
	'id, project_id, title, impact, probability, state_key, content, type_key, props, mitigated_at, created_by, created_at, updated_at, archived_at, deleted_at';
export const ONTO_EDGE_SELECT =
	'id, project_id, src_kind, src_id, dst_kind, dst_id, rel, props, created_at';
export const ONTO_EVENT_SELECT =
	'id, project_id, owner_entity_type, owner_entity_id, title, description, type_key, state_key, start_at, end_at, all_day, timezone, location, external_link, props, recurrence, sync_status, sync_error, last_synced_at, created_by, created_at, updated_at, deleted_at';
export const ONTO_REQUIREMENT_SELECT =
	'id, project_id, text, type_key, priority, props, created_by, created_at, updated_at, deleted_at';
export const ONTO_METRIC_SELECT =
	'id, project_id, name, definition, unit, type_key, props, created_by, created_at';
export const ONTO_SOURCE_SELECT =
	'id, project_id, uri, snapshot_uri, captured_at, props, created_by, created_at';
export const AGENT_CALL_TOOL_EXECUTION_SELECT =
	'id, agent_call_session_id, external_agent_caller_id, user_id, op, idempotency_key, status, args, response_payload, error_payload, entity_kind, entity_id, started_at, completed_at, created_at, updated_at';
export const AGENT_RUN_CHANGE_SET_SELECT =
	'id, user_id, project_id, context_type, status, allowed_ops, change_set, result, commit_started_at';

export const EXTERNAL_ASSET_TEXT_PREVIEW_MAX_CHARS = 2000;
export const EXTERNAL_ASSET_SUMMARY_MAX_CHARS = 700;
export const EXTERNAL_ASSET_SELECT =
	'id, project_id, kind, original_filename, content_type, file_size_bytes, width, height, checksum_sha256, alt_text, caption, ocr_status, extraction_summary, extracted_text, created_at, updated_at, deleted_at';
export const EXTERNAL_ASSET_OCR_STATUSES = new Set([
	'pending',
	'processing',
	'complete',
	'failed',
	'skipped'
]);

export const EXTERNAL_CUSTOM_OPS: Partial<Record<BuildosAgentAllowedOp, RegistryOp>> = {
	'onto.project.status.get': {
		op: 'onto.project.status.get',
		tool_name: 'get_onto_project_status',
		description:
			'Get a compact project status packet for external agents: the START HERE orientation excerpt (purpose, non-goals, decisions, current state — read it first), short project description, task/document/plan/goal/collaborator counts, active collaborators, most recent changes, overdue and due-soon tasks, and upcoming project events.',
		parameters_schema: {
			type: 'object',
			additionalProperties: false,
			properties: {
				project_id: {
					type: 'string',
					description:
						'Project UUID. If omitted and exactly one project is visible in scope, that project is used.'
				},
				query: {
					type: 'string',
					description:
						'Optional project name query when project_id is not known. Returns an ambiguity error with candidates if multiple projects match.'
				},
				recent_limit: {
					type: 'number',
					minimum: 1,
					maximum: 20,
					description: 'Maximum recent changes to return. Defaults to 8.'
				},
				task_limit: {
					type: 'number',
					minimum: 1,
					maximum: 20,
					description:
						'Maximum overdue tasks and due-soon tasks to return per section. Defaults to 8.'
				},
				event_limit: {
					type: 'number',
					minimum: 1,
					maximum: 20,
					description: 'Maximum upcoming events to return. Defaults to 8.'
				},
				collaborator_limit: {
					type: 'number',
					minimum: 1,
					maximum: 50,
					description: 'Maximum active collaborators to return. Defaults to 20.'
				},
				due_soon_days: {
					type: 'number',
					minimum: 1,
					maximum: 60,
					description: 'How far ahead to look for due-soon tasks. Defaults to 7 days.'
				},
				upcoming_days: {
					type: 'number',
					minimum: 1,
					maximum: 90,
					description: 'How far ahead to look for upcoming events. Defaults to 14 days.'
				}
			}
		},
		group: 'onto',
		kind: 'read',
		entity: 'project',
		action: 'status.get',
		chat_discoverable: false
	},
	'onto.asset.search': {
		op: 'onto.asset.search',
		tool_name: 'search_onto_assets',
		description:
			'Search existing project image assets by filename, OCR text, extraction summary, caption, and alt text. This is read-only and never uploads media, returns storage paths, or creates signed URLs.',
		parameters_schema: {
			type: 'object',
			additionalProperties: false,
			properties: {
				query: {
					type: 'string',
					description:
						'Optional search query for filename, caption, alt text, OCR summary, or OCR text. Omit to list recent image assets.'
				},
				project_id: {
					type: 'string',
					description: 'Optional project UUID. Must be inside the granted call scope.'
				},
				ocr_status: {
					type: 'string',
					enum: ['pending', 'processing', 'complete', 'failed', 'skipped'],
					description: 'Optional OCR status filter.'
				},
				include_text_preview: {
					type: 'boolean',
					description:
						'When true, include a bounded OCR text preview. Defaults to false for search results.'
				},
				limit: {
					type: 'number',
					minimum: 1,
					maximum: 50,
					description: 'Maximum number of assets to return. Defaults to 12.'
				},
				offset: {
					type: 'number',
					minimum: 0,
					description: 'Pagination offset. Defaults to 0.'
				}
			}
		},
		group: 'onto',
		kind: 'read',
		entity: 'asset',
		action: 'search',
		chat_discoverable: false
	},
	'onto.asset.get': {
		op: 'onto.asset.get',
		tool_name: 'get_onto_asset',
		description:
			'Get read-only metadata and bounded OCR context for an existing project image asset. This never returns storage paths or signed media URLs.',
		parameters_schema: {
			type: 'object',
			additionalProperties: false,
			required: ['asset_id'],
			properties: {
				asset_id: {
					type: 'string',
					description: 'Image asset UUID.'
				},
				include_text_preview: {
					type: 'boolean',
					description:
						'When true, include a bounded OCR text preview. Defaults to true for get.'
				}
			}
		},
		group: 'onto',
		kind: 'read',
		entity: 'asset',
		action: 'get',
		chat_discoverable: false
	},
	// Tables: every table op owns its external contract (MCP lists these
	// schemas even before/without a chat catalog tool for the op).
	...TABLE_EXTERNAL_CUSTOM_OPS
};

export const CORE_ENTITY_CONFIG: Record<ExternalEntityKind, CoreEntityConfig> = {
	project: {
		table: 'onto_projects',
		idArg: 'project_id',
		resultKey: 'project',
		displayField: 'name',
		select: ONTO_PROJECT_SELECT
	},
	task: {
		table: 'onto_tasks',
		idArg: 'task_id',
		resultKey: 'task',
		displayField: 'title',
		select: ONTO_TASK_SELECT
	},
	document: {
		table: 'onto_documents',
		idArg: 'document_id',
		resultKey: 'document',
		displayField: 'title',
		select: ONTO_DOCUMENT_SELECT
	},
	goal: {
		table: 'onto_goals',
		idArg: 'goal_id',
		resultKey: 'goal',
		displayField: 'name',
		select: ONTO_GOAL_SELECT
	},
	plan: {
		table: 'onto_plans',
		idArg: 'plan_id',
		resultKey: 'plan',
		displayField: 'name',
		select: ONTO_PLAN_SELECT
	},
	milestone: {
		table: 'onto_milestones',
		idArg: 'milestone_id',
		resultKey: 'milestone',
		displayField: 'title',
		select: ONTO_MILESTONE_SELECT
	},
	risk: {
		table: 'onto_risks',
		idArg: 'risk_id',
		resultKey: 'risk',
		displayField: 'title',
		select: ONTO_RISK_SELECT
	}
};

export const LINK_ENTITY_TABLES: Record<ExternalLinkEntityKind, string> = {
	project: 'onto_projects',
	task: 'onto_tasks',
	document: 'onto_documents',
	goal: 'onto_goals',
	plan: 'onto_plans',
	milestone: 'onto_milestones',
	risk: 'onto_risks',
	event: 'onto_events',
	requirement: 'onto_requirements',
	metric: 'onto_metrics',
	source: 'onto_sources'
};

export const LINK_ENTITY_SELECTS: Record<ExternalLinkEntityKind, string> = {
	project: ONTO_PROJECT_SELECT,
	task: ONTO_TASK_SELECT,
	document: ONTO_DOCUMENT_SELECT,
	goal: ONTO_GOAL_SELECT,
	plan: ONTO_PLAN_SELECT,
	milestone: ONTO_MILESTONE_SELECT,
	risk: ONTO_RISK_SELECT,
	event: ONTO_EVENT_SELECT,
	requirement: ONTO_REQUIREMENT_SELECT,
	metric: ONTO_METRIC_SELECT,
	source: ONTO_SOURCE_SELECT
};

export const ARCHIVABLE_ENTITY_KINDS = new Set<ExternalLinkEntityKind>([
	'project',
	'task',
	'document',
	'goal',
	'plan',
	'milestone',
	'risk'
]);

export const EXTERNAL_WRITE_OP_SCHEMAS: Partial<
	Record<BuildosAgentAllowedOp, ToolJsonObjectSchema>
> = {
	'onto.task.create': {
		type: 'object',
		additionalProperties: false,
		properties: {
			project_id: {
				type: 'string',
				format: 'uuid',
				description: 'Project UUID for the new task.'
			},
			title: {
				type: 'string',
				description: 'Task title.'
			},
			description: {
				type: 'string',
				description: 'Optional task description.'
			},
			type_key: {
				type: 'string',
				description: 'Optional task type key. Defaults to task.default.'
			},
			state_key: {
				type: 'string',
				enum: ['todo', 'in_progress', 'blocked', 'done'],
				description: 'Initial task state: todo, in_progress, blocked, or done.'
			},
			priority: {
				type: 'number',
				minimum: 1,
				maximum: 5,
				// The scale is INVERTED relative to the intuitive reading, and models
				// get it backwards without being told: asked to make a task "top
				// priority", the production model wrote 5 (the lowest) and demoted it.
				// Verified 2026-07-25 by the `task-multi-update` e2e scenario.
				// Naming the five UI labels (2026-09-04) closes the other half of the
				// gap: told only "1 is highest", a model writes 1 for "high", and the
				// UI then renders that task as "P1 Critical".
				description: `Optional. ${ONTO_TASK_PRIORITY_DESCRIPTION}`
			},
			assignee_actor_ids: {
				type: 'array',
				items: { type: 'string', format: 'uuid' },
				description:
					'Optional initial assignee actor UUID list. Actors must be active project members; maximum 10.'
			},
			assignee_handles: {
				type: 'array',
				items: { type: 'string' },
				description:
					'Optional active project-member handles such as ["@jim"], resolved by name or email local-part.'
			},
			plan_id: {
				type: 'string',
				format: 'uuid',
				description: 'Optional plan UUID containment parent.'
			},
			goal_id: {
				type: 'string',
				format: 'uuid',
				description: 'Optional goal UUID containment parent.'
			},
			supporting_milestone_id: {
				type: 'string',
				format: 'uuid',
				description: 'Optional supporting milestone UUID relationship.'
			},
			parent: {
				type: 'object',
				additionalProperties: false,
				properties: {
					kind: { type: 'string' },
					id: { type: 'string', format: 'uuid' },
					is_primary: { type: 'boolean' }
				},
				required: ['kind', 'id'],
				description: 'Optional explicit primary containment parent.'
			},
			table_row: {
				type: 'object',
				additionalProperties: false,
				properties: {
					table_id: { type: 'string', format: 'uuid' },
					row: { type: 'string' }
				},
				required: ['table_id', 'row'],
				description:
					'Optional. Make this the follow-up task for one table row: table_id plus the row handle ("r12") from a table read. Links the task to the table and that row.'
			},
			start_at: {
				type: ['string', 'null'],
				description:
					"Optional start date. Pass a plain calendar date (YYYY-MM-DD) for day-level intent; it is stored as that civil day in the user's timezone. Pass a full ISO datetime only when the user gave a clock time. Never convert a date to a timestamp yourself."
			},
			due_at: {
				type: ['string', 'null'],
				description:
					"Optional due date. Pass a plain calendar date (YYYY-MM-DD) for day-level intent; it is stored as that civil day in the user's timezone. Pass a full ISO datetime only when the user gave a clock time. Never convert a date to a timestamp yourself."
			},
			calendar_sync: {
				type: 'string',
				enum: ['auto', 'none'],
				description:
					"Optional calendar side-effect switch. 'auto' (default) creates or updates the task's linked calendar event when it is scheduled. 'none' skips every calendar effect. Required whenever the user says no calendar event, not on the calendar, or just the task — a scheduled task otherwise gets a calendar event by default."
			},
			props: {
				type: 'object',
				description:
					'Optional JSON props merged onto the task. Use { "duration_minutes": <number> } for a time estimate ("90 minutes" -> 90, "2 hours" -> 120); keep new estimates out of the description. Changing duration_minutes also reconciles an unchanged legacy "Allow N minutes." prefix and its description mirror using the previous saved estimate.'
			}
		},
		required: ['project_id', 'title']
	},
	'onto.document.create': {
		type: 'object',
		additionalProperties: false,
		properties: {
			project_id: {
				type: 'string',
				format: 'uuid',
				description: 'Project UUID the document belongs to.'
			},
			title: {
				type: 'string',
				description: 'Document title.'
			},
			content: {
				type: 'string',
				description: 'Markdown body, stored as-is (up to 200 KB).'
			},
			description: {
				type: ['string', 'null'],
				description: 'Optional short description.'
			},
			type_key: {
				type: 'string',
				description:
					'Optional document type key (e.g. document.knowledge.research, document.context.project). Falls back to document.default when not recognized.'
			},
			state_key: {
				type: 'string',
				enum: [...DOCUMENT_STATES],
				description: `Optional document state. Valid: ${DOCUMENT_STATES.join(', ')}. Defaults to draft.`
			},
			parent_document_id: {
				type: ['string', 'null'],
				format: 'uuid',
				description: 'Optional parent document UUID for tree placement.'
			},
			position: {
				type: 'integer',
				description: 'Optional position among siblings (0-indexed). Omit to place at end.'
			},
			props: {
				type: 'object',
				description: 'Optional JSON props merged onto the document.'
			}
		},
		required: ['project_id', 'title']
	},
	'onto.document.update': {
		type: 'object',
		additionalProperties: false,
		properties: {
			document_id: {
				type: 'string',
				format: 'uuid',
				description: 'Document UUID.'
			},
			title: {
				type: 'string',
				description: 'Optional replacement title.'
			},
			content: {
				type: 'string',
				description:
					'Whole-body markdown for update_strategy replace (rewrites the entire document) or append. To change part of an existing document, use edits or section_edits instead.'
			},
			edits: {
				type: 'array',
				description:
					'Preferred for changing part of a document: exact find-and-replace pairs applied together (all or nothing). Keep each old_text to the smallest span copied exactly from the document that is unique, usually one line; send one edit per changed line rather than a whole block. It must match exactly one place unless replace_all is true. An empty new_text deletes the text (a whole deleted line also loses its blank line). Do not combine with content.',
				items: {
					type: 'object',
					additionalProperties: false,
					properties: {
						old_text: {
							type: 'string',
							description: 'Existing text to change, copied exactly.'
						},
						new_text: {
							type: 'string',
							description: 'Replacement text. Empty string deletes old_text.'
						},
						replace_all: {
							type: 'boolean',
							description:
								'Change every occurrence of old_text instead of exactly one.'
						}
					},
					required: ['old_text', 'new_text']
				}
			},
			section_edits: {
				type: 'array',
				description:
					'Edit whole sections by heading. section is a heading anchor from get_document_outline (or the exact heading text). replace and append act on the section’s own text before its subsections; delete and move take the section with its subsections. Do not combine with content.',
				items: {
					type: 'object',
					additionalProperties: false,
					properties: {
						action: {
							type: 'string',
							enum: ['replace', 'delete', 'append', 'prepend', 'move'],
							description: 'What to do with the section.'
						},
						section: {
							type: 'string',
							description: 'Heading anchor (preferred) or exact heading text.'
						},
						content: {
							type: 'string',
							description:
								'Markdown for replace, append, or prepend (without the heading).'
						},
						after_section: {
							type: 'string',
							description: 'move only: place the section after this section.'
						},
						before_section: {
							type: 'string',
							description: 'move only: place the section before this section.'
						}
					},
					required: ['action', 'section']
				}
			},
			allow_large_deletion: {
				type: 'boolean',
				description:
					'Set true only when the user asked to cut the document down: a whole-body replace that removes more than 30% of a long document is otherwise refused.'
			},
			description: {
				type: ['string', 'null'],
				description: 'Optional replacement description. Use null to clear.'
			},
			type_key: {
				type: 'string',
				description: 'Optional replacement document type key.'
			},
			state_key: {
				type: 'string',
				enum: [...DOCUMENT_STATES],
				description: `Optional state update. Valid: ${DOCUMENT_STATES.join(', ')}.`
			},
			archived: {
				type: 'boolean',
				description:
					'Archive or restore the document. true sets archived_at; false clears archived_at.'
			},
			update_strategy: {
				type: 'string',
				enum: ['replace', 'append'],
				description: 'How to apply content: replace (default) or append.'
			},
			props: {
				type: 'object',
				description: 'Optional JSON props merged onto the document.'
			}
		},
		required: ['document_id']
	},
	'onto.task.update': {
		type: 'object',
		additionalProperties: false,
		properties: {
			task_id: {
				type: 'string',
				format: 'uuid',
				description: 'Task UUID.'
			},
			title: {
				type: 'string',
				description: 'Optional replacement title.'
			},
			description: {
				type: ['string', 'null'],
				description: 'Optional replacement description. Use null to clear.'
			},
			type_key: {
				type: 'string',
				description: 'Optional replacement type key.'
			},
			state_key: {
				type: 'string',
				enum: ['todo', 'in_progress', 'blocked', 'done'],
				description: 'Optional state update: todo, in_progress, blocked, or done.'
			},
			archived: {
				type: 'boolean',
				description:
					"Archive (true) or restore (false) the task. Archiving hides it from lists and search; it is kept, not erased. Its calendar events follow the app's rule, whoever created an event owns it: events the user created that are still to come come off everyone's calendar, past ones stay (just unlinked), and an event someone else created comes off only the user's calendar. The response's calendar_event_outcomes says what happened to each. Restoring puts those events back."
			},
			calendar_events: {
				type: 'object',
				additionalProperties: { type: 'string', enum: ['delete', 'keep'] },
				description:
					"Only with archived: true. Override the default for specific calendar events, keyed by event id: 'delete' (the user's own event: off everyone's calendar; someone else's: off the user's calendar only) or 'keep' (stays on calendars, unlinked from the task). Ask the user before deleting events other people see. calendar_sync 'none' keeps every event."
			},
			priority: {
				type: ['number', 'null'],
				minimum: 1,
				maximum: 5,
				// See the create-task note: 1 is highest. Raising priority means
				// moving the number DOWN.
				description: `Optional. ${ONTO_TASK_PRIORITY_DESCRIPTION} Use null to clear.`
			},
			assignee_actor_ids: {
				type: 'array',
				items: { type: 'string', format: 'uuid' },
				description:
					'Optional full replacement assignee actor UUID list. Use [] to clear; maximum 10.'
			},
			assignee_handles: {
				type: 'array',
				items: { type: 'string' },
				description:
					'Optional project-member handles such as ["@jim"], resolved by name or email local-part.'
			},
			goal_id: {
				type: ['string', 'null'],
				format: 'uuid',
				description: 'Optional goal UUID relationship. Use null to clear.'
			},
			supporting_milestone_id: {
				type: ['string', 'null'],
				format: 'uuid',
				description: 'Optional milestone UUID relationship. Use null to clear.'
			},
			start_at: {
				type: ['string', 'null'],
				description:
					"Optional start date. Use null to clear. Pass a plain calendar date (YYYY-MM-DD) for day-level intent; it is stored as that civil day in the user's timezone. Pass a full ISO datetime only when the user gave a clock time. Never convert a date to a timestamp yourself."
			},
			due_at: {
				type: ['string', 'null'],
				description:
					"Optional due date. Use null to clear. Pass a plain calendar date (YYYY-MM-DD) for day-level intent; it is stored as that civil day in the user's timezone. Pass a full ISO datetime only when the user gave a clock time. Never convert a date to a timestamp yourself."
			},
			calendar_sync: {
				type: 'string',
				enum: ['auto', 'none'],
				description:
					"Optional calendar side-effect switch. 'auto' (default) creates or updates the task's linked calendar event when it is scheduled. 'none' skips every calendar effect. Required whenever the user says no calendar event, not on the calendar, or just the task — a scheduled task otherwise gets a calendar event by default."
			},
			props: {
				type: 'object',
				description:
					'Optional JSON props merged onto the task. Use { "duration_minutes": <number> } for a time estimate ("90 minutes" -> 90, "2 hours" -> 120). For an estimate change, omit description and props.description unless the user also requested a prose edit. The tool updates an existing generated "Allow N minutes." prefix and its mirror from the previous saved estimate, preserving the remaining text and other props.'
			}
		},
		required: ['task_id']
	},
	'onto.edge.link': {
		type: 'object',
		additionalProperties: false,
		properties: {
			project_id: {
				type: 'string',
				format: 'uuid',
				description: 'Optional project UUID; both endpoints must belong to it.'
			},
			src_kind: {
				type: 'string',
				enum: Object.keys(LINK_ENTITY_TABLES),
				description: 'Existing source entity kind.'
			},
			src_id: {
				type: 'string',
				format: 'uuid',
				description: 'Existing source entity UUID. Never use a placeholder.'
			},
			dst_kind: {
				type: 'string',
				enum: Object.keys(LINK_ENTITY_TABLES),
				description: 'Existing destination entity kind.'
			},
			dst_id: {
				type: 'string',
				format: 'uuid',
				description: 'Existing destination entity UUID. Never use a placeholder.'
			},
			rel: {
				type: 'string',
				description: 'Relationship name; the gateway normalizes supported synonyms.'
			},
			props: {
				type: 'object',
				description: 'Optional edge metadata.'
			}
		},
		required: ['src_kind', 'src_id', 'dst_kind', 'dst_id', 'rel']
	},
	'onto.edge.unlink': {
		type: 'object',
		additionalProperties: false,
		properties: {
			edge_id: {
				type: 'string',
				format: 'uuid',
				description: 'Existing edge UUID.'
			}
		},
		required: ['edge_id']
	},
	'onto.asset.update': {
		type: 'object',
		additionalProperties: false,
		properties: {
			asset_id: {
				type: 'string',
				format: 'uuid',
				description: 'Existing project image asset UUID.'
			},
			caption: {
				type: 'string',
				description: 'Display name for the image, e.g. "Company logo". Omit to keep it.'
			},
			alt_text: {
				type: 'string',
				description: 'Accessible description of what the image shows. Omit to keep it.'
			},
			document_id: {
				type: ['string', 'null'],
				format: 'uuid',
				description:
					"File the image under this document of the same project. null moves it back to the project's Images shelf; omit to leave its placement unchanged."
			}
		},
		required: ['asset_id']
	},
	...TABLE_EXTERNAL_WRITE_OP_SCHEMAS
};

const EXTERNAL_ARCHIVABLE_UPDATE_OPS = new Set<BuildosAgentAllowedOp>([
	'onto.project.update',
	'onto.goal.update',
	'onto.plan.update',
	'onto.milestone.update',
	'onto.risk.update'
]);

const EXTERNAL_ARCHIVABLE_READ_OPS = new Set<BuildosAgentAllowedOp>([
	'onto.task.list',
	'onto.task.search',
	'onto.task.get',
	'onto.document.list',
	'onto.document.search',
	'onto.document.get',
	'onto.goal.list',
	'onto.goal.search',
	'onto.goal.get',
	'onto.plan.list',
	'onto.plan.search',
	'onto.plan.get',
	'onto.milestone.list',
	'onto.milestone.search',
	'onto.milestone.get',
	'onto.risk.list',
	'onto.risk.search',
	'onto.risk.get',
	'onto.search'
]);

/** Read ops whose handler pages with offset and returns pagination.next_offset. */
const EXTERNAL_PAGED_READ_OPS = new Set<string>([
	'onto.project.list',
	'onto.project.search',
	'onto.task.list',
	'onto.task.search',
	'onto.document.list',
	'onto.document.search',
	'onto.goal.list',
	'onto.goal.search',
	'onto.plan.list',
	'onto.plan.search',
	'onto.milestone.list',
	'onto.milestone.search',
	'onto.risk.list',
	'onto.risk.search',
	'onto.asset.search',
	'onto.search'
]);

/**
 * Options the handlers already honor but the chat catalog never declared: offset paging on
 * list/search reads and max_chars on a document read. Declared here so external callers see
 * them in tools/list AND the call-time validator (additionalProperties: false) accepts them.
 */
export function withExternalReadParameters(
	op: BuildosAgentAllowedOp,
	schema: ToolJsonObjectSchema
): ToolJsonObjectSchema {
	if (EXTERNAL_PAGED_READ_OPS.has(op)) {
		return {
			...schema,
			properties: {
				...schema.properties,
				offset: {
					type: 'integer',
					minimum: 0,
					description:
						'Rows to skip, for the next page. Pass pagination.next_offset from the previous result.'
				}
			}
		};
	}
	if (op === 'onto.document.get') {
		return {
			...schema,
			properties: {
				...schema.properties,
				max_chars: {
					type: 'integer',
					minimum: 500,
					maximum: 50000,
					description:
						'Most body characters to return (default 20000). Raise it when content_truncated is true.'
				}
			}
		};
	}
	return schema;
}

export function withExternalArchiveUpdateParameter(
	op: BuildosAgentAllowedOp,
	schema: ToolJsonObjectSchema
): ToolJsonObjectSchema {
	if (!EXTERNAL_ARCHIVABLE_UPDATE_OPS.has(op) && !EXTERNAL_ARCHIVABLE_READ_OPS.has(op)) {
		return schema;
	}
	return {
		...schema,
		properties: {
			...schema.properties,
			archived: {
				type: 'boolean',
				description: EXTERNAL_ARCHIVABLE_UPDATE_OPS.has(op)
					? 'Archive (true) or restore (false). Archiving hides it from lists and search; it is kept, not erased, and its links stay. To find archived ones to restore, list or search with archived: true.'
					: 'When true, return archived records only. Omitted or false returns active records only.'
			}
		}
	};
}
