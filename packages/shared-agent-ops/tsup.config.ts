// packages/shared-agent-ops/tsup.config.ts
import { defineConfig } from 'tsup';

// Main barrel entry (`.`) plus dedicated subpath entries for modules that must
// stay path-distinct because they export colliding symbol names (e.g. onto vs
// onto-api both define DocTreeNode/DocumentChildren). Add a subpath entry here
// whenever a moved module collides with the barrel.
export default defineConfig({
	entry: [
		'src/google/google-agent-oauth.ts',
		'src/google/google-agent-ports.ts',
		'src/index.ts',
		'src/permissions/proposal.ts',
		'src/project-cleanup.ts',
		'src/policy.ts',
		'src/dates/civil-date.ts',
		'src/ontology/onto.ts',
		'src/ontology/onto-api.ts',
		'src/ontology/project-graph.types.ts',
		'src/ontology/task-state.ts',
		'src/ontology/task-move.service.ts',
		'src/ontology/document-state.ts',
		'src/ontology/start-here.ts',
		'src/ontology/start-here.service.ts',
		'src/ontology/thinking-log.ts',
		'src/ontology/relationship-resolver.ts',
		'src/ontology/auto-organizer.service.ts',
		'src/ontology/doc-structure.service.ts',
		'src/ontology/doc-tree-plan.ts',
		'src/ontology/doc-tree-plan.apply.ts',
		'src/ontology/doc-tree-plan.store.ts',
		'src/ontology/project-graph-loader.ts',
		'src/ontology/instantiation.service.ts',
		'src/ontology/ontology-projects.service.ts',
		'src/ontology/edge-direction.ts',
		'src/ontology/containment-organizer.ts',
		'src/ontology/relationship-policy.ts',
		'src/ontology/link-meaning.ts',
		'src/ontology/where-it-sits.ts',
		'src/ontology/link-filer/index.ts',
		'src/ontology/edge-relationship-resolver.ts',
		'src/ontology/versioning.service.ts',
		'src/ontology/document-write.service.ts',
		'src/ontology/document-patch.ts',
		'src/ontology/document-edits.ts',
		'src/ontology/shared-document-edit-card.ts',
		// Proposal-card rail (tasker 122): client-safe contract shared by worker and web.
		'src/chat-cards/proposal-card.ts',
		'src/chat-cards/project-parent-card.ts',
		'src/chat-cards/project-combine-card.ts',
		'src/chat-cards/document-tree-card.ts',
		'src/consolidation/consolidation.ts',
		'src/ops/update-value-validation.ts',
		'src/ops/async-activity-logger.ts',
		'src/ops/tracked-in-app-notification.service.ts',
		'src/ops/entity-mention-notification.service.ts',
		'src/ops/entity-mention-ping.service.ts',
		'src/ops/task-assignment-notification.service.ts',
		'src/ops/gateway-op-aliases.ts',
		'src/ops/security-event-logger.ts',
		'src/calendar/agent-run-calendar-port.ts',
		'src/calendar/google-calendar-feature.ts',
		'src/calendar/onto-event-read.service.ts',
		'src/calendar/onto-event.service.ts',
		'src/calendar/onto-event-sync.service.ts',
		'src/calendar/calendar-change-ingest.ts',
		'src/calendar/calendar-colors.ts',
		'src/calendar/project-calendar-read.service.ts',
		'src/calendar/project-calendar.service.ts',
		'src/calendar/google-calendar-runtime.ts',
		'src/calendar/google-calendar-token-crypto.ts',
		'src/calendar/task-event-sync.ts',
		'src/calendar/worker-task-event-mutation-port.ts',
		'src/email/gmail-account-read-port.ts',
		'src/email/gmail-integration.types.ts',
		'src/email/gmail-database.types.ts',
		'src/email/gmail-gateway-infrastructure.ts',
		'src/email/gmail-token-crypto.ts',
		'src/email/gmail-read-cursor.ts',
		'src/email/gmail-rate-limiter-port.ts',
		'src/email/gmail-read-rate-limit.ts',
		'src/email/gmail-read-oauth.service.ts',
		'src/email/gmail-read-gateway.ts',
		'src/web/safe-fetch.ts',
		'src/web/navigation.ts',
		'src/web/search-cache.ts',
		'src/web/native-search.ts',
		'src/inbox-index.ts',
		'src/project-audits.ts',
		'src/proposal-context/index.ts',
		'src/gateway/agent-call-project-activity.service.ts',
		'src/gateway/write-audit.service.ts',
		'src/gateway/op-execution-gateway.ts',
		// Access walls (tasker 140): web resolves scope and explains refusals with these.
		'src/gateway/op-execution-gateway.access-wall.ts',
		'src/utils/project-props-sanitizer.ts',
		'src/utils/markdown-normalization.ts',
		'src/utils/search-filter.ts',
		'src/utils/entity-reference-parser.ts',
		'src/utils/validation-utils.ts',
		'src/utils/document-outline.ts',
		'src/utils/document-card.ts',
		'src/embeddings/entity-embedding.ts',
		'src/embeddings/openai-embeddings.ts',
		// Tables: index for server/worker, browser for client bundles (no node:crypto).
		// Artifacts: the page shell, the writer's rules and the reading of its replies.
		'src/artifacts/index.ts',
		'src/tables/index.ts',
		'src/tables/browser.ts',
		// Task entities: browser-safe (chips, detector, merge rules).
		'src/task-entities/index.ts',
		'src/knowledge/index.ts'
	],
	format: ['cjs', 'esm'],
	// Rollup's declaration bundler builds every entrypoint in one worker. This
	// package has enough entrypoints that the worker exceeds Railway's heap
	// limit. `tsc --emitDeclarationOnly` runs after tsup and emits the same
	// exported declaration paths without that single-worker memory spike.
	dts: false,
	// Build and dev/watch can write to this directory concurrently. tsup's
	// cleanup uses a non-atomic existsSync/unlinkSync pair, so overlapping
	// cleanups can fail with ENOENT and remove another build's output. Keep
	// cleanup explicit via `pnpm run clean` when no builds are running.
	clean: false,
	splitting: false,
	sourcemap: false
});
