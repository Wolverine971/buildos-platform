// packages/shared-agent-ops/src/index.ts
//
// @buildos/shared-agent-ops — the BuildOS agent operation layer shared by the
// web agent-call gateway and the worker Agent Run runner. One source of truth for
// op policy/scope (and, in later slices, the op handlers themselves).
export * from './policy';

// Civil-date semantics: one rule for date-only scheduling input everywhere.
export * from './dates/civil-date';

// Shared pure utilities
// NOTE: ./ontology/onto and ./ontology/onto-api are NOT in the barrel — they export
// colliding names (DocTreeNode/DocumentChildren) and are exposed only via subpath
// (@buildos/shared-agent-ops/ontology/onto[-api]) so each resolves to the right type.
export * from './utils/project-props-sanitizer';
export * from './utils/markdown-normalization';
export * from './ops/update-value-validation';
export * from './ops/gateway-op-aliases';

// Task/document state normalizers. project-graph.types is subpath-only (EntityKind collision).
export * from './ontology/task-state';
export * from './ontology/document-state';
export * from './ontology/start-here';
export * from './ontology/start-here.service';

// Search and activity utilities
export * from './utils/search-filter';
export * from './ops/async-activity-logger';

// Notifications and validation utilities
export * from './utils/entity-reference-parser';
export * from './utils/validation-utils';
export * from './ops/tracked-in-app-notification.service';
export * from './ops/entity-mention-notification.service';
export * from './ops/entity-mention-ping.service';
export * from './ops/task-assignment-notification.service';

// Ontology mutation core
export * from './ontology/relationship-resolver';
export * from './ontology/auto-organizer.service';
export * from './ontology/doc-structure.service';
export * from './ontology/project-graph-loader';
export * from './ontology/instantiation.service';
export * from './ontology/ontology-projects.service';

// Worker-safe op execution
export * from './gateway/op-execution';

// Worker-safe calendar capability for Agent Runs (no SvelteKit imports)
export * from './calendar/agent-run-calendar-port';

// Worker-safe ports are subpath-only. They take explicit configuration, accept
// a typed client, scope every service-role query by user_id, keep their tests
// beside the module, and must not import SvelteKit or process environment.
// Keeping them out of the barrel also preserves one error-class identity.

// Staged-mutation commit
export * from './gateway/change-set';

// AI Inbox denormalized index maintenance
export * from './inbox-index';
export * from './project-cleanup';

// Project Review Loop helpers
export * from './project-loops';
export * from './project-audits';
export * from './project-review-signals';
export * from './proposal-context';

// Document outline extraction (pure; used by versioning)
export * from './utils/document-outline';

// Ontology relationship/edge logic (pure; used by op handlers and the worker runner)
export * from './ontology/edge-direction';
export * from './ontology/containment-organizer';
export * from './ontology/relationship-policy';
export * from './ontology/link-meaning';
export * from './ontology/where-it-sits';
export * from './ontology/edge-relationship-resolver';

// Document versioning (takes a supabase client as a param)
export * from './ontology/versioning.service';
export * from './ontology/document-write.service';
export * from './ontology/document-patch';
export * from './ontology/document-edits';
