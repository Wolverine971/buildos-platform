// apps/web/src/lib/services/ontology/link-meaning.ts
//
// Re-export shim. The shared "what does this link mean" map lives in
// @buildos/shared-agent-ops (src/ontology/link-meaning.ts) so web, worker and API read links alike.
export * from '@buildos/shared-agent-ops/ontology/link-meaning';
