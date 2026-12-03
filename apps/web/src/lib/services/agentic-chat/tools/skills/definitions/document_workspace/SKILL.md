---
name: Document Workspace
catalog_line: 'Project document hierarchy: doc tree operations, unlinked docs, task docs, document CRUD rules.'
description: Project document hierarchy playbook for doc tree operations, unlinked docs, task docs, and document CRUD rules.
skill_type: procedure # procedure | reference | strategy | resource | policy | orchestration
altitude: task # task | domain | meta
activation: progressive # always_on | progressive | invoked
preserve_markdown: true
legacy_paths:
    - onto.document.skill
path: apps/web/src/lib/services/agentic-chat/tools/skills/definitions/document_workspace/SKILL.md
---

# Document Workspace

<!--
  BLOCK ONTOLOGY (canonical order). Each block answers exactly one question; no concept is taught twice.
  Identity → Activation → Judgment → Procedure → Routing → Contract → Policy → Knowledge → Related Tools → Examples → Provenance.
  This file is skill_type: procedure, so Procedure + Contract carry the weight. It is a standalone root (no
  sibling dependencies), so there is no Routing block. The two domain facts sit in Provenance.

  The acting worker renders Activation, the Procedure steps, Policy, Contract, and one Example under a one-line
  heading, with no follow-up skill calls. Every tool named in those blocks must be mounted on the project worker
  surface (search_project, list_onto_documents, get_document_tree, get_document_outline, read_document_section,
  create_onto_document, update_onto_document, move_document_in_tree, propose_document_tree, propose_document_changes,
  link_onto_entities). Related Tools stays in
  dotted op ids: it is the external gateway contract and the source of materialized_tools. Examples open with the
  update-by-exact-id case (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F71).
  The turn-contract shapes in Procedure step 9 are checked against the worker's real contract validator by
  apps/worker/tests/agenticChatSkillContractExamples.test.ts.
-->

## Identity

Project document hierarchy playbook: create, update, place, and reorganize project documents safely with the document tools on the current surface. This is a **procedure** skill at **task** altitude.

## Activation

- Create or place a project document in the doc tree
- Update an existing document's content or title
- Reorganize project documents or link unlinked docs back into the tree
- Update, clean up or trim several documents at once, or check them against other documents
- Reason about document hierarchy safely

## Procedure

1. For an update, reuse the exact document_id from the focused context, the user's message, or a read this turn; otherwise find it with search_project, list_onto_documents, or get_document_tree before writing. If several documents fit, ask one clarification instead of guessing.
2. To change part of an existing body, use edits, never a resent body: find the exact text this turn with get_document_outline (pass find with a word from the target) or read_document_section, then send `edits: [{ old_text, new_text }]` with old_text copied exactly from that result, never from memory or an earlier turn, and kept to the smallest unique span, usually one line, one edit per changed line, never a whole block (empty new_text deletes). To remove or replace a whole section, never quote it: use section_edits (delete or replace) with its anchor exactly as the outline lists it. content is only for a whole-body rewrite (update_strategy "replace", the default) or adding at the end ("append", non-empty content). A title-only or description-only update needs no content at all.
3. For a create, call create_onto_document with project_id, title, and description; pass content when the user gave it, and parent_id (plus optional position) only when a read already returned that parent. When no project clearly fits, use the user's Workspace project_id (loose notes and docs, not a project; a quick note takes type_key document.note) and say it went there.
4. The hierarchy lives in the document tree, not in entity edges. Use move_document_in_tree to place, nest, or rehome an existing document: prefer new_parent_title for grouping, and pass new_parent_id only for a parent UUID a read returned.
5. To reorganize three or more documents, or when a new folder is needed, call get_document_tree once (detail "skeleton" if titles do not say what a document is), then propose_document_tree once with every new folder and move, using ids from that read. It returns a card the user approves and writes nothing, so it needs no turn contract: say what the card will do, then stop. If its result lists problems, fix them and call again.
6. To change the text of two or more documents in one ask (update, trim, check against other documents), never edit them one by one. Call get_document_tree with detail "skeleton" here and in the project holding the sources (for a sub-project, its parent), then propose_document_changes once with goal and every change, each with its source_document_ids. Each document is drafted for you. Like step 5 it returns a card and writes nothing: say what the card holds and what a draft was unsure about, then stop.
7. Claim "nested under X" or "placed in" only after the create returned without a tree placement error or the move returned success.
8. Use link_onto_entities only for a real relationship between a document and another entity, never to represent folder structure.
9. Declare a turn contract only when the system holds your writes and asks for one (it does for a move or organize, more than three writes, text the user asked you to preserve, or a document picked from broad context instead of the focus or a read). Name every document you will touch with its exact UUID and the fields that change, then write only those: an edit to any other document is rejected as outside the approved contract. Shapes:
    - text edit: `{"outcomes":[{"action":"update","entity_kind":"document","target_ids":["<document UUID>"],"required_fields":["content"],"description":"Tighten only the Rollback section","minimum_successful_effects":1}]}`
    - new folder plus two moves (then pass new_parent_title "Research" on each move): `{"outcomes":[{"action":"create","entity_kind":"document","label":"research","changes":[{"field":"title","value":"Research"}],"minimum_successful_effects":1},{"action":"move","entity_kind":"document","target_ids":["<document UUID>","<second document UUID>"],"parent_label":"research","required_fields":["parent_id"],"minimum_successful_effects":2}]}`

## Contract

After a document write, report:

- What changed: document title, type, and the content action (created, edited, replaced, or appended), using the receipt's lines added/removed.
- Placement: the parent it is nested under, or that it is unlinked — stated only after the create or move response confirmed it.
- For a proposed reorganization or proposed document changes: what the card will do, and that nothing changes until the user approves it.

## Policy

- Do not use entity edges or a graph reorganization to model document hierarchy; the tree is the source of truth.
- Do not call update_onto_document with update_strategy "append" and no content; the executor rejects it.
- Do not rebuild a long document from section reads to change a few lines; an edit that fails (ANCHOR_NOT_FOUND) returns the closest real lines, so copy one of them exactly and retry.
- Do not edit inside a START HERE document's status or map region: it rebuilds itself and an edit there fails (MANAGED_REGION_BOUNDARY). Edit the authored text outside it.
- Do not invent a parent UUID; use new_parent_title, or a UUID a read returned.
- Do not create a project to hold a single document; a document with no fitting project goes to the user's Workspace.
- Task workspace documents are a separate surface that is not reachable here; say so instead of filing a task document in the project tree.

## Related Tools

- `onto.document.create`
- `onto.document.update`
- `onto.document.delete`
- `onto.document.tree.get`
- `onto.document.tree.move`
- `onto.document.path.get`
- `onto.task.docs.list`
- `onto.task.docs.create_or_attach`
- `onto.edge.link`

## Examples

### Update an existing document by its exact id

- The focused context, the prior turn, or the user gave the exact document_id: reuse it directly.
- Otherwise resolve it first with search_project or list_onto_documents; if several documents fit, ask one clarification instead of guessing.
- To add to the end: `update_onto_document({ document_id: "<exact id>", update_strategy: "append", content: "<the new text>" })`
- To change a line: `get_document_outline({ document_id, find: "Launch" })`, then `update_onto_document({ document_id: "<exact id>", edits: [{ old_text: "<the exact line>", new_text: "<the new line>" }] })`; to change three lines of one card, send three one-line edits in the same call
- To rewrite a section: `update_onto_document({ document_id: "<exact id>", section_edits: [{ action: "replace", section: "<anchor>", content: "<new section text>" }] })`

### Create and place a document

- Call `create_onto_document({ project_id, title, description, content })`; add parent_id and position only when a read already returned the parent.
- To nest it afterwards, or to rehome an existing document, call `move_document_in_tree({ project_id, document_id, new_parent_title: "Research" })`.
- Report the document as nested or placed only after the create returned without a tree placement error or the move returned success.

### Organize project documents

- Call `get_document_tree({ project_id })` once and decide the whole arrangement from it: group only documents that belong together, and never put one in two places.
- Call `propose_document_tree({ project_id, folders: [{ ref: "sops", title: "How we do things", top_level: true }], placements: [{ document_id: "<UUID>", parent_ref: "sops" }, { document_id: "<UUID>", parent_id: "<existing folder UUID>" }] })` once, listing only what changes.
- Tell the user what the card will do and that nothing moves until they approve it.

### Change several documents against other documents

- Call `get_document_tree({ project_id, detail: "skeleton" })` for this project and, when the sources are elsewhere, for that project too; pair each document with its sources by title.
- Call `propose_document_changes({ project_id, goal: "Remove the questions the research already answers; keep the open ones and all background notes", changes: [{ action: "rewrite", document_id: "<UUID>", source_document_ids: ["<UUID>"] }, { action: "create", title: "<title>", parent_id: "<folder UUID>", source_document_ids: ["<UUID>"] }, { action: "archive", document_id: "<UUID>" }] })` once, with every change.
- Tell the user what the card holds and that nothing is saved until they approve it.

## Provenance

- Project docs and task docs are different storage/workflow surfaces. (internal-default)
- The doc tree is structural; semantic edges to documents are optional and should reflect real relationships. (internal-default)
