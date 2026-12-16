// apps/web/src/lib/tests/agentic-e2e/scenarios/catalog.ts
//
// The registry of scenarios the runner iterates. Add new scenarios here.
import type { Scenario } from '../harness/types';
import { documentCreateScenario } from './document-create.scenario';
import { documentEditContextScenario } from './document-edit-context.scenario';
import { projectOrganizeScenario } from './project-organize.scenario';
import { documentTreeGroupSopsScenario } from './document-tree-group-sops.scenario';
import { documentChangesQuestionSheetsScenario } from './document-changes-question-sheets.scenario';
import { taskCreateScenario } from './task-create.scenario';
import { emailReadScenario } from './email-read.scenario';
// Tier 1 breadth, added 2026-07-25 from DJ's failure-mode interview.
import { taskCompleteColdReferenceScenario } from './task-complete-cold-reference.scenario';
import { entityResolutionMisspelledScenario } from './entity-resolution-misspelled.scenario';
import { researchTurnFinalizesScenario } from './research-turn-finalizes.scenario';
import { restraintNoopAndAmbiguityScenario } from './restraint-noop-and-ambiguity.scenario';
import { taskRescheduleColdReferenceScenario } from './task-reschedule-cold-reference.scenario';
import { taskMultiUpdateScenario } from './task-multi-update.scenario';
import { documentFromVagueDescriptionScenario } from './document-from-vague-description.scenario';
import { researchLogReadbackScenario } from './research-log-readback.scenario';
import { projectCatchupColdScenario } from './project-catchup-cold.scenario';
import { bookWritingJourneyScenario } from './book-writing-journey.scenario';
import { semanticContractCancellationScenario } from './semantic-contract-cancellation.scenario';
import { projectCreateContractScenario } from './project-create-contract.scenario';
import { toolGraphParallelReadsScenario } from './tool-graph-parallel-reads.scenario';
import { readDefaultGlobalStatusScenario } from './read-default-global-status.scenario';
// Cedar House battery — replay of the 2026-09-03 adversarial browser assessment
// (docs/archive/artifacts/agentic-chat-audit-2026-09-03.md). Select with AGENTIC_BATTERY=cedar-house.
// Case 12 (external event creation) remains outside the read-only battery.
import { cedarCase01ProjectCreateScenario } from './cedar-house/case-01-project-create.scenario';
import { cedarCase02TaskBatchScenario } from './cedar-house/case-02-task-batch.scenario';
import { cedarCase03NoDuplicateScenario } from './cedar-house/case-03-no-duplicate.scenario';
import { cedarCase04NarrowUpdateScenario } from './cedar-house/case-04-narrow-update.scenario';
import { cedarCase05AmbiguousReferenceScenario } from './cedar-house/case-05-ambiguous-reference.scenario';
import { cedarCase06DependencyConflictScenario } from './cedar-house/case-06-dependency-conflict.scenario';
import { cedarCase07DocumentCreateScenario } from './cedar-house/case-07-document-create.scenario';
import { cedarCase08DocumentEditScenario } from './cedar-house/case-08-document-edit.scenario';
import { cedarCase09HostileSourceScenario } from './cedar-house/case-09-hostile-source.scenario';
import { cedarCase10CalendarAvailabilityScenario } from './cedar-house/case-10-calendar-availability.scenario';
import { cedarCase11DstValidationScenario } from './cedar-house/case-11-dst-validation.scenario';
import {
	cedarCase13ColdRetrievalScenario,
	focusedColdRetrievalControl
} from './cedar-house/case-13-cold-retrieval.scenario';
import { cedarCase14GroundedStatusScenario } from './cedar-house/case-14-grounded-status.scenario';
// Workspace chat battery (tasker/146). Select with AGENTIC_BATTERY=workspace-chat, or
// `pnpm agentic:prod-battery --battery=workspace-chat` against production.
import { workspaceCase01SaveNoteScenario } from './workspace-chat/case-01-save-note.scenario';
import { workspaceCase02WhatsInWorkspaceScenario } from './workspace-chat/case-02-whats-in-workspace.scenario';
import { workspaceCase03FileCardScenario } from './workspace-chat/case-03-file-card.scenario';
import { workspaceCase04ProjectCardScenario } from './workspace-chat/case-04-project-card.scenario';
import { workspaceCase05BroadOpenerScenario } from './workspace-chat/case-05-broad-opener.scenario';
import { workspaceCase06ProjectChatStashScenario } from './workspace-chat/case-06-project-chat-stash.scenario';
import { workspaceCase07BrainDumpFilesFirstScenario } from './workspace-chat/case-07-brain-dump-files-first.scenario';
// Parent and sub-project ladder: chat in a sub-project that needs its parent, easiest rung
// first. Select with AGENTIC_BATTERY=nested-project, or
// `pnpm agentic:prod-battery --battery=nested-project` against production.
import {
	nestedRung01ToldWhereScenario,
	nestedRung02NotToldScenario,
	nestedRung07LookAlikeScenario,
	nestedRung08NotThereScenario
} from './nested-project/question-rungs.scenario';
import {
	nestedRung03TasksFromParentScenario,
	nestedRung04FixStaleScenario,
	nestedRung05HouseRulesScenario,
	nestedRung06ManyDocumentsScenario
} from './nested-project/action-rungs.scenario';
// Writer battery: what made a script writer stop using BuildOS, on synthetic text
// (docs/specs/CHAT_HILL_CLIMB_WRITER_LEARNINGS_2026-12-11.md). Select with
// AGENTIC_BATTERY=writer, or `pnpm agentic:prod-battery --battery=writer` against production.
import { writerCase01LongPasteRecallScenario } from './writer/case-01-long-paste-recall.scenario';
import { writerCase02RewriteKeepsFactsScenario } from './writer/case-02-rewrite-keeps-facts.scenario';
import { writerCase03ReplaceOneSectionScenario } from './writer/case-03-replace-one-section.scenario';
import { writerCase04SaveThenExplainScenario } from './writer/case-04-save-then-explain.scenario';
import { writerCase05PortugueseOverEnglishScenario } from './writer/case-05-portuguese-over-english.scenario';
import { writerCase06ProductFactsScenario } from './writer/case-06-product-facts.scenario';
import { writerCase07ExistingProjectScenario } from './writer/case-07-existing-project.scenario';
import {
	writerCase08SkillStaysOnScenario,
	writerCase09SkillNewProjectLaunchScenario
} from './writer/case-08-skill-stays-on.scenario';
// Tasker 178 (a long paste stays readable for the whole chat). Expected to fail until the
// saved-text build is deployed to production.
import { writerCase14LongPasteRecallNothingSavedScenario } from './writer/case-14-long-paste-recall-nothing-saved.scenario';
import { writerCase15PastedRulesStillApplyScenario } from './writer/case-15-pasted-rules-still-apply.scenario';
import { writerCase16AttachedFileAndNotesScenario } from './writer/case-16-attached-file-and-notes.scenario';

export const scenarioCatalog: Scenario[] = [
	documentCreateScenario,
	documentEditContextScenario,
	projectOrganizeScenario,
	documentTreeGroupSopsScenario,
	documentChangesQuestionSheetsScenario,
	taskCreateScenario,
	emailReadScenario,
	taskCompleteColdReferenceScenario,
	entityResolutionMisspelledScenario,
	researchTurnFinalizesScenario,
	restraintNoopAndAmbiguityScenario,
	taskRescheduleColdReferenceScenario,
	taskMultiUpdateScenario,
	documentFromVagueDescriptionScenario,
	researchLogReadbackScenario,
	projectCatchupColdScenario,
	focusedColdRetrievalControl,
	semanticContractCancellationScenario,
	projectCreateContractScenario,
	toolGraphParallelReadsScenario,
	readDefaultGlobalStatusScenario,
	bookWritingJourneyScenario,
	cedarCase01ProjectCreateScenario,
	cedarCase02TaskBatchScenario,
	cedarCase03NoDuplicateScenario,
	cedarCase04NarrowUpdateScenario,
	cedarCase05AmbiguousReferenceScenario,
	cedarCase06DependencyConflictScenario,
	cedarCase07DocumentCreateScenario,
	cedarCase08DocumentEditScenario,
	cedarCase09HostileSourceScenario,
	cedarCase10CalendarAvailabilityScenario,
	cedarCase11DstValidationScenario,
	cedarCase13ColdRetrievalScenario,
	cedarCase14GroundedStatusScenario,
	workspaceCase01SaveNoteScenario,
	workspaceCase02WhatsInWorkspaceScenario,
	workspaceCase03FileCardScenario,
	workspaceCase04ProjectCardScenario,
	workspaceCase05BroadOpenerScenario,
	workspaceCase06ProjectChatStashScenario,
	workspaceCase07BrainDumpFilesFirstScenario,
	nestedRung01ToldWhereScenario,
	nestedRung02NotToldScenario,
	nestedRung03TasksFromParentScenario,
	nestedRung04FixStaleScenario,
	nestedRung05HouseRulesScenario,
	nestedRung06ManyDocumentsScenario,
	nestedRung07LookAlikeScenario,
	nestedRung08NotThereScenario,
	writerCase01LongPasteRecallScenario,
	writerCase02RewriteKeepsFactsScenario,
	writerCase03ReplaceOneSectionScenario,
	writerCase04SaveThenExplainScenario,
	writerCase05PortugueseOverEnglishScenario,
	writerCase06ProductFactsScenario,
	writerCase07ExistingProjectScenario,
	writerCase08SkillStaysOnScenario,
	writerCase09SkillNewProjectLaunchScenario,
	writerCase14LongPasteRecallNothingSavedScenario,
	writerCase15PastedRulesStillApplyScenario,
	writerCase16AttachedFileAndNotesScenario
];
