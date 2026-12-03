// apps/web/src/lib/components/agent/agent-chat-shell-router.svelte.ts
//
// Owns AgentChatModal's shell routing state: context selection, project action,
// and focus screens. Chat/session/message lifecycle remains in the modal and
// stream controller.

import type { ChatContextType } from '@buildos/shared-types';
import type { ProjectFocus } from '$lib/types/agent-chat-enhancement';
import type { KnowledgeFocusRef } from '@buildos/shared-agent-ops/knowledge';
import { KNOWLEDGE_KIND_DEFINITIONS } from '@buildos/shared-agent-ops/knowledge';
import { CONTEXT_DESCRIPTORS } from './agent-chat.constants';
import {
	buildProjectFocusLabel,
	buildProjectWideFocus,
	isProjectContext
} from './agent-chat-session';
import type { ProjectAction } from './agent-chat.types';

export interface AutoInitProjectConfig {
	projectId: string;
	projectName: string;
	showActionSelector?: boolean;
	initialAction?: ProjectAction;
}

export interface ContextSelectionDetail {
	contextType: ChatContextType;
	entityId?: string;
	label?: string;
	/** Workspace chat about one person, organization or other knowledge entry. */
	knowledgeFocus?: KnowledgeFocusRef | null;
}

export interface AgentChatShellRouterDeps {
	resetConversation(options?: { preserveContext?: boolean }): void;
	clearMessages(): void;
	stopVoice(): void;
	isStreaming(): boolean;
	logFocusActivity(label: string, focus: ProjectFocus): void;
	/** The chat has a conversation in it: going up a step then never empties it. */
	hasMessages?(): boolean;
}

/** Where "up one step" goes from the screen on now (see upOneStep). */
export type ChatStepUp =
	| { to: 'people' }
	| { to: 'start'; revealProjectId?: string | null }
	| { to: 'project'; projectId: string; projectName: string }
	| { to: 'close-picker' }
	| null;

export class AgentChatShellRouter {
	selectedContextType = $state<ChatContextType | null>(null);
	selectedEntityId = $state<string | undefined>(undefined);
	selectedContextLabel = $state<string | null>(null);
	projectFocus = $state<ProjectFocus | null>(null);
	/**
	 * The knowledge entry (person, organization…) this Workspace chat is about. Sent with every
	 * turn as a structured id; the server loads everything BuildOS holds on it.
	 */
	knowledgeFocus = $state<KnowledgeFocusRef | null>(null);
	showFocusSelector = $state(false);
	showProjectActionSelector = $state(false);
	showContextSelection = $state(true);
	contextSelectionView = $state<'primary' | 'knowledge-selection'>('primary');
	contextSelectionRef = $state<any>(null);
	autoInitDismissed = $state(false);
	lastAutoInitProjectId = $state<string | null>(null);
	private initialProjectFocusKey: string | null = null;
	private initialKnowledgeFocusId: string | null = null;

	// Memoized views of the routing state. `$derived` fields recompute only when
	// their inputs change, so header/composer reads during streaming don't rebuild
	// focus objects (and hand out new identities) on every access.
	readonly contextDescriptor = $derived(
		this.selectedContextType ? CONTEXT_DESCRIPTORS[this.selectedContextType] : null
	);

	readonly displayContextLabel: string = $derived.by(() => {
		if (!this.selectedContextType) {
			return 'Select a focus to begin';
		}
		if (isProjectContext(this.selectedContextType) && this.projectFocus) {
			return buildProjectFocusLabel(this.projectFocus);
		}
		if (this.knowledgeFocus) return this.knowledgeFocus.name;
		return this.selectedContextLabel ?? this.contextDescriptor?.title ?? 'Selected focus';
	});

	readonly displayContextSubtitle: string = $derived.by(() => {
		if (!this.selectedContextType) {
			return 'Pick what this chat is about.';
		}
		if (this.knowledgeFocus) {
			const kind = KNOWLEDGE_KIND_DEFINITIONS[this.knowledgeFocus.kind]?.label ?? 'Entry';
			return `${kind} · everything you have on them, across projects`;
		}
		return this.contextDescriptor?.subtitle ?? '';
	});

	readonly defaultProjectFocus: ProjectFocus | null = $derived.by(() => {
		if (isProjectContext(this.selectedContextType) && this.selectedEntityId) {
			return buildProjectWideFocus(
				this.selectedEntityId,
				this.projectFocus?.projectName ?? this.selectedContextLabel
			);
		}
		return null;
	});

	readonly resolvedProjectFocus: ProjectFocus | null = $derived.by(() => {
		if (!isProjectContext(this.selectedContextType)) {
			return null;
		}
		return this.projectFocus ?? this.defaultProjectFocus;
	});

	constructor(private readonly deps: AgentChatShellRouterDeps) {}

	resetConversationState(options: { preserveContext?: boolean } = {}): void {
		const { preserveContext = true } = options;
		this.showFocusSelector = false;
		this.showProjectActionSelector = false;
		if (!preserveContext) {
			this.selectedContextType = null;
			this.selectedEntityId = undefined;
			this.selectedContextLabel = null;
			this.projectFocus = null;
			this.knowledgeFocus = null;
		}
	}

	/**
	 * Where Back goes: always exactly one step up the path (Everything › folder › project ›
	 * the one thing in it), never further. An empty project chat goes back to its project,
	 * a person's chat to the people list. A chat with a conversation in it has no Back (the
	 * path's steps take you out); only an open picker over it closes.
	 */
	upOneStep(): ChatStepUp {
		if (this.showContextSelection) {
			return this.contextSelectionView === 'primary' ? null : { to: 'start' };
		}
		if (this.showFocusSelector) return { to: 'close-picker' };
		if (this.showProjectActionSelector) {
			return { to: 'start', revealProjectId: this.selectedEntityId ?? null };
		}
		if (this.deps.hasMessages?.()) return null;
		if (this.selectedContextType === 'project' && this.selectedEntityId) {
			return {
				to: 'project',
				projectId: this.selectedEntityId,
				projectName:
					this.projectFocus?.projectName ?? this.selectedContextLabel ?? 'Project'
			};
		}
		if (this.knowledgeFocus) return { to: 'people' };
		// Including a saved chat that failed to load: Back still leads somewhere.
		return { to: 'start' };
	}

	/** Apply one step up (the state change only; the modal wraps it in its zoom). */
	applyStepUp(step: ChatStepUp): void {
		if (!step) return;
		switch (step.to) {
			case 'close-picker':
				this.showFocusSelector = false;
				return;
			case 'project':
				this.autoInitDismissed = true;
				this.primeProjectContext(step.projectId, step.projectName);
				return;
			case 'people':
				this.changeContext();
				this.contextSelectionRef?.openPeople?.();
				return;
			case 'start':
				if (this.showContextSelection) {
					this.contextSelectionRef?.handleBackNavigation?.();
					return;
				}
				this.changeContext();
				void this.contextSelectionRef?.revealProject?.(step.revealProjectId ?? null);
				return;
		}
	}

	handleBackNavigation(): void {
		if (this.deps.isStreaming()) return;
		this.deps.stopVoice();
		this.applyStepUp(this.upOneStep());
	}

	handleContextSelectionNavChange(view: 'primary' | 'knowledge-selection'): void {
		this.contextSelectionView = view;
	}

	handleContextSelect(selection: ContextSelectionDetail): void {
		this.deps.resetConversation();
		this.autoInitDismissed = true;

		this.selectedContextType = selection.contextType;
		this.selectedEntityId = selection.entityId;
		this.selectedContextLabel =
			selection.label ?? CONTEXT_DESCRIPTORS[selection.contextType]?.title ?? null;
		this.showContextSelection = false;
		this.knowledgeFocus = selection.knowledgeFocus ?? null;

		if (isProjectContext(selection.contextType) && selection.entityId) {
			this.projectFocus = buildProjectWideFocus(selection.entityId, selection.label);
		} else {
			this.projectFocus = null;
			this.showFocusSelector = false;
		}

		this.showProjectActionSelector = selection.contextType === 'project';
	}

	changeContext(): void {
		if (this.deps.isStreaming()) return;
		this.deps.stopVoice();
		this.autoInitDismissed = true;
		this.deps.resetConversation({ preserveContext: false });
		this.showContextSelection = true;
		this.showProjectActionSelector = false;
	}

	openFocusSelector(): void {
		if (!isProjectContext(this.selectedContextType) || !this.selectedEntityId) return;
		this.showFocusSelector = true;
	}

	handleFocusSelection(newFocus: ProjectFocus): void {
		const isStartingFresh = this.showProjectActionSelector;
		this.projectFocus = newFocus;
		this.deps.logFocusActivity('Focus updated', newFocus);
		this.selectedContextType = 'project';
		this.selectedContextLabel = this.buildContextLabelForAction(
			'workspace',
			newFocus.projectName
		);
		this.showProjectActionSelector = false;
		this.showFocusSelector = false;
		this.showContextSelection = false;

		if (isStartingFresh) {
			this.deps.clearMessages();
		}
	}

	handleFocusClear(): void {
		const defaultFocus = this.defaultProjectFocus;
		if (!defaultFocus) return;
		this.projectFocus = defaultFocus;
		this.deps.logFocusActivity('Focus reset', defaultFocus);
	}

	applyProjectAction(
		action: ProjectAction,
		projectId: string,
		projectName?: string | null,
		options: { skipReset?: boolean } = {}
	): void {
		if (!projectId) return;
		if (!options.skipReset) {
			this.deps.resetConversation({ preserveContext: false });
		}

		const contextType = this.mapActionToContextType(action);
		const label = this.buildContextLabelForAction(action, projectName);

		this.selectedContextType = contextType;
		this.selectedEntityId = projectId;
		this.selectedContextLabel = label;
		this.projectFocus = buildProjectWideFocus(projectId, projectName ?? label);
		this.showContextSelection = false;
		this.showProjectActionSelector = false;
		this.showFocusSelector = false;
	}

	primeProjectContext(projectId: string, projectName: string | null | undefined): void {
		if (!projectId) return;
		this.deps.resetConversation({ preserveContext: false });
		this.selectedContextType = 'project';
		this.selectedEntityId = projectId;
		this.selectedContextLabel = this.buildContextLabelForAction('workspace', projectName);
		this.projectFocus = buildProjectWideFocus(projectId, projectName);
		this.showContextSelection = false;
		this.showProjectActionSelector = true;
		this.showFocusSelector = false;
	}

	handleProjectActionSelect(action: ProjectAction): void {
		if (!this.selectedEntityId) return;
		const projectName = this.projectFocus?.projectName ?? this.selectedContextLabel;
		this.applyProjectAction(action, this.selectedEntityId, projectName, { skipReset: false });
	}

	initializeFromAutoInit(config: AutoInitProjectConfig): void {
		if (!config?.projectId) return;

		const showSelector = config.showActionSelector ?? true;
		const action = config.initialAction ?? 'workspace';

		this.lastAutoInitProjectId = config.projectId;
		this.autoInitDismissed = false;

		if (showSelector && !config.initialAction) {
			this.primeProjectContext(config.projectId, config.projectName);
			return;
		}

		this.deps.resetConversation({ preserveContext: false });
		this.applyProjectAction(action, config.projectId, config.projectName, {
			skipReset: true
		});
	}

	initializeFromProjectFocus(focus: ProjectFocus): void {
		const key = JSON.stringify([focus.projectId, focus.focusType, focus.focusEntityId]);
		if (key === this.initialProjectFocusKey) return;
		this.initialProjectFocusKey = key;
		this.deps.resetConversation({ preserveContext: false });
		this.setDirectContext({
			contextType: 'project',
			entityId: focus.projectId,
			label: buildProjectFocusLabel(focus),
			projectFocus: focus
		});
	}

	resetInitialProjectFocus(): void {
		this.initialProjectFocusKey = null;
	}

	/** Open straight into a Workspace chat about one knowledge entry (no picker). */
	initializeFromKnowledgeFocus(focus: KnowledgeFocusRef): void {
		if (focus.entity_id === this.initialKnowledgeFocusId) return;
		this.initialKnowledgeFocusId = focus.entity_id;
		this.deps.resetConversation({ preserveContext: false });
		this.setDirectContext({ contextType: 'global', label: focus.name, projectFocus: null });
		this.knowledgeFocus = focus;
	}

	resetInitialKnowledgeFocus(): void {
		this.initialKnowledgeFocusId = null;
	}

	/** Stop focusing on the entry; the chat carries on as a plain Workspace chat. */
	clearKnowledgeFocus(): void {
		this.knowledgeFocus = null;
		this.selectedContextLabel = CONTEXT_DESCRIPTORS.global?.title ?? null;
	}

	setDirectContext(params: {
		contextType: ChatContextType;
		entityId?: string;
		label?: string | null;
		showContextSelection?: boolean;
		showProjectActionSelector?: boolean;
		projectFocus?: ProjectFocus | null;
	}): void {
		this.selectedContextType = params.contextType;
		this.selectedEntityId = params.entityId;
		this.selectedContextLabel =
			params.label ?? CONTEXT_DESCRIPTORS[params.contextType]?.title ?? null;
		if (params.projectFocus !== undefined) {
			this.projectFocus = params.projectFocus;
		}
		this.showContextSelection = params.showContextSelection ?? false;
		this.showProjectActionSelector = params.showProjectActionSelector ?? false;
	}

	hydrateFromSession(params: {
		contextType: ChatContextType;
		entityId?: string;
		label: string;
		projectFocus: ProjectFocus | null;
		knowledgeFocus?: KnowledgeFocusRef | null;
	}): void {
		this.selectedContextType = params.contextType;
		this.selectedEntityId = params.entityId;
		this.selectedContextLabel = params.label;
		this.projectFocus = params.projectFocus;
		this.knowledgeFocus = params.knowledgeFocus ?? null;
		this.showContextSelection = false;
		this.showProjectActionSelector = false;
	}

	hydrateSessionEvent(params: {
		contextType: ChatContextType;
		entityId?: string;
		sessionTitle?: string | null;
		metadataFocus?: ProjectFocus | null;
		knowledgeFocus?: KnowledgeFocusRef | null;
	}): void {
		// A new chat's session row arrives after its first turn: keep the entry it is about.
		if (params.knowledgeFocus && !this.knowledgeFocus) {
			this.knowledgeFocus = params.knowledgeFocus;
		}
		if (!this.selectedContextType) {
			this.selectedContextType = params.contextType;
			this.selectedEntityId = params.entityId;
			this.selectedContextLabel =
				params.sessionTitle ||
				CONTEXT_DESCRIPTORS[params.contextType]?.title ||
				this.selectedContextLabel;
			this.showContextSelection = false;
		} else if (params.sessionTitle) {
			this.selectedContextLabel = params.sessionTitle;
		}

		if (params.contextType === 'project' && params.entityId && !this.projectFocus) {
			this.projectFocus = buildProjectWideFocus(
				params.entityId,
				params.sessionTitle ?? this.selectedContextLabel
			);
		}

		if (params.metadataFocus) {
			this.projectFocus = params.metadataFocus;
		}
	}

	setSelectedContext(params: {
		contextType: ChatContextType;
		entityId?: string;
		label: string | null;
	}): { shiftedToNewProject: boolean } {
		const shiftedToNewProject =
			isProjectContext(params.contextType) &&
			!!params.entityId &&
			(params.entityId !== this.selectedEntityId ||
				!isProjectContext(this.selectedContextType));
		this.selectedContextType = params.contextType;
		this.selectedEntityId = params.entityId;
		this.selectedContextLabel = params.label;
		return { shiftedToNewProject };
	}

	private mapActionToContextType(_action: ProjectAction): ChatContextType {
		return 'project';
	}

	private buildContextLabelForAction(
		_action: ProjectAction,
		projectName?: string | null
	): string {
		return projectName?.trim() || 'Project';
	}
}

export function createAgentChatShellRouter(deps: AgentChatShellRouterDeps): AgentChatShellRouter {
	return new AgentChatShellRouter(deps);
}
