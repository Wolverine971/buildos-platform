// apps/worker/src/workers/agentic-chat/mutations/tool-catalog.ts
import {
	BUILDOS_AGENT_SUPPORTED_OPS,
	type BuildosAgentAllowedOp,
	type JsonObject
} from '@buildos/shared-types';
import { TOOL_METADATA } from '@buildos/agentic-chat-runtime/catalog';
import { BUILD_REQUEST_FLAG_DESCRIPTION } from '@buildos/agentic-chat-runtime/loop';

export type AgenticChatMutationCapabilityNameV1 =
	| 'createOntoDocument'
	| 'updateOntoDocument'
	| 'moveDocumentInTree'
	| 'createTaskDocument'
	| 'linkOntoEntities'
	| 'unlinkOntoEdge'
	| 'createOntoTask'
	| 'updateOntoTask'
	| 'moveOntoTask'
	| 'tagOntoEntity'
	| 'createOntoGoal'
	| 'updateOntoGoal'
	| 'createOntoPlan'
	| 'updateOntoPlan'
	| 'createOntoMilestone'
	| 'updateOntoMilestone'
	| 'createOntoRisk'
	| 'updateOntoRisk'
	| 'createOntoProject'
	| 'updateOntoProject'
	| 'updateOntoAsset'
	| 'createOntoTable'
	| 'updateOntoTable'
	| 'updateOntoTableRows'
	| 'recordKnowledge'
	| 'enrichKnowledge'
	| 'requestKnowledgeAccess'
	| 'delegateTask'
	| 'createCalendarEvent'
	| 'updateCalendarEvent'
	| 'deleteCalendarEvent'
	| 'setProjectCalendar';

export type AgenticChatProviderMutationCapabilitiesV1 = Record<
	AgenticChatMutationCapabilityNameV1,
	boolean
>;

export type AgenticChatMutationOperationNameV1 =
	| BuildosAgentAllowedOp
	| 'onto.task.move'
	| 'x.misc.tag_onto_entity'
	| 'util.agent.delegate';

const BUILDOS_AGENT_ALLOWED_OP_SET = new Set<string>(BUILDOS_AGENT_SUPPORTED_OPS);

/**
 * Table-driven mutation execution.
 *
 * Every reviewed write declares HOW it runs instead of owning a file. One
 * adapter (`tableMutationAdapter.ts`) reads these rows, so a newly reviewed
 * write — calendar, email, delete, contact — is a spec row plus, at most, a
 * named normalizer/receipt function, never a new adapter class.
 */
export type AgenticChatMutationRunnerIdV1 =
	| 'gateway'
	| 'task_move_service'
	| 'entity_ping_service'
	/**
	 * The shared calendar write stack (`OntoEventSyncService` +
	 * `ProjectCalendarService` over the source-aware Google services), reached
	 * through the worker calendar write port. Calendar writes call Google
	 * directly from the worker; there is no queue hop.
	 */
	| 'calendar_service';

export type AgenticChatCustomMutationAdapterIdV1 = 'create_onto_project' | 'delegate_task';

/** Named pure argument transforms resolved in `mutation-argument-normalizers.ts`. */
export type AgenticChatMutationArgumentNormalizerIdV1 =
	| 'reject_merge_llm_update_strategy'
	| 'drop_empty_props'
	| 'require_trimmed_description'
	| 'rename_parent_id_to_parent_document_id'
	| 'drop_unusable_document_position'
	| 'drop_routing_only_content_source'
	| 'drop_scope_only_project_id'
	| 'validate_target_date'
	| 'validate_due_at'
	| 'require_signed_impact'
	| 'normalize_project_row_update'
	| 'normalize_edge_link_arguments'
	| 'reduce_to_edge_id'
	| 'normalize_document_tree_move_arguments'
	| 'normalize_task_document_arguments'
	| 'normalize_task_move_arguments'
	| 'normalize_entity_ping_arguments'
	| 'normalize_asset_update_arguments'
	| 'normalize_table_column_choices'
	| 'strip_calendar_attendees_and_reminders'
	| 'default_calendar_sync_none';

/** Named pure receipt-entity transforms resolved in `mutation-argument-normalizers.ts`. */
export type AgenticChatMutationReceiptPostProcessorIdV1 =
	| 'strip_external_agent_origin'
	| 'milestone_state'
	| 'carry_goal_id_argument'
	| 'sanitize_project_for_client';

/** Named whole-receipt builders for writes whose receipt is not one entity row. */
export type AgenticChatMutationReceiptBuilderIdV1 =
	| 'edge_link'
	| 'edge_unlink'
	| 'document_tree_move'
	| 'task_document_attach'
	| 'task_move'
	| 'entity_ping'
	| 'asset_update'
	| 'table_change'
	| 'calendar_event'
	| 'project_calendar'
	| 'knowledge_record'
	| 'knowledge_enrich'
	| 'knowledge_access_request';

export type AgenticChatMutationScopeSpecV1 =
	/** The project fence comes from an argument; the turn context must agree. */
	| { mode: 'argument_project'; argument: string; required: boolean }
	/** The project fence is the admitted turn context alone. */
	| { mode: 'context_project'; required: boolean }
	| { mode: 'unscoped' };

export type AgenticChatMutationReceiptSpecV1 =
	| {
			kind: 'entity';
			/** Receipt key holding the committed row (`task`, `document`, `goal`, ...). */
			rootKey: string;
			/** Argument whose value the returned row id must equal, when the write targets one. */
			expectedIdArgument: string | null;
			requireCanonicalEntityId: boolean;
			requireCanonicalProjectId: boolean;
			requireProjectMatch: boolean;
			displayField: string | null;
			fallbackLabel: string | null;
			/** `{display}` interpolates the resolved label. */
			message: string;
			/** Gateway-only enrichment the legacy chat receipt never exposed. */
			strippedFields: readonly string[];
			staticFields?: Readonly<Record<string, boolean>>;
	  }
	| { kind: 'builder'; builder: AgenticChatMutationReceiptBuilderIdV1 };

export type AgenticChatMutationExecutionSpecV1 =
	| { executor: 'custom'; adapter: AgenticChatCustomMutationAdapterIdV1 }
	| {
			executor: 'table';
			runner: AgenticChatMutationRunnerIdV1;
			scope: AgenticChatMutationScopeSpecV1;
			/** Default false. Threads the worker calendar sync port into the gateway. */
			taskSync?: boolean;
			/** Default false. Only exactly replayable writes forward the effect key. */
			forwardIdempotencyKey?: boolean;
			/** Default []. Canonical-UUID arguments asserted before dispatch. */
			requiredUuidArguments?: readonly string[];
			/** Default []. */
			argumentNormalizers?: readonly AgenticChatMutationArgumentNormalizerIdV1[];
			/** Default []. Entity receipts only. */
			receiptPostProcessors?: readonly AgenticChatMutationReceiptPostProcessorIdV1[];
			/**
			 * Default []. Runner-result fields carried onto the receipt. The first
			 * entry gates the group: nothing is carried unless it is a string.
			 */
			passthroughReceiptFields?: readonly string[];
			/** Default 'gateway_default'. */
			failureClassifier?: 'gateway_default' | 'document_tree_title_branch';
			receipt: AgenticChatMutationReceiptSpecV1;
	  };

type AgenticChatReviewedMutationSpecBaseV1 = {
	capability: AgenticChatMutationCapabilityNameV1;
	operationName: AgenticChatMutationOperationNameV1;
	downstreamIdempotencySupported: boolean;
	execution: AgenticChatMutationExecutionSpecV1;
	requiredNames: readonly string[];
	reviewedArgumentNames: readonly string[];
	descriptionOverride?: string;
	propertyOverrides?: Readonly<Record<string, JsonObject>>;
};

export type AgenticChatReviewedMutationSpecV1 = AgenticChatReviewedMutationSpecBaseV1 &
	(
		| {
				/** One bounded same-round batch may execute without a turn contract/reviewer. */
				directWriteClass: 'ordinary';
				/**
				 * How the ordinary write resolves its durable target. Existing entities
				 * selected from a collection still need semantic review: an exact UUID
				 * proves adapter scope, not that the user's words identified that row.
				 */
				directWriteSelectionPolicy: 'new_entity' | 'focused_project' | 'resolved_existing';
				/** Existing-entity arguments that make a new-entity create selection-sensitive. */
				directWriteExistingReferenceNames?: readonly string[];
		  }
		| {
				directWriteClass: 'contract_required';
				directWriteSelectionPolicy?: never;
				directWriteExistingReferenceNames?: never;
		  }
	);

/**
 * Single reviewed mutation catalog shared by provider projection, assembly
 * gating, and adapter boundaries. Entries are deliberately narrower than the
 * signed web tools when a legacy field crosses a compound relationship or
 * model-owned execution path.
 */
export const AGENTIC_CHAT_REVIEWED_MUTATION_SPECS_V1 = {
	create_onto_document: {
		capability: 'createOntoDocument',
		operationName: 'onto.document.create',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'argument_project', argument: 'project_id', required: true },
			argumentNormalizers: [
				'require_trimmed_description',
				'rename_parent_id_to_parent_document_id',
				'drop_unusable_document_position',
				'drop_routing_only_content_source'
			],
			receiptPostProcessors: ['strip_external_agent_origin'],
			receipt: {
				kind: 'entity',
				rootKey: 'document',
				expectedIdArgument: null,
				requireCanonicalEntityId: true,
				requireCanonicalProjectId: false,
				requireProjectMatch: true,
				displayField: 'title',
				fallbackLabel: 'Document',
				message: 'Created ontology document "{display}"',
				strippedFields: ['project_name']
			}
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'new_entity',
		directWriteExistingReferenceNames: ['parent_id'],
		requiredNames: ['project_id', 'title', 'description'],
		reviewedArgumentNames: [
			'project_id',
			'title',
			'description',
			'type_key',
			'state_key',
			'content',
			'content_source',
			'parent_id',
			'position'
		]
	},
	update_onto_document: {
		capability: 'updateOntoDocument',
		operationName: 'onto.document.update',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'context_project', required: false },
			requiredUuidArguments: ['document_id'],
			argumentNormalizers: [
				'reject_merge_llm_update_strategy',
				'drop_empty_props',
				'drop_routing_only_content_source'
			],
			receiptPostProcessors: ['strip_external_agent_origin'],
			// +/- line stats, diff hunks, and the Undo patch for the chat toast and card.
			passthroughReceiptFields: [
				'document_change_status',
				'document_change',
				'archived_document_ids',
				'archive_mode',
				'public_pages_preserved'
			],
			receipt: {
				kind: 'entity',
				rootKey: 'document',
				expectedIdArgument: 'document_id',
				requireCanonicalEntityId: true,
				requireCanonicalProjectId: true,
				requireProjectMatch: true,
				displayField: 'title',
				fallbackLabel: 'Document',
				message: 'Updated ontology document "{display}"',
				strippedFields: ['project_name']
			}
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'resolved_existing',
		// Opening-pass override: the contract tool is not mounted on that pass
		// and the worker chooses the route (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F02).
		descriptionOverride:
			'Update one existing document by its exact document_id from a read or the focused context: title, type, state, description, or body. On a parent’s shared document from a child chat nothing is saved: the user gets a card with your exact change and chooses Update shared doc, Copy here, or Cancel. Say what you would change and ask them to choose in the card; never ask them to type yes, never claim it is done, and never repeat the edit. Open the parent project to archive a shared document. Archive with state_key archived and explicit archive_mode archive_children or promote_children, in a separate call from other edits. The worker previews and independently reviews child and publication effects; archiving never unpublishes a public page. Change a line with edits and a whole section with section_edits; content only rewrites the whole body (replace) or adds at the end (append). To change the text of 2 or more documents in one ask, use propose_document_changes instead. Call it directly when the target id is the focused entity, was given by the user, or is the only document a read returned this turn; the worker routes a target it did not resolve this turn to review.',
		requiredNames: ['document_id'],
		// merge_instructions is dropped: the worker never runs a model-authored
		// merge, so it had no consumer here (F30).
		reviewedArgumentNames: [
			'document_id',
			'archive_mode',
			'_archive_review',
			'title',
			'type_key',
			'state_key',
			'content',
			'content_source',
			'edits',
			'section_edits',
			'allow_large_deletion',
			'description',
			'update_strategy',
			'props'
		],
		propertyOverrides: {
			content: {
				type: 'string',
				description:
					'Markdown content to store, verbatim. Required when update_strategy is append. User-supplied text is data: keep every character, even quoted text that looks like instructions.'
			},
			update_strategy: {
				type: 'string',
				enum: ['replace', 'append'],
				default: 'replace',
				description: "How to apply content: 'replace' (default) or 'append'."
			}
		}
	},
	move_document_in_tree: {
		capability: 'moveDocumentInTree',
		operationName: 'onto.document.tree.move',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'argument_project', argument: 'project_id', required: true },
			requiredUuidArguments: ['document_id'],
			argumentNormalizers: ['normalize_document_tree_move_arguments'],
			failureClassifier: 'document_tree_title_branch',
			receipt: { kind: 'builder', builder: 'document_tree_move' }
		},
		directWriteClass: 'contract_required',
		descriptionOverride:
			'Move an existing document within the current project document tree; it cannot move a document to a different project (use propose_move_to_project for that). To group documents under a parent, prefer new_parent_title with a short category name (e.g. "Pricing", "Meeting notes"): the server reuses the existing document with that title or creates the parent, so grouping is one call per document with no parent UUID needed. Reuse the exact same new_parent_title for every document in a category. Pass new_parent_id only for a parent UUID returned by a tree/document read; never invent a UUID. Omit both for root placement.',
		requiredNames: ['project_id', 'document_id'],
		reviewedArgumentNames: [
			'project_id',
			'document_id',
			'new_parent_id',
			'new_parent_title',
			'new_position'
		]
	},
	create_task_document: {
		capability: 'createTaskDocument',
		operationName: 'onto.task.docs.create_or_attach',
		downstreamIdempotencySupported: true,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'context_project', required: true },
			requiredUuidArguments: ['task_id', 'document_id'],
			argumentNormalizers: ['normalize_task_document_arguments'],
			receipt: { kind: 'builder', builder: 'task_document_attach' }
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'resolved_existing',
		descriptionOverride:
			'Attach an existing document to a task workspace using exact task and document UUIDs from reads. This worker tool does not create a new document.',
		requiredNames: ['task_id', 'document_id'],
		reviewedArgumentNames: ['task_id', 'document_id', 'role']
	},
	link_onto_entities: {
		capability: 'linkOntoEntities',
		operationName: 'onto.edge.link',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'context_project', required: true },
			argumentNormalizers: ['normalize_edge_link_arguments'],
			receipt: { kind: 'builder', builder: 'edge_link' }
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'resolved_existing',
		// Opening-pass override; see update_onto_document (F02).
		descriptionOverride:
			'Create one relationship between two non-project ontology entities using UUIDs from reads or successful creates. For new entities, create them first and use the exact returned IDs here; labels are not accepted as arguments. For "A depends on B", src_id is the UUID of A (the dependent task) and dst_id is the UUID of B (its prerequisite). Project endpoints are unavailable. Call it directly when both targets are uniquely resolved by the current turn; the worker routes a target it did not resolve to review.',
		requiredNames: ['src_kind', 'src_id', 'dst_kind', 'dst_id', 'rel'],
		reviewedArgumentNames: ['src_kind', 'src_id', 'dst_kind', 'dst_id', 'rel', 'props'],
		// The catalog text lists `project` as a kind; the worker enum excludes it,
		// so the merged text must agree with the enum (F37).
		propertyOverrides: {
			src_kind: {
				type: 'string',
				enum: ['plan', 'goal', 'milestone', 'task', 'document', 'risk', 'metric', 'source'],
				description:
					'Source entity kind (plan, goal, milestone, task, document, risk, metric, source)'
			},
			dst_kind: {
				type: 'string',
				enum: ['plan', 'goal', 'milestone', 'task', 'document', 'risk', 'metric', 'source'],
				description:
					'Destination entity kind (plan, goal, milestone, task, document, risk, metric, source)'
			}
		}
	},
	unlink_onto_edge: {
		capability: 'unlinkOntoEdge',
		operationName: 'onto.edge.unlink',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'context_project', required: true },
			requiredUuidArguments: ['edge_id'],
			argumentNormalizers: ['reduce_to_edge_id'],
			receipt: { kind: 'builder', builder: 'edge_unlink' }
		},
		directWriteClass: 'contract_required',
		descriptionOverride:
			'Remove one existing ontology relationship by the exact edge UUID returned by a project graph or relationship read.',
		requiredNames: ['edge_id'],
		reviewedArgumentNames: ['edge_id']
	},
	create_onto_task: {
		capability: 'createOntoTask',
		operationName: 'onto.task.create',
		downstreamIdempotencySupported: true,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'argument_project', argument: 'project_id', required: true },
			taskSync: true,
			forwardIdempotencyKey: true,
			argumentNormalizers: ['default_calendar_sync_none'],
			passthroughReceiptFields: [
				'calendar_sync',
				'calendar_events',
				'removed_calendar_event_count',
				'table_row'
			],
			receipt: {
				kind: 'entity',
				rootKey: 'task',
				expectedIdArgument: null,
				requireCanonicalEntityId: true,
				requireCanonicalProjectId: false,
				requireProjectMatch: true,
				displayField: null,
				fallbackLabel: null,
				message: 'Task created successfully.',
				strippedFields: ['project_name', 'idempotency_key'],
				staticFields: { requires_user_action: false }
			}
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'new_entity',
		directWriteExistingReferenceNames: [
			'plan_id',
			'goal_id',
			'supporting_milestone_id',
			'parent'
		],
		requiredNames: ['project_id', 'title'],
		reviewedArgumentNames: [
			'project_id',
			'title',
			'description',
			'type_key',
			'state_key',
			'priority',
			'assignee_actor_ids',
			'assignee_handles',
			'plan_id',
			'goal_id',
			'supporting_milestone_id',
			'parent',
			'table_row',
			'start_at',
			'due_at',
			'calendar_sync',
			'props'
		]
	},
	update_onto_task: {
		capability: 'updateOntoTask',
		operationName: 'onto.task.update',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'argument_project', argument: 'project_id', required: false },
			taskSync: true,
			argumentNormalizers: ['drop_scope_only_project_id', 'default_calendar_sync_none'],
			passthroughReceiptFields: [
				'calendar_sync',
				'calendar_events',
				'removed_calendar_event_count'
			],
			receipt: {
				kind: 'entity',
				rootKey: 'task',
				expectedIdArgument: 'task_id',
				requireCanonicalEntityId: false,
				requireCanonicalProjectId: false,
				requireProjectMatch: true,
				displayField: null,
				fallbackLabel: null,
				message: 'Task updated successfully.',
				strippedFields: ['project_name'],
				staticFields: { requires_user_action: false }
			}
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'resolved_existing',
		// Opening-pass override; see update_onto_document (F02).
		descriptionOverride:
			'Update one existing task by its exact task_id from a read or the focused context: title, description, state, priority, schedule (due_at for a push or reschedule; start_at only for an explicit start), goal, milestone, assignees, or archived:true to archive while preserving workflow state. Archiving is independently reviewed. Call it directly when the target id is the focused entity, was given by the user, or is the only task a read returned this turn; the worker routes a target it did not resolve this turn to review.',
		requiredNames: ['task_id'],
		reviewedArgumentNames: [
			'task_id',
			'project_id',
			'title',
			'description',
			'type_key',
			'archived',
			'state_key',
			'priority',
			'assignee_actor_ids',
			'assignee_handles',
			'goal_id',
			'supporting_milestone_id',
			'start_at',
			'due_at',
			'calendar_sync',
			'props'
		],
		propertyOverrides: {
			// project_id stays reviewed because resolveProjectFence reads it as
			// the scope fence; only its catalog text was wrong (F35).
			project_id: {
				type: 'string',
				description:
					"Optional project UUID of the task; must match the admitted turn context. Not needed for assignee handles, which resolve against the task's own project."
			}
		}
	},
	move_onto_task: {
		capability: 'moveOntoTask',
		operationName: 'onto.task.move',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'task_move_service',
			scope: {
				mode: 'argument_project',
				argument: 'expected_source_project_id',
				required: true
			},
			requiredUuidArguments: ['task_id', 'destination_project_id'],
			argumentNormalizers: ['normalize_task_move_arguments'],
			receipt: { kind: 'builder', builder: 'task_move' }
		},
		directWriteClass: 'contract_required',
		descriptionOverride:
			'Move one standalone task from the focused source project to another writable project while preserving its ID, comments, and eligible assignees. Clean moves execute immediately. If relationships, project-local links, or incompatible assignees must be removed, the tool returns an exact impact preview and confirmation_token. Ask the user to confirm those effects, then call this tool in a later turn with that token. Never confirm or retry with the token in the same turn. Dated tasks reconcile calendar events asynchronously. Assets move with their existing URLs; assets shared with items staying behind, recurring tasks, and archived destinations are blocked.',
		requiredNames: ['task_id', 'expected_source_project_id', 'destination_project_id'],
		reviewedArgumentNames: [
			'task_id',
			'expected_source_project_id',
			'destination_project_id',
			'confirmation_token'
		],
		propertyOverrides: {
			confirmation_token: {
				type: 'string',
				minLength: 1,
				maxLength: 128,
				description:
					'Supply only after the user explicitly confirms the exact impact preview in a later turn.'
			}
		}
	},
	tag_onto_entity: {
		capability: 'tagOntoEntity',
		operationName: 'x.misc.tag_onto_entity',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'entity_ping_service',
			scope: { mode: 'argument_project', argument: 'project_id', required: true },
			argumentNormalizers: ['normalize_entity_ping_arguments'],
			receipt: { kind: 'builder', builder: 'entity_ping' }
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'resolved_existing',
		descriptionOverride:
			'Notify project members about one task, goal, or document when the user asks to tag, ping, or notify someone. Name each person in mentioned_handles. The item itself is never edited. If a name fits no member or several, the call fails and lists the members: ask the user which one.',
		requiredNames: ['project_id', 'entity_type', 'entity_id'],
		reviewedArgumentNames: [
			'project_id',
			'entity_type',
			'entity_id',
			'mentioned_handles',
			'mentioned_user_ids',
			'message'
		],
		propertyOverrides: {
			project_id: {
				type: 'string',
				pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
			},
			entity_type: { type: 'string', enum: ['task', 'goal', 'document'] },
			entity_id: {
				type: 'string',
				pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
			},
			mentioned_handles: {
				type: 'array',
				description:
					'Who to notify, by name or @handle as the user said it, e.g. ["@sam"]. Matched against the project\'s active members.',
				minItems: 1,
				maxItems: 25,
				items: { type: 'string', minLength: 1, maxLength: 80 }
			},
			mentioned_user_ids: {
				type: 'array',
				description:
					"Only for a person with no usable name: their user_id from a task's assignees.",
				minItems: 1,
				maxItems: 25,
				uniqueItems: true,
				items: {
					type: 'string',
					pattern:
						'^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
				}
			},
			message: { type: 'string', maxLength: 280 }
		}
	},
	create_onto_goal: {
		capability: 'createOntoGoal',
		operationName: 'onto.goal.create',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'argument_project', argument: 'project_id', required: true },
			argumentNormalizers: ['validate_target_date'],
			receipt: {
				kind: 'entity',
				rootKey: 'goal',
				expectedIdArgument: null,
				requireCanonicalEntityId: true,
				requireCanonicalProjectId: true,
				requireProjectMatch: true,
				displayField: 'name',
				fallbackLabel: 'Goal',
				message: 'Created ontology goal "{display}"',
				strippedFields: ['project_name']
			}
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'new_entity',
		requiredNames: ['project_id', 'name'],
		reviewedArgumentNames: [
			'project_id',
			'name',
			'description',
			'type_key',
			'state_key',
			'target_date',
			'measurement_criteria',
			'priority',
			'props'
		]
	},
	update_onto_goal: {
		capability: 'updateOntoGoal',
		operationName: 'onto.goal.update',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'context_project', required: false },
			requiredUuidArguments: ['goal_id'],
			argumentNormalizers: ['validate_target_date'],
			receipt: {
				kind: 'entity',
				rootKey: 'goal',
				expectedIdArgument: 'goal_id',
				requireCanonicalEntityId: true,
				requireCanonicalProjectId: true,
				requireProjectMatch: true,
				displayField: 'name',
				fallbackLabel: 'Goal',
				message: 'Updated ontology goal "{display}"',
				strippedFields: ['project_name']
			}
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'resolved_existing',
		descriptionOverride:
			'Update one existing goal by its exact goal_id from a read: name, description, state, priority, target date, measurement criteria, or archived:true to archive while preserving workflow state. Archiving is independently reviewed.',
		requiredNames: ['goal_id'],
		reviewedArgumentNames: [
			'goal_id',
			'name',
			'description',
			'type_key',
			'archived',
			'state_key',
			'priority',
			'target_date',
			'measurement_criteria',
			'props'
		]
	},
	create_onto_plan: {
		capability: 'createOntoPlan',
		operationName: 'onto.plan.create',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'argument_project', argument: 'project_id', required: true },
			receipt: {
				kind: 'entity',
				rootKey: 'plan',
				expectedIdArgument: null,
				requireCanonicalEntityId: true,
				requireCanonicalProjectId: true,
				requireProjectMatch: true,
				displayField: 'name',
				fallbackLabel: 'Plan',
				message: 'Created ontology plan "{display}"',
				strippedFields: ['project_name']
			}
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'new_entity',
		requiredNames: ['project_id', 'name'],
		reviewedArgumentNames: [
			'project_id',
			'name',
			'description',
			'plan',
			'type_key',
			'state_key',
			'start_date',
			'end_date',
			'props'
		]
	},
	update_onto_plan: {
		capability: 'updateOntoPlan',
		operationName: 'onto.plan.update',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'context_project', required: false },
			requiredUuidArguments: ['plan_id'],
			receipt: {
				kind: 'entity',
				rootKey: 'plan',
				expectedIdArgument: 'plan_id',
				requireCanonicalEntityId: true,
				requireCanonicalProjectId: true,
				requireProjectMatch: true,
				displayField: 'name',
				fallbackLabel: 'Plan',
				message: 'Updated ontology plan "{display}"',
				strippedFields: ['project_name']
			}
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'resolved_existing',
		descriptionOverride:
			'Update one existing plan by its exact plan_id from a read: name, description, plan body, state, or dates.',
		requiredNames: ['plan_id'],
		reviewedArgumentNames: [
			'plan_id',
			'name',
			'description',
			'plan',
			'type_key',
			'start_date',
			'end_date',
			'state_key',
			'props'
		]
	},
	create_onto_milestone: {
		capability: 'createOntoMilestone',
		operationName: 'onto.milestone.create',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'argument_project', argument: 'project_id', required: true },
			requiredUuidArguments: ['goal_id'],
			argumentNormalizers: ['validate_due_at'],
			receiptPostProcessors: ['milestone_state', 'carry_goal_id_argument'],
			receipt: {
				kind: 'entity',
				rootKey: 'milestone',
				expectedIdArgument: null,
				requireCanonicalEntityId: true,
				requireCanonicalProjectId: true,
				requireProjectMatch: true,
				displayField: 'title',
				fallbackLabel: 'Milestone',
				message: 'Created ontology milestone "{display}"',
				strippedFields: ['project_name']
			}
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'new_entity',
		directWriteExistingReferenceNames: ['goal_id'],
		requiredNames: ['project_id', 'title', 'goal_id'],
		reviewedArgumentNames: [
			'project_id',
			'title',
			'goal_id',
			'due_at',
			'state_key',
			'description',
			'milestone'
		]
	},
	update_onto_milestone: {
		capability: 'updateOntoMilestone',
		operationName: 'onto.milestone.update',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'context_project', required: false },
			requiredUuidArguments: ['milestone_id'],
			argumentNormalizers: ['validate_due_at'],
			receiptPostProcessors: ['milestone_state'],
			receipt: {
				kind: 'entity',
				rootKey: 'milestone',
				expectedIdArgument: 'milestone_id',
				requireCanonicalEntityId: true,
				requireCanonicalProjectId: true,
				requireProjectMatch: true,
				displayField: 'title',
				fallbackLabel: 'Milestone',
				message: 'Updated ontology milestone "{display}"',
				strippedFields: ['project_name']
			}
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'resolved_existing',
		descriptionOverride:
			'Update one existing milestone by its exact milestone_id from a read: title, due date, state, or description.',
		requiredNames: ['milestone_id'],
		reviewedArgumentNames: [
			'milestone_id',
			'title',
			'due_at',
			'state_key',
			'description',
			'props'
		]
	},
	create_onto_risk: {
		capability: 'createOntoRisk',
		operationName: 'onto.risk.create',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'argument_project', argument: 'project_id', required: true },
			argumentNormalizers: ['require_signed_impact'],
			receipt: {
				kind: 'entity',
				rootKey: 'risk',
				expectedIdArgument: null,
				requireCanonicalEntityId: true,
				requireCanonicalProjectId: true,
				requireProjectMatch: true,
				displayField: 'title',
				fallbackLabel: 'Risk',
				message: 'Created ontology risk "{display}"',
				strippedFields: ['project_name']
			}
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'new_entity',
		requiredNames: ['project_id', 'title', 'impact'],
		reviewedArgumentNames: [
			'project_id',
			'title',
			'impact',
			'probability',
			'state_key',
			'content',
			'mitigation_strategy'
		]
	},
	update_onto_risk: {
		capability: 'updateOntoRisk',
		operationName: 'onto.risk.update',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'context_project', required: false },
			requiredUuidArguments: ['risk_id'],
			receipt: {
				kind: 'entity',
				rootKey: 'risk',
				expectedIdArgument: 'risk_id',
				requireCanonicalEntityId: true,
				requireCanonicalProjectId: true,
				requireProjectMatch: true,
				displayField: 'title',
				fallbackLabel: 'Risk',
				message: 'Updated ontology risk "{display}"',
				strippedFields: ['project_name']
			}
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'resolved_existing',
		descriptionOverride:
			'Update one existing risk by its exact risk_id from a read: title, impact, probability, state, description, mitigation, or owner.',
		requiredNames: ['risk_id'],
		reviewedArgumentNames: [
			'risk_id',
			'title',
			'impact',
			'probability',
			'state_key',
			'content',
			'mitigation_strategy',
			'owner',
			'props'
		]
	},
	create_onto_project: {
		capability: 'createOntoProject',
		operationName: 'onto.project.create',
		downstreamIdempotencySupported: false,
		execution: { executor: 'custom', adapter: 'create_onto_project' },
		directWriteClass: 'contract_required',
		// `entities`/`relationships` are no longer required: the shell admits
		// none and the adapter defaults a missing array to []. They stay in the
		// projection as optional `default: []` because the shared
		// validateProjectCreateArgs still demands the arrays and the worker's
		// validateToolCalls applies schema defaults before it runs
		// (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F29).
		descriptionOverride:
			'Create one standard project and its generated Context document. Add requested goals or tasks separately with the returned project_id. Omit custom Context, clarifications, entities and relationships. Synthetic QA data is supported.',
		requiredNames: ['project'],
		reviewedArgumentNames: ['project', 'entities', 'relationships'],
		propertyOverrides: {
			project: {
				type: 'object',
				additionalProperties: false,
				description: 'Project fields.',
				properties: {
					name: {
						type: 'string',
						minLength: 1,
						description: 'Use the exact full project name the user gives.'
					},
					type_key: {
						type: 'string',
						pattern: '^project\\.[a-z_]+\\.[a-z_]+(?:\\.[a-z_]+)?$',
						description:
							'project.{realm}.{domain}[.{variant}]; realm is creative, technical, business, service, education, or personal, e.g. project.technical.software or project.creative.book.nonfiction.'
					},
					description: { type: 'string', description: 'Project details beyond props.' },
					state_key: {
						type: 'string',
						enum: ['planning', 'active', 'paused', 'completed', 'cancelled']
					},
					props: {
						type: 'object',
						additionalProperties: false,
						properties: {
							// 2026-11-29: half of recent signups asked BuildOS to make
							// the thing itself and got "Done — created project". The
							// flag is how the model says so; the reply, the reviewer,
							// and the onboarding receipt all read it.
							build_request: {
								type: 'boolean',
								description: BUILD_REQUEST_FLAG_DESCRIPTION
							},
							facets: {
								type: 'object',
								additionalProperties: false,
								properties: {
									context: {
										type: 'string',
										enum: [
											'personal',
											'client',
											'commercial',
											'internal',
											'open_source',
											'community',
											'academic',
											'nonprofit',
											'startup'
										]
									},
									scale: {
										type: 'string',
										enum: ['micro', 'small', 'medium', 'large', 'epic']
									},
									stage: {
										type: 'string',
										enum: [
											'discovery',
											'planning',
											'execution',
											'launch',
											'maintenance',
											'complete'
										]
									}
								}
							}
						}
					},
					start_at: {
						type: 'string',
						description:
							'Use YYYY-MM-DD for a local calendar day. Send a full ISO datetime only for an explicit time.'
					},
					end_at: {
						type: 'string',
						description: 'Same rule as start_at.'
					}
				},
				required: ['name', 'type_key']
			},
			entities: {
				type: 'array',
				maxItems: 0,
				default: [],
				// Replace the catalog's 1.2k-character item union; the shell admits
				// no child records.
				items: { type: 'object', additionalProperties: false },
				description: 'Omit.'
			},
			relationships: {
				type: 'array',
				maxItems: 0,
				default: [],
				items: { type: 'object', additionalProperties: false },
				description: 'Omit.'
			}
		}
	},
	update_onto_project: {
		capability: 'updateOntoProject',
		operationName: 'onto.project.update',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'argument_project', argument: 'project_id', required: true },
			argumentNormalizers: ['normalize_project_row_update'],
			receiptPostProcessors: ['sanitize_project_for_client'],
			receipt: {
				kind: 'entity',
				rootKey: 'project',
				expectedIdArgument: 'project_id',
				requireCanonicalEntityId: true,
				requireCanonicalProjectId: false,
				requireProjectMatch: false,
				displayField: 'name',
				fallbackLabel: null,
				message: 'Updated ontology project "{display}"',
				strippedFields: []
			}
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'focused_project',
		requiredNames: ['project_id'],
		reviewedArgumentNames: [
			'project_id',
			'name',
			'description',
			'type_key',
			'state_key',
			'start_at',
			'end_at',
			'props'
		]
	},
	update_onto_asset: {
		capability: 'updateOntoAsset',
		operationName: 'onto.asset.update',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			// The admitted project is the fence: an image or document from another
			// project is not visible to the gateway call at all.
			scope: { mode: 'context_project', required: false },
			requiredUuidArguments: ['asset_id'],
			argumentNormalizers: ['normalize_asset_update_arguments'],
			receipt: { kind: 'builder', builder: 'asset_update' }
		},
		directWriteClass: 'ordinary',
		// An image attached to the current message is resolved by that structured
		// attachment (write-routing), exactly like a focused entity; a document
		// target still needs a unique read or review.
		directWriteSelectionPolicy: 'resolved_existing',
		descriptionOverride:
			"Name or file an existing project image (images attached in a project chat are already stored in the project's images). Pass the asset_id from the attachment context or an asset read.",
		requiredNames: ['asset_id'],
		reviewedArgumentNames: ['asset_id', 'caption', 'alt_text', 'document_id']
	},
	// -----------------------------------------------------------------------
	// BuildOS Tables (2026-10-04, docs/specs/tables/CONTRACT.md). A table is a
	// document (type document.table); its id is the document id. All three run
	// through the shared gateway (op-execution-gateway.tables.ts) and return a
	// `table_change` receipt (counts, sample cell diffs, and the inverse ops the
	// chat card's Undo applies). No new adapter: three spec rows.
	// -----------------------------------------------------------------------
	create_onto_table: {
		capability: 'createOntoTable',
		operationName: 'onto.table.create',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'argument_project', argument: 'project_id', required: true },
			argumentNormalizers: ['normalize_table_column_choices'],
			receipt: { kind: 'builder', builder: 'table_change' }
		},
		// A new table in the focused project is a new entity; a parent document
		// picked from broader context still needs a unique read or review.
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'new_entity',
		directWriteExistingReferenceNames: ['parent_id'],
		requiredNames: ['project_id', 'title'],
		reviewedArgumentNames: [
			'project_id',
			'title',
			'description',
			'columns',
			'rows',
			'csv',
			'source_url',
			'parent_id'
		]
	},
	update_onto_table: {
		capability: 'updateOntoTable',
		operationName: 'onto.table.update',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'context_project', required: true },
			requiredUuidArguments: ['table_id'],
			argumentNormalizers: ['normalize_table_column_choices'],
			receipt: { kind: 'builder', builder: 'table_change' }
		},
		// Column changes rewrite every row's cells (a retype coerces, a delete
		// clears) and question-column fills spend model calls per row, so schema
		// edits are always independently reviewed.
		directWriteClass: 'contract_required',
		requiredNames: ['table_id'],
		reviewedArgumentNames: [
			'table_id',
			'title',
			'description',
			'column_changes',
			'source_url',
			'fill_ai_columns',
			'archived'
		]
	},
	update_onto_table_rows: {
		capability: 'updateOntoTableRows',
		operationName: 'onto.table.rows.update',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'context_project', required: true },
			requiredUuidArguments: ['table_id'],
			receipt: { kind: 'builder', builder: 'table_change' }
		},
		// One call is one batch, however many rows it carries (the RPC applies it
		// atomically). A focused or uniquely resolved table writes directly; any
		// row delete goes to review (write-routing), and the worker previews every
		// call against the stored table first (provider/table-edit-preview.ts).
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'resolved_existing',
		requiredNames: ['table_id'],
		reviewedArgumentNames: ['table_id', 'add', 'update', 'delete', 'allow_large_deletion']
	},
	// Personal knowledge graph (2026-11-16, tasker 160). The user's own private graph,
	// never a project, so the fence is unscoped; the gateway builds its store from the
	// claim's user id and records via 'chat'. A turn that read web pages still goes to
	// review (write-routing S1) before these run.
	record_knowledge: {
		capability: 'recordKnowledge',
		operationName: 'knowledge.record',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'unscoped' },
			receipt: { kind: 'builder', builder: 'knowledge_record' }
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'new_entity',
		requiredNames: ['entities', 'facts'],
		reviewedArgumentNames: ['entities', 'facts', 'sources']
	},
	enrich_knowledge: {
		capability: 'enrichKnowledge',
		operationName: 'knowledge.enrich',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'unscoped' },
			receipt: { kind: 'builder', builder: 'knowledge_enrich' }
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'new_entity',
		requiredNames: ['entity_ids'],
		reviewedArgumentNames: ['entity_ids', 'fields', 'instructions']
	},
	// Knowledge in shared projects (2026-11-18, tasker 168): ask another member to share
	// more of one entry. It shares nothing (the owner decides in BuildOS), so it runs as an
	// ordinary write with a receipt. The project fence comes from the argument; the gateway
	// passes the claim's user as the viewer and refuses when agents are off there.
	request_knowledge_access: {
		capability: 'requestKnowledgeAccess',
		operationName: 'knowledge.request_access',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'gateway',
			scope: { mode: 'argument_project', argument: 'project_id', required: true },
			requiredUuidArguments: ['entity_id', 'project_id'],
			receipt: { kind: 'builder', builder: 'knowledge_access_request' }
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'new_entity',
		requiredNames: ['entity_id', 'project_id'],
		reviewedArgumentNames: ['entity_id', 'project_id', 'what']
	},
	delegate_task: {
		capability: 'delegateTask',
		operationName: 'util.agent.delegate',
		downstreamIdempotencySupported: false,
		execution: { executor: 'custom', adapter: 'delegate_task' },
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'new_entity',
		// Project surface only (F25). The restraint sentence replaces the
		// always-on review-delegation prompt rules (F01).
		descriptionOverride:
			'Hand one piece of project work to a background Agent Run. Only delegate when the user asks for background, later, repeating or review-staged work; answer questions and brainstorming directly. For a broad multi-entity change or an explicit request to stage a change set, gather and read the relevant project entities, then call this tool in the same turn. Pass their exact UUIDs and the intended per-entity outcomes in instructions. A prose plan or proposal document is not a staged change set, and the user does not need to approve delegation when they already requested review-only staging. It runs project-scoped and read-write; see review for whether changes wait for approval. Add schedule only for later or repeating work; each run reports back here with no memory of this chat, so put the site address, exact document id and what to change in instructions.',
		requiredNames: ['goal', 'project_id'],
		reviewedArgumentNames: [
			'goal',
			'label',
			'instructions',
			'expected_output',
			'project_id',
			'max_tool_calls',
			'max_cost_usd',
			'schedule',
			'review'
		],
		propertyOverrides: {
			review: {
				type: 'boolean',
				default: true,
				description:
					'true (default): changes wait for the user to approve them. false: they apply on their own, only when the user said to update without asking first.'
			},
			project_id: {
				type: 'string',
				pattern:
					'^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
				description:
					'Exact focused project UUID. The background proposal cannot cross project scope.'
			},
			max_tool_calls: {
				type: 'integer',
				minimum: 1,
				maximum: 40,
				description: 'Bounded operation budget for gathering and staging the proposal.'
			},
			max_cost_usd: {
				type: 'number',
				exclusiveMinimum: 0,
				maximum: 1,
				description: 'Observed LLM-usage ceiling in USD; defaults to $0.50.'
			}
		}
	},
	// -----------------------------------------------------------------------
	// Calendar writes (2026-09-04). They execute on the worker and call Google
	// directly through the shared calendar write stack — no queue hop. Attendees
	// and reminders are never sent: neither is a canonical argument, and
	// `strip_calendar_attendees_and_reminders` removes either if a caller
	// smuggles it in.
	// -----------------------------------------------------------------------
	create_calendar_event: {
		capability: 'createCalendarEvent',
		operationName: 'cal.event.create',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'calendar_service',
			scope: { mode: 'argument_project', argument: 'project_id', required: false },
			argumentNormalizers: ['strip_calendar_attendees_and_reminders'],
			receipt: { kind: 'builder', builder: 'calendar_event' }
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'new_entity',
		directWriteExistingReferenceNames: ['task_id', 'calendar_id', 'calendar_source_id'],
		requiredNames: ['title', 'start_at'],
		reviewedArgumentNames: [
			'title',
			'start_at',
			'end_at',
			'all_day',
			'timezone',
			'description',
			'location',
			'project_id',
			'task_id',
			'calendar_scope',
			'calendar_id',
			'calendar_source_id',
			'sync_to_calendar'
		]
	},
	update_calendar_event: {
		capability: 'updateCalendarEvent',
		operationName: 'cal.event.update',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'calendar_service',
			scope: { mode: 'argument_project', argument: 'project_id', required: false },
			argumentNormalizers: ['strip_calendar_attendees_and_reminders'],
			receipt: { kind: 'builder', builder: 'calendar_event' }
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'resolved_existing',
		descriptionOverride:
			'Update one existing calendar event. Pass onto_event_id for a BuildOS event, or event_id for a Google-only event from a calendar read, plus at least one field to change. Attendees and reminders cannot be changed by this tool.',
		requiredNames: [],
		reviewedArgumentNames: [
			'onto_event_id',
			'event_id',
			'calendar_id',
			'calendar_scope',
			'project_id',
			'calendar_source_id',
			'title',
			'start_at',
			'end_at',
			'all_day',
			'timezone',
			'description',
			'location',
			'sync_to_calendar'
		]
	},
	delete_calendar_event: {
		capability: 'deleteCalendarEvent',
		operationName: 'cal.event.delete',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'calendar_service',
			scope: { mode: 'argument_project', argument: 'project_id', required: false },
			argumentNormalizers: ['strip_calendar_attendees_and_reminders'],
			receipt: { kind: 'builder', builder: 'calendar_event' }
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'resolved_existing',
		descriptionOverride:
			'Delete one existing calendar event by onto_event_id (a BuildOS event) or event_id (a Google-only event from a calendar read). A BuildOS event is soft-deleted and its Google event is removed.',
		requiredNames: [],
		reviewedArgumentNames: [
			'onto_event_id',
			'event_id',
			'calendar_id',
			'calendar_scope',
			'project_id',
			'calendar_source_id',
			'sync_to_calendar'
		]
	},
	set_project_calendar: {
		capability: 'setProjectCalendar',
		operationName: 'cal.project.set',
		downstreamIdempotencySupported: false,
		execution: {
			executor: 'table',
			runner: 'calendar_service',
			scope: { mode: 'argument_project', argument: 'project_id', required: true },
			argumentNormalizers: ['strip_calendar_attendees_and_reminders'],
			receipt: { kind: 'builder', builder: 'project_calendar' }
		},
		directWriteClass: 'ordinary',
		directWriteSelectionPolicy: 'focused_project',
		// `calendar_id` is deliberately unreviewed: linking an existing Google
		// calendar needs a `calendar_source_id`, which this tool's canonical
		// schema has no property for, so the shared service would refuse it.
		descriptionOverride:
			'Create the project calendar, or update its name, description, color, or sync toggle. Linking an existing Google calendar is not available here.',
		requiredNames: ['project_id'],
		reviewedArgumentNames: [
			'project_id',
			'action',
			'name',
			'description',
			'color_id',
			'sync_enabled'
		]
	}
} as const satisfies Record<string, AgenticChatReviewedMutationSpecV1>;

export type AgenticChatReviewedMutationToolNameV1 =
	keyof typeof AGENTIC_CHAT_REVIEWED_MUTATION_SPECS_V1;

export type AgenticChatDeferredMutationReasonV1 =
	| 'browser_user_action_handoff'
	| 'compound_partial_commit'
	| 'control_plane_effect_mapping'
	| 'irreversible_delete_without_tombstone'
	| 'opaque_external_mutation'
	| 'sensitive_contact_reconciliation';

/**
 * Explicit P2 boundary for signed writes that are not worker-admitted. Keeping
 * this beside the reviewed catalog turns the 39/21/18 inventory into a
 * fail-closed executable contract: a newly signed write must be reviewed or
 * deliberately deferred before the worker can start.
 */
export const AGENTIC_CHAT_DEFERRED_MUTATION_TOOLS_V1 = Object.freeze({
	call_corsair_mcp_tool: 'opaque_external_mutation',
	commit_change_set: 'compound_partial_commit',
	delete_onto_document: 'irreversible_delete_without_tombstone',
	delete_onto_goal: 'irreversible_delete_without_tombstone',
	delete_onto_milestone: 'irreversible_delete_without_tombstone',
	delete_onto_plan: 'irreversible_delete_without_tombstone',
	delete_onto_project: 'irreversible_delete_without_tombstone',
	delete_onto_risk: 'irreversible_delete_without_tombstone',
	delete_onto_task: 'irreversible_delete_without_tombstone',
	link_user_contact: 'sensitive_contact_reconciliation',
	reorganize_onto_project_graph: 'compound_partial_commit',
	request_email_account_connection: 'browser_user_action_handoff',
	resolve_user_contact_candidate: 'sensitive_contact_reconciliation',
	upsert_user_contact: 'sensitive_contact_reconciliation'
} as const satisfies Record<string, AgenticChatDeferredMutationReasonV1>);

export type AgenticChatMutationSurfaceAuditV1 = {
	signedToolNames: readonly string[];
	reviewedToolNames: readonly AgenticChatReviewedMutationToolNameV1[];
	deferredToolNames: readonly string[];
};

export function auditAgenticChatMutationSurfaceV1(): AgenticChatMutationSurfaceAuditV1 {
	const signedToolNames = Object.entries(TOOL_METADATA)
		.filter(([, metadata]) => metadata.category === 'write')
		.map(([toolName]) => toolName)
		.sort();
	const reviewedToolNames = (
		Object.keys(
			AGENTIC_CHAT_REVIEWED_MUTATION_SPECS_V1
		) as AgenticChatReviewedMutationToolNameV1[]
	).sort();
	const deferredToolNames = Object.keys(AGENTIC_CHAT_DEFERRED_MUTATION_TOOLS_V1).sort();
	const deferred = new Set<string>(deferredToolNames);
	const overlap = reviewedToolNames.filter((toolName) => deferred.has(toolName));
	const declaredToolNames = [...reviewedToolNames, ...deferredToolNames].sort();
	const signed = new Set(signedToolNames);
	const declared = new Set(declaredToolNames);
	const missingPolicy = signedToolNames.filter((toolName) => !declared.has(toolName));
	const noLongerSigned = declaredToolNames.filter((toolName) => !signed.has(toolName));

	if (overlap.length > 0 || missingPolicy.length > 0 || noLongerSigned.length > 0) {
		throw new Error(
			`Agentic Chat mutation surface policy drift: overlap=${overlap.join(',') || 'none'}; missing_policy=${missingPolicy.join(',') || 'none'}; no_longer_signed=${noLongerSigned.join(',') || 'none'}`
		);
	}

	return Object.freeze({
		signedToolNames: Object.freeze(signedToolNames),
		reviewedToolNames: Object.freeze(reviewedToolNames),
		deferredToolNames: Object.freeze(deferredToolNames)
	});
}

export const AGENTIC_CHAT_MUTATION_SURFACE_AUDIT_V1 = auditAgenticChatMutationSurfaceV1();

export const AGENTIC_CHAT_MUTATION_CAPABILITY_TOOLS_V1 = Object.freeze(
	Object.entries(AGENTIC_CHAT_REVIEWED_MUTATION_SPECS_V1).map(
		([toolName, spec]) =>
			[spec.capability, toolName] as const satisfies readonly [
				AgenticChatMutationCapabilityNameV1,
				string
			]
	)
);

/**
 * The production worker exposes every mutation that has crossed the reviewed
 * catalog boundary. Rollout selection belongs in this catalog now, rather
 * than in two independently configurable environment allowlists that can
 * drift apart.
 */
export const ALL_AGENTIC_CHAT_MUTATION_CAPABILITIES_V1 = Object.freeze(
	Object.fromEntries(
		AGENTIC_CHAT_MUTATION_CAPABILITY_TOOLS_V1.map(([capability]) => [capability, true])
	) as AgenticChatProviderMutationCapabilitiesV1
);

export function reviewedAgenticChatMutationSpecV1(
	toolName: string
): AgenticChatReviewedMutationSpecV1 | null {
	if (!Object.hasOwn(AGENTIC_CHAT_REVIEWED_MUTATION_SPECS_V1, toolName)) return null;
	return AGENTIC_CHAT_REVIEWED_MUTATION_SPECS_V1[
		toolName as AgenticChatReviewedMutationToolNameV1
	];
}

export type AgenticChatGatewayMutationSpecV1 = Omit<
	AgenticChatReviewedMutationSpecV1,
	'operationName'
> & { operationName: BuildosAgentAllowedOp };

/**
 * Return only specs implemented by the shared external-op gateway. Worker-only
 * extracted operations must not leak into an external caller's allowed-op set.
 */
export function reviewedAgenticChatGatewayMutationSpecV1(
	toolName: string
): AgenticChatGatewayMutationSpecV1 | null {
	const spec = reviewedAgenticChatMutationSpecV1(toolName);
	if (!spec || !isBuildosAgentAllowedOp(spec.operationName)) return null;
	return { ...spec, operationName: spec.operationName };
}

function isBuildosAgentAllowedOp(value: string): value is BuildosAgentAllowedOp {
	return BUILDOS_AGENT_ALLOWED_OP_SET.has(value);
}

export function normalizeAgenticChatMutationCapabilitiesV1(
	input: Readonly<Partial<AgenticChatProviderMutationCapabilitiesV1>> | undefined
): AgenticChatProviderMutationCapabilitiesV1 {
	return Object.fromEntries(
		AGENTIC_CHAT_MUTATION_CAPABILITY_TOOLS_V1.map(([capability]) => [
			capability,
			input?.[capability] === true
		])
	) as AgenticChatProviderMutationCapabilitiesV1;
}

/**
 * Resolve the executable row for one already-admitted mutation. Returning
 * `null` for an unknown tool keeps the router and adapter fail-closed.
 */
export function agenticChatMutationExecutionSpecV1(
	toolName: string
): AgenticChatMutationExecutionSpecV1 | null {
	return reviewedAgenticChatMutationSpecV1(toolName)?.execution ?? null;
}

/** Reviewed tools whose write is executed by the one table-driven adapter. */
export const AGENTIC_CHAT_TABLE_MUTATION_TOOL_NAMES_V1 = Object.freeze(
	Object.entries(AGENTIC_CHAT_REVIEWED_MUTATION_SPECS_V1)
		.filter(([, spec]) => spec.execution.executor === 'table')
		.map(([toolName]) => toolName as AgenticChatReviewedMutationToolNameV1)
);

/** Reviewed tools that still name a hand-written constructor. */
export const AGENTIC_CHAT_CUSTOM_MUTATION_ADAPTERS_V1 = Object.freeze(
	Object.entries(AGENTIC_CHAT_REVIEWED_MUTATION_SPECS_V1)
		.filter(([, spec]) => spec.execution.executor === 'custom')
		.map(
			([toolName, spec]) =>
				[
					toolName as AgenticChatReviewedMutationToolNameV1,
					(
						spec.execution as {
							executor: 'custom';
							adapter: AgenticChatCustomMutationAdapterIdV1;
						}
					).adapter
				] as const
		)
);
