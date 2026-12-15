// apps/web/src/lib/services/agentic-chat-lite/prompt/types.ts
import type { ChatContextType, ChatToolDefinition } from '@buildos/shared-types';
import type { DomainSensingResult } from '$lib/services/agentic-chat/tools/domains/domain-sensing';
import type { SkillGatePreload } from '$lib/services/agentic-chat/tools/domains/skill-gate-preload';
import type { ProjectCreateExecutionWorkflow } from '@buildos/agentic-chat-runtime/catalog';
import type { LitePromptTurnSituation } from './situational-rules';

import type { MasterPromptContext } from '@buildos/agentic-chat-runtime/context';
export type { MasterPromptContext } from '@buildos/agentic-chat-runtime/context';

export const LITE_PROMPT_VARIANT = 'lite_seed_v1' as const;

export type LitePromptVariant = typeof LITE_PROMPT_VARIANT;
export type LitePromptSectionKind = 'static' | 'dynamic' | 'mixed';

// 15 -> 11 sections (one-engine stage S7, 2026-09-04):
// - `active_domain_signals` retired. The candidate-domain / outcome-card /
//   skill-gate signal list is routing metadata the model never needed; the
//   skill-load rule it restated already lives in Operating Strategy. The one
//   payload that section carried for real - a server-preloaded skill playbook -
//   moved into `situational_rules`, the other per-turn overlay section.
// - `timeline_recent_activity` and `context_inventory_retrieval` folded into
//   `location_loaded_context`: one section that says what is loaded and what is
//   retrievable, instead of three that restated each other's fetch rule.
// - `daily_brief` retired with the surface merge; daily-brief context routes to
//   the `global` tool surface. The note here said its brief payload rode the
//   loaded-context index, but that index only carries documents, so the brief
//   never reached the model. 2026-12-04: `daily_brief` is back as a section
//   (daily-brief-section.ts) carrying the brief itself.
export type LitePromptSectionId =
	| 'identity_mission'
	// Project stewards beta: render only when the loaded project context carries
	// an approved steward packet (steward-sections.ts).
	| 'steward_charter'
	| 'steward_live_facts'
	| 'operating_strategy'
	| 'safety_data_rules'
	| 'dates_time'
	| 'capabilities_skills_tools'
	| 'situational_rules'
	| 'project_start_here'
	| 'focus_purpose'
	// Where the opened item sits, what is next to it, and whose tasks are whose in a shared
	// project. Renders only when the loader attached a frame (you-are-here-section.ts).
	| 'you_are_here'
	| 'location_loaded_context'
	| 'project_knowledge_map'
	// Project hierarchy phase 1: renders only when the project has a parent or
	// readable sub-projects (project-family-section.ts).
	| 'project_family'
	// The brief a brief chat was opened from (daily-brief-section.ts).
	| 'daily_brief'
	// A calendar chat's events, and who the chat is working for: role in a shared
	// project, other projects by name, projects someone else owns (scope-sections.ts).
	| 'calendar_view'
	| 'viewer_scope'
	| 'current_time'
	| 'tool_surface_dynamic'
	| 'final_response_contract'
	// Worker lane (Q1, audit 2026-10-17): an operational write playbook shipped
	// as a candidate in the turn artifact, never rendered into the system
	// prompt. The worker appends at most one, picked from Jev's structured
	// write commission (provider/turn-rules.ts).
	| 'operational_playbook_candidate';

/**
 * Where "Rules for This Turn" goes. `system_prompt` (web lane, default) renders
 * it after the static prefix. `after_user_message` (worker lane) keeps it out
 * of the system prompt and marks the section for the worker, which appends it
 * as a system message after the user message (provider/turn-rules.ts): the
 * system prompt stays byte-stable across turns, so prepared prompts and the
 * provider's prefix cache are reused.
 */
export type LiteTurnRulesPlacement = 'system_prompt' | 'after_user_message';

export type LitePromptSection = {
	id: LitePromptSectionId;
	title: string;
	kind: LitePromptSectionKind;
	source: string;
	content: string;
	slots?: Record<string, unknown>;
	chars: number;
	estimatedTokens: number;
};

export type LitePromptRetrievalMap = {
	loaded: string[];
	omitted: string[];
	fetchWhenNeeded: string[];
	notes: string[];
};

export type LitePromptRetrievalMapInput = Partial<LitePromptRetrievalMap>;

export type LitePromptFocus = {
	contextType: ChatContextType;
	productSurface: string;
	conversationPosition: string;
	projectId: string | null;
	projectName: string | null;
	entityId: string | null;
	focusEntityType: string | null;
	focusEntityId: string | null;
	focusEntityName: string | null;
};

export type LitePromptDataSummary = {
	kind: 'empty' | 'text' | 'json';
	hasData: boolean;
	topLevelKeys: string[];
	arrayCounts: Record<string, number>;
	objectKeys: string[];
	textChars?: number;
	contextMeta?: Record<string, unknown> | null;
};

export type LitePromptTimelineItem = {
	kind: string;
	id: string | null;
	title: string;
	state: string | null;
	date: string | null;
	relative: string | null;
};

export type LitePromptProjectDigest = {
	projectName: string | null;
	projectState: string | null;
	projectDescription: string | null;
	nextStep: string | null;
	primaryGoal: string | null;
	activePlan: string | null;
	counts: Record<string, number>;
	overdueItems: LitePromptTimelineItem[];
	dueSoonItems: LitePromptTimelineItem[];
	upcomingItems: LitePromptTimelineItem[];
	recentChanges: LitePromptTimelineItem[];
	statusLines: string[];
};

/**
 * Loaded work items rendered as lines with ids (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08
 * F114): open tasks, goals, milestones, plans, and windowed events that the
 * Timeline lines do not already carry.
 */
export type LitePromptLoadedWork = {
	lines: string[];
	renderedEntityIds: string[];
};

export type LitePromptTimelineSummary = {
	generatedAt: string;
	timezone: string;
	scope: string;
	facts: string[];
	statusLines: string[];
	overdueLines: string[];
	upcomingLines: string[];
	recentChangeLines: string[];
	/**
	 * Entity ids the Timeline lines already carry verbatim. The loaded-context
	 * JSON index skips these so each UUID renders once per prompt.
	 */
	renderedEntityIds: string[];
	/**
	 * The subset carried by the dated lines (overdue, due soon, upcoming). The
	 * loaded-work lines skip only these: a recent-change line is an event, not
	 * the item's state, so an open task that was just updated still lists.
	 */
	datedEntityIds: string[];
};

export type LitePromptContextInventory = {
	focus: LitePromptFocus;
	dataSummary: LitePromptDataSummary;
	timeline: LitePromptTimelineSummary;
	retrievalMap: LitePromptRetrievalMap;
	projectDigest: LitePromptProjectDigest | null;
};

export type LitePromptToolsSummary = {
	contextType: ChatContextType;
	discoveryTools: string[];
	directTools: string[];
	totalTools: number;
};

export type LitePromptEnvelope = {
	promptVariant: LitePromptVariant;
	systemPrompt: string;
	sections: LitePromptSection[];
	contextInventory: LitePromptContextInventory;
	toolsSummary: LitePromptToolsSummary;
};

export type LitePromptScaffoldOptions = {
	staticSkillCatalog?: boolean;
	skillRoutingCoaching?: boolean;
	/** Whether this runtime can execute model-requested skill_search/skill_load calls. */
	dynamicSkillTools?: boolean;
	retiredModelCoaching?: boolean;
	domainSensing?: boolean;
	situationalRules?: boolean;
};

export type LiteProjectCreateWorkflow = ProjectCreateExecutionWorkflow;

export type LitePromptInput = MasterPromptContext & {
	now?: Date | string | null;
	timezone?: string | null;
	productSurface?: string | null;
	conversationPosition?: string | null;
	currentUserMessage?: string | null;
	/** The chat this prompt is for; Workspace chat leaves it out of "recent conversations". */
	currentSessionId?: string | null;
	priorDomainIds?: string[] | null;
	/** @deprecated Use priorOutcomeCardIds. */
	priorWorkCapabilityIds?: string[] | null;
	priorOutcomeCardIds?: string[] | null;
	domainSensingResult?: DomainSensingResult | null;
	skillGatePreload?: SkillGatePreload | null;
	turnSituation?: LitePromptTurnSituation | null;
	turnRulesPlacement?: LiteTurnRulesPlacement;
	/** Server-owned, refreshed at admission even when the base prompt was prewarmed. */
	productSetup?: { billingLive: boolean; emailAvailable: boolean };
	retrievalMap?: LitePromptRetrievalMapInput | null;
	tools?: ChatToolDefinition[] | null;
	scaffold?: LitePromptScaffoldOptions | null;
	/** Selects the project-create contract enforced by the active execution lane. */
	projectCreateWorkflow?: LiteProjectCreateWorkflow;
};
