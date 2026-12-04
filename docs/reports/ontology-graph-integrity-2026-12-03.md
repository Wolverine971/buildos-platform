<!-- docs/reports/ontology-graph-integrity-2026-12-03.md -->

# Project graph integrity after the link cleanup

BuildOS production · December 3, 2026, 4:20 p.m. Eastern · Read-only review

**The earlier missing-task and cross-project findings are resolved.** I checked all 2,184 links in `public.onto_edges` across 72 projects with links. Every endpoint resolves to a row in its entity table, and both endpoints belong to the project recorded on the link.

## Verified in production

| Check                                                                        | Result |
| ---------------------------------------------------------------------------- | -----: |
| Links with a missing endpoint                                                |      0 |
| Links with an endpoint belonging to a different project                      |      0 |
| Links to retired template or output kinds                                    |      0 |
| Exact duplicate groups or self-links                                         |      0 |
| Tasks or plans with multiple canonical homes                                 |      0 |
| Plan or milestone with both a nested parent and a competing hierarchy parent |      0 |
| Opposing home and support/target links covered by the cleanup                |      0 |
| Task/document pairs with both a workspace link and a reference               |      0 |
| Nodes in a cycle in the same-kind nesting and ordering checks below          |      0 |
| Links with at least one existing, soft-deleted endpoint                      |    147 |

The 147 links preserve relationships when an archived or soft-deleted item is restored. Keep them. The cycle check covered task dependencies, same-kind ordering through `precedes`, `enabled` and `led_to`, and task, plan, milestone and document nesting. The scope was the project link graph. Knowledge facts, JSON document trees and historical backup rows are separate representations.

The cleanup backup held 2,266 edges, including nine retired-kind links and 18 tasks or plans with multiple canonical homes. Comparing IDs and full rows to the review snapshot, 85 backed-up IDs were gone, 579 surviving rows had changed, and three current IDs were new. These are differences since the backup and can include later activity. The cleanup, the soft-delete/task-document fix and the link-filer migration were all recorded in the production ledger. [Cleanup migration](../../supabase/migrations/20261203150000_onto_edges_one_time_cleanup.sql) · [Restore and task-document behavior](../../supabase/migrations/20261203170000_onto_edges_keep_deleted_ends_and_one_task_doc_link.sql)

## Six existing labels to review

All six existed with these names and endpoint kinds before the cleanup. Both endpoints of every link are current and unarchived.

| Stored link                                                             | Count | Effect in the current reader                                                                                                                                                                            |
| ----------------------------------------------------------------------- | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Task → `supports_goal` → milestone                                      |     2 | The shared reader returns `other`. The standard name for a task aiming at a milestone is `targets_milestone`. Check the intended relationship before relabeling.                                        |
| Goal → `supports_goal` → goal                                           |     1 | The shared reader returns `other` because goal support currently accepts tasks and plans as supporters. Decide whether goal-to-goal support is a product concept.                                       |
| Task → `supports_goal` → document and document → `supports_goal` → goal |     2 | The shared reader recognizes document use from the endpoint kinds. A consumer filtering on the stored name can interpret these differently.                                                             |
| Task → `has_document` → document                                        |     1 | The shared reader recognizes document use. The task workspace uses `task_has_document`, and this pair has no such row. Check whether the document should appear in the workspace or remain a reference. |

I would review the two task-to-milestone links first, then the task workspace document. All six have valid endpoints, so no structural repair or bulk rerun is indicated. [Shared link interpretation](../../packages/shared-agent-ops/src/ontology/link-meaning.ts) · [Task workspace document reader](../../apps/web/src/routes/api/onto/tasks/task-document-helpers.ts)

To locate the candidate rows without loading project content, use this read-only query.

```sql
select project_id, id as edge_id, src_kind, rel, dst_kind, created_at
from public.onto_edges
where (rel = 'supports_goal' and (src_kind not in ('task', 'plan') or dst_kind <> 'goal'))
   or (src_kind = 'task' and rel = 'has_document' and dst_kind = 'document')
order by project_id, created_at, id;
```
